import 'server-only';
import bcrypt from 'bcryptjs';
import { prisma } from '@/lib/db';
import { isWhitelistedEmail } from '@/lib/admin';
import { AuthFlowError } from '@/lib/auth-errors';
import {
  createAuthToken,
  devEmailPreview,
  discardAuthTokens,
  emailNotConfigured,
  emailProvider,
  normalizeEmail,
  recoveryRedirect,
  sendAuthEmail,
  type TokenPurpose,
} from '@/lib/auth-tokens';
import { sendSupabaseRecovery, supabaseRecoveryConfigured } from '@/lib/supabase-recovery';

export type RecoveryChannel = 'email' | 'supabase' | 'dev';

/** Dedicated provider when fully configured, otherwise Supabase's built-in mailer. */
export function recoveryChannel(): RecoveryChannel {
  if (emailProvider()) return 'email';
  if (devEmailPreview()) return 'dev';
  if (supabaseRecoveryConfigured()) return 'supabase';
  throw emailNotConfigured();
}

/** Finds an account regardless of how its email was capitalized. */
export async function findAccountByEmail(raw: string): Promise<{ id: string; email: string } | null> {
  const email = normalizeEmail(raw);
  const select = { id: true, email: true } as const;
  const exact = await prisma.user.findUnique({ where: { email }, select });
  if (exact) return exact;
  // Insensitive matching treats _ and % as wildcards, so confirm an exact match.
  const candidates = await prisma.user.findMany({ where: { email: { equals: email, mode: 'insensitive' } }, select, take: 20 });
  return candidates.find((c) => normalizeEmail(c.email) === email) ?? null;
}

type Mail = { subject: string; heading: string; intro: string; cta: string; expiresIn: string };

/** What the form shows after a request, whether or not the account exists. */
export function recoveryReply(channel: RecoveryChannel) {
  return channel === 'supabase' ? { ok: true, mode: 'link' as const } : { ok: true };
}

/** Sends a reset or sign-in link over the chosen channel. */
export async function sendRecoveryLink(opts: {
  channel: RecoveryChannel;
  purpose: TokenPurpose;
  email: string;
  userId: string | null;
  request: Request;
  redirectTo?: unknown;
  emailRedirectTo?: unknown;
  next?: string;
  mail: Mail;
}): Promise<void> {
  const { channel, purpose, request } = opts;
  const email = normalizeEmail(opts.email);
  const next = opts.next ?? '/';
  const redirectTo = recoveryRedirect(request, opts.redirectTo ?? opts.emailRedirectTo);
  if (channel === 'supabase') {
    await sendSupabaseRecovery({ purpose, email, localUserId: opts.userId, redirectTo });
    return;
  }
  const token = await createAuthToken(purpose, email);
  const url = new URL(redirectTo);
  url.searchParams.set('nexus_token', token);
  url.searchParams.set('type', purpose);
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
export async function setRecoveredPassword(rawEmail: string, passwordHash: string): Promise<{ admin: boolean }> {
  const email = normalizeEmail(rawEmail);
  const admin = isWhitelistedEmail(email);
  const account = await findAccountByEmail(email);
  const data = { password: passwordHash, emailVerified: new Date() };
  if (admin) {
    const adminData = { ...data, role: 'CREATOR_ADMIN' as const, isWhitelisted: true };
    await prisma.user.upsert({
      where: { email: account?.email ?? email },
      update: adminData,
      create: { email, name: 'Creator', ...adminData },
      select: { id: true },
    });
    return { admin };
  }
  const updated = account ? await prisma.user.updateMany({ where: { id: account.id }, data }) : { count: 0 };
  if (updated.count === 0) throw new AuthFlowError('That account no longer exists.', 'ACCOUNT_NOT_FOUND', 404);
  return { admin };
}

/** Hash before consuming the token so a hashing failure doesn't burn it. */
export const hashPassword = (password: string) => bcrypt.hash(password, 12);
