import 'server-only';
import crypto from 'crypto';
import { prisma } from '@/lib/db';
import { AuthFlowError } from '@/lib/auth-errors';

export type TokenPurpose = 'reset' | 'magic';

const TTL_MINUTES: Record<TokenPurpose, number> = { reset: 60, magic: 15 };

const hash = (raw: string) => crypto.createHash('sha256').update(raw).digest('hex');
const identifierFor = (purpose: TokenPurpose, email: string) => `${purpose}:${email}`;

/** Creates a single-use token (only its hash is stored) and invalidates older ones for the same email. */
export async function createAuthToken(purpose: TokenPurpose, email: string): Promise<string> {
  const identifier = identifierFor(purpose, email);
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
  return record.identifier.slice(purpose.length + 1);
}

/** Checks a token without consuming it. */
export async function peekAuthToken(purpose: TokenPurpose, raw: string): Promise<boolean> {
  if (!raw || raw.length < 20) return false;
  const record = await prisma.verificationToken.findUnique({ where: { token: hash(raw) } });
  return !!record && record.identifier.startsWith(`${purpose}:`) && record.expires.getTime() > Date.now();
}

// Short codes typed into the inline reset form. 8 chars from a 32-symbol alphabet (~1.1e12 combos),
// hashed together with the email so a code only works for the address it was sent to.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_TTL_MINUTES = 15;
const codeHash = (email: string, code: string) => hash(`code:${email}:${code.trim().toUpperCase().replace(/[\s-]/g, '')}`);

export async function createResetCode(email: string): Promise<string> {
  const identifier = `code:${email}`;
  const bytes = crypto.randomBytes(8);
  const code = Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
  await prisma.verificationToken.deleteMany({ where: { identifier } });
  await prisma.verificationToken.create({
    data: { identifier, token: codeHash(email, code), expires: new Date(Date.now() + CODE_TTL_MINUTES * 60_000) },
  });
  return code;
}

/** Single-use: returns true and deletes the code when it matches and hasn't expired. */
export async function consumeResetCode(email: string, code: string): Promise<boolean> {
  if (!code || code.trim().length < 6) return false;
  const record = await prisma.verificationToken.findUnique({ where: { token: codeHash(email, code) } });
  if (!record || record.identifier !== `code:${email}`) return false;
  const removed = await prisma.verificationToken.deleteMany({ where: { token: record.token } });
  if (removed.count === 0) return false;
  return record.expires.getTime() > Date.now();
}

const PRODUCTION_ORIGIN = 'https://nexus-ai-navy-xi.vercel.app';

const isLocalHost = (host: string) => /^(localhost|127\.0\.0\.1|\[::1\]|10\.0\.2\.2)$/i.test(host) || host.endsWith('.local');

function parseOrigin(raw: string | undefined): URL | null {
  const value = (raw ?? '').trim();
  if (!value) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}

/**
 * Origin used in emailed links. In production only configured or Vercel-owned hosts are
 * trusted, so a forged Host header or the Android WebView's localhost can't end up in an email.
 */
export function appOrigin(request: Request): string {
  const h = request.headers;
  const host = (h.get('x-forwarded-host') ?? h.get('host') ?? '').split(',')[0].trim();
  const proto = (h.get('x-forwarded-proto') ?? '').split(',')[0].trim() || (host.startsWith('localhost') || host.startsWith('127.') ? 'http' : 'https');
  const fromRequest = host ? parseOrigin(`${proto}://${host}`) : parseOrigin(request.url);

  const configured = [process.env.AUTH_URL, process.env.NEXTAUTH_URL, process.env.NEXT_PUBLIC_SITE_URL]
    .map(parseOrigin)
    .filter((u): u is URL => !!u);

  if (process.env.NODE_ENV !== 'production') return fromRequest?.origin ?? configured[0]?.origin ?? 'http://localhost:3000';

  const vercel = [process.env.VERCEL_PROJECT_PRODUCTION_URL, process.env.VERCEL_BRANCH_URL, process.env.VERCEL_URL]
    .map(parseOrigin)
    .filter((u): u is URL => !!u);
  const trusted = [...configured, ...vercel].filter((u) => u.protocol === 'https:' && !isLocalHost(u.hostname) && !u.hostname.endsWith('.example'));

  if (!process.env.VERCEL && fromRequest && isLocalHost(fromRequest.hostname) && !trusted.length) return fromRequest.origin;
  if (fromRequest && [...trusted.map((u) => u.host), new URL(PRODUCTION_ORIGIN).host].includes(fromRequest.host)) {
    return `https://${fromRequest.host}`;
  }
  return trusted[0]?.origin ?? PRODUCTION_ORIGIN;
}

