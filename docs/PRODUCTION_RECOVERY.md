# Nexus AI production recovery (Supabase down)

## Symptom

- Site shell loads (`/` → 200) but Discover/catalog fails.
- `GET /api/health` → **503** `{ "status":"down", "db":"unavailable", "checks":{ "database":false, ... } }`
- `GET /api/characters` → empty **500** (function timeout) or degraded empty list.

## Root cause (2026-12-14)

The production Supabase project hostname embedded in the client bundle:

`https://tlzfucupzqtihszptunx.supabase.co`

resolves as **NXDOMAIN** (project deleted or DNS removed). Prisma/`DATABASE_URL` therefore cannot reach Postgres. This is an infrastructure outage, not an application compile failure.

## Fix (dashboard — required)

1. Open [Supabase Dashboard](https://supabase.com/dashboard) as the Nexus owner.
2. **Prefer restore** the deleted project `tlzfucupzqtihszptunx` if still in the recovery window.
3. Otherwise **create a new project**, then apply SQL under `nextjs_space/supabase/` (`schema.sql` + migrations) and Prisma (`npx prisma db push` / migrate) against the new DB.
4. In **Vercel → Project → Settings → Environment Variables** (Production), set/update at least:

| Variable | Notes |
| --- | --- |
| `DATABASE_URL` | Pooler URL; add `?connect_timeout=5` (and `schema=nexus` if used) |
| `DIRECT_URL` | Direct Postgres URL for migrations |
| `NEXT_PUBLIC_SUPABASE_URL` | `https://<project-ref>.supabase.co` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Project anon key |
| `SUPABASE_SERVICE_ROLE_KEY` | Service role (server only) |
| `NEXTAUTH_SECRET` / `AUTH_SECRET` | Existing auth secret |
| `RESEND_API_KEY` | Resend API key for password reset codes (server only). See [PASSWORD_RESET.md](PASSWORD_RESET.md) |
| `RESET_FROM_EMAIL` | Sender on a Resend-verified domain, e.g. `Nexus AI <no-reply@yourdomain.com>` |
| `NEXT_PUBLIC_SITE_URL` | `https://nexus-ai-navy-xi.vercel.app` |
| `NEXT_PUBLIC_SUBSCRIBESTAR_PROFILE_URL` | Billing profile URL |
| `NOVELAI_API_KEY` / `OPENROUTER_API_KEY` / `FAL_KEY` | As previously configured |

5. Redeploy Production (push to `main` or **Deployments → Redeploy**).
6. Confirm:

```bash
curl -sS https://nexus-ai-navy-xi.vercel.app/api/health
curl -sS 'https://nexus-ai-navy-xi.vercel.app/api/characters?limit=5'
```

Expect health `status: ok` / `db: connected`, and characters a JSON array (non-empty after seed/restore).

## Local env after laptop recovery

```bash
cd nextjs_space
npm install --legacy-peer-deps
npx vercel link
npx vercel env pull .env.local
npm run dev
```

## Code mitigations already shipped

- Schema healers (`ensure-visual-columns`, credit RPCs, generation limits) **ping the DB first** and skip when unreachable so Vercel does not empty-500 on TCP timeouts.
- `NEXT_PUBLIC_SUPABASE_URL` is preferred over the hardcoded legacy hostname in `lib/supabase/env.ts`.
- `/api/keep-alive` + Vercel Cron (`0 8 * * *`) wake Supabase with a 4s-capped `characters` read. Set `CRON_SECRET` in Vercel; external monitors can use `?secret=...` every 6 hours.
