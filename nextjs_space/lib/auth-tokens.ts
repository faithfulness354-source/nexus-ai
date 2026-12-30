import 'server-only';
import crypto from 'crypto';
import { prisma } from '@/lib/db';
import { AuthFlowError } from '@/lib/auth-errors';
import { normalizeEmail } from '@/lib/recovery-shared';

export { normalizeEmail };

export type TokenPurpose = 'reset' | 'magic';

const TTL_MINUTES: Record<TokenPurpose, number> = { reset: 60, magic: 15 };

const hash = (raw: string) => crypto.createHash('sha256').update(raw).digest('hex');
const identifierFor = (purpose: TokenPurpose, email: string) => `${purpose}:${email}`;

/** Creates a single-use token (only its hash is stored) and invalidates older ones for the same email. */
export async function createAuthToken(purpose: TokenPurpose, email: string): Promise<string> {
  const identifier = identifierFor(purpose, normalizeEmail(email));
  const raw = crypto.randomBytes(32).toString('base64url');
  await prisma.verificationToken.deleteMany({ where: { identifier } });
  await prisma.verificationToken.create({
    data: { identifier, token: hash(raw), expires: new Date(Date.now() + TTL_MINUTES[purpose] * 60_000) },
  });
  return raw;
}

/** Consumes a token; returns the email it was issued for, or null if invalid/expired. */
export async function consumeAuthToken(purpose: TokenPurpose, raw: string): Promise<string | null> {
  if (!raw || raw.length < 20) return null;
  const record = await prisma.verificationToken.findUnique({ where: { token: hash(raw) } });
  if (!record || !record.identifier.startsWith(`${purpose}:`)) return null;
  const removed = await prisma.verificationToken.deleteMany({ where: { token: record.token } });
  if (removed.count === 0) return null;
  if (record.expires.getTime() < Date.now()) return null;
  return normalizeEmail(record.identifier.slice(purpose.length + 1));
}

export const isValidEmail = (email: string) => email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

/** Drops tokens issued for an email that could not be delivered. */
export async function discardAuthTokens(purpose: TokenPurpose, email: string): Promise<void> {
  await prisma.verificationToken.deleteMany({ where: { identifier: `${purpose}:${normalizeEmail(email)}` } }).catch(() => {});
}

const env = (...names: string[]) => names.map((n) => (process.env[n] ?? '').trim()).find(Boolean) ?? '';

type EmailProvider = { name: 'resend' | 'sendgrid'; key: string; from: string };

const resendKey = () => env('RESEND_API_KEY', 'AUTH_RESEND_KEY');

