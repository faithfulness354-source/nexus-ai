import 'server-only';
import { createHmac, timingSafeEqual } from 'crypto';
import { Prisma, type PaymentStatus } from '@prisma/client';
import { prisma } from '@/lib/db';
import { TIERS, PAID_TIERS, type PaidTierId } from '@/lib/tiers';
import { siteUrl } from '@/lib/subscribestar';

/**
 * NOWPayments crypto billing (hosted invoice + IPN callbacks).
 *
 * Env (server-only, never logged):
 *   NOWPAYMENTS_API_KEY          — required to create invoices
 *   NOWPAYMENTS_IPN_SECRET       — required to verify IPN signatures
 *   NOWPAYMENTS_PAYOUT_CURRENCY  — optional pay_currency ticker (e.g. usdcpolygon)
 *
 * Prices always come from the server-side tier catalogue (lib/tiers.ts); the client
 * only ever sends a tier id.
 */

export const NOWPAYMENTS_API_BASE = 'https://api.nowpayments.io/v1';
/** Fallback ticker used only when the env value is absent and the caller wants a default. */
export const NOWPAYMENTS_DEFAULT_PAYOUT_CURRENCY = 'usdcpolygon';
/** NOWPayments pay_currency tickers are lowercase alphanumerics (e.g. btc, usdcpolygon). */
const PAY_CURRENCY_RE = /^[a-z0-9]{2,32}$/;
/** Prefix that marks a Nexus order id (`nexus:<TIER>:<userId>`). */
export const NOWPAYMENTS_ORDER_PREFIX = 'nexus';

// ---------- Types ----------

export interface NowPaymentsInvoice {
  id?: string;
  order_id?: string;
  order_description?: string;
  price_amount?: number;
  price_currency?: string;
  pay_currency?: string | null;
  invoice_url?: string;
  success_url?: string;
  cancel_url?: string;
  created_at?: string;
  updated_at?: string;
  [key: string]: unknown;
}

export interface NowPaymentsIpnPayload {
  payment_id?: string | number;
  invoice_id?: string | number;
  order_id?: string | null;
  payment_status?: string;
  price_amount?: number | string;
  price_currency?: string;
  pay_amount?: number | string;
  pay_currency?: string;
  actually_paid?: number | string;
  outcome_amount?: number | string;
  outcome_currency?: string;
  purchase_id?: string | number;
  [key: string]: unknown;
}

export interface CreateInvoiceInput {
  tier: PaidTierId;
  userId: string;
  email?: string | null;
  /** Overrides the derived `${siteUrl}/api/webhooks/nowpayments`. */
  ipnCallbackUrl?: string;
  successUrl?: string;
  cancelUrl?: string;
}

export interface CreateInvoiceResult {
  invoice: NowPaymentsInvoice;
  /** The pay_currency actually sent (null = customer chooses on the invoice page). */
  payoutCurrency: string | null;
  /** Non-fatal note, e.g. the payout currency was unset. Never contains secrets. */
  warning?: string;
}

/** Thrown for missing/invalid server configuration. Message is safe to return to an operator. */
export class NowPaymentsConfigError extends Error {
  readonly code = 'NOWPAYMENTS_NOT_CONFIGURED';
  constructor(message: string) {
    super(message);
    this.name = 'NowPaymentsConfigError';
  }
}

// ---------- Env (never log the values) ----------

/** Required API key. Throws a clear config error when absent. */
export function nowPaymentsApiKey(): string {
  const key = (process.env.NOWPAYMENTS_API_KEY || '').trim();
  if (!key) {
    throw new NowPaymentsConfigError(
      'NOWPAYMENTS_API_KEY is not set. Add it to the server environment to enable crypto checkout.',
    );
  }
  return key;
}

/** IPN signing secret. Empty string when unset (callers must reject unverified payloads). */
export function nowPaymentsIpnSecret(): string {
  return (process.env.NOWPAYMENTS_IPN_SECRET || '').trim();
}

/** True when both the API key and IPN secret are present (does not reveal either value). */
export function nowPaymentsConfigured(): boolean {
  return !!(process.env.NOWPAYMENTS_API_KEY || '').trim() && !!nowPaymentsIpnSecret();
}

