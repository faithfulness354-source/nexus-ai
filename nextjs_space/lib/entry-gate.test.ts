import assert from 'node:assert/strict';
import { isPublicPage, safeCallback, withCallback } from '@/lib/entry-gate';
import { appOrigin, assertEmailConfigured, emailProvider, sendAuthEmail } from '@/lib/auth-tokens';
import { authErrorResponse } from '@/lib/auth-errors';
import { normalizeEmail, parseRecoveryInput } from '@/lib/recovery-shared';

/** Run: npx tsx --conditions=react-server lib/entry-gate.test.ts */

async function run() {
  for (const p of ['/', '/characters/abc', '/dashboard', '/settings', '/u/someone', '/loginx']) assert.equal(isPublicPage(p), false, p);
  for (const p of ['/login', '/signup', '/forgot-password', '/reset-password', '/magic-link', '/accept-terms', '/terms']) assert.equal(isPublicPage(p), true, p);

  assert.equal(safeCallback('/settings?tab=subscription'), '/settings?tab=subscription');
  for (const bad of ['https://evil.test', '//evil.test', '/\\evil.test', '/\t/evil.test', '/login', '/accept-terms', '/api/x', '', undefined]) {
    assert.equal(safeCallback(bad), '/', String(bad));
  }
  assert.equal(withCallback('/login', '/'), '/login');
  assert.equal(withCallback('/login', '/dashboard'), '/login?callbackUrl=%2Fdashboard');

  const env = process.env as Record<string, string | undefined>;
  for (const k of ['RESEND_API_KEY', 'AUTH_RESEND_KEY', 'SENDGRID_API_KEY', 'AUTH_SENDGRID_KEY', 'AUTH_EMAIL_FROM', 'EMAIL_FROM', 'RESEND_FROM', 'AUTH_URL', 'NEXTAUTH_URL', 'NEXT_PUBLIC_SITE_URL', 'VERCEL_PROJECT_PRODUCTION_URL', 'VERCEL_BRANCH_URL', 'VERCEL_URL']) delete env[k];
  env.NODE_ENV = 'production';
  env.VERCEL = '1';
  const req = (host: string) => new Request('https://internal/', { headers: { host, 'x-forwarded-proto': 'https' } });
  assert.equal(appOrigin(req('evil.test')), 'https://nexus-ai-navy-xi.vercel.app');
  assert.equal(appOrigin(req('localhost')), 'https://nexus-ai-navy-xi.vercel.app');
  env.NEXT_PUBLIC_SITE_URL = 'http://localhost:3000';
  assert.equal(appOrigin(req('localhost')), 'https://nexus-ai-navy-xi.vercel.app');
  const withOrigin = (origin: string) => new Request('https://internal/', { headers: { origin } });
  assert.equal(appOrigin(withOrigin('http://localhost:3000')), 'https://nexus-ai-navy-xi.vercel.app');
  assert.equal(appOrigin(withOrigin('https://evil.test')), 'https://nexus-ai-navy-xi.vercel.app');
  env.NEXT_PUBLIC_SITE_URL = 'https://nexus.test/';
  assert.equal(appOrigin(withOrigin('https://evil.test')), 'https://nexus.test');
  assert.equal(appOrigin(withOrigin('https://nexus-ai-navy-xi.vercel.app')), 'https://nexus-ai-navy-xi.vercel.app');

  assert.equal(normalizeEmail('  Some.User@Example.COM '), 'some.user@example.com');
  assert.deepEqual(parseRecoveryInput('https://x.supabase.co/auth/v1/verify?token=abc&type=recovery&redirect_to=http://localhost:3000'), { tokenHash: 'abc' });
  assert.deepEqual(parseRecoveryInput('http://localhost:3000/#access_token=a.b.c&type=recovery'), { accessToken: 'a.b.c' });
  assert.deepEqual(parseRecoveryInput('123456'), { otp: '123456' });
  assert.deepEqual(parseRecoveryInput('http://localhost:3000/#error=access_denied&error_description=Expired'), { error: 'Expired' });
  assert.deepEqual(parseRecoveryInput('nonsense'), {});

  assert.equal(emailProvider(), null);
  let caught: unknown;
  try { assertEmailConfigured(); } catch (e) { caught = e; }
  const missing = authErrorResponse('test', 'x', caught);
  assert.equal(missing.status, 503);
  assert.equal((await missing.json()).code, 'EMAIL_NOT_CONFIGURED');
  assert.equal((await authErrorResponse('test', 'x', { code: 'P1001' }).json()).code, 'DATABASE_UNAVAILABLE');

  env.RESEND_API_KEY = 'test-key';
  assert.equal(emailProvider(), null, 'key without sender falls back to Supabase');
  env.AUTH_EMAIL_FROM = 'Nexus <no-reply@nexus.test>';
  const mail = { to: 'a@b.test', subject: 's', heading: 'h', intro: 'i', cta: 'c', url: 'https://nexus.test', expiresIn: '1 hour' };
  globalThis.fetch = (async () => new Response('{}', { status: 200 })) as typeof fetch;
  assert.deepEqual(await sendAuthEmail(mail), { delivered: true });
  globalThis.fetch = (async () => new Response('{"message":"API key is invalid"}', { status: 401 })) as typeof fetch;
  await assert.rejects(sendAuthEmail(mail), { code: 'EMAIL_REJECTED', message: 'Email provider error (401): API key is invalid' });

  console.log('entry-gate.test.ts: OK');
}

run().catch((err) => { console.error(err); process.exit(1); });
