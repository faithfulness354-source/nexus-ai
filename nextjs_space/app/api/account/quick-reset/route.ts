export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { handleRequestReset, handleVerifyReset } from '@/lib/password-reset';

/** Older alias of /api/auth/request-reset and /api/auth/verify-reset, kept for clients that still call it. */
export async function POST(request: Request) {
  const body = await request.clone().json().catch(() => null);
  if (body?.step === 'request') return handleRequestReset(request, 'POST /api/account/quick-reset');
  if (body?.step === 'confirm') return handleVerifyReset(request, 'POST /api/account/quick-reset');
  return NextResponse.json({ error: 'Unknown step.' }, { status: 400 });
}
