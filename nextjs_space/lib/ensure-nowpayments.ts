import 'server-only';
import { prisma } from '@/lib/db';
import { pingDatabase } from '@/lib/db-ping';

/**
 * Additive ledger for NOWPayments IPN callbacks.
 *
 * `credited` flips once per payment so a retried `finished` callback can never double-credit a tier.
 * Never drops or truncates existing app data. Mirrors supabase/migrations/20261229120000_nowpayments.sql.
 */
let ensured: Promise<void> | null = null;

const DDL = `
CREATE TABLE IF NOT EXISTS public.nowpayments_payments (
  payment_id      text PRIMARY KEY,
  invoice_id      text,
  order_id        text,
  user_id         text,
  tier            text,
  price_amount    numeric,
  price_currency  text,
  pay_amount      numeric,
  pay_currency    text,
  payment_status  text NOT NULL DEFAULT 'waiting',
  credited        boolean NOT NULL DEFAULT false,
  raw             jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS nowpayments_payments_order_idx
  ON public.nowpayments_payments (order_id);

CREATE INDEX IF NOT EXISTS nowpayments_payments_user_idx
  ON public.nowpayments_payments (user_id);
`;

async function ensureOnce(): Promise<void> {
  await prisma.$executeRawUnsafe(DDL);
}

export async function ensureNowPaymentsTables(): Promise<void> {
  if (!ensured) {
    ensured = (async () => {
      if (!(await pingDatabase())) {
        console.warn('[ensure-nowpayments] skipped — database unreachable');
        return;
      }
      await ensureOnce();
    })().catch((err) => {
      ensured = null;
      throw err;
    });
  }
  await ensured;
}
