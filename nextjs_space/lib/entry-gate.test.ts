import assert from 'node:assert/strict';
import { isPublicPage, safeCallback, withCallback } from '@/lib/entry-gate';
import { assertEmailConfigured, emailProvider, recoveryRedirect, sendAuthEmail } from '@/lib/auth-tokens';
import { authErrorResponse } from '@/lib/auth-errors';
import { AUTH_CALLBACK_URL, assertPublicRedirect, normalizeEmail, findCodeVerifier, parseRecoveryInput, recoveryRedirectOptions, strayRecoveryTarget } from '@/lib/recovery-shared';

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
  for (const k of ['RESEND_API_KEY', 'AUTH_RESEND_KEY', 'SENDGRID_API_KEY', 'AUTH_SENDGRID_KEY', 'AUTH_EMAIL_FROM', 'EMAIL_FROM', 'RESEND_FROM', 'AUTH_URL', 'NEXTAUTH_URL', 'NEXT_PUBLIC_SITE_URL']) delete env[k];
  env.NODE_ENV = 'production';
  env.VERCEL = '1';

  assert.equal(AUTH_CALLBACK_URL, 'https://nexus-ai-navy-xi.vercel.app/auth/callback');
  for (const local of ['http://localhost:3000', 'https://127.0.0.1:3000', 'http://127.0.0.1']) {
    assert.throws(() => assertPublicRedirect(`${local}/auth/callback`), /Refusing/);
    env.NEXT_PUBLIC_SITE_URL = local;
    assert.equal(recoveryRedirect(new Request('https://internal/', { headers: { origin: local } }), local), AUTH_CALLBACK_URL);
    assert.deepEqual(recoveryRedirectOptions(local), { redirectTo: AUTH_CALLBACK_URL, emailRedirectTo: AUTH_CALLBACK_URL });
  }
  assert.throws(() => assertPublicRedirect('https://localhost./auth/callback'), /Refusing/);
  assert.equal(recoveryRedirectOptions('https://evil.test/cb').redirectTo, AUTH_CALLBACK_URL);

  assert.equal(normalizeEmail('  Some.User@Example.COM '), 'some.user@example.com');
  assert.deepEqual(parseRecoveryInput('https://x.supabase.co/auth/v1/verify?token=abc&type=recovery'), { tokenHash: 'abc' });
  assert.deepEqual(parseRecoveryInput(`${AUTH_CALLBACK_URL}?token_hash=abc&type=magiclink`), { tokenHash: 'abc', type: 'magiclink' });
  assert.deepEqual(parseRecoveryInput(`${AUTH_CALLBACK_URL}?code=xyz`), { code: 'xyz' });
  assert.deepEqual(parseRecoveryInput(`${AUTH_CALLBACK_URL}#access_token=a.b.c&type=recovery`), { accessToken: 'a.b.c' });
  assert.deepEqual(parseRecoveryInput('123456'), { otp: '123456' });
  assert.deepEqual(parseRecoveryInput(`${AUTH_CALLBACK_URL}#error=access_denied&error_description=Expired`), { error: 'Expired' });
  assert.deepEqual(parseRecoveryInput('nonsense'), {});
  assert.deepEqual(parseRecoveryInput(`${AUTH_CALLBACK_URL}?error=access_denied&error_code=otp_expired&error_description=Expired`), { error: 'Expired (otp_expired)' });
  assert.deepEqual(parseRecoveryInput(`<${AUTH_CALLBACK_URL}?token_hash=abc&amp;type=email>`), { tokenHash: 'abc', type: 'email' });
  assert.deepEqual(parseRecoveryInput('localhost:3000/#access_token=a.b.c&type=recovery'), { accessToken: 'a.b.c' });
  assert.deepEqual(parseRecoveryInput(`${AUTH_CALLBACK_URL}?sb_flow_id=f1&code=xyz`), { code: 'xyz', flowId: 'f1' });
  const verifiers: [string, string][] = [['sb-ref-auth-token-code-verifier', '"latest/recovery"'], ['sb-ref-auth-token-flow-f1-code-verifier', '"one/recovery"']];
  assert.equal(findCodeVerifier(verifiers), 'latest');
  assert.equal(findCodeVerifier(verifiers, 'f1'), 'one');
  assert.equal(findCodeVerifier(verifiers, 'f2'), '');
  assert.equal(strayRecoveryTarget('/', '?sb_flow_id=f1&code=xyz'), '/auth/callback?sb_flow_id=f1&code=xyz');
  assert.equal(strayRecoveryTarget('/login', '', '#access_token=a&type=recovery'), '/auth/callback#access_token=a&type=recovery');
  assert.equal(strayRecoveryTarget('/login', '', '#error=access_denied&error_code=otp_expired'), '/auth/callback#error=access_denied&error_code=otp_expired');
  assert.equal(strayRecoveryTarget('/', '?token_hash=a&type=recovery'), '/auth/callback?token_hash=a&type=recovery');
  for (const other of ['?code=oauth', '?error=CredentialsSignin', '?token=a']) assert.equal(strayRecoveryTarget('/login', other), null);
  assert.equal(strayRecoveryTarget('/auth/callback', '?token_hash=a&type=recovery'), null);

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
  const mail = { to: 'a@b.test', subject: 's', heading: 'h', intro: 'i', cta: 'c', url: AUTH_CALLBACK_URL, expiresIn: '1 hour' };
  globalThis.fetch = (async () => new Response('{}', { status: 200 })) as typeof fetch;
  assert.deepEqual(await sendAuthEmail(mail), { delivered: true });
  globalThis.fetch = (async () => new Response('{"message":"API key is invalid"}', { status: 401 })) as typeof fetch;
  await assert.rejects(sendAuthEmail(mail), { code: 'EMAIL_REJECTED', message: 'Email provider error (401): API key is invalid' });

  console.log('entry-gate.test.ts: OK');
}

run().catch((err) => { console.error(err); process.exit(1); });
