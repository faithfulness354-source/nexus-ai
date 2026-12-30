import assert from 'node:assert/strict';
import { isPublicPage, safeCallback, withCallback } from '@/lib/entry-gate';
import { assertEmailConfigured, emailProvider, sendAuthEmail } from '@/lib/auth-tokens';
import { authErrorResponse } from '@/lib/auth-errors';
import { generateResetCode, hashResetCode, requestPasswordReset, resetCodeMatches, verifyPasswordReset } from '@/lib/password-reset';
import { isResetCode, normalizeEmail, normalizeResetCode, publicOrigin } from '@/lib/recovery-shared';

/** Run: npx tsx --conditions=react-server lib/entry-gate.test.ts */

async function run() {
  for (const p of ['/', '/characters/abc', '/dashboard', '/settings', '/u/someone', '/loginx']) assert.equal(isPublicPage(p), false, p);
  for (const p of ['/login', '/signup', '/forgot-password', '/reset-password', '/magic-link', '/auth/callback', '/accept-terms', '/terms']) assert.equal(isPublicPage(p), true, p);

  assert.equal(safeCallback('/settings?tab=subscription'), '/settings?tab=subscription');
  for (const bad of ['https://evil.test', '//evil.test', '/\\evil.test', '/\t/evil.test', '/login', '/accept-terms', '/auth/callback', '/api/x', '', undefined]) {
    assert.equal(safeCallback(bad), '/', String(bad));
  }
  assert.equal(withCallback('/login', '/'), '/login');
  assert.equal(withCallback('/login', '/dashboard'), '/login?callbackUrl=%2Fdashboard');

  const env = process.env as Record<string, string | undefined>;
  for (const k of ['RESEND_API_KEY', 'AUTH_RESEND_KEY', 'SENDGRID_API_KEY', 'AUTH_SENDGRID_KEY', 'RESET_FROM_EMAIL', 'AUTH_EMAIL_FROM', 'EMAIL_FROM', 'RESEND_FROM']) delete env[k];
  env.NODE_ENV = 'production';
  env.VERCEL = '1';
  env.AUTH_SECRET = 'test-secret';

  assert.equal(publicOrigin('https://localhost'), null);
  assert.equal(normalizeEmail('  Some.User@Example.COM '), 'some.user@example.com');

  for (let i = 0; i < 200; i++) assert.ok(isResetCode(generateResetCode()));
  assert.equal(normalizeResetCode(' 012-345 '), '012345');
  for (const bad of ['12345', '1234567', 'abcdef']) assert.equal(isResetCode(bad), false);
  const h = hashResetCode('a@b.test', '123456');
  assert.ok(!h.includes('123456'));
  assert.ok(resetCodeMatches(h, hashResetCode(' A@B.test ', '123456')));
  assert.ok(!resetCodeMatches(h, hashResetCode('a@b.test', '123457')));
  assert.ok(!resetCodeMatches(h, hashResetCode('c@b.test', '123456')));
  assert.ok(!resetCodeMatches(h, 'short'));

  await assert.rejects(requestPasswordReset('nope'), { code: 'INVALID_EMAIL' });
  await assert.rejects(requestPasswordReset('a@b.test'), { code: 'EMAIL_NOT_CONFIGURED' });
  await assert.rejects(verifyPasswordReset({ email: 'a@b.test', code: '12', password: 'longenough' }), { code: 'INVALID_CODE_FORMAT' });
  await assert.rejects(verifyPasswordReset({ email: 'a@b.test', code: '123456', password: 'short' }), { code: 'WEAK_PASSWORD' });

  assert.equal(emailProvider(), null);
  let caught: unknown;
  try { assertEmailConfigured(); } catch (e) { caught = e; }
  const missing = authErrorResponse('test', 'x', caught);
  assert.equal(missing.status, 503);
  assert.equal((await missing.json()).code, 'EMAIL_NOT_CONFIGURED');
  assert.equal((await authErrorResponse('test', 'x', { code: 'P1001' }).json()).code, 'DATABASE_UNAVAILABLE');

  env.RESEND_API_KEY = 'test-key';
  assert.equal(emailProvider(), null);
  assert.throws(assertEmailConfigured, /RESET_FROM_EMAIL is missing/);
  env.RESET_FROM_EMAIL = 'no-reply@nexus.test';
  assert.equal(emailProvider()?.from, 'Nexus AI <no-reply@nexus.test>');
  const mail = { to: 'a@b.test', subject: 's', heading: 'h', intro: 'i', cta: '', url: '', expiresIn: '15 minutes', code: '123456' };
  let sent: { url: string; auth: string; body: any } | undefined;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent = { url, auth: (init.headers as Record<string, string>).Authorization, body: JSON.parse(String(init.body)) };
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  assert.deepEqual(await sendAuthEmail(mail), { delivered: true });
  assert.equal(sent?.url, 'https://api.resend.com/emails');
  assert.equal(sent?.auth, 'Bearer test-key');
  assert.ok(sent?.body.html.includes('123456') && sent?.body.text.includes('123456'));
  assert.ok(!/https?:\/\//.test(sent?.body.html), 'code emails carry no links');
  globalThis.fetch = (async () => new Response('{"message":"API key is invalid"}', { status: 401 })) as typeof fetch;
  await assert.rejects(sendAuthEmail(mail), { code: 'EMAIL_REJECTED', message: 'Email provider error (401): API key is invalid' });

  console.log('entry-gate.test.ts: OK');
}

run().catch((err) => { console.error(err); process.exit(1); });
