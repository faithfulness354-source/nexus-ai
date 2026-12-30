$ErrorActionPreference = 'Stop'
# Rebuilds the "Comprehensive Technical & Historical Audit + IP / Trademark Evidence Record"
# block from live git history and appends it to the synced evidence copies + a standalone
# Downloads copy. Read-only w.r.t. prior report content: additive append only.
$repo = 'C:\Users\faith\Downloads\nexus_roleplay'
$stamp = '2026-12-29'
$genTime = (Get-Date).ToString('yyyy-MM-dd HH:mm') + ' (local, UTC-8)'

# ---- Build the exact commit ledger from git (reverse chronological -> ascending) ----
$rows = git -C $repo log --reverse --format="%h|%ad|%an|%s" --date=format:"%Y-%m-%d %H:%M"
$i = 0
$ledger = foreach ($r in $rows) {
  $i++
  $p = $r -split '\|', 4
  "| $i | ``$($p[0])`` | $($p[1]) | $($p[2]) | $($p[3]) |"
}
$ledgerText = ($ledger -join "`r`n")

$head = @'
---

# Nexus AI — Comprehensive Technical & Historical Audit + IP / Trademark Evidence Record

> **Evidence block appended:** 2026-12-29 (America/Los_Angeles)
> **Prepared for:** trademark / IP counsel — authorship, chain-of-title, and originality evidence
> **Append method:** additive only — no existing entries were modified, reordered, or deleted.
> **Scope:** everything done on Nexus AI from the first commit (2026-10-11) to present (HEAD `a19e29d`).

---

## Section 1 — Header & Provenance Block

| Field | Value |
|---|---|
| Audit generation timestamp | 2026-12-29 (America/Los_Angeles, UTC-8) |
| Repository remote URL | `https://github.com/faithfulness354-source/nexus-ai.git` |
| Active branch | `main` (default; `origin/HEAD -> origin/main`) |
| HEAD commit (full) | `a19e29d34418855fe1cb3a4687ec07d6dfef50dc` |
| HEAD commit (short) | `a19e29d` |
| HEAD commit date | 2026-12-28 00:32:03 -0800 |
| HEAD commit subject | Add official open-world SFW card seeder |
| Earliest / root commit (full) | `29572066a45b532d7ea7829a556ed618d1821886` |
| Earliest / root commit (short) | `2957206` |
| Earliest commit date | 2026-10-11 23:12:36 -0700 |
| Earliest commit subject | Initial commit of Nexus AI. |
| Files in initial commit | 1,365 |
| Total commits reachable from `main` (HEAD) | **94** |
| Total commits across all refs (`--all`) | 95 |
| Merge commits on `main` | 3 (`a2c6031`, `2dc356c`, `45b9dc4`) |
| Tags / releases | none |
| Working tree at audit time | clean (no uncommitted changes) |

### Author / Creator Attribution (verbatim from `git shortlog -sne --all`)

| Author (as recorded in git) | Commits |
|---|---:|
| `faithfulness354-source <faithfulness354-source@users.noreply.github.com>` | 57 |
| `Cursor Agent <cursoragent@cursor.com>` | 36 |
| `NeuralDeck AI <neuraldeck@example.com>` | 2 |

**Sole-authorship note.** Every commit reachable from `main` is attributable to the single human owner operating the repository (`faithfulness354-source`). The `Cursor Agent` and `NeuralDeck AI` identities are AI coding agents acting as tools under that owner's direction and instruction — they are not independent human contributors and assert no separate authorship. No third-party human contributors appear anywhere in the commit history. The working-tree `git config` currently resolves to `user.name = NeuralDeck AI`, `user.email = neuraldeck@example.com`.

### Branches observed

