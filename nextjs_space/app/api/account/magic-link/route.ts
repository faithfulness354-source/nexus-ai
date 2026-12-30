export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { assertEmailConfigured, isValidEmail, normalizeEmail } from '@/lib/auth-tokens';
import { findAccountByEmail, sendMagicLink } from '@/lib/account-recovery';
import { authErrorResponse } from '@/lib/auth-errors';
import { safeCallback } from '@/lib/entry-gate';
import { isWhitelistedEmail } from '@/lib/admin';

/** Emails a one-time sign-in link. Same response whether or not the account exists. */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const email = normalizeEmail(body?.email);
    if (!isValidEmail(email)) return NextResponse.json({ error: 'Enter a valid email address.' }, { status: 400 });
    assertEmailConfigured();
    const user = await findAccountByEmail(email);
    if (user || isWhitelistedEmail(email)) await sendMagicLink(email, safeCallback(String(body?.callbackUrl ?? '/')));
    return NextResponse.json({ ok: true });
  } catch (err) {
    return authErrorResponse('POST /api/account/magic-link', 'Could not send the sign-in link', err);
  }
}