/** The three server-only env vars this integration reads. Never logged with values. */
export const NOWPAYMENTS_ENV_KEYS = [
  'NOWPAYMENTS_API_KEY',
  'NOWPAYMENTS_IPN_SECRET',
  'NOWPAYMENTS_PAYOUT_CURRENCY',
] as const;
export type NowPaymentsEnvKey = (typeof NOWPAYMENTS_ENV_KEYS)[number];

export interface NowPaymentsEnvStatus {
  /** Names of the required keys that are missing/blank (safe to log or return). */
  missing: NowPaymentsEnvKey[];
  /** Per-key presence booleans — never the values. */
  present: Record<NowPaymentsEnvKey, boolean>;
  /** Resolved payout currency (normalized) or null when unset/invalid. */
  payoutCurrency: string | null;
  /** True only when every required key is present and valid. */
  ready: boolean;
}

/**
 * Reports which NOWPayments env vars are present, by name only.
 * Safe to log at startup or return from a route — it never exposes a secret value.
 */
export function nowPaymentsEnvStatus(): NowPaymentsEnvStatus {
  const present = {
    NOWPAYMENTS_API_KEY: !!(process.env.NOWPAYMENTS_API_KEY || '').trim(),
    NOWPAYMENTS_IPN_SECRET: !!(process.env.NOWPAYMENTS_IPN_SECRET || '').trim(),
    NOWPAYMENTS_PAYOUT_CURRENCY: !!(process.env.NOWPAYMENTS_PAYOUT_CURRENCY || '').trim(),
  };
  const missing = NOWPAYMENTS_ENV_KEYS.filter((key) => !present[key]);

  let payoutCurrency: string | null = null;
  try {
    payoutCurrency = resolvePayoutCurrency().currency;
  } catch {
    payoutCurrency = null;
  }

  return { missing, present, payoutCurrency, ready: missing.length === 0 };
}

/**
 * Throws a single clear `NowPaymentsConfigError` naming every missing key at once.
 * The message lists variable NAMES only — never their values.
 */
export function assertNowPaymentsEnv(): NowPaymentsEnvStatus {
  const status = nowPaymentsEnvStatus();
  if (status.missing.length > 0) {
    throw new NowPaymentsConfigError(
      `NOWPayments is not fully configured. Missing server env var(s): ${status.missing.join(', ')}. ` +
        'Set them in Vercel → Project → Settings → Environment Variables (Production), then redeploy.',
    );
  }
  return status;
}

// ---------- Payout currency ----------

/** Lowercases and strips separators so `usdc_polygon` / `USDC-Polygon` → `usdcpolygon`. */
export function normalizePayoutCurrency(raw: string | null | undefined): string | null {
  const value = String(raw ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');
  return value || null;
}

export function isValidPayoutCurrency(value: string): boolean {
  return PAY_CURRENCY_RE.test(value);
}

/**
 * Resolves the configured payout currency safely:
 *  - unset/blank  → `{ currency: null }` so the customer chooses on the invoice page (graceful)
 *  - malformed    → throws a config error (fail fast rather than send a bad ticker upstream)
 *  - valid        → `{ currency }`
 */
export function resolvePayoutCurrency(): { currency: string | null; warning?: string } {
  const raw = process.env.NOWPAYMENTS_PAYOUT_CURRENCY;
  const normalized = normalizePayoutCurrency(raw);
  if (!normalized) {
    return {
      currency: null,
      warning: 'NOWPAYMENTS_PAYOUT_CURRENCY is not set; the customer will choose the pay currency on the invoice.',
    };
  }
  if (!isValidPayoutCurrency(normalized)) {
    throw new NowPaymentsConfigError(
      'NOWPAYMENTS_PAYOUT_CURRENCY is not a valid pay-currency ticker (expected lowercase alphanumerics, e.g. usdcpolygon).',
    );
  }
  return { currency: normalized };
}

// ---------- Signature ----------

/** Recursively sorts object keys alphabetically (NOWPayments canonical JSON). */
export function sortObjectDeep<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => sortObjectDeep(item)) as unknown as T;
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) out[key] = sortObjectDeep(source[key]);
    return out as unknown as T;
  }
  return value;
}

