import 'server-only';
import bcrypt from 'bcryptjs';
import { prisma } from '@/lib/db';
import { isWhitelistedEmail } from '@/lib/admin';
import { AuthFlowError } from '@/lib/auth-errors';
import { createAuthToken, discardAuthTokens, normalizeEmail, sendAuthEmail } from '@/lib/auth-tokens';
import { PRODUCTION_ORIGIN } from '@/lib/recovery-shared';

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

/** Emails a one-time sign-in link through the server's own mail provider. */
export async function sendMagicLink(rawEmail: string, next = '/'): Promise<void> {
  const email = normalizeEmail(rawEmail);
  const token = await createAuthToken('magic', email);
  const url = new URL('/magic-link', PRODUCTION_ORIGIN);
  url.searchParams.set('token', token);
  if (next !== '/') url.searchParams.set('callbackUrl', next);
  try {
    await sendAuthEmail({
      to: email,
      url: url.toString(),
      subject: 'Your NexusAI sign-in link',
      heading: 'Sign in to NexusAI',
      intro: 'Click the button below to sign in instantly — no password needed.',
      cta: 'Sign in to NexusAI',
      expiresIn: '15 minutes',
    });
  } catch (err) {
    await discardAuthTokens('magic', email);
    throw err;
  }
}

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
