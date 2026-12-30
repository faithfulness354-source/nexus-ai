// Shared rules for the server-side entry gate (proxy.ts) and the pages around it.

export const ENTRY_GATE_PATH = '/accept-terms';

/** Pages reachable before sign-in and Terms acceptance. Everything else is gated. */
const PUBLIC_PAGES = [
  '/login',
  '/signup',
  '/forgot-password',
  '/reset-password',
  '/magic-link',
  '/auth/callback',
  ENTRY_GATE_PATH,
  '/terms',
  '/privacy',
  '/guidelines',
  '/dmca',
  '/prohibited-content',
  '/refund-policy',
  '/welcome-subscriber',
];

const AUTH_PAGES = ['/login', '/signup', '/forgot-password', '/reset-password', '/magic-link', '/auth/callback', ENTRY_GATE_PATH];

const matches = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);

export function isPublicPage(path: string): boolean {
  return PUBLIC_PAGES.some((prefix) => matches(path, prefix));
}

export function isAuthPage(path: string): boolean {
  return AUTH_PAGES.some((prefix) => matches(path, prefix));
}

/**
 * Same-site path to continue to after sign-in or acceptance. Rejects absolute and
 * protocol-relative URLs, backslashes, control characters, API paths and auth pages.
 */
export function safeCallback(url?: string | string[] | null): string {
  const raw = Array.isArray(url) ? url[0] : url;
  if (!raw || !raw.startsWith('/') || raw.startsWith('//')) return '/';
  if (/[\\\u0000-\u001f\u007f]/.test(raw)) return '/';
  let parsed: URL;
  try {
    parsed = new URL(raw, 'http://nexus.local');
  } catch {
    return '/';
  }
  if (parsed.origin !== 'http://nexus.local') return '/';
  if (isAuthPage(parsed.pathname) || matches(parsed.pathname, '/api')) return '/';
  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

export function withCallback(path: string, callback: string): string {
  const safe = safeCallback(callback);
  return safe === '/' ? path : `${path}?callbackUrl=${encodeURIComponent(safe)}`;
}
