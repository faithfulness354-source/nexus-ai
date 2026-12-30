import 'server-only';
import crypto from 'crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { prisma } from '@/lib/db';
import { AuthFlowError } from '@/lib/auth-errors';
import { createAuthToken, type TokenPurpose } from '@/lib/auth-tokens';
import { assertPublicRedirect, isSupabaseVerifyType, normalizeEmail, recoveryRedirectOptions, withErrorCode, type RecoveryProof } from '@/lib/recovery-shared';
import { supabaseAnonKey, usableSupabaseUrl } from '@/lib/supabase/env';
import { MINTED_SESSION_PREFIX, cloudUserId, supabaseSessionClaims } from '@/lib/supabase/identity';

/**
 * Default recovery delivery through Supabase Auth's built-in mailer.
 * The emailed link is proof of inbox access. It returns to /auth/callback, and it can
 * also be pasted back into the form if the hosted Supabase redirect settings differ.
 */

const TTL_MS = 60 * 60_000;
const PREFIX = 'sbrec:';
const EMAIL_METHODS = new Set(['otp', 'recovery', 'magiclink', 'email/signup', 'invite']);
const clientOpts = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, flowType: 'implicit' as const } };

const serviceKey = () => (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
const apiKey = () => supabaseAnonKey() || serviceKey();

export function supabaseRecoveryConfigured(): boolean {
  return Boolean(usableSupabaseUrl() && apiKey());
}

function adminClient(): SupabaseClient | null {
  return serviceKey() ? createClient(usableSupabaseUrl(), serviceKey(), clientOpts) : null;
}

const hash = (raw: string) => crypto.createHash('sha256').update(raw).digest('hex');
const markerFor = (purpose: TokenPurpose, email: string) => `${PREFIX}${purpose}:${email}`;

type SupabaseBody = {
  error_code?: string; code?: string | number; msg?: string; message?: string; error_description?: string; error?: string;
  access_token?: string; email?: string; user?: { email?: string };
};

function supabaseMessage(body: SupabaseBody | null, status: number): string {
  const text = [body?.msg, body?.message, body?.error_description, body?.error].find((v) => typeof v === 'string' && v.trim());
  return (text || `HTTP ${status}`).slice(0, 300);
}

const supabaseCode = (body: SupabaseBody | null): string | undefined =>
  body?.error_code || (typeof body?.code === 'string' ? body.code : undefined) || body?.error || undefined;

function supabaseFailure(status: number | undefined, code: string | undefined, message: string): AuthFlowError {
  console.error('[recovery] Supabase error', { status, code, message });
  return new AuthFlowError(
    `Supabase error${status ? ` (${status})` : ''}: ${withErrorCode(message, code)}`,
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

/** Emails a Supabase recovery link that returns to the production /auth/callback. */
export async function sendSupabaseRecovery(opts: {
  purpose: TokenPurpose;
  email: string;
  localUserId: string | null;
  redirectTo?: string;
}): Promise<void> {
  const { purpose } = opts;
  const email = normalizeEmail(opts.email);
  const { redirectTo } = recoveryRedirectOptions(opts.redirectTo && assertPublicRedirect(opts.redirectTo));

  await prepareRecipient(email, opts.localUserId);
  // supabase-js drops the body of 5xx responses, so keep it for the error message.
  let upstream: SupabaseBody | null = null;
  const client = createClient(usableSupabaseUrl(), apiKey(), {
    ...clientOpts,
    global: {
      fetch: async (input, init) => {
        const res = await fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(20_000) });
        if (!res.ok) upstream = await res.clone().json().catch(() => null) as SupabaseBody | null;
        return res;
      },
    },
  });
  // resetPasswordForEmail names this option redirectTo; it maps to Supabase's redirect_to.
  // Magic links use the same call so /auth/callback always receives a recovery proof.
  const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo });
  if (error) {
    const body = upstream as SupabaseBody | null;
    const message = body ? supabaseMessage(body, error.status ?? 0) : error.message && error.message !== '{}' ? error.message : error.name;
    throw supabaseFailure(error.status, error.code || supabaseCode(body), message);
  }

  // Only the latest request for an address counts.
  await prisma.verificationToken.deleteMany({
    where: { OR: [{ identifier: { in: [markerFor('reset', email), markerFor('magic', email)] } }, { identifier: { startsWith: PREFIX }, expires: { lt: new Date() } }] },
  });
  await prisma.verificationToken.create({
    data: { identifier: markerFor(purpose, email), token: hash(crypto.randomBytes(32).toString('hex')), expires: new Date(Date.now() + TTL_MS) },
  });
}