/** Sender on a domain verified with the provider. A bare address gets the Nexus AI display name. */
function sender(): string {
  const from = env('RESET_FROM_EMAIL', 'AUTH_EMAIL_FROM', 'EMAIL_FROM', 'RESEND_FROM').replace(/^["']|["']$/g, '');
  return from && !from.includes('<') ? `Nexus AI <${from}>` : from;
}

/** A provider is used only when both its key and sender are set. */
export function emailProvider(): EmailProvider | null {
  const from = sender();
  if (!from) return null;
  const resend = resendKey();
  if (resend) return { name: 'resend', key: resend, from };
  const sendgrid = env('SENDGRID_API_KEY', 'AUTH_SENDGRID_KEY');
  if (sendgrid) return { name: 'sendgrid', key: sendgrid, from };
  return null;
}

/** Local development without a provider may show codes instead of emailing them. */
export const devEmailPreview = () => process.env.NODE_ENV !== 'production' && !process.env.VERCEL && !emailProvider();

export function emailNotConfigured(): AuthFlowError {
  const missing = [resendKey() ? '' : 'RESEND_API_KEY', sender() ? '' : 'RESET_FROM_EMAIL'].filter(Boolean);
  return new AuthFlowError(
    `Email delivery is not configured on this server: ${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} missing.`,
    'EMAIL_NOT_CONFIGURED',
    503,
  );
}

export function assertEmailConfigured(): void {
  if (!emailProvider() && !devEmailPreview()) throw emailNotConfigured();
}

function providerFailure(provider: EmailProvider, status: number, detail: string): AuthFlowError {
  console.error(`[email] ${provider.name} rejected the message (${status}): ${detail}`);
  let message = '';
  try {
    const body = JSON.parse(detail);
    message = String(body?.message ?? body?.errors?.[0]?.message ?? '');
  } catch { /* non-JSON body stays in the logs */ }
  return new AuthFlowError(
    `Email provider error (${status})${message ? `: ${message.slice(0, 300)}` : '.'}`,
    status === 429 ? 'EMAIL_RATE_LIMITED' : 'EMAIL_REJECTED',
    status === 429 ? 429 : 502,
  );
}

async function deliver(provider: EmailProvider, to: string, subject: string, html: string, text: string): Promise<void> {
  let url: string;
  let body: unknown;
  if (provider.name === 'resend') {
    url = 'https://api.resend.com/emails';
    body = { from: provider.from, to: [to], subject, html, text };
  } else {
    url = 'https://api.sendgrid.com/v3/mail/send';
    const m = provider.from.match(/^\s*(.*?)\s*<([^>]+)>\s*$/);
    body = {
      personalizations: [{ to: [{ email: to }] }],
      from: m ? { email: m[2], ...(m[1] ? { name: m[1].replace(/"/g, '') } : {}) } : { email: provider.from },
      subject,
      content: [{ type: 'text/plain', value: text }, { type: 'text/html', value: html }],
    };
  }
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${provider.key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    console.error(`[email] ${provider.name} request failed:`, err instanceof Error ? err.message : err);
    throw new AuthFlowError('Could not reach the email provider. Try again shortly.', 'EMAIL_PROVIDER_UNREACHABLE', 502);
  }
  if (!res.ok) throw providerFailure(provider, res.status, (await res.text().catch(() => '')).slice(0, 500));
}

export async function sendAuthEmail(opts: { to: string; subject: string; heading: string; intro: string; cta: string; url: string; expiresIn: string; code?: string }): Promise<{ delivered: boolean }> {
  assertEmailConfigured();
  const html = opts.code ? `
    <div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto; background: #0f0f12; color: #e5e5ef; padding: 32px; border-radius: 12px;">
      <p style="margin: 0 0 12px; font-size: 13px; font-weight: bold; letter-spacing: 2px; color: #a1a1b5;">NEXUS AI</p>
      <h2 style="color: #a78bfa; margin: 0 0 16px;">${opts.heading}</h2>
      <p style="line-height: 1.6;">${opts.intro}</p>
      <p style="margin: 28px 0; font-size: 34px; letter-spacing: 8px; font-weight: bold; color: #fff; font-family: monospace;">${opts.code}</p>
      <p style="font-size: 13px; color: #a1a1b5;">This code expires in ${opts.expiresIn} and can be used once. Never share it. If you didn't request it, you can ignore this email — your password stays unchanged.</p>
    </div>` : `
    <div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto; background: #0f0f12; color: #e5e5ef; padding: 32px; border-radius: 12px;">
      <h2 style="color: #a78bfa; margin: 0 0 16px;">${opts.heading}</h2>
      <p style="line-height: 1.6;">${opts.intro}</p>
      <p style="margin: 28px 0;">
        <a href="${opts.url}" style="background: #8b5cf6; color: #fff; padding: 12px 22px; border-radius: 8px; text-decoration: none; font-weight: bold;">${opts.cta}</a>
      </p>
      <p style="font-size: 13px; color: #a1a1b5;">This link expires in ${opts.expiresIn} and can be used once. If you didn't request it, you can ignore this email.</p>
      <p style="font-size: 12px; color: #71718a; word-break: break-all;">${opts.url}</p>
    </div>`;
  const text = opts.code
    ? `${opts.heading}\n\n${opts.intro}\n\n${opts.code}\n\nThis code expires in ${opts.expiresIn} and can be used once. Never share it. If you didn't request it, ignore this email.`
    : `${opts.heading}\n\n${opts.intro}\n\n${opts.url}\n\nThis link expires in ${opts.expiresIn} and can be used once.`;
  const provider = emailProvider();
  if (provider) {
    await deliver(provider, opts.to, opts.subject, html, text);
    return { delivered: true };
  }
  console.info(`[email] To ${opts.to}: ${opts.subject} (${html.length} chars)${opts.code ? ` code=${opts.code}` : ''}${opts.url ? ` ${opts.url}` : ''}`);
  return { delivered: false };
}
