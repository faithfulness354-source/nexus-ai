export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

import { NextRequest, NextResponse } from 'next/server';
import { getViewer, unauthorized } from '@/lib/access';
import { isTierId, PAID_TIERS, TIERS, type PaidTierId } from '@/lib/tiers';
import {
  createNowPaymentsInvoice,
  savePendingPayment,
  assertNowPaymentsEnv,
  nowPaymentsEnvStatus,
  NowPaymentsConfigError,
} from '@/lib/nowpayments';

/**
 * Readiness probe for the crypto billing integration.
 * Auth-gated; returns which env vars are present BY NAME only (never values).
 * Use this after `vercel env pull` / setting Production env vars to confirm wiring.
 */
export async function GET() {
  const viewer = await getViewer();
  if (!viewer) return unauthorized();
  const status = nowPaymentsEnvStatus();
  return NextResponse.json(
    {
      provider: 'nowpayments',
      ready: status.ready,
      missing: status.missing,
      present: status.present,
      payoutCurrency: status.payoutCurrency,
      webhookPath: '/api/webhooks/nowpayments',
    },
    { status: status.ready ? 200 : 503 },
  );
}

/**
 * Creates a NOWPayments hosted invoice for a paid tier.
 *
 * Pricing is locked server-side: the client sends ONLY a tier id. Any client-supplied
 * `price_amount`, `price_currency`, or `pay_currency` is ignored — the amount comes from
 * the server-side catalogue (lib/tiers.ts) and the pay currency from `NOWPAYMENTS_PAYOUT_CURRENCY`.
 */
export async function POST(request: NextRequest) {
  const viewer = await getViewer();
  if (!viewer) return unauthorized();

  const body = await request.json().catch(() => ({}));
  // Read the tier id and nothing else. Never trust client amounts/currencies.
  const tier = (body as { tier?: unknown })?.tier;
  if (!isTierId(tier) || !PAID_TIERS.includes(tier as PaidTierId)) {
    return NextResponse.json({ error: 'Choose Plus, Premium, or Ultimate.' }, { status: 400 });
  }

  try {
    // Fail fast with every missing key named (never their values) before calling upstream.
    assertNowPaymentsEnv();

    const { invoice, payoutCurrency, warning } = await createNowPaymentsInvoice({
      tier: tier as PaidTierId,
      userId: viewer.user.id,
      email: viewer.user.email,
    });

    // Persist the pending checkout so the IPN can be reconciled even before the first callback.
    try {
      await savePendingPayment({
        invoiceId: invoice.id != null ? String(invoice.id) : null,
        orderId: String(invoice.order_id ?? ''),
        userId: viewer.user.id,
        tier: tier as PaidTierId,
        priceAmount: Number(invoice.price_amount ?? TIERS[tier as PaidTierId].price),
        priceCurrency: String(invoice.price_currency ?? 'usd'),
        payCurrency: payoutCurrency,
        raw: invoice,
      });
    } catch (persistErr) {
      // Never block checkout on a ledger write; the IPN upsert will create the row later.
      console.error('[nowpayments] failed to persist pending payment:', persistErr instanceof Error ? persistErr.message : persistErr);
    }

    return NextResponse.json({
      provider: 'nowpayments',
      tier,
      invoiceId: invoice.id ?? null,
      paymentId: invoice.id ?? null,
      orderId: invoice.order_id ?? null,
      priceAmount: invoice.price_amount ?? null,
      priceCurrency: invoice.price_currency ?? 'usd',
      payCurrency: payoutCurrency,
      url: invoice.invoice_url,
      ...(warning ? { warning } : {}),
    });
  } catch (err) {
    if (err instanceof NowPaymentsConfigError) {
      // Safe to surface: the message names the missing variable, never its value.
      return NextResponse.json({ error: err.message, code: err.code }, { status: 500 });
    }
    console.error('[nowpayments] create invoice failed:', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'Could not create the crypto invoice. Please try again.' }, { status: 502 });
  }
}
