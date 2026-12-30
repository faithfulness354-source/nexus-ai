-- NOWPayments crypto billing ledger. Additive only — never drops existing data.
-- Mirrors lib/ensure-nowpayments.ts (runtime healer).

create table if not exists public.nowpayments_payments (
  payment_id      text primary key,
  invoice_id      text,
  order_id        text,
  user_id         text,
  tier            text,
  price_amount    numeric,
  price_currency  text,
  pay_amount      numeric,
  pay_currency    text,
  payment_status  text not null default 'waiting',
  -- Flips to true exactly once per payment so a retried `finished` IPN cannot double-credit.
  credited        boolean not null default false,
  raw             jsonb not null default '{}'::jsonb,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create index if not exists nowpayments_payments_order_idx
  on public.nowpayments_payments (order_id);

create index if not exists nowpayments_payments_user_idx
  on public.nowpayments_payments (user_id);
