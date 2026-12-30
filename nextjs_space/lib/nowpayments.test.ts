import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  sortObjectDeep,
  nowPaymentsSignature,
  verifyNowPaymentsSignature,
  normalizePayoutCurrency,
  isValidPayoutCurrency,
  buildOrderId,
  parseOrderId,
  mapPaymentStatus,
} from '@/lib/nowpayments';

/**
 * NOWPayments signature + order-id contract tests. Pure — no DB, no network.
 * Run: npx tsx --conditions=react-server lib/nowpayments.test.ts
 */

/** Mirrors the official NOWPayments Node sample: HMAC-SHA512 of the key-sorted JSON. */
function signLikeNowPayments(body: unknown, secret: string): string {
  return createHmac('sha512', secret).update(JSON.stringify(sortObjectDeep(body))).digest('hex');
}

function run() {
  const secret = 'test-ipn-secret';

  // ---- sortObjectDeep sorts recursively without mutating the input.
  const original = { b: 1, a: { d: 2, c: [3, { f: 4, e: 5 }] } };
  const sorted = sortObjectDeep(original);
  assert.deepEqual(Object.keys(sorted), ['a', 'b'], 'top-level keys sorted');
  assert.deepEqual(Object.keys((sorted as any).a), ['c', 'd'], 'nested keys sorted');
  assert.deepEqual(Object.keys((sorted as any).a.c[1]), ['e', 'f'], 'keys inside arrays sorted');
  assert.deepEqual(Object.keys(original), ['b', 'a'], 'input object is not mutated');

  // ---- Signature matches the official algorithm.
  const payload = { payment_status: 'finished', payment_id: 123, price_amount: 29.99, order_id: 'nexus:PREMIUM:abc' };
  const raw = JSON.stringify(payload);
  const expected = signLikeNowPayments(payload, secret);
  assert.equal(nowPaymentsSignature(JSON.stringify(sortObjectDeep(payload)), secret), expected, 'signature matches sample');
  assert.equal(verifyNowPaymentsSignature(raw, expected, secret), true, 'valid signature accepted');

  // ---- Key order in the raw body must not matter (we re-sort before hashing).
  const reordered = JSON.stringify({ order_id: 'nexus:PREMIUM:abc', price_amount: 29.99, payment_id: 123, payment_status: 'finished' });
  assert.equal(verifyNowPaymentsSignature(reordered, expected, secret), true, 'key order does not affect verification');

  // ---- Tampered body, wrong secret, missing/garbage signature all fail.
  assert.equal(verifyNowPaymentsSignature(JSON.stringify({ ...payload, price_amount: 0.01 }), expected, secret), false, 'tampered body rejected');
  assert.equal(verifyNowPaymentsSignature(raw, expected, 'wrong-secret'), false, 'wrong secret rejected');
  assert.equal(verifyNowPaymentsSignature(raw, null, secret), false, 'missing signature rejected');
  assert.equal(verifyNowPaymentsSignature(raw, '', secret), false, 'empty signature rejected');
  assert.equal(verifyNowPaymentsSignature(raw, 'deadbeef', secret), false, 'wrong-length signature rejected');
  assert.equal(verifyNowPaymentsSignature('not-json', expected, secret), false, 'non-JSON body rejected');
  assert.equal(verifyNowPaymentsSignature(raw, expected, ''), false, 'empty secret rejected');

  // ---- Payout currency normalization.
  assert.equal(normalizePayoutCurrency('usdcpolygon'), 'usdcpolygon');
  assert.equal(normalizePayoutCurrency('USDC-Polygon'), 'usdcpolygon');
  assert.equal(normalizePayoutCurrency('  usdc_polygon  '), 'usdcpolygon');
  assert.equal(normalizePayoutCurrency(''), null);
  assert.equal(normalizePayoutCurrency(undefined), null);
  assert.equal(isValidPayoutCurrency('usdcpolygon'), true);
  assert.equal(isValidPayoutCurrency('btc'), true);
  assert.equal(isValidPayoutCurrency('usdc polygon'), false, 'spaces invalid');
  assert.equal(isValidPayoutCurrency('a'), false, 'too short');
  assert.equal(isValidPayoutCurrency('USDC'), false, 'uppercase invalid (must be normalized first)');

  // ---- Order id round-trips and rejects malformed input.
  const orderId = buildOrderId('PREMIUM', 'user_123');
  assert.equal(orderId, 'nexus:PREMIUM:user_123');
  assert.deepEqual(parseOrderId(orderId), { tier: 'PREMIUM', userId: 'user_123' });
  assert.deepEqual(parseOrderId('nexus:ULTIMATE:abc:def'), { tier: 'ULTIMATE', userId: 'abc:def' }, 'user id with colon preserved');
  assert.equal(parseOrderId('nexus:FREE:user'), null, 'FREE is not a paid tier');
  assert.equal(parseOrderId('nexus:PREMIUM'), null, 'missing user id');
  assert.equal(parseOrderId('stripe:PREMIUM:user'), null, 'wrong prefix');
  assert.equal(parseOrderId(null), null);
  assert.equal(parseOrderId(''), null);

  // ---- Status mapping to the Prisma PaymentStatus enum.
  assert.equal(mapPaymentStatus('waiting'), 'WAITING');
  assert.equal(mapPaymentStatus('confirming'), 'CONFIRMING');
  assert.equal(mapPaymentStatus('confirmed'), 'CONFIRMED');
  assert.equal(mapPaymentStatus('finished'), 'FINISHED');
  assert.equal(mapPaymentStatus('failed'), 'FAILED');
  assert.equal(mapPaymentStatus('expired'), 'EXPIRED');
  assert.equal(mapPaymentStatus('refunded'), 'REFUNDED');
  assert.equal(mapPaymentStatus('partially_paid'), 'CONFIRMING', 'partial payment maps to confirming');
  assert.equal(mapPaymentStatus('FINISHED'), 'FINISHED', 'case-insensitive');
  assert.equal(mapPaymentStatus('something_new'), 'PENDING', 'unknown status is pending');
  assert.equal(mapPaymentStatus(null), 'PENDING');
  assert.equal(mapPaymentStatus(undefined), 'PENDING');

  console.log('nowpayments.test.ts: OK');
}

run();
