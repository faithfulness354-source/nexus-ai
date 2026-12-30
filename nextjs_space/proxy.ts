import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/db';
import { ENTRY_GATE_PATH, isPublicPage, withCallback } from '@/lib/entry-gate';
import { strayRecoveryTarget } from '@/lib/recovery-shared';

const OPEN_API = [
  '/api/auth',
  '/api/account/tos',
  '/api/signup',
  '/api/live',
  '/api/health',
  '/api/keep-alive',
  '/api/cron',
  '/api/account/magic-link',
  '/api/account/forgot-password',
  '/api/account/reset-password',
  '/api/account/quick-reset',
  '/api/webhooks',
];

function sessionCookieName(request: NextRequest): string {
  const forwarded = request.headers.get('x-forwarded-proto');
  const https = forwarded === 'https' || request.nextUrl.protocol === 'https:';
  return https ? '__Secure-authjs.session-token' : 'authjs.session-token';
}

function allowedOrigin(origin: string | null): boolean {
  if (!origin) return false;
  if (origin === 'https://localhost' || origin === 'http://localhost' || origin === 'capacitor://localhost') return true;
  return /^https?:\/\/(localhost|127\.0\.0\.1|10\.0\.2\.2)(:\d+)?$/.test(origin);
}

function corsHeaders(origin: string): Headers {
  const headers = new Headers();
  headers.set('Access-Control-Allow-Origin', origin);
  headers.set('Access-Control-Allow-Credentials', 'true');
  headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  headers.set('Vary', 'Origin');
  return headers;
}

function gateRedirect(request: NextRequest, target: string) {
  const response = NextResponse.redirect(new URL(target, request.url));
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

/** Hard entry gate: app pages render only for a signed-in account that accepted the 18+ Terms. */
async function gatePage(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const recovery = strayRecoveryTarget(pathname, search);
  if (recovery) return gateRedirect(request, recovery);
  if (isPublicPage(pathname)) return NextResponse.next();
  const back = `${pathname}${search}`;

  let id: string | undefined;
  try {
    id = (await auth())?.user?.id;
  } catch (error) {
    console.warn(`Entry gate session check failed: ${error instanceof Error ? error.message : 'unknown'}`);
  }
  if (!id) return gateRedirect(request, withCallback('/login', back));

  try {
    const user = await prisma.user.findUnique({ where: { id }, select: { termsAcceptedAt: true } });
    // A session for a deleted account also lands on the gate page, which offers sign-out.
    if (!user?.termsAcceptedAt) return gateRedirect(request, withCallback(ENTRY_GATE_PATH, back));
  } catch (error) {
    console.error(`Entry gate terms check failed: ${error instanceof Error ? error.message : 'unknown'}`);
    return new NextResponse('Nexus AI could not verify your account right now. Please refresh in a moment.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '10' },
    });
  }
  return NextResponse.next();
}

export async function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  if (pathname !== '/api' && !pathname.startsWith('/api/')) return gatePage(request);

  // HARD GUARD: NEVER MODIFY OR STRIP IS_ADMIN PERMISSION CHECKS
  const requestHeaders = new Headers(request.headers);
  const bearer = requestHeaders.get('authorization') ?? '';
  if (bearer.toLowerCase().startsWith('bearer ')) {
    const token = bearer.slice(7).trim();
    const name = sessionCookieName(request);
    const cookie = requestHeaders.get('cookie') ?? '';
    if (token && !cookie.includes(`${name}=`)) {
      requestHeaders.set('cookie', cookie ? `${cookie}; ${name}=${token}` : `${name}=${token}`);
    }
  }

  const origin = request.headers.get('origin');
  const allow = allowedOrigin(origin);
  if (request.method === 'OPTIONS' && allow && origin) {
    return new NextResponse(null, { status: 204, headers: corsHeaders(origin) });
  }

  const path = request.nextUrl.pathname;
  const open = OPEN_API.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
  // Public Discover/catalog GETs must never hard-fail in middleware if auth/DB blips.
  const publicCatalogGet =
    request.method === 'GET'
    && (path === '/api/characters' || path === '/api/health' || path === '/api/keep-alive' || path === '/api/live');
  if (!open && !publicCatalogGet && request.method !== 'OPTIONS') {
    let id: string | undefined;
    try {
      const session = await auth();
      id = session?.user?.id;
    } catch (error) {
      // Auth adapter / secret issues must not turn Discover into a platform 500.
      console.warn(`API auth check skipped: ${error instanceof Error ? error.message : 'unknown'}`);
    }
    if (id) {
      try {
        const user = await prisma.user.findUnique({ where: { id }, select: { termsAcceptedAt: true } });
        if (user && !user.termsAcceptedAt) {
          const blocked = NextResponse.json({ error: 'Accept the Terms of Service to continue.' }, { status: 403 });
          if (allow && origin) corsHeaders(origin).forEach((value, key) => blocked.headers.set(key, value));
          return blocked;
        }
      } catch (error) {
        console.log(`Terms check skipped: ${error instanceof Error ? error.message : 'unknown'}`);
      }
    }
  }

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  if (allow && origin) {
    corsHeaders(origin).forEach((value, key) => response.headers.set(key, value));
  }
  return response;
}

export const config = {
  matcher: [
    '/api/:path*',
    // Every page. Build output and public/ assets are excluded.
    '/((?!api/|_next/|__nextjs|audio/|fonts/|media/|nexus_assets/|splash/|uploads/|favicon\\.svg$|favicon\\.ico$|og-image\\.png$|robots\\.txt$|sitemap\\.xml$).*)',
  ],
};
