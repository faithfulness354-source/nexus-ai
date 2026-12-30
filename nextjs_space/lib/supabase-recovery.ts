import 'server-only';
import crypto from 'crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { prisma } from '@/lib/db';
import { AuthFlowError } from '@/lib/auth-errors';
import { createAuthToken, type TokenPurpose } from '@/lib/auth-tokens';
import { supabaseAnonKey, usableSupabaseUrl } from '@/lib/supabase/env';
import { cloudUserId } from '@/lib/supabase/identity';

/**
 * Fallback delivery through Supabase Auth when no email provider key is set.
 * Supabase emails a PKCE link; the code verifier never leaves this server, so only
 * someone holding the emailed code can exchange it for a Nexus reset or sign-in token.
 */

const TTL_MS = 60 * 60_000;
const PREFIX = 'sbflow:';
const serviceKey = () => (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
const clientOpts = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };

export function supabaseRecoveryConfigured(): boolean {
  return Boolean(usableSupabaseUrl() && serviceKey());
}

function adminClient(): SupabaseClient {
  return createClient(usableSupabaseUrl(), serviceKey(), clientOpts);
}

const hash = (raw: string) => crypto.createHash('sha256').update(raw).digest('hex');

function callbackUrl(origin: string, purpose: TokenPurpose, flow: string, next: string): string {
  const url = new URL(purpose === 'reset' ? '/reset-password' : '/magic-link', origin);
  url.searchParams.set('flow', flow);
  if (next !== '/') url.searchParams.set('callbackUrl', next);
  return url.toString();
}

function sameTarget(a: string, b: string): boolean {
  try {
    const x = new URL(a);
    const y = new URL(b);
    return x.origin === y.origin && x.pathname === y.pathname && x.searchParams.get('flow') === y.searchParams.get('flow');
  } catch {
    return false;
  }
}

function supabaseFailure(status: number | undefined, code: string | undefined, message: string): AuthFlowError {
  console.error('[recovery] Supabase error', { status, code, message });
  if (code === 'email_address_not_authorized') {
    return new AuthFlowError(
      'Supabase\'s built-in mailer only sends to project team members. The site owner needs to set RESEND_API_KEY and AUTH_EMAIL_FROM, or add custom SMTP in Supabase.',
      'EMAIL_RECIPIENT_NOT_ALLOWED',
      503,
    );
  }
  if (status === 429 || /rate limit/i.test(message)) {
    return new AuthFlowError('Too many recovery emails were requested. Wait a while and try again.', 'EMAIL_RATE_LIMITED', 429);
  }
  if (status === 401 || status === 403) {
    return new AuthFlowError('Supabase rejected this server\'s credentials. The site owner needs to check SUPABASE_SERVICE_ROLE_KEY.', 'SUPABASE_KEY_REJECTED', 502);
  }
  return new AuthFlowError(
    `Supabase could not send the recovery email${status ? ` (${status}${code ? ` ${code}` : ''})` : ''}. Details are in the server logs.`,
    'SUPABASE_EMAIL_FAILED',
    502,
  );
}

async function ensureSupabaseUser(admin: SupabaseClient, email: string, localUserId: string | null) {
  const { error } = await admin.auth.admin.createUser({
    ...(localUserId ? { id: cloudUserId(localUserId), user_metadata: { local_user_id: localUserId } } : {}),
    email,
    email_confirm: true,
  });
  if (error && error.code !== 'email_exists' && !/already|registered|exists/i.test(error.message)) {
    throw supabaseFailure(error.status, error.code, error.message);
  }
}

