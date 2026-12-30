export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { authErrorResponse } from '@/lib/auth-errors';
import { normalizeEmail, parseRecoveryInput } from '@/lib/recovery-shared';
import { exchangeSupabaseRecovery } from '@/lib/supabase-recovery';

const str = (v: unknown, max = 4096) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Exchanges proof from a Supabase recovery email for a Nexus reset or sign-in token. */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const pasted = str(body?.link, 8192);
    const proof = pasted
      ? parseRecoveryInput(pasted)
      : { tokenHash: str(body?.tokenHash, 256), accessToken: str(body?.accessToken), otp: '' };
    if (proof.error) return NextResponse.json({ error: `Supabase: ${proof.error.slice(0, 300)}`, code: 'LINK_INVALID' }, { status: 400 });
    const result = await exchangeSupabaseRecovery({
      tokenHash: proof.tokenHash,
      accessToken: proof.accessToken,
      otp: proof.otp,
      email: normalizeEmail(body?.email),
    });
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return authErrorResponse('POST /api/account/reset-password/callback', 'Could not verify this link', err);
  }
}
