export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { consumeAuthToken, peekAuthToken } from '@/lib/auth-tokens';
import { hashPassword, setRecoveredPassword } from '@/lib/account-recovery';
import { authErrorResponse } from '@/lib/auth-errors';

/** GET ?token= → { valid } so the page can show an expired-link message up front. */
export async function GET(request: Request) {
  try {
    const token = new URL(request.url).searchParams.get('token') ?? '';
    return NextResponse.json({ valid: await peekAuthToken('reset', token) });
  } catch (err) {
    return authErrorResponse('GET /api/account/reset-password', 'Could not check this reset link', err);
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const password = String(body?.password ?? '');
    const token = String(body?.token ?? '');
    if (password.length < 8) return NextResponse.json({ error: 'Password must be at least 8 characters.' }, { status: 400 });
    const invalid = () => NextResponse.json({ error: 'This reset link is invalid or has expired. Request a new one.' }, { status: 400 });
    if (!(await peekAuthToken('reset', token))) return invalid();
    const hash = await hashPassword(password);
    const email = await consumeAuthToken('reset', token);
    if (!email) return invalid();
    await setRecoveredPassword(email, hash);
    return NextResponse.json({ ok: true, email });
  } catch (err) {
    return authErrorResponse('POST /api/account/reset-password', 'Could not reset the password', err);
  }
}
