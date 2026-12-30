export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { authErrorResponse } from '@/lib/auth-errors';
import { exchangeSupabaseRecovery } from '@/lib/supabase-recovery';

/** Exchanges the code from a Supabase-delivered recovery link for a Nexus reset or sign-in token. */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const result = await exchangeSupabaseRecovery(String(body?.flow ?? ''), String(body?.code ?? ''));
    if (!result) {
      return NextResponse.json({ error: 'This link is invalid or has expired. Request a new one.', code: 'LINK_INVALID' }, { status: 400 });
    }
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return authErrorResponse('POST /api/account/reset-password/callback', 'Could not verify this link', err);
  }
}