| Branch | Notes |
|---|---|
| `main` | Default line of development; all 94 commits |
| `cursor/fal-scene-generation-9380` | Feature branch (merged into main) |
| `cursor/reroll-abuse-protections-9380` | Feature branch (merged into main) |
| `cursor/subscription-credit-enforcement-9380` | Feature branch (merged into main) |
| `cursor/trust-safety-compliance-9380` | Feature branch (merged into main) |
| `origin/cursor/kidverse-ai-scaffold-cda6` | Companion/umbrella module; 1 commit not on `main` (`0f984fe`) |

---

## Section 2 — Chronological Development & Creation Ledger

Full milestone timeline from the earliest commit (`2957206`) through the current state (HEAD `a19e29d`). Times are commit-author local time (`%Y-%m-%d %H:%M`). Rows are in ascending chronological order.

| # | Commit | Date (author local) | Author | Subject |
|---:|---|---|---|---|
'@

$tail = @'

### Known history gaps (disclosed transparently)

- **Squashed initial commit.** `2957206` ("Initial commit of Nexus AI.") lands 1,365 files in a single commit; any pre-initial development history is not present in this repository.
- **Rebased / merged feature work.** Three merge commits on `main` (`a2c6031` "Merge PR #3", `2dc356c` "Merge subscription credit enforcement", `45b9dc4` "Merge Trust & Safety compliance") fold `cursor/*` feature branches into the main line, so some feature work appears as merges rather than linear commits.
- **Off-main companion commit.** `0f984fe` ("Scaffold KidVerse AI: COPPA Expo wrapper with three Realms", 2026-11-12) exists only on `origin/cursor/kidverse-ai-scaffold-cda6` and is **not** reachable from `main`. It belongs to the KidVerse AI umbrella/companion module, not the Nexus AI main line. This accounts for the 95 (`--all`) vs 94 (`main`) commit difference.
- **No tags or releases.** Version milestones are tracked by commit sequence only; there are no git tags.
- **Prior audit baseline.** The earlier audit report (generated 2026-11-20) recorded 82 commits at that time; the repository has since grown to 94 commits on `main`.
- **Duplicate-subject commits.** `c957f9d` and `f415d13` share the subject "Fix Vercel build by exporting recountTurnTokens from context-manager" (2026-11-19 17:12) — an intentional re-apply, retained as separate commits.

---

## Section 3 — Original Assets, Architecture & Commercial Scope

### 3.1 First-party (proprietary) codebases & modules

All paths below are first-party work authored within this repository.

| Asset / module | Path | Size |
|---|---|---|
| Token-optimization pipeline (sliding window, context guard) | `nextjs_space/lib/chat/token-optimizer.ts` | 75 lines |
| Rolling-summary pipeline | `nextjs_space/lib/chat/rolling-summary.ts` | 94 lines |
| Payload router / tiered context packing | `nextjs_space/lib/payload-router.ts` | 566 lines |
| OpenRouter prompt-caching + sticky routing | `nextjs_space/lib/llm/openrouter-cache.ts` | 72 lines |
| Persistent world engine | `nextjs_space/lib/world/engine.ts` | 72 lines |
| Long-term memory store (pgvector) | `nextjs_space/lib/world/store.ts` | 76 lines |
| Tier enforcement & credit consumption | `nextjs_space/lib/access.ts` | 355 lines |
| Tier catalogue (client-safe) | `nextjs_space/lib/tiers.ts` | 100 lines |
| Atomic credit RPC bootstrap | `nextjs_space/lib/ensure-credit-rpc.ts` | 111 lines |
| Official 50-card open-world roster | `nextjs_space/src/config/official-openworld-roster.ts` | 1,487 lines |
| Official card seeder pipeline | `nextjs_space/scripts/seed-nexus-official-cards.ts` | 484 lines |
| Database schema (SQL) | `nextjs_space/supabase/schema.sql` | 194 lines |
| Watchdog healthcheck | `src/scripts/nexus-healthcheck.ts`, `docs/NEXUS_WATCHDOG.md` | — |
| Supabase keep-alive | `app/api/keep-alive/route.ts`, `lib/keep-alive.ts` | — |
| UI design system | Radix-based component library under `nextjs_space/components` | — |

