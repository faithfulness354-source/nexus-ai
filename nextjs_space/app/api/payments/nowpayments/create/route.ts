export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

import { NextRequest, NextResponse } from 'next/server';
import { getViewer, unauthorized } from '@/lib/access';
import { isTierId, PAID_TIERS, TIERS, type PaidTierId } from '@/lib/tiers';
import {
  createNowPaymentsInvoice,
  savePendingPayment,
  NowPaymentsConfigError,
} from '@/lib/nowpayments';

/**
 * Creates a NOWPayments hosted invoice for a paid tier.
 *
 * The client sends only a tier id — the price is read from the server-side catalogue
 * (lib/tiers.ts), so a tampered amount can never be honored.
 */
export async function POST(request: NextRequest) {
  const viewer = await getViewer();
  if (!viewer) return unauthorized();

  const body = await request.json().catch(() => ({}));
  const tier = body?.tier;
  if (!isTierId(tier) || !PAID_TIERS.includes(tier as PaidTierId)) {
    return NextResponse.json({ error: 'Choose Plus, Premium, or Ultimate.' }, { status: 400 });
  }

  try {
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
