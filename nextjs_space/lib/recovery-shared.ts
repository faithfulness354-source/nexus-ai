// Recovery helpers shared by the reset UI and the API routes.

export const PRODUCTION_ORIGIN = 'https://nexus-ai-navy-xi.vercel.app';
export const AUTH_CALLBACK_PATH = '/auth/callback';
/** Every recovery email returns here. */
export const AUTH_CALLBACK_URL = 'https://nexus-ai-navy-xi.vercel.app/auth/callback';

export const normalizeEmail = (value: unknown): string => String(value ?? '').trim().toLowerCase();

export function isLocalHostname(host: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, '');
  return /^(localhost|127(\.\d{1,3}){3}|0\.0\.0\.0|\[::1\]|\[::ffff:7f[0-9a-f]{2}:[0-9a-f]+\]|10\.0\.2\.2)$/.test(name) || name.endsWith('.local') || name.endsWith('.localhost');
}

export function parseOrigin(raw: string | null | undefined): URL | null {
  const value = (raw ?? '').trim();
  if (!value || value === 'null') return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`);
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

/**
 * Redirect options for every recovery request, in both names Supabase uses.
 * A local or foreign candidate is never honored; the production callback always wins.
 */
export function recoveryRedirectOptions(requested?: unknown): { redirectTo: string; emailRedirectTo: string } {
  const asked = typeof requested === 'string' ? requested.trim() : '';
  if (asked && asked !== AUTH_CALLBACK_URL && process.env.NODE_ENV === 'production') {
    const url = parseOrigin(asked);
    const kind = url && isLocalHostname(url.hostname) ? 'local' : 'unexpected';
    console.warn(`[recovery] rejected ${kind} redirect ${url?.origin ?? '(unparseable)'}; using ${AUTH_CALLBACK_URL}`);
  }
  const redirect = assertPublicRedirect(AUTH_CALLBACK_URL);
  return { redirectTo: redirect, emailRedirectTo: redirect };
}

export type RecoveryProof = { tokenHash?: string; accessToken?: string; code?: string; flowId?: string; otp?: string; type?: string; error?: string };

export const hasRecoveryProof = (p: RecoveryProof) => Boolean(p.tokenHash || p.accessToken || p.code || p.otp);

/** Supabase verify types that prove access to an inbox. */
const VERIFY_TYPES = ['recovery', 'magiclink', 'email', 'invite', 'signup'];
export const isSupabaseVerifyType = (type: unknown): type is string => typeof type === 'string' && VERIFY_TYPES.includes(type);

/** "Email link is invalid or has expired (otp_expired)" */
export function withErrorCode(message: string, code?: string | null): string {
  const text = message.trim().slice(0, 300);
  return code && !text.includes(code) ? `${text} (${code.slice(0, 64)})` : text;
}

/** Reads the proof out of a pasted recovery link, the page it opened, or a numeric code. */
export function parseRecoveryInput(input: string): RecoveryProof {
  let raw = input.trim();
  if (!raw) return {};
  const digits = raw.replace(/[\s-]/g, '');
  if (/^\d{6,10}$/.test(digits)) return { otp: digits };

  // Tolerate links copied with surrounding text, brackets, or without a scheme.
  raw = raw.replace(/&amp;/g, '&');
  const embedded = /^https?:\/\/\S+$/i.test(raw) ? raw : raw.match(/https?:\/\/[^\s<>"'\]]+/i)?.[0];
  if (embedded) raw = embedded;
  else if (/^[\w.-]+(:\d+)?\/?[?#]/.test(raw)) raw = `https://${raw}`;
  else if (/^[?#]/.test(raw)) raw = `${AUTH_CALLBACK_URL}${raw}`;

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return {};
  }
  const query = url.searchParams;
  const hash = new URLSearchParams(url.hash.replace(/^#\/?\??/, ''));
  const get = (k: string) => (query.get(k) || hash.get(k) || '').trim();
  const errorCode = get('error_code');
  const error = get('error_description') || get('error') || errorCode;
  if (error) return { error: withErrorCode(error, errorCode) };
  const accessToken = get('access_token');
  if (accessToken) return { accessToken };
  const type = get('type');
  const tokenHash = get('token_hash') || get('token');
  if (tokenHash) return isSupabaseVerifyType(type) && type !== 'recovery' ? { tokenHash, type } : { tokenHash };
  const code = get('code');
  if (code) {
    const flowId = get('sb_flow_id');
    return flowId ? { code, flowId } : { code };
  }
  return {};
}

/**
 * Finds the PKCE verifier supabase-js stored for this flow. With a flow id only that
 * flow's slot counts, because a mismatched verifier burns the single-use code.
 */
export function findCodeVerifier(entries: Iterable<[string, string]>, flowId = '', decode: (raw: string) => string = (raw) => raw): string {
  const suffix = flowId ? `-auth-token-flow-${flowId}-code-verifier` : '-auth-token-code-verifier';
  for (const [key, raw] of entries) {
    if (!key.startsWith('sb-') || !key.endsWith(suffix)) continue;
    try {
      const value = decode(raw);
      const parsed: unknown = value.startsWith('"') ? JSON.parse(value) : value;
      if (typeof parsed === 'string' && parsed) return parsed.split('/')[0];
    } catch { /* unreadable entry */ }
  }
  return '';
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
  const marked = ((type === 'recovery' || type === 'magiclink') && Boolean(get('access_token') || get('token_hash') || get('code')))
    || Boolean(get('code') && get('sb_flow_id'));
  const failed = Boolean(get('error_code') && (get('error') || get('error_description')));
  return marked || failed ? `${AUTH_CALLBACK_PATH}${search}${hash}` : null;
}