const invalidLink = (message = 'This link is invalid or has expired. Request a new one.') => new AuthFlowError(message, 'LINK_INVALID', 400);

function rejectProof(res: { status: number; body: SupabaseBody | null }): AuthFlowError {
  const message = supabaseMessage(res.body, res.status);
  const code = supabaseCode(res.body);
  if (res.status >= 500 || res.status === 429) return supabaseFailure(res.status, code, message);
  return new AuthFlowError(`Supabase: ${withErrorCode(message, code)}`, code || 'LINK_INVALID', 400);
}

/** Exchanges proof from a Supabase recovery email for a single-use Nexus token. */
export async function exchangeSupabaseRecovery(
  proof: RecoveryProof & { email?: string; codeVerifier?: string },
): Promise<{ purpose: TokenPurpose; token: string }> {
  if (!supabaseRecoveryConfigured()) throw new AuthFlowError('Supabase is not configured on this server.', 'EMAIL_NOT_CONFIGURED', 503);
  const claimed = normalizeEmail(proof.email);
  let accessToken = String(proof.accessToken ?? '');
  let email = '';

  if (proof.code || proof.tokenHash || proof.otp) {
    let verified;
    if (proof.code) {
      if (!proof.codeVerifier) {
        throw invalidLink('This sign-in code can only be used in the browser that requested it. Open the link there or request a new one.');
      }
      verified = await call('/token?grant_type=pkce', { body: { auth_code: String(proof.code), code_verifier: String(proof.codeVerifier) } });
    } else if (proof.tokenHash) {
      verified = await call('/verify', { body: { type: isSupabaseVerifyType(proof.type) ? proof.type : 'recovery', token_hash: String(proof.tokenHash) } });
    } else {
      if (!claimed) throw invalidLink('Paste the full link from your email.');
      verified = await call('/verify', { body: { type: 'recovery', email: claimed, token: String(proof.otp) } });
    }
    if (!verified.ok) throw rejectProof(verified);
    accessToken = verified.body?.access_token ?? '';
    email = normalizeEmail(verified.body?.user?.email);
    if (!accessToken) throw invalidLink('Supabase accepted this link but did not return a session. Request a new one.');
  } else if (accessToken) {
    const user = await call('/user', { bearer: accessToken });
    if (!user.ok) throw rejectProof(user);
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
  if (!email) throw invalidLink('Supabase did not return an email for this link.');
  if (claimed && claimed !== email) throw invalidLink('This link belongs to a different email address.');

  const marker = await prisma.verificationToken.findFirst({
    where: { identifier: { in: [markerFor('reset', email), markerFor('magic', email)] }, expires: { gt: new Date() } },
  });
  if (!marker) throw invalidLink('This recovery request has expired or was already used. Request a new link.');

  // Only a session opened from an email after this request counts.
  const issuedAt = marker.expires.getTime() - TTL_MS - 60_000;
  if (!claims.amr.some((m) => EMAIL_METHODS.has(m.method) && m.timestamp * 1000 >= issuedAt)) {
    throw invalidLink('This link is older than your latest recovery request. Use the newest email.');
  }

  const removed = await prisma.verificationToken.deleteMany({ where: { token: marker.token } });
  if (removed.count === 0) throw invalidLink('This recovery request was already used. Request a new link.');
  const purpose: TokenPurpose = marker.identifier.startsWith(`${PREFIX}magic:`) ? 'magic' : 'reset';
  return { purpose, token: await createAuthToken(purpose, email) };
}
