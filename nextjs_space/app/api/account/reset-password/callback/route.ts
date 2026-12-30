export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { authErrorResponse } from '@/lib/auth-errors';
import { normalizeEmail, parseRecoveryInput } from '@/lib/recovery-shared';
import { exchangeSupabaseRecovery } from '@/lib/supabase-recovery';

const str = (v: unknown, max = 4096) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Reads a PKCE verifier left by @supabase/ssr in this browser, if any. */
function verifierFromCookies(request: Request): string {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (!/^sb-.+-auth-token-code-verifier$/.test(name)) continue;
    try {
      let value = decodeURIComponent(rest.join('='));
      if (value.startsWith('base64-')) value = Buffer.from(value.slice(7), 'base64url').toString('utf8');
      if (value.startsWith('"')) value = String(JSON.parse(value));
      return value.split('/')[0];
    } catch {
      return '';
    }
  }
  return '';
}

/** Exchanges proof from a Supabase recovery email for a Nexus reset or sign-in token. */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const pasted = str(body?.link, 8192);
    const proof = pasted
      ? parseRecoveryInput(pasted)
      : { tokenHash: str(body?.tokenHash, 256), accessToken: str(body?.accessToken), code: str(body?.code, 256), type: str(body?.type, 32), otp: '' };
    if (proof.error) return NextResponse.json({ error: `Supabase: ${proof.error.slice(0, 300)}`, code: 'LINK_INVALID' }, { status: 400 });
    const result = await exchangeSupabaseRecovery({
      tokenHash: proof.tokenHash,
      accessToken: proof.accessToken,
      code: proof.code,
      codeVerifier: proof.code ? str(body?.codeVerifier, 256) || verifierFromCookies(request) : '',
      type: proof.type,
      otp: proof.otp,
      email: normalizeEmail(body?.email),
    });
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return authErrorResponse('POST /api/account/reset-password/callback', 'Could not verify this link', err);
  }
}
