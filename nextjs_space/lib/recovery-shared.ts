// Recovery helpers shared by the reset UI and the API routes.

export const PRODUCTION_ORIGIN = 'https://nexus-ai-navy-xi.vercel.app';
export const AUTH_CALLBACK_PATH = '/auth/callback';
/** Every recovery email returns here. */
export const AUTH_CALLBACK_URL = 'https://nexus-ai-navy-xi.vercel.app/auth/callback';

export const normalizeEmail = (value: unknown): string => String(value ?? '').trim().toLowerCase();

export function isLocalHostname(host: string): boolean {
  return /^(localhost|127(\.\d{1,3}){3}|0\.0\.0\.0|\[::1\]|10\.0\.2\.2)$/i.test(host) || host.endsWith('.local') || host.endsWith('.localhost');
}

export function parseOrigin(raw: string | null | undefined): URL | null {
  const value = (raw ?? '').trim();
  if (!value || value === 'null') return null;
  try {
    const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}

/** Public https origin, or null for local, plain-http and placeholder hosts. */
export function publicOrigin(raw: string | null | undefined): string | null {
  const url = parseOrigin(raw);
  if (!url || url.protocol !== 'https:' || isLocalHostname(url.hostname) || url.hostname.endsWith('.example')) return null;
  return url.origin;
}

/** Returns the redirect unchanged, or throws when it points at a local or insecure host. */
export function assertPublicRedirect(redirect: string): string {
  if (!publicOrigin(redirect)) throw new Error(`Refusing to send a recovery link that redirects to ${redirect}.`);
  return redirect;
}

export type RecoveryProof = { tokenHash?: string; accessToken?: string; code?: string; otp?: string; type?: string; error?: string };

export const hasRecoveryProof = (p: RecoveryProof) => Boolean(p.tokenHash || p.accessToken || p.code || p.otp);

/** Reads the proof out of a pasted recovery link, the page it opened, or a numeric code. */
export function parseRecoveryInput(input: string): RecoveryProof {
  const raw = input.trim();
  if (!raw) return {};
  const digits = raw.replace(/[\s-]/g, '');
  if (/^\d{6,10}$/.test(digits)) return { otp: digits };

  let url: URL;
  try {
    url = new URL(raw.replace(/&amp;/g, '&'));
  } catch {
    return {};
  }
  const query = url.searchParams;
  const hash = new URLSearchParams(url.hash.replace(/^#/, ''));
  const get = (k: string) => query.get(k) || hash.get(k) || '';
  const error = get('error_description') || get('error') || get('error_code');
  if (error) return { error };
  const accessToken = get('access_token');
  if (accessToken) return { accessToken };
  const tokenHash = get('token_hash') || get('token');
  if (tokenHash) return get('type') === 'magiclink' ? { tokenHash, type: 'magiclink' } : { tokenHash };
  const code = get('code');
  if (code) return { code };
  return {};
}

const RECOVERY_PAGES = [AUTH_CALLBACK_PATH, '/reset-password', '/magic-link'];

/**
 * /auth/callback target for a Supabase redirect that landed on another page, such as / or /login.
 * Bare `code` and `error` params are left alone because OAuth and NextAuth use them too.
 */
export function strayRecoveryTarget(pathname: string, search: string, hash = ''): string | null {
  if (RECOVERY_PAGES.includes(pathname)) return null;
  const query = new URLSearchParams(search);
  const fragment = new URLSearchParams(hash.replace(/^#/, ''));
  const get = (k: string) => query.get(k) || fragment.get(k) || '';
  const type = get('type');
  const marked = (type === 'recovery' || type === 'magiclink') && Boolean(get('access_token') || get('token_hash') || get('code'));
  const failed = Boolean(get('error_code') && (get('error') || get('error_description')));
  return marked || failed ? `${AUTH_CALLBACK_PATH}${search}${hash}` : null;
}
