// Recovery helpers shared by the reset UI and the API routes.

export const PRODUCTION_ORIGIN = 'https://nexus-ai-navy-xi.vercel.app';

export const normalizeEmail = (value: unknown): string => String(value ?? '').trim().toLowerCase();

export function isLocalHostname(host: string): boolean {
  return /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|10\.0\.2\.2)$/i.test(host) || host.endsWith('.local');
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

/** Origin the browser asks the server to use in recovery links. */
export function clientRecoveryOrigin(): string {
  const here = typeof window === 'undefined' ? '' : window.location.origin;
  if (process.env.NODE_ENV !== 'production' && here) return here;
  return publicOrigin(here) ?? publicOrigin(process.env.NEXT_PUBLIC_SITE_URL) ?? PRODUCTION_ORIGIN;
}

export type RecoveryProof = { tokenHash?: string; accessToken?: string; otp?: string; error?: string };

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
  const error = get('error_description') || get('error');
  if (error) return { error };
  const accessToken = get('access_token');
  if (accessToken) return { accessToken };
  const tokenHash = get('token_hash') || get('token');
  if (tokenHash) return { tokenHash };
  return {};
}
