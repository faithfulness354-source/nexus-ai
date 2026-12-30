import 'server-only';
import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { isWhitelistedEmail } from '@/lib/admin';
import { AuthFlowError, authErrorResponse } from '@/lib/auth-errors';
import { assertEmailConfigured, discardAuthTokens, isValidEmail, sendAuthEmail } from '@/lib/auth-tokens';
import { findAccountByEmail, hashPassword, setRecoveredPassword } from '@/lib/account-recovery';
import {
  MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, RESET_CODE_LENGTH, RESET_CODE_TTL_MINUTES, RESET_RESEND_SECONDS,
  isResetCode, normalizeEmail, normalizeResetCode,
} from '@/lib/recovery-shared';

/**
 * Native password reset: a six-digit code emailed by this server.
 * At most MAX_SENDS codes per window and MAX_ATTEMPTS guesses per code bounds brute force.
 */

export const MAX_ATTEMPTS = 5;
export const MAX_SENDS = 5;
const WINDOW_MS = 60 * 60_000;
const TTL_MS = RESET_CODE_TTL_MINUTES * 60_000;
const COOLDOWN_MS = RESET_RESEND_SECONDS * 1000;

// Mirrors supabase/migrations/20261230110000_password_reset_code.sql. One statement per call.
const TABLE_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS "PasswordResetCode" (
    "email" text PRIMARY KEY,
    "codeHash" text NOT NULL,
    "expiresAt" timestamp(3) NOT NULL,
    "attempts" integer NOT NULL DEFAULT 0,
    "usedAt" timestamp(3),
    "sentAt" timestamp(3) NOT NULL,
    "sendCount" integer NOT NULL DEFAULT 1,
    "windowStart" timestamp(3) NOT NULL
  )`,
  `ALTER TABLE "PasswordResetCode" ENABLE ROW LEVEL SECURITY`,
];

let tableReady: Promise<void> | null = null;

function ensureTable(): Promise<void> {
  tableReady ??= (async () => {
    const [{ found }] = await prisma.$queryRaw<{ found: string | null }[]>`SELECT to_regclass('"PasswordResetCode"')::text AS found`;
    if (found) return;
    for (const statement of TABLE_STATEMENTS) await prisma.$executeRawUnsafe(statement);
  })().catch((err) => {
    tableReady = null;
    throw err;
  });
  return tableReady;
}

export const generateResetCode = (): string => String(crypto.randomInt(0, 10 ** RESET_CODE_LENGTH)).padStart(RESET_CODE_LENGTH, '0');

/** Keyed hash: a plain digest of six digits could be reversed instantly from a leaked table. */
export function hashResetCode(email: string, code: string): string {
  const secret = (process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET || '').trim();
  if (!secret) throw new AuthFlowError('Password reset is not configured on this server: AUTH_SECRET is missing.', 'AUTH_SECRET_MISSING', 503);
  return crypto.createHmac('sha256', secret).update(`password-reset:${normalizeEmail(email)}:${code}`).digest('hex');
}

export function resetCodeMatches(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function readEmail(value: unknown): string {
  const email = typeof value === 'string' ? normalizeEmail(value) : '';
  if (!isValidEmail(email)) throw new AuthFlowError('Enter a valid email address.', 'INVALID_EMAIL', 400);
  return email;
}

const tooSoon = (ms: number) => {
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  const wait = seconds > 90 ? `${Math.ceil(seconds / 60)} minutes` : `${seconds} seconds`;
  return new AuthFlowError(`Too many reset requests. Try again in ${wait}.`, 'RESET_RATE_LIMITED', 429);
};
const noCode = () => new AuthFlowError('This code is invalid or has expired. Request a new one.', 'RESET_CODE_INVALID', 400);
const expired = () => new AuthFlowError('This code has expired. Request a new one.', 'RESET_CODE_EXPIRED', 400);
const used = () => new AuthFlowError('This code was already used. Request a new one.', 'RESET_CODE_USED', 400);
const locked = () => new AuthFlowError('Too many incorrect attempts. Request a new code.', 'RESET_CODE_LOCKED', 429);

/** Stores a fresh code for the address, enforcing the resend cooldown and hourly cap. */
async function storeCode(email: string, codeHash: string): Promise<void> {
  const now = new Date();
  const fresh = { codeHash, expiresAt: new Date(now.getTime() + TTL_MS), attempts: 0, usedAt: null, sentAt: now };
  const existing = await prisma.passwordResetCode.findUnique({ where: { email } });
  if (!existing) {
    try {
      await prisma.passwordResetCode.create({ data: { email, ...fresh, sendCount: 1, windowStart: now } });
      return;
    } catch (err) {
      if ((err as { code?: string })?.code === 'P2002') throw tooSoon(COOLDOWN_MS);
      throw err;
    }
  }
  const sinceLast = now.getTime() - existing.sentAt.getTime();
  if (sinceLast < COOLDOWN_MS) throw tooSoon(COOLDOWN_MS - sinceLast);
  const inWindow = now.getTime() - existing.windowStart.getTime() < WINDOW_MS;
  if (inWindow && existing.sendCount >= MAX_SENDS) throw tooSoon(existing.windowStart.getTime() + WINDOW_MS - now.getTime());
  const { count } = await prisma.passwordResetCode.updateMany({
    // Only one of several concurrent requests wins.
    where: { email, sentAt: existing.sentAt, sendCount: existing.sendCount },
    data: { ...fresh, sendCount: inWindow ? existing.sendCount + 1 : 1, windowStart: inWindow ? existing.windowStart : now },
  });
  if (count === 0) throw tooSoon(COOLDOWN_MS);
}

export async function requestPasswordReset(rawEmail: unknown): Promise<{ ok: true; expiresInMinutes: number; resendInSeconds: number; previewCode?: string }> {
  const email = readEmail(rawEmail);
  assertEmailConfigured();
  const code = generateResetCode();
  const realHash = hashResetCode(email, code);
  await ensureTable();

  const known = isWhitelistedEmail(email) || Boolean(await findAccountByEmail(email));
  // Unknown addresses get an unmatchable record so limits and errors don't reveal who has an account.
  const codeHash = known ? realHash : hashResetCode(email, crypto.randomBytes(16).toString('hex'));
  await storeCode(email, codeHash);
  await prisma.passwordResetCode.deleteMany({ where: { sentAt: { lt: new Date(Date.now() - 24 * 60 * 60_000) } } }).catch(() => {});

  const reply = { ok: true as const, expiresInMinutes: RESET_CODE_TTL_MINUTES, resendInSeconds: RESET_RESEND_SECONDS };
  if (!known) return reply;
  try {
    const sent = await sendAuthEmail({
      to: email,
      subject: `${code} is your Nexus AI password reset code`,
      heading: 'Your password reset code',
      intro: 'Enter this code on the Nexus AI reset screen to choose a new password.',
      cta: '',
      url: '',
      expiresIn: `${RESET_CODE_TTL_MINUTES} minutes`,
      code,
    });
    return sent.delivered ? reply : { ...reply, previewCode: code };
  } catch (err) {
    // An undelivered code is void and doesn't count against the limits.
    await prisma.passwordResetCode.updateMany({
      where: { email, codeHash },
      data: { expiresAt: new Date(0), sentAt: new Date(Date.now() - COOLDOWN_MS), sendCount: { decrement: 1 } },
    }).catch(() => {});
    throw err;
  }
}

export async function verifyPasswordReset(input: { email?: unknown; code?: unknown; password?: unknown }): Promise<{ ok: true; email: string; admin: boolean }> {
  const email = readEmail(input.email);
  const code = typeof input.code === 'string' || typeof input.code === 'number' ? normalizeResetCode(input.code) : '';
  if (!isResetCode(code)) throw new AuthFlowError(`Enter the ${RESET_CODE_LENGTH}-digit code from your email.`, 'INVALID_CODE_FORMAT', 400);
  const password = typeof input.password === 'string' ? input.password : '';
  if (password.length < MIN_PASSWORD_LENGTH) throw new AuthFlowError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`, 'WEAK_PASSWORD', 400);
  if (password.length > MAX_PASSWORD_LENGTH) throw new AuthFlowError(`Password must be at most ${MAX_PASSWORD_LENGTH} characters.`, 'WEAK_PASSWORD', 400);

  const candidate = hashResetCode(email, code);
  await ensureTable();
  const record = await prisma.passwordResetCode.findUnique({ where: { email } });
  if (!record) throw noCode();
  if (record.usedAt) throw used();
  if (record.expiresAt.getTime() <= Date.now()) throw expired();
  if (record.attempts >= MAX_ATTEMPTS) throw locked();

  const live = { email, codeHash: record.codeHash, usedAt: null };
  // Count the guess before comparing so parallel requests can't exceed the limit.
  const reserved = await prisma.passwordResetCode.updateMany({
    where: { ...live, attempts: { lt: MAX_ATTEMPTS }, expiresAt: { gt: new Date() } },
    data: { attempts: { increment: 1 } },
  });
  if (reserved.count === 0) throw locked();

  if (!resetCodeMatches(record.codeHash, candidate)) {
    const left = MAX_ATTEMPTS - (record.attempts + 1);
    if (left <= 0) throw locked();
    throw new AuthFlowError(`Incorrect code. ${left} ${left === 1 ? 'attempt' : 'attempts'} left.`, 'RESET_CODE_INCORRECT', 400);
  }

  const passwordHash = await hashPassword(password);
  const usedAt = new Date();
  const consumed = await prisma.passwordResetCode.updateMany({ where: live, data: { usedAt } });
  if (consumed.count === 0) throw used();

  try {
    const { admin } = await setRecoveredPassword(email, passwordHash);
    await discardAuthTokens('reset', email);
    return { ok: true, email, admin };
  } catch (err) {
    // The password wasn't saved, so let the same code be retried.
    await prisma.passwordResetCode.updateMany({ where: { email, codeHash: record.codeHash, usedAt }, data: { usedAt: null } }).catch(() => {});
    throw err;
  }
}

const reply = (data: unknown) => NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } });

export async function handleRequestReset(request: Request, scope: string): Promise<NextResponse> {
  try {
    const body = await request.json().catch(() => null);
    return reply(await requestPasswordReset(body?.email));
  } catch (err) {
    return authErrorResponse(scope, 'Could not send the reset code', err);
  }
}

export async function handleVerifyReset(request: Request, scope: string): Promise<NextResponse> {
  try {
    const body = await request.json().catch(() => null);
    return reply(await verifyPasswordReset({ email: body?.email, code: body?.code, password: body?.password ?? body?.newPassword }));
  } catch (err) {
    return authErrorResponse(scope, 'Could not reset the password', err);
  }
}
