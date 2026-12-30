export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { isValidEmail } from '@/lib/auth-tokens';
import { recoveryChannel, sendRecoveryLink } from '@/lib/account-recovery';
import { authErrorResponse } from '@/lib/auth-errors';
import { safeCallback } from '@/lib/entry-gate';
import { isWhitelistedEmail } from '@/lib/admin';

/** Emails a one-time sign-in link. Same response whether or not the account exists. */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const email = String(body?.email ?? '').trim().toLowerCase();
    if (!isValidEmail(email)) return NextResponse.json({ error: 'Enter a valid email address.' }, { status: 400 });
    const channel = recoveryChannel();
    const user = await prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (user || isWhitelistedEmail(email)) {
      await sendRecoveryLink({
        channel, purpose: 'magic', email, userId: user?.id ?? null, request,
        next: safeCallback(String(body?.callbackUrl ?? '/')),
        mail: {
          subject: 'Your NexusAI sign-in link',
          heading: 'Sign in to NexusAI',
          intro: 'Click the button below to sign in instantly — no password needed.',
          cta: 'Sign in to NexusAI',
          expiresIn: '15 minutes',
        },
      });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    return authErrorResponse('POST /api/account/magic-link', 'Could not send the sign-in link', err);
  }
}
