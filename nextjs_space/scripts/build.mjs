import { spawnSync } from 'node:child_process';

// Prisma can parse the schema only when the database URLs are present.
// This must not replace a live URL, and it must not point production at a sqlite file.
if (!process.env.DIRECT_URL?.trim() && process.env.DATABASE_URL?.trim()) {
  process.env.DIRECT_URL = process.env.DATABASE_URL;
}

const production = process.env.VERCEL_ENV === 'production' || process.env.NODE_ENV === 'production' || process.env.VERCEL === '1';
if (production) {
  const missing = [
    process.env.NEXT_PUBLIC_SUBSCRIBESTAR_PROFILE_URL?.trim() ? '' : 'NEXT_PUBLIC_SUBSCRIBESTAR_PROFILE_URL',
  ].filter(Boolean);
  if (missing.length) {
    console.warn(`[subscribestar] Missing ${missing.join(' and ')}. Outbound tier links will use /welcome-subscriber until set.`);
  }
}

if (production) {
  const unset = [
    process.env.RESEND_API_KEY?.trim() || process.env.AUTH_RESEND_KEY?.trim() ? '' : 'RESEND_API_KEY',
    ['RESET_FROM_EMAIL', 'AUTH_EMAIL_FROM', 'EMAIL_FROM', 'RESEND_FROM'].some((n) => process.env[n]?.trim()) ? '' : 'RESET_FROM_EMAIL',
  ].filter(Boolean);
  if (unset.length) console.error(`[auth] ${unset.join(' and ')} not set. Password reset codes cannot be emailed until this is configured.`);

  // Flag stale local URLs in the build log.
  for (const name of ['NEXT_PUBLIC_SITE_URL', 'AUTH_URL', 'NEXTAUTH_URL']) {
    const value = process.env[name]?.trim() || '';
    if (/(^|\/\/|@)(localhost|127\.0\.0\.1)(:|\/|$)/i.test(value)) {
      console.error(`[auth] ${name} points at ${value} in a production build. Recovery ignores it; set it to https://nexus-ai-navy-xi.vercel.app.`);
    }
  }
}

function run(command) {
  const result = spawnSync(command, { stdio: 'inherit', shell: true, env: process.env });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run('prisma generate');
run('next build');
