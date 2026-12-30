// Recovery helpers shared by the reset UI and the API routes.

export const PRODUCTION_ORIGIN = 'https://nexus-ai-navy-xi.vercel.app';

export const RESET_CODE_LENGTH = 6;
export const RESET_CODE_TTL_MINUTES = 15;
export const RESET_RESEND_SECONDS = 60;
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 200;

export const normalizeEmail = (value: unknown): string => String(value ?? '').trim().toLowerCase();

/** Keeps the digits of a typed or pasted code, such as "123 456". */
export const normalizeResetCode = (value: unknown): string => String(value ?? '').replace(/[\s-]/g, '');
export const isResetCode = (code: string): boolean => /^\d{6}$/.test(code);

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
