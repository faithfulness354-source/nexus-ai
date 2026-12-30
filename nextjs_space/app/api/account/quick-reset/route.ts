export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { consumeResetCode, createResetCode, discardAuthTokens, isValidEmail, normalizeEmail, recoveryRedirect, sendAuthEmail } from '@/lib/auth-tokens';
import { RESET_MAIL, hashPassword, findAccountByEmail, recoveryChannel, recoveryReply, sendRecoveryLink, setRecoveredPassword } from '@/lib/account-recovery';
import { authErrorResponse } from '@/lib/auth-errors';
import { safeCallback } from '@/lib/entry-gate';
import { isWhitelistedEmail } from '@/lib/admin';

/**
 * Inline password reset used by the Sign In form. No old password is ever required.
 *  step "request": emails a one-time code (same reply whether or not the account exists).
 *                  With Supabase delivery it emails a reset link and answers { mode: 'link' }.
 *  step "confirm": verifies the code, writes the new bcrypt hash directly and returns ok so the
 *                  client can sign in immediately. Whitelisted creator emails are re-promoted to
 *                  CREATOR_ADMIN (and created if missing).
 */
export async function POST(request: Request) {
  let action = 'Could not reset the password';
  try {
    const body = await request.json().catch(() => ({}));
    const email = normalizeEmail(body?.email);
    if (!isValidEmail(email)) return NextResponse.json({ error: 'Enter a valid email address.' }, { status: 400 });
    const admin = isWhitelistedEmail(email);

    if (body?.step === 'request') {
      action = 'Could not send the reset email';
      const redirectTo = recoveryRedirect(request, body?.redirectTo ?? body?.emailRedirectTo ?? body?.origin);
      const channel = recoveryChannel();
      const user = await findAccountByEmail(email);
      if (channel === 'supabase') {
        if (user || admin) {
          await sendRecoveryLink({
            channel, purpose: 'reset', email, userId: user?.id ?? null, request, redirectTo,
            next: safeCallback(String(body?.callbackUrl ?? '/')), mail: RESET_MAIL,
          });
        }
        return NextResponse.json(recoveryReply(channel));
      }
      if (user || admin) {
        const code = await createResetCode(email);
        let sent: { delivered: boolean };
        try {
          sent = await sendAuthEmail({
            to: email,
            subject: `Your NexusAI reset code: ${code}`,
            heading: 'Your password reset code',
            intro: 'Enter this code on the NexusAI sign-in page to set your new password and sign in.',
            cta: '',
            url: '',
            expiresIn: '15 minutes',
            code,
          });
        } catch (err) {
          await discardAuthTokens('code', email);
          throw err;
        }
        if (!sent.delivered && channel === 'dev') return NextResponse.json({ ok: true, previewCode: code });
      }
      return NextResponse.json({ ok: true });
    }

    if (body?.step === 'confirm') {
      const password = String(body?.password ?? '');
      if (password.length < 8) return NextResponse.json({ error: 'Password must be at least 8 characters.' }, { status: 400 });
      if (!(await consumeResetCode(email, String(body?.code ?? '')))) {
        return NextResponse.json({ error: 'That code is invalid or has expired. Request a new one.' }, { status: 400 });
      }
      await setRecoveredPassword(email, await hashPassword(password));
      return NextResponse.json({ ok: true, admin });
    }

    return NextResponse.json({ error: 'Unknown step.' }, { status: 400 });
  } catch (err) {
    return authErrorResponse('POST /api/account/quick-reset', action, err);
  }
}