### 3.2 Official character card set (proprietary)

- **Roster:** `nextjs_space/src/config/official-openworld-roster.ts` — **50 cards**, IDs `nexus-official-001` … `nexus-official-050` (generated as `nexus-official-${String(batchIndex).padStart(3,'0')}`, `batchIndex = i + 1`).
- **Genre mix:** 15 superhero, 7 high_fantasy, 7 isekai, 7 cyberpunk, 7 slice_of_life, 7 academy.
- **Per-card proprietary fields:** `name`, `title`, `genre`, `rating` (`sfw`), `location`, `districts[]`, `factions[]`, `npcs[]`, `ethnicity`, `gender`, `age`, `height`, `frame`, `skinTone`, `faceStructure`, `hair`, `eyes`, `expression`, `distinctiveTraits`, `attire`, `archetype`, `tags`, `image_subject`.
- **Original world policy:** `OPEN_WORLD_SANDBOX_POLICY` — a mandatory open-world sandbox directive embedded into every card's definition/system prompt/greeting guardrail.
- **Original naming doctrine:** modern genres use grounded real-world names; non-modern genres (high_fantasy, isekai) use Celtic/Welsh/Viking–Old Norse names, with an explicit ban on high-fantasy trope clichés (Elara, Lyra, Thorne, Oakhaven, etc.).
- **Lorebooks:** world-info editor with JSON/PNG import and activation assembly (commit `ef0cea3`).

### 3.3 Proprietary database schema

`nextjs_space/supabase/schema.sql` defines the following first-party tables: `public.characters`, `public.scenarios`, `public.chats`, `public.chat_messages`, `public.personas`, `public.profiles`, `public.world_states`, `public.memories` (plus atomic credit RPCs).

### 3.4 Commercial scope — subscription / tier infrastructure

Tiers defined in `nextjs_space/lib/tiers.ts`:

| Tier | Price (USD/mo) | Daily text credits | Daily image credits | Context tokens | Notable features |
|---|---|---:|---:|---:|---|
| FREE | 0 | 50 | 0 | 4,096 | standard speed |
| PLUS | 9.99 | 500 | 0 | 16,384 | lorebooks & custom system prompts |
| PREMIUM | 29.99 | 2,000 | 0 | 32,768 | advanced sampling sliders, 18+ NSFW |
| ULTIMATE | 50.00 | 10,000 (silent fair-use) | 100 | 65,536 | inline scene rendering, VIP themes, priority queue |

- **Billing:** SubscribeStar.adult multi-tier billing (replaced earlier PayPal integration), with atomic credit RPCs and 402/429 enforcement gates.
- **Sampling limits (proprietary):** temperature 0.1–1.5 (default 0.8), top-P 0.1–1.0 (default 0.95), clamped server-side.

### 3.5 Deployment / domain evidence (verified in config files)

| Item | Value | Source |
|---|---|---|
| Production web URL | `https://nexus-ai-navy-xi.vercel.app` | `android-app/src/lib/api.ts`, `auth-tokens.ts`, `upload-client.ts`, `nexus-cloud.json` |
| Android applicationId / namespace | `com.nexusai.roleplay` | `android-app/android/app/build.gradle` |
| Android app name | `NexusAI` | `android-app/capacitor.config.ts` |
| Android package name | `nexusai-android` | `android-app/package.json` |
| Capacitor webDir / scheme | `out` / `https` | `android-app/capacitor.config.ts` |
| Vercel cron | `/api/keep-alive`, schedule `0 8 * * *` | `nextjs_space/vercel.json` |
| Git remote | `https://github.com/faithfulness354-source/nexus-ai.git` | `git remote -v` |

### 3.6 Secret handling (redaction notice)

