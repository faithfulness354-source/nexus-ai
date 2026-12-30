/**
 * Pure credit-enforcement rules shared by the server (`lib/access.ts`) and the tests.
 *
 * No I/O, no Prisma, no next-auth — so the day-key, reset, limit, and consume/refund
 * decision logic can be unit-tested directly. The Postgres RPCs in `lib/ensure-credit-rpc.ts`
 * implement exactly these invariants atomically; this module is the reference contract.
 */
import { TIERS, type TierId } from '@/lib/tiers';

/** UTC calendar day key (YYYY-MM-DD) used for the daily credit reset. */
export function utcDay(d: Date = new Date()): string {
  return d.toISOString().slice(0, 10);
}

/** ISO timestamp of the next UTC midnight (when daily credits reset). */
export function nextUtcMidnight(now: Date = new Date()): string {
  const d = new Date(now);
  d.setUTCHours(24, 0, 0, 0);
  return d.toISOString();
}

/** Daily text-credit limit for a tier. `null` means unlimited / silent fair-use. */
export function textCreditLimitForTier(tier: TierId): number | null {
  return TIERS[tier].fairUseSilent ? null : TIERS[tier].dailyCredits;
}

/** Daily image/scene-credit limit for a tier (0 = feature not included). */
export function imageCreditLimitForTier(tier: TierId): number {
  return TIERS[tier].dailyImageCredits;
}

export interface CreditCounter {
  /** UTC day the counter belongs to. */
  day: string;
  /** Credits already consumed on `day`. */
  used: number;
}

/**
 * Pure model of `nexus.consume_daily_credit`.
 * Resets on a new UTC day, then consumes `amount` when the limit allows.
 * `limit === null` means unlimited (silent fair-use). Never returns a negative or over-limit counter.
 */
export function decideConsume(
  counter: CreditCounter,
  day: string,
  limit: number | null,
  amount = 1,
): { allowed: boolean; next: CreditCounter } {
  const n = Math.max(1, Math.floor(amount));
  const base: CreditCounter = counter.day === day ? { day, used: Math.max(0, counter.used) } : { day, used: 0 };
  if (limit === null) return { allowed: true, next: { day, used: base.used + n } };
  if (base.used + n > limit) return { allowed: false, next: base };
  return { allowed: true, next: { day, used: base.used + n } };
}

/** Pure model of `nexus.refund_daily_credit`. Never drops below zero, never crosses a day boundary. */
export function decideRefund(counter: CreditCounter, day: string, amount = 1): CreditCounter {
  const n = Math.max(1, Math.floor(amount));
  if (counter.day !== day) return { day, used: 0 };
  return { day, used: Math.max(0, counter.used - n) };
}

/** Remaining credits for a tier given a counter. `null` = unlimited / silent fair-use. */
export function creditsRemaining(counter: CreditCounter, day: string, limit: number | null): number | null {
  if (limit === null) return null;
  const used = counter.day === day ? Math.max(0, counter.used) : 0;
  return Math.max(0, limit - used);
}
