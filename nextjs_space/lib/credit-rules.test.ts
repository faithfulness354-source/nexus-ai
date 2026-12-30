import assert from 'node:assert/strict';
import {
  utcDay,
  nextUtcMidnight,
  textCreditLimitForTier,
  imageCreditLimitForTier,
  decideConsume,
  decideRefund,
  creditsRemaining,
} from '@/lib/credit-rules';
import { TIERS } from '@/lib/tiers';

/**
 * Credit-enforcement contract tests. Pure — no DB, no network.
 * Run: npx tsx --conditions=react-server lib/credit-rules.test.ts
 */

function run() {
  // ---- Day key + reset boundary.
  assert.equal(utcDay(new Date('2026-12-29T23:59:59Z')), '2026-12-29');
  assert.equal(utcDay(new Date('2026-12-30T00:00:00Z')), '2026-12-30');
  assert.equal(nextUtcMidnight(new Date('2026-12-29T10:00:00Z')), '2026-12-30T00:00:00.000Z');

  // ---- Tier limits mirror the tier catalogue.
  assert.equal(textCreditLimitForTier('FREE'), 50);
  assert.equal(textCreditLimitForTier('PLUS'), 500);
  assert.equal(textCreditLimitForTier('PREMIUM'), 2_000);
  assert.equal(textCreditLimitForTier('ULTIMATE'), null, 'Ultimate is silent fair-use (unlimited)');
  assert.equal(imageCreditLimitForTier('FREE'), 0);
  assert.equal(imageCreditLimitForTier('ULTIMATE'), 100);
  for (const tier of ['FREE', 'PLUS', 'PREMIUM', 'ULTIMATE'] as const) {
    assert.equal(textCreditLimitForTier(tier), TIERS[tier].fairUseSilent ? null : TIERS[tier].dailyCredits);
  }

  // ---- Consume within limit.
  let c = decideConsume({ day: '2026-12-29', used: 10 }, '2026-12-29', 50, 1);
  assert.equal(c.allowed, true);
  assert.equal(c.next.used, 11);

  // ---- Consume at the limit is rejected and does not increment.
  c = decideConsume({ day: '2026-12-29', used: 50 }, '2026-12-29', 50, 1);
  assert.equal(c.allowed, false);
  assert.equal(c.next.used, 50, 'rejected consume leaves the counter untouched');

  // ---- Escalated multi-credit swipe that would cross the limit is rejected atomically.
  c = decideConsume({ day: '2026-12-29', used: 49 }, '2026-12-29', 50, 2);
  assert.equal(c.allowed, false, 'cost 2 cannot fit in 1 remaining credit');
  assert.equal(c.next.used, 49);

  // ---- New UTC day resets the counter before consuming.
  c = decideConsume({ day: '2026-12-28', used: 50 }, '2026-12-29', 50, 1);
  assert.equal(c.allowed, true, 'new day resets and allows');
  assert.equal(c.next.used, 1);

  // ---- Unlimited (Ultimate / admin) always allows and still tracks usage.
  c = decideConsume({ day: '2026-12-29', used: 9_999 }, '2026-12-29', null, 1);
  assert.equal(c.allowed, true);
  assert.equal(c.next.used, 10_000);

  // ---- Refund never drops below zero and never crosses a day boundary.
  assert.equal(decideRefund({ day: '2026-12-29', used: 3 }, '2026-12-29', 1).used, 2);
  assert.equal(decideRefund({ day: '2026-12-29', used: 0 }, '2026-12-29', 1).used, 0, 'refund floors at 0');
  assert.equal(decideRefund({ day: '2026-12-28', used: 5 }, '2026-12-29', 1).used, 0, 'refund on a new day is a no-op');

  // ---- Remaining credits.
  assert.equal(creditsRemaining({ day: '2026-12-29', used: 12 }, '2026-12-29', 50), 38);
  assert.equal(creditsRemaining({ day: '2026-12-28', used: 50 }, '2026-12-29', 50), 50, 'stale day reads as full');
  assert.equal(creditsRemaining({ day: '2026-12-29', used: 5 }, '2026-12-29', null), null, 'unlimited => null');

  // ---- Round-trip: consume then refund returns to the starting count.
  const start = { day: '2026-12-29', used: 7 };
  const after = decideConsume(start, '2026-12-29', 50, 1).next;
  const back = decideRefund(after, '2026-12-29', 1);
  assert.equal(back.used, start.used, 'consume+refund round-trips');

  console.log('credit-rules.test.ts: OK');
}

run();
