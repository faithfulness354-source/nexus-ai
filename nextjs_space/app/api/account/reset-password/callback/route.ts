export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { authErrorResponse } from '@/lib/auth-errors';
import { findCodeVerifier, normalizeEmail, parseRecoveryInput } from '@/lib/recovery-shared';
import { exchangeSupabaseRecovery } from '@/lib/supabase-recovery';

const str = (v: unknown, max = 4096) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Reads a PKCE verifier left by @supabase/ssr in this browser, if any. */
function verifierFromCookies(request: Request, flowId: string): string {
  const entries = (request.headers.get('cookie') ?? '').split(';').map((part): [string, string] => {
    const [name, ...rest] = part.trim().split('=');
    return [name, rest.join('=')];
  });
  return findCodeVerifier(entries, flowId, (raw) => {
    const value = decodeURIComponent(raw);
    return value.startsWith('base64-') ? Buffer.from(value.slice(7), 'base64url').toString('utf8') : value;
  });
}

/** Exchanges proof from a Supabase recovery email for a Nexus reset or sign-in token. */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const pasted = str(body?.link, 8192);
    const proof = pasted
      ? parseRecoveryInput(pasted)
      : { tokenHash: str(body?.tokenHash, 256), accessToken: str(body?.accessToken), code: str(body?.code, 256), flowId: str(body?.flowId, 128), type: str(body?.type, 32), otp: '' };
    if (proof.error) return NextResponse.json({ error: `Supabase: ${proof.error.slice(0, 400)}`, code: 'LINK_INVALID' }, { status: 400 });
    const result = await exchangeSupabaseRecovery({
      tokenHash: proof.tokenHash,
      accessToken: proof.accessToken,
      code: proof.code,
      codeVerifier: proof.code ? str(body?.codeVerifier, 256) || verifierFromCookies(request, proof.flowId ?? '') : '',
      type: proof.type,
      otp: proof.otp,
      email: normalizeEmail(body?.email),
    });
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return authErrorResponse('POST /api/account/reset-password/callback', 'Could not verify this link', err);
  }
}