export const isValidEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

/** Drops tokens issued for an email that could not be delivered. */
export async function discardAuthTokens(purpose: TokenPurpose | 'code', email: string): Promise<void> {
  await prisma.verificationToken.deleteMany({ where: { identifier: `${purpose}:${email}` } }).catch(() => {});
}

const env = (...names: string[]) => names.map((n) => (process.env[n] ?? '').trim()).find(Boolean) ?? '';

type EmailProvider = { name: 'resend' | 'sendgrid'; key: string; from: string };

export function emailProvider(): EmailProvider | null {
  const from = env('AUTH_EMAIL_FROM', 'EMAIL_FROM', 'RESEND_FROM');
  const resend = env('RESEND_API_KEY', 'AUTH_RESEND_KEY');
  // Resend's shared sender works without a verified domain, but only delivers to the Resend account owner.
  if (resend) return { name: 'resend', key: resend, from: from || 'NexusAI <beth.t@example.com>' };
  const sendgrid = env('SENDGRID_API_KEY', 'AUTH_SENDGRID_KEY');
  if (sendgrid) return { name: 'sendgrid', key: sendgrid, from };
  return null;
}

/** Local development without a provider may show codes instead of emailing them. */
export const devEmailPreview = () => process.env.NODE_ENV !== 'production' && !process.env.VERCEL && !emailProvider();

export function emailNotConfigured(): AuthFlowError {
  return new AuthFlowError(
    'Account recovery email is not set up on this server. The site owner needs to set RESEND_API_KEY and AUTH_EMAIL_FROM.',
    'EMAIL_NOT_CONFIGURED',
    503,
  );
}

/** Call before looking up the account, so a missing provider answers the same for every email. */
export function assertEmailConfigured(): void {
  const provider = emailProvider();
  if (!provider) {
    if (devEmailPreview()) return;
    throw emailNotConfigured();
  }
  if (!provider.from) {
    throw new AuthFlowError('Account recovery email is missing its sender address. The site owner needs to set AUTH_EMAIL_FROM.', 'EMAIL_FROM_MISSING', 503);
  }
}

function providerFailure(provider: EmailProvider, status: number, detail: string): AuthFlowError {
  console.error(`[email] ${provider.name} rejected the message (${status}): ${detail}`);
  if (status === 401 || (status === 403 && /api key/i.test(detail))) {
    return new AuthFlowError('The email provider rejected this server\'s API key. The site owner needs to check it.', 'EMAIL_KEY_REJECTED', 502);
  }
  if (status === 429) return new AuthFlowError('Too many emails were sent recently. Wait a minute and try again.', 'EMAIL_RATE_LIMITED', 429);
  if (status === 403 || status === 422 || status === 400) {
    return new AuthFlowError(`The email provider refused to send this message (${status}). The site owner needs to check AUTH_EMAIL_FROM and the verified sending domain.`, 'EMAIL_REJECTED', 502);
  }
  return new AuthFlowError(`The email provider is unavailable right now (${status}). Try again shortly.`, 'EMAIL_PROVIDER_DOWN', 502);
}

async function deliver(provider: EmailProvider, to: string, subject: string, html: string): Promise<void> {
  let url: string;
  let body: unknown;
  if (provider.name === 'resend') {
    url = 'https://api.resend.com/emails';
    body = { from: provider.from, to: [to], subject, html };
  } else {
    url = 'https://api.sendgrid.com/v3/mail/send';
    const m = provider.from.match(/^\s*(.*?)\s*<([^>]+)>\s*$/);
    body = {
      personalizations: [{ to: [{ email: to }] }],
      from: m ? { email: m[2], ...(m[1] ? { name: m[1].replace(/"/g, '') } : {}) } : { email: provider.from },
      subject,
      content: [{ type: 'text/html', value: html }],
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
      <h2 style="color: #a78bfa; margin: 0 0 16px;">${opts.heading}</h2>
      <p style="line-height: 1.6;">${opts.intro}</p>
      <p style="margin: 28px 0; font-size: 30px; letter-spacing: 6px; font-weight: bold; color: #fff; font-family: monospace;">${opts.code}</p>
      <p style="font-size: 13px; color: #a1a1b5;">This code expires in ${opts.expiresIn} and can be used once. If you didn't request it, you can ignore this email — your password stays unchanged.</p>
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
  const provider = emailProvider();
  if (provider) {
    await deliver(provider, opts.to, opts.subject, html);
    return { delivered: true };
  }
  console.info(`[email] To ${opts.to}: ${opts.subject} (${html.length} chars)${opts.code ? ` code=${opts.code}` : ''}${opts.url ? ` ${opts.url}` : ''}`);
  return { delivered: false };
}
