import 'server-only';
import bcrypt from 'bcryptjs';
import { prisma } from '@/lib/db';
import { isWhitelistedEmail } from '@/lib/admin';
import { AuthFlowError } from '@/lib/auth-errors';
import {
  appOrigin,
  assertEmailConfigured,
  createAuthToken,
  devEmailPreview,
  discardAuthTokens,
  emailProvider,
  sendAuthEmail,
  type TokenPurpose,
} from '@/lib/auth-tokens';
import { sendSupabaseRecovery, supabaseRecoveryConfigured } from '@/lib/supabase-recovery';

export type RecoveryChannel = 'email' | 'supabase' | 'dev';

/** Picks how recovery mail goes out, or throws a specific error when nothing is configured. */
export function recoveryChannel(): RecoveryChannel {
  if (emailProvider()) {
    assertEmailConfigured();
    return 'email';
  }
  if (devEmailPreview()) return 'dev';
  if (supabaseRecoveryConfigured()) return 'supabase';
  assertEmailConfigured();
  return 'email';
}

type Mail = { subject: string; heading: string; intro: string; cta: string; expiresIn: string };

/** Sends a reset or sign-in link over the chosen channel. */
export async function sendRecoveryLink(opts: {
  channel: RecoveryChannel;
  purpose: TokenPurpose;
  email: string;
  userId: string | null;
  request: Request;
  next?: string;
  mail: Mail;
}): Promise<void> {
  const { channel, purpose, email, request } = opts;
  const next = opts.next ?? '/';
  const origin = appOrigin(request);
  if (channel === 'supabase') {
    await sendSupabaseRecovery({ purpose, email, localUserId: opts.userId, origin, next });
    return;
  }
  const token = await createAuthToken(purpose, email);
  const url = new URL(purpose === 'reset' ? '/reset-password' : '/magic-link', origin);
  url.searchParams.set('token', token);
  if (next !== '/') url.searchParams.set('callbackUrl', next);
  try {
    await sendAuthEmail({ ...opts.mail, to: email, url: url.toString() });
  } catch (err) {
    await discardAuthTokens(purpose, email);
    throw err;
  }
}

export const RESET_MAIL: Mail = {
  subject: 'Reset your NexusAI password',
  heading: 'Reset your password',
  intro: 'We received a request to reset the password for your NexusAI account. Click the button below to choose a new one.',
  cta: 'Choose a new password',
  expiresIn: '1 hour',
};

/** Writes the new password. Whitelisted creator emails are re-promoted, and created if missing. */
export async function setRecoveredPassword(email: string, passwordHash: string): Promise<{ admin: boolean }> {
  const admin = isWhitelistedEmail(email);
  const data = { password: passwordHash, emailVerified: new Date() };
  if (admin) {
    const adminData = { ...data, role: 'CREATOR_ADMIN' as const, isWhitelisted: true };
    await prisma.user.upsert({
      where: { email },
      update: adminData,
      create: { email, name: 'Creator', ...adminData },
      select: { id: true },
    });
    return { admin };
  }
  const updated = await prisma.user.updateMany({ where: { email }, data });
  if (updated.count === 0) throw new AuthFlowError('That account no longer exists.', 'ACCOUNT_NOT_FOUND', 404);
  return { admin };
}

/** Hash before consuming the token so a hashing failure doesn't burn it. */
export const hashPassword = (password: string) => bcrypt.hash(password, 12);
