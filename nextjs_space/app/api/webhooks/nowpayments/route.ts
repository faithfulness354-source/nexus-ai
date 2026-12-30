export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

import { NextRequest, NextResponse } from 'next/server';
import {
  nowPaymentsIpnSecret,
  parseOrderId,
  recordNowPaymentsIpn,
  verifyNowPaymentsSignature,
  verifyPaidAmount,
  applyNowPaymentsSubscription,
  type NowPaymentsIpnPayload,
} from '@/lib/nowpayments';

/**
 * NOWPayments IPN callback.
 *
 * The raw request body is read as text so the HMAC-SHA512 signature is computed over the
 * exact bytes NOWPayments signed. Invalid/missing signatures are rejected with 401.
 * `finished` grants the tier exactly once (idempotent); other statuses are logged only.
 */
export async function POST(request: NextRequest) {
  const raw = await request.text();
  const signature = request.headers.get('x-nowpayments-sig')
    || request.headers.get('X-Nowpayments-Sig');

  const secret = nowPaymentsIpnSecret();
  if (!secret) {
    // No secret configured: we cannot trust the payload, so refuse it (do not silently accept).
    console.warn('[nowpayments] IPN received but NOWPAYMENTS_IPN_SECRET is not configured');
    return new NextResponse('IPN secret not configured', { status: 401 });
  }

  if (!verifyNowPaymentsSignature(raw, signature, secret)) {
    return new NextResponse('invalid signature', { status: 401 });
  }

  let payload: NowPaymentsIpnPayload;
  try {
    payload = JSON.parse(raw) as NowPaymentsIpnPayload;
  } catch {
    return new NextResponse('invalid json', { status: 400 });
  }

  try {
    const recorded = await recordNowPaymentsIpn(payload);
    if (!recorded) {
      // No payment_id: acknowledge so NOWPayments does not retry a payload we cannot key.
      console.warn('[nowpayments] IPN missing payment_id; ignoring');
      return new NextResponse('ok', { status: 200 });
    }

    const order = parseOrderId(payload.order_id);

    if (recorded.status === 'FINISHED') {
      if (recorded.firstFinish && order) {
        // Defense-in-depth: only grant when the paid fiat amount matches the server-side price.
        if (!verifyPaidAmount(order.tier, payload.price_amount)) {
          console.warn(
            `[nowpayments] finished payment ${recorded.paymentId} amount mismatch for ${order.tier}; not crediting`,
          );
        } else {
          await applyNowPaymentsSubscription({ userId: order.userId, tier: order.tier });
          console.log(`[nowpayments] credited ${order.tier} to user ${order.userId} (payment ${recorded.paymentId})`);
        }
      } else if (!order) {
        console.warn(`[nowpayments] finished payment ${recorded.paymentId} has no parseable order_id`);
      } else {
        console.log(`[nowpayments] duplicate finished IPN for ${recorded.paymentId}; already credited`);
      }
    } else {
      // waiting / confirming / confirmed / partially_paid / failed / expired / refunded
      console.log(`[nowpayments] payment ${recorded.paymentId} status=${recorded.status}`);
    }
  } catch (err) {
    console.error('[nowpayments] IPN processing error:', err instanceof Error ? err.message : err);
    // 500 so NOWPayments retries a transient DB failure; the ledger keeps it idempotent.
    return new NextResponse('processing error', { status: 500 });
  }

  return new NextResponse('ok', { status: 200 });
}