/** Emails a Supabase recovery link that returns to /reset-password or /magic-link. */
export async function sendSupabaseRecovery(opts: {
  purpose: TokenPurpose;
  email: string;
  localUserId: string | null;
  origin: string;
  next?: string;
}): Promise<void> {
  const { purpose, email, origin } = opts;
  const admin = adminClient();
  const flow = crypto.randomBytes(16).toString('base64url');
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const redirectTo = callbackUrl(origin, purpose, flow, opts.next ?? '/');

  // Supabase silently swaps a redirect it doesn't allow for the project Site URL.
  // Generating a link (no email sent) reveals that before a dead link goes out.
  let probe = await admin.auth.admin.generateLink({ type: 'recovery', email, options: { redirectTo } });
  if (probe.error && (probe.error.status === 404 || probe.error.code === 'user_not_found')) {
    await ensureSupabaseUser(admin, email, opts.localUserId);
    probe = await admin.auth.admin.generateLink({ type: 'recovery', email, options: { redirectTo } });
  }
  if (probe.error) throw supabaseFailure(probe.error.status, probe.error.code, probe.error.message);
  const accepted = probe.data.properties.redirect_to ?? '';
  if (!sameTarget(accepted, redirectTo)) {
    console.error(`[recovery] Supabase replaced redirect ${origin} with ${accepted}`);
    let fallback = accepted;
    try { fallback = new URL(accepted).origin; } catch { /* keep raw */ }
    throw new AuthFlowError(
      `Supabase would send this link to ${fallback || 'another site'}. The site owner needs to add ${origin}/** under Supabase Auth > URL Configuration > Redirect URLs, or set RESEND_API_KEY and AUTH_EMAIL_FROM.`,
      'REDIRECT_NOT_ALLOWED',
      503,
    );
  }

  const key = supabaseAnonKey() || serviceKey();
  let res: Response;
  try {
    res = await fetch(`${usableSupabaseUrl()}/auth/v1/recover?redirect_to=${encodeURIComponent(redirectTo)}`, {
      method: 'POST',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, code_challenge: challenge, code_challenge_method: 's256' }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    throw supabaseFailure(undefined, undefined, err instanceof Error ? err.message : 'network error');
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({})) as { error_code?: string; msg?: string; message?: string; error_description?: string };
    throw supabaseFailure(res.status, body.error_code, body.msg || body.message || body.error_description || '');
  }

  await prisma.verificationToken.deleteMany({ where: { identifier: { startsWith: PREFIX }, expires: { lt: new Date() } } });
  await prisma.verificationToken.create({
    data: {
      identifier: `${PREFIX}${purpose}:${verifier}:${email}`,
      token: hash(flow),
      expires: new Date(Date.now() + TTL_MS),
    },
  });
}

/** Exchanges the emailed PKCE code for a single-use Nexus token. Null when invalid or expired. */
export async function exchangeSupabaseRecovery(flow: string, code: string): Promise<{ purpose: TokenPurpose; token: string } | null> {
  if (!supabaseRecoveryConfigured() || !flow || !code || flow.length > 64 || code.length > 256) return null;
  const record = await prisma.verificationToken.findUnique({ where: { token: hash(flow) } });
  if (!record || !record.identifier.startsWith(PREFIX) || record.expires.getTime() < Date.now()) return null;
  const [purpose, verifier, ...rest] = record.identifier.slice(PREFIX.length).split(':');
  const email = rest.join(':');
  if ((purpose !== 'reset' && purpose !== 'magic') || !verifier || !email) return null;

  const key = supabaseAnonKey() || serviceKey();
  let res: Response;
  try {
    res = await fetch(`${usableSupabaseUrl()}/auth/v1/token?grant_type=pkce`, {
      method: 'POST',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ auth_code: code, code_verifier: verifier }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    console.error('[recovery] Supabase exchange failed:', err instanceof Error ? err.message : err);
    throw new AuthFlowError('Could not reach Supabase to verify this link. Try again shortly.', 'SUPABASE_UNREACHABLE', 502);
  }
  if (res.status >= 500) throw new AuthFlowError(`Supabase could not verify this link (${res.status}). Try again shortly.`, 'SUPABASE_UNAVAILABLE', 502);
  if (!res.ok) {
    console.warn(`[recovery] Supabase rejected the code (${res.status})`);
    return null;
  }
  const session = await res.json().catch(() => null) as { access_token?: string; user?: { email?: string } } | null;
  if (session?.access_token) {
    await adminClient().auth.admin.signOut(session.access_token, 'local').catch(() => undefined);
  }
  if ((session?.user?.email ?? '').toLowerCase() !== email) return null;

  const removed = await prisma.verificationToken.deleteMany({ where: { token: record.token } });
  if (removed.count === 0) return null;
  return { purpose, token: await createAuthToken(purpose, email) };
}