/** HMAC-SHA512 hex digest of the canonicalized JSON body. */
export function nowPaymentsSignature(rawBody: string, secret: string): string {
  return createHmac('sha512', secret).update(rawBody).digest('hex');
}

/**
 * Verifies the `x-nowpayments-sig` header: HMAC-SHA512 of `JSON.stringify(sortObjectDeep(body))`
 * keyed with the IPN secret, compared with `crypto.timingSafeEqual`.
 */
export function verifyNowPaymentsSignature(
  rawBody: string,
  signature: string | null | undefined,
  secret: string,
): boolean {
  const provided = (signature ?? '').trim();
  if (!secret || !provided) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return false;
  }
  const expected = nowPaymentsSignature(JSON.stringify(sortObjectDeep(parsed)), secret);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

// ---------- Order id (payment → user/tier linkage) ----------

export function buildOrderId(tier: PaidTierId, userId: string): string {
  return `${NOWPAYMENTS_ORDER_PREFIX}:${tier}:${userId}`;
}

export function parseOrderId(orderId: string | null | undefined): { tier: PaidTierId; userId: string } | null {
  const parts = String(orderId ?? '').trim().split(':');
  if (parts.length < 3 || parts[0] !== NOWPAYMENTS_ORDER_PREFIX) return null;
  const tier = parts[1] as PaidTierId;
  const userId = parts.slice(2).join(':');
  if (!userId || !PAID_TIERS.includes(tier)) return null;
  return { tier, userId };
}

// ---------- URLs ----------

export function nowPaymentsWebhookUrl(): string {
  return `${siteUrl()}/api/webhooks/nowpayments`;
}

// ---------- Invoice creation ----------

