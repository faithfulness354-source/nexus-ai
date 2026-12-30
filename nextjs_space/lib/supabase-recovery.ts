import 'server-only';
import crypto from 'crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { prisma } from '@/lib/db';
import { AuthFlowError } from '@/lib/auth-errors';
import { createAuthToken, type TokenPurpose } from '@/lib/auth-tokens';
import { normalizeEmail, type RecoveryProof } from '@/lib/recovery-shared';
import { supabaseAnonKey, usableSupabaseUrl } from '@/lib/supabase/env';
import { MINTED_SESSION_PREFIX, cloudUserId, supabaseSessionClaims } from '@/lib/supabase/identity';

/**
 * Default recovery delivery through Supabase Auth's built-in mailer.
 * The emailed link is proof of inbox access. It can be opened directly or pasted back
 * into the form, so recovery still completes when Supabase's redirect settings differ.
 */

const TTL_MS = 60 * 60_000;
const PREFIX = 'sbrec:';
const EMAIL_METHODS = new Set(['otp', 'recovery', 'magiclink', 'email/signup']);

const serviceKey = () => (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
const apiKey = () => supabaseAnonKey() || serviceKey();

export function supabaseRecoveryConfigured(): boolean {
  return Boolean(usableSupabaseUrl() && apiKey());
}

function adminClient(): SupabaseClient | null {
  if (!serviceKey()) return null;
  return createClient(usableSupabaseUrl(), serviceKey(), {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

const hash = (raw: string) => crypto.createHash('sha256').update(raw).digest('hex');
const markerFor = (purpose: TokenPurpose, email: string) => `${PREFIX}${purpose}:${email}`;

type SupabaseBody = {
  error_code?: string; code?: string | number; msg?: string; message?: string; error_description?: string; error?: string;
  access_token?: string; email?: string; user?: { email?: string };
};

function supabaseMessage(body: SupabaseBody | null, status: number): string {
  return String(body?.msg || body?.message || body?.error_description || body?.error || `HTTP ${status}`).slice(0, 300);
}

function supabaseFailure(status: number | undefined, code: string | undefined, message: string): AuthFlowError {
  console.error('[recovery] Supabase error', { status, code, message });
  return new AuthFlowError(
    `Supabase error${status ? ` (${status})` : ''}: ${message}`,
    code || 'SUPABASE_ERROR',
    status === 429 ? 429 : 502,
  );
}

async function call(path: string, init: { body?: unknown; bearer?: string }): Promise<{ status: number; ok: boolean; body: SupabaseBody | null }> {
  const key = apiKey();
  let res: Response;
  try {
    res = await fetch(`${usableSupabaseUrl()}/auth/v1${path}`, {
      method: init.body ? 'POST' : 'GET',
      headers: { apikey: key, Authorization: `Bearer ${init.bearer ?? key}`, 'Content-Type': 'application/json' },
      body: init.body ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    throw supabaseFailure(undefined, 'SUPABASE_UNREACHABLE', err instanceof Error ? err.message : 'network error');
  }
  return { status: res.status, ok: res.ok, body: await res.json().catch(() => null) as SupabaseBody | null };
}

/** Makes sure Supabase knows the address; it silently skips unknown ones. */
async function prepareRecipient(email: string, localUserId: string | null): Promise<void> {
  const admin = adminClient();
  if (!admin) return;
  const { error } = await admin.auth.admin.createUser({
    ...(localUserId ? { id: cloudUserId(localUserId), user_metadata: { local_user_id: localUserId } } : {}),
    email,
    email_confirm: true,
  });
  if (error && error.code !== 'email_exists' && !/already|registered|exists/i.test(error.message)) {
    throw supabaseFailure(error.status, error.code, error.message);
  }
}

/** Emails a Supabase recovery link. */
export async function sendSupabaseRecovery(opts: {
  purpose: TokenPurpose;
  email: string;
  localUserId: string | null;
  origin: string;
  next?: string;
}): Promise<void> {
  const { purpose, origin } = opts;
  const email = normalizeEmail(opts.email);
  const target = new URL(purpose === 'reset' ? '/reset-password' : '/magic-link', origin);
  if (opts.next && opts.next !== '/') target.searchParams.set('callbackUrl', opts.next);
  const redirectTo = target.toString();

  await prepareRecipient(email, opts.localUserId);
  const sent = await call(`/recover?redirect_to=${encodeURIComponent(redirectTo)}`, { body: { email } });
  if (!sent.ok) throw supabaseFailure(sent.status, sent.body?.error_code, supabaseMessage(sent.body, sent.status));

  // Supabase keeps one recovery token per address, so only the latest request counts.
  await prisma.verificationToken.deleteMany({
    where: { OR: [{ identifier: { in: [markerFor('reset', email), markerFor('magic', email)] } }, { identifier: { startsWith: PREFIX }, expires: { lt: new Date() } }] },
  });
  await prisma.verificationToken.create({
    data: { identifier: markerFor(purpose, email), token: hash(crypto.randomBytes(32).toString('hex')), expires: new Date(Date.now() + TTL_MS) },
  });
}

const invalidLink = (message = 'This link is invalid or has expired. Request a new one.') => new AuthFlowError(message, 'LINK_INVALID', 400);

/** Exchanges proof from a Supabase recovery email for a single-use Nexus token. */
export async function exchangeSupabaseRecovery(
  proof: RecoveryProof & { email?: string },
): Promise<{ purpose: TokenPurpose; token: string }> {
  if (!supabaseRecoveryConfigured()) throw invalidLink();
  const claimed = normalizeEmail(proof.email);
  let accessToken = String(proof.accessToken ?? '');
  let email = '';

  if (proof.tokenHash || proof.otp) {
    const body = proof.tokenHash
      ? { type: 'recovery', token_hash: String(proof.tokenHash) }
      : { type: 'recovery', email: claimed, token: String(proof.otp) };
    if (!proof.tokenHash && !claimed) throw invalidLink('Paste the full link from your email.');
    const verified = await call('/verify', { body });
    if (!verified.ok) {
      const message = supabaseMessage(verified.body, verified.status);
      if (verified.status >= 500 || verified.status === 429) throw supabaseFailure(verified.status, verified.body?.error_code, message);
      throw invalidLink(`Supabase: ${message}`);
    }
    accessToken = verified.body?.access_token ?? '';
    email = normalizeEmail(verified.body?.user?.email);
  } else if (accessToken) {
    const user = await call('/user', { bearer: accessToken });
    if (!user.ok) {
      const message = supabaseMessage(user.body, user.status);
      if (user.status >= 500 || user.status === 429) throw supabaseFailure(user.status, user.body?.error_code, message);
      throw invalidLink(`Supabase: ${message}`);
    }
    email = normalizeEmail(user.body?.email);
  } else {
    throw invalidLink('Paste the full link from your email.');
  }

  const claims = supabaseSessionClaims(accessToken);
  const minted = claims.sessionId
    ? await prisma.verificationToken.findFirst({ where: { identifier: `${MINTED_SESSION_PREFIX}${claims.sessionId}` } })
    : null;
  if (minted) throw invalidLink();
  if (accessToken) await adminClient()?.auth.admin.signOut(accessToken, 'local').catch(() => undefined);
  if (!email || (claimed && claimed !== email)) throw invalidLink();

  const marker = await prisma.verificationToken.findFirst({
    where: { identifier: { in: [markerFor('reset', email), markerFor('magic', email)] }, expires: { gt: new Date() } },
  });
  if (!marker) throw invalidLink();

  // Only a session opened from an email after this request counts.
  const issuedAt = marker.expires.getTime() - TTL_MS - 60_000;
  if (!claims.amr.some((m) => EMAIL_METHODS.has(m.method) && m.timestamp * 1000 >= issuedAt)) throw invalidLink();

  const removed = await prisma.verificationToken.deleteMany({ where: { token: marker.token } });
  if (removed.count === 0) throw invalidLink();
  const purpose: TokenPurpose = marker.identifier.startsWith(`${PREFIX}magic:`) ? 'magic' : 'reset';
  return { purpose, token: await createAuthToken(purpose, email) };
}
