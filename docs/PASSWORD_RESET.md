# Nexus AI password reset email

Password reset sends a 6-digit code from the server through Resend. Supabase Auth does not send these emails.

## Required environment variables

| Variable | Value |
| --- | --- |
| `RESEND_API_KEY` | API key from [Resend API keys](https://resend.com/api-keys). Server only; never prefix it with `NEXT_PUBLIC_`. |
| `RESET_FROM_EMAIL` | Sender on a domain verified at [Resend domains](https://resend.com/domains), e.g. `Nexus AI <no-reply@yourdomain.com>`. A bare address gets the `Nexus AI` display name. |
| `AUTH_SECRET` or `NEXTAUTH_SECRET` | Existing auth secret. Also keys the hash of stored codes. |
| `DATABASE_URL` | Existing Postgres connection. Codes live in `nexus."PasswordResetCode"`, created on first use. |

`vercel.app` can't be verified as a Resend sending domain. Resend's test sender `onboarding@resend.dev` only delivers to the email address that owns the Resend account.

Older names are still accepted: `AUTH_RESEND_KEY` for the key, `AUTH_EMAIL_FROM`, `EMAIL_FROM`, or `RESEND_FROM` for the sender, and `SENDGRID_API_KEY` or `AUTH_SENDGRID_KEY` when no Resend key is set.

## Where to set them

- **Production:** Vercel → `nexus-ai` → Settings → Environment Variables, with the Production environment selected. Redeploy afterward, because running deployments keep their old values.
- **Local:** `nextjs_space/.env.local` or `nextjs_space/.env`. Next.js runs from `nextjs_space` and ignores `.env` files in the repository root. `.env.local` wins over `.env`. Restart `npm run dev` after editing.

In `npm run dev` without these values, the code is shown on the reset form. Production returns 503 instead.

## Check production

```bash
curl -sS -X POST https://nexus-ai-navy-xi.vercel.app/api/auth/request-reset \
  -H "Content-Type: application/json" -d '{"email":"nobody@example.com"}'
```

- `{"ok":true,...}` means both variables are set. Delivery itself is only exercised for an existing account.
- `EMAIL_NOT_CONFIGURED` (503) names each missing variable.
- `EMAIL_REJECTED` (502) carries Resend's reason, usually an invalid key or an unverified sender domain.

## Code

- `nextjs_space/app/api/auth/request-reset/route.ts`: `POST { email }`
- `nextjs_space/app/api/auth/verify-reset/route.ts`: `POST { email, code, password }`
- `nextjs_space/lib/password-reset.ts`: 15-minute codes, 5 attempts each, one code per minute and 5 per hour per address.
- `nextjs_space/lib/auth-tokens.ts`: reads the variables and calls Resend. Magic-link sign-in uses the same settings.
