export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { isValidEmail, normalizeEmail, recoveryRedirect } from '@/lib/auth-tokens';
import { RESET_MAIL, findAccountByEmail, recoveryChannel, recoveryReply, sendRecoveryLink } from '@/lib/account-recovery';
import { authErrorResponse } from '@/lib/auth-errors';
import { safeCallback } from '@/lib/entry-gate';
import { isWhitelistedEmail } from '@/lib/admin';

/** Sends a password reset link. Always answers the same way so emails can't be probed. */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const email = normalizeEmail(body?.email);
    if (!isValidEmail(email)) return NextResponse.json({ error: 'Enter a valid email address.' }, { status: 400 });
    const redirectTo = recoveryRedirect(request, body?.redirectTo ?? body?.emailRedirectTo ?? body?.origin);
    const channel = recoveryChannel();
    const user = await findAccountByEmail(email);
    if (user || isWhitelistedEmail(email)) {
      await sendRecoveryLink({
        channel, purpose: 'reset', email, userId: user?.id ?? null, request, redirectTo,
        next: safeCallback(String(body?.callbackUrl ?? '/')), mail: RESET_MAIL,
      });
    }
    return NextResponse.json(recoveryReply(channel));
  } catch (err) {
    return authErrorResponse('POST /api/account/forgot-password', 'Could not send the reset email', err);
  }
}