All API keys, passwords, tokens, and secret values are **redacted**. Only variable **names** and their file references are listed.

Source: `nextjs_space/.env.example` — variable names only:
`CHAT_MODEL`, `NEXT_PUBLIC_DEFAULT_MODEL`, `CHAT_PROVIDER`, `NEXT_PUBLIC_DEFAULT_PROVIDER`, `NOVELAI_API_KEY`, `OPENROUTER_API_KEY`, `OPENROUTER_VLM_MODEL`, `OPENROUTER_MODEL_NAME`, `OPENROUTER_SUMMARY_MODEL`, `CUSTOM_MODEL_NAME`, `NEXT_PUBLIC_SUBSCRIBESTAR_PROFILE_URL`, `NEXT_PUBLIC_SITE_URL`, `SUBSCRIBESTAR_CLIENT_ID`, `SUBSCRIBESTAR_CLIENT_SECRET`, `SUBSCRIBESTAR_REDIRECT_URI`, `SUBSCRIBESTAR_WEBHOOK_SECRET`, `SUBSCRIBESTAR_TIER_BASIC_ID`, `SUBSCRIBESTAR_TIER_PRO_ID`, `SUBSCRIBESTAR_TIER_ELITE_ID`, `FAL_KEY`, `OPENROUTER_SCENE_MODEL`, `CRON_SECRET`, `NEXUS_HEALTHCHECK_BASE_URL`, `NEXUS_HEALTHCHECK_PROFILE_USER`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`, `ALERT_TO_PHONE_NUMBER`, `ALERT_SMS_WEBHOOK_URL`, `ALERT_SMS_COOLDOWN_MINUTES`, `ALERT_SMS_COOLDOWN_FILE`.

No secret values are reproduced in this evidence record.

---

## Section 4 — Third-Party Separation Notice (clean chain of title)

The following are **third-party open-source packages, API providers, and licensed tools** consumed by Nexus AI. They are **not** original Nexus AI work and confer no ownership over Nexus AI's code, schema, roster, lorebooks, brand, or tier infrastructure.

### 4.1 Third-party open-source dependencies (from `nextjs_space/package.json`)

- **Framework / runtime:** Next.js 16.3.3, React 19.2.8, react-dom 19.2.8, `@next/swc-wasm-nodejs` 16.3.3
- **ORM / auth:** Prisma 6.7.0, `@prisma/client` 6.7.0, next-auth 5.0.0-beta.32, `@auth/prisma-adapter` 2.11.3
- **Supabase:** `@supabase/ssr` ^0.12.7, `@supabase/supabase-js` ^2.117.3
- **fal.ai:** `@fal-ai/client` ^1.11.0
- **UI / styling:** Tailwind CSS 3.4.0, tailwindcss-animate 1.0.7, Radix UI (`@radix-ui/react-*` suite), `@headlessui/react` 2.2.10, `@floating-ui/react` 0.26.0, lucide-react 0.446.0, framer-motion 12.23.12, embla-carousel-react 8.3.0, vaul 1.0.0, sonner 1.5.0, cmdk 1.0.0, class-variance-authority 0.7.0, clsx 2.1.1, tailwind-merge 2.5.2, tailwind-scrollbar-hide 1.1.7, next-themes 0.4.0
- **Data / state / forms:** `@tanstack/react-query` 5.59.0, swr 2.2.4, zustand 5.0.3, jotai 2.10.0, zod 3.25.76, yup 1.3.0, formik 2.4.5, react-hook-form 7.53.0, `@hookform/resolvers` 3.9.0
- **Charts / media / maps:** chart.js 4.4.9, react-chartjs-2 5.3.0, plotly.js 2.35.3, react-plotly.js 2.6.0, recharts 2.15.3, mapbox-gl 1.13.3
- **Storage SDKs:** `@aws-sdk/client-s3` 3.1105.0, `@aws-sdk/s3-request-presigner` 3.1105.0, `@azure/storage-blob` 12.33.0
- **Markdown / content:** react-markdown ^10.1.0, remark-gfm ^4.0.1, marked ^18.0.14, gray-matter 4.0.3, dompurify ^3.4.16
- **Utilities / misc:** stripe ^23.0.0, bcryptjs 2.4.3, jsonwebtoken 9.0.2, date-fns 4.0.0, dayjs 1.11.13, lodash 4.17.21, cookie 1.0.2, csv 6.3.11, webpack 5.99.5, dotenv 16.5.0, server-only ^0.0.1, react-select 5.8.0, react-datepicker 6.1.0, react-day-picker 8.10.1, react-hot-toast 2.4.1, react-intersection-observer 9.8.0, react-resizable-panels 2.1.3, react-use 17.6.0, input-otp 1.2.4, react-is 19.2.8
- **Build / dev tooling (devDependencies):** typescript 5.6.3, tsx 4.20.3, ts-node 10.9.2, eslint 9.33.0, eslint-config-next 16.3.3, `@typescript-eslint/eslint-plugin` 8.18.0, `@typescript-eslint/parser` 8.18.0, eslint-plugin-prettier 5.1.3, eslint-plugin-react-hooks 7.1.1, postcss 8.4.47, autoprefixer 10.4.20, and the `@types/*` type packages

### 4.2 Third-party API providers & external services (not owned)

OpenRouter (LLM routing), Google Gemini, Groq (OpenAI-compatible endpoint), Anthropic, NovelAI (text generation), fal.ai (flux-2 image/scene generation), Supabase (Postgres + storage + pgvector), Vercel (hosting + cron), SubscribeStar.adult (billing), Twilio (SMS alerts), PayPal (legacy billing, replaced), Ollama (local privacy assistant), AWS S3 / Azure Blob (storage SDKs).

### 4.3 Licensed tools

Cursor (AI coding agent), Expo / Capacitor (mobile wrapper — `android-app`), Android SDK / Gradle.

### 4.4 Chain-of-title statement

Every first-party file listed in Section 3 was authored within this repository by the owner, with AI coding agents operating strictly under the owner's direction. Third-party packages and services in this section are consumed under their respective open-source licenses or commercial terms and confer **no** ownership of Nexus AI's original source code, database schema, 50-card open-world roster, lorebooks, brand/UI assets, or subscription/tier infrastructure.
'@

$block = $head + "`r`n" + $ledgerText + "`r`n" + $tail

# ---- Write the standalone Downloads copy (new file) ----
$downloads = 'C:\Users\faith\Downloads\Nexus_AI_Full_Exhaustive_Information_File.md'
if (Test-Path $downloads) {
  $downloads = 'C:\Users\faith\Downloads\Nexus_AI_Full_Exhaustive_Information_File_2026-12-29.md'
}
Set-Content -Path $downloads -Value $block -Encoding UTF8 -NoNewline
Write-Output "WROTE STANDALONE: $downloads"

# ---- Append the identical block to the three synced evidence copies ----
$targets = @(
  'C:\Users\faith\Downloads\nexus_roleplay\NEXUS_AI_PROFESSIONAL_AUDIT_REPORT.md',
  'C:\Users\faith\Documents\NEXUS_AI_PROFESSIONAL_AUDIT_REPORT.md',
  'C:\Users\faith\OneDrive\Documents\NEXUS_AI_PROFESSIONAL_AUDIT_REPORT.md'
)
foreach ($t in $targets) {
  if (Test-Path $t) {
    $before = (Get-Content -Raw $t).Length
    Add-Content -Path $t -Value $block -Encoding UTF8
    $after = (Get-Content -Raw $t).Length
    Write-Output "APPENDED: $t  ($before -> $after bytes)"
  } else {
    Write-Output "MISSING (skipped): $t"
  }
}
Write-Output "BLOCK LENGTH: $($block.Length) chars"