function asNumber(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

/**
 * Creates a hosted NOWPayments invoice for a paid tier. The price is read from the
 * server-side catalogue — a client-supplied amount is never trusted.
 */
export async function createNowPaymentsInvoice(input: CreateInvoiceInput): Promise<CreateInvoiceResult> {
  const apiKey = nowPaymentsApiKey();
  const { currency, warning } = resolvePayoutCurrency();
  const plan = TIERS[input.tier];
  const base = siteUrl().replace(/\/$/, '');

  const body: Record<string, unknown> = {
    price_amount: plan.price,
    price_currency: 'usd',
    order_id: buildOrderId(input.tier, input.userId),
    order_description: `Nexus AI ${plan.name} — 1 month`,
    ipn_callback_url: input.ipnCallbackUrl?.trim() || nowPaymentsWebhookUrl(),
    success_url: input.successUrl?.trim() || `${base}/settings?tab=subscription&crypto=success`,
    cancel_url: input.cancelUrl?.trim() || `${base}/settings?tab=subscription&crypto=cancelled`,
  };
  if (currency) body.pay_currency = currency;

  const res = await fetch(`${NOWPAYMENTS_API_BASE}/invoice`, {
    method: 'POST',
    headers: { 'x-api-key': apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });

  const json = (await res.json().catch(() => null)) as (NowPaymentsInvoice & { message?: unknown }) | null;
  if (!res.ok) {
    const detail = typeof json?.message === 'string' ? json.message : `HTTP ${res.status}`;
    throw new Error(`NOWPayments invoice request failed: ${detail}`);
  }
  if (!json?.invoice_url) {
    throw new Error('NOWPayments did not return an invoice_url.');
  }
  return { invoice: json, payoutCurrency: currency, warning };
}

// ---------- IPN ledger + idempotency ----------

/** Maps a NOWPayments status string to the Prisma enum. Unknown → PENDING. */
export function mapPaymentStatus(status: string | null | undefined): PaymentStatus {
  const s = String(status ?? '').trim().toLowerCase();
  switch (s) {
    case 'waiting': return 'WAITING';
    case 'confirming': return 'CONFIRMING';
    case 'confirmed': return 'CONFIRMED';
    case 'finished': return 'FINISHED';
    case 'failed': return 'FAILED';
    case 'expired': return 'EXPIRED';
    case 'refunded': return 'REFUNDED';
    case 'partially_paid': return 'CONFIRMING';
    default: return 'PENDING';
  }
}

/** Persists the pending checkout row right after the invoice is created. */
export async function savePendingPayment(opts: {
  invoiceId: string | null;
  orderId: string;
  userId: string;
  tier: PaidTierId;
  priceAmount: number;
  priceCurrency: string;
  payCurrency: string | null;
  raw: unknown;
}): Promise<void> {
  await prisma.payment.create({
    data: {
      provider: 'nowpayments',
      invoiceId: opts.invoiceId,
      orderId: opts.orderId,
      userId: opts.userId,
      tier: opts.tier,
      priceAmount: opts.priceAmount,
      priceCurrency: opts.priceCurrency,
      payCurrency: opts.payCurrency,
      status: 'PENDING',
      raw: (opts.raw ?? {}) as Prisma.InputJsonValue,
    },
  });
}

export interface RecordIpnResult {
  paymentId: string;
  status: PaymentStatus;
  /** True only for the first `finished` IPN of this payment (the one that may credit the tier). */
  firstFinish: boolean;
}

/**
 * Records an IPN in the `Payment` table and atomically claims the credit grant.
 * Status transitions (pending → waiting → confirming → confirmed → finished) are all stored;
 * `credited` flips exactly once, so retried/duplicate `finished` callbacks never double-credit.
 */
export async function recordNowPaymentsIpn(payload: NowPaymentsIpnPayload): Promise<RecordIpnResult | null> {
  const paymentId = String(payload.payment_id ?? '').trim();
  if (!paymentId) return null;
  const status = mapPaymentStatus(payload.payment_status);
  const order = parseOrderId(payload.order_id);
  const raw = (payload ?? {}) as Prisma.InputJsonValue;

  const data = {
    invoiceId: payload.invoice_id != null ? String(payload.invoice_id) : undefined,
    orderId: payload.order_id != null ? String(payload.order_id) : undefined,
    userId: order?.userId,
    tier: order?.tier,
    priceAmount: asNumber(payload.price_amount) ?? undefined,
    priceCurrency: payload.price_currency != null ? String(payload.price_currency) : undefined,
    payAmount: asNumber(payload.pay_amount) ?? undefined,
    payCurrency: payload.pay_currency != null ? String(payload.pay_currency) : undefined,
    status,
    raw,
  };

  // Upsert on the unique paymentId so out-of-order / duplicate callbacks converge on one row.
  await prisma.payment.upsert({
    where: { paymentId },
    create: { provider: 'nowpayments', paymentId, ...data },
    update: data,
  });

  let firstFinish = false;
  if (status === 'FINISHED') {
    // Atomic single-winner claim: only the first finished IPN flips credited 0 → 1.
    const claimed = await prisma.payment.updateMany({
      where: { paymentId, credited: false },
      data: { credited: true, creditedAt: new Date() },
    });
    firstFinish = claimed.count > 0;
  }

  return { paymentId, status, firstFinish };
}

/**
 * Confirms an IPN's declared fiat price matches the server-side tier price (small tolerance
 * for rounding). Defense-in-depth: even a `finished` callback never grants a tier unless the
 * amount matches the catalogue, so a tampered/incorrect amount cannot unlock a paid plan.
 */
export function verifyPaidAmount(tier: PaidTierId, priceAmount: unknown): boolean {
  const paid = asNumber(priceAmount);
  if (paid == null) return false;
  return Math.abs(paid - TIERS[tier].price) < 0.01;
}

/** Grants a paid tier after a verified, first-time `finished` IPN. Mirrors the SubscribeStar grant. */
export async function applyNowPaymentsSubscription(opts: {
  userId: string;
  tier: PaidTierId;
  paidUntil?: Date | null;
}): Promise<void> {
  const periodEnd = opts.paidUntil ?? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  try {
    await prisma.$executeRawUnsafe(
      `UPDATE nexus."User"
          SET tier = $2::text::nexus."Tier",
              "subscriptionStatus" = 'active',
              "currentPeriodEnd" = $3
        WHERE id = $1`,
      opts.userId,
      opts.tier,
      periodEnd,
    );
  } catch {
    // Enum cast can fail on a drifted schema; retry with the plain text form.
    await prisma.$executeRawUnsafe(
      `UPDATE nexus."User"
          SET tier = $2,
              "subscriptionStatus" = 'active',
              "currentPeriodEnd" = $3
        WHERE id = $1`,
      opts.userId,
      opts.tier,
      periodEnd,
    );
  }
}
