export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { isValidEmail } from '@/lib/auth-tokens';
import { RESET_MAIL, recoveryChannel, sendRecoveryLink } from '@/lib/account-recovery';
import { authErrorResponse } from '@/lib/auth-errors';
import { safeCallback } from '@/lib/entry-gate';
import { isWhitelistedEmail } from '@/lib/admin';

/** Sends a password reset link. Always answers the same way so emails can't be probed. */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const email = String(body?.email ?? '').trim().toLowerCase();
    if (!isValidEmail(email)) return NextResponse.json({ error: 'Enter a valid email address.' }, { status: 400 });
    const channel = recoveryChannel();
    const user = await prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (user || isWhitelistedEmail(email)) {
      await sendRecoveryLink({
        channel, purpose: 'reset', email, userId: user?.id ?? null, request,
        next: safeCallback(String(body?.callbackUrl ?? '/')), mail: RESET_MAIL,
      });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    return authErrorResponse('POST /api/account/forgot-password', 'Could not send the reset email', err);
  }
}
