/**
 * Official Nexus AI open-world SFW card seeder (50 cards).
 *
 * Portrait pipeline matches production Nexus cards:
 *   provider: fal.ai
 *   model: fal-ai/flux-2
 *   style: OFFICIAL_PORTRAIT_STYLE (2.5D/3D semi-realistic waist-up/bust)
 * OpenRouter/OpenAI gpt-image / DALL-E are NOT used for portraits anywhere in this repo.
 *
 * From nextjs_space:
 *   npx tsx --require dotenv/config scripts/seed-nexus-official-cards.ts --check
 *   npx tsx --require dotenv/config scripts/seed-nexus-official-cards.ts --test-portraits
 *   npx tsx --require dotenv/config scripts/seed-nexus-official-cards.ts --from 1 --to 5
 *   npx tsx --require dotenv/config scripts/seed-nexus-official-cards.ts --resume
 *
 * Progress: data/official-seed-progress.json (resumable).
 * Portraits upload to Supabase Storage bucket `card-images`.
 */
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { createHash } from 'crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { PrismaClient } from '@prisma/client';
import { fal } from '@fal-ai/client';
import { config as loadEnv } from 'dotenv';
import {
  OFFICIAL_OPENWORLD_CARDS,
  OFFICIAL_PORTRAIT_NEGATIVE,
  OPEN_WORLD_SANDBOX_POLICY,
  assertOfficialOpenworldRoster,
  buildOfficialBio,
  buildOfficialCreatorNotes,
  buildOfficialDefinition,
  buildOfficialExampleDialogue,
  buildOfficialFirstMessage,
  buildOfficialImagePrompt,
  buildOfficialScenario,
  buildOfficialSystemPrompt,
  type OfficialSeedCard,
} from '../src/config/official-openworld-roster';
import { rateCharacterContent, isPlayStoreSafe } from '../lib/content-rating';

loadEnv({ path: path.join(process.cwd(), '.env') });
loadEnv({ path: path.join(process.cwd(), '.env.local'), override: true });

const NEXUS_USERNAME = 'nexusai';
const NEXUS_EMAIL = 'nexusai@localhost';
const NEXUS_DISPLAY = 'Nexus AI';
const FAL_TEXT_MODEL = 'fal-ai/flux-2';
const CARD_IMAGES_BUCKET = 'card-images';
const BATCH_DEFAULT = 5;
const DELAY_MS = 2_500;
const MAX_RETRIES = 5;

type Args = {
  check: boolean;
  testPortraits: boolean;
  textOnly: boolean;
  skipCloud: boolean;
  resume: boolean;
  from: number;
  to: number;
  batchSize: number;
};

type ProgressFile = {
  updatedAt: string;
  completed: Record<string, {
    name: string;
    avatarUrl: string;
    prismaId: string;
    at: string;
  }>;
  testPortraits?: Array<{ name: string; url: string; at: string }>;
};

function parseArgs(argv: string[]): Args {
  const getNum = (flag: string, fallback: number) => {
    const i = argv.indexOf(flag);
    if (i < 0) return fallback;
    const n = Number(argv[i + 1]);
    return Number.isFinite(n) ? n : fallback;
  };
  const from = Math.max(1, getNum('--from', 1));
  const batchSize = Math.max(1, getNum('--batch-size', BATCH_DEFAULT));
  const toFlag = argv.includes('--to') ? getNum('--to', 50) : Math.min(50, from + batchSize - 1);
  return {
    check: argv.includes('--check'),
    testPortraits: argv.includes('--test-portraits'),
    textOnly: argv.includes('--text-only'),
    skipCloud: argv.includes('--skip-cloud'),
    resume: argv.includes('--resume'),
    from,
    to: Math.min(50, Math.max(from, toFlag)),
    batchSize,
  };
}

function appRoot(): string {
  const here = process.cwd();
  if (fs.existsSync(path.join(here, 'prisma', 'schema.prisma'))) return here;
  const nested = path.join(here, 'nextjs_space');
  if (fs.existsSync(path.join(nested, 'prisma', 'schema.prisma'))) return nested;
  return here;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function hashUserId(userId: string): string {
  return createHash('sha256').update(String(userId)).digest('hex');
}

function progressPath(): string {
  return path.join(process.cwd(), 'data', 'official-seed-progress.json');
}

async function readProgress(): Promise<ProgressFile> {
  try {
    return JSON.parse(await fsp.readFile(progressPath(), 'utf8')) as ProgressFile;
  } catch {
    return { updatedAt: new Date().toISOString(), completed: {} };
  }
}

async function writeProgress(data: ProgressFile): Promise<void> {
  await fsp.mkdir(path.dirname(progressPath()), { recursive: true });
  data.updatedAt = new Date().toISOString();
  await fsp.writeFile(progressPath(), JSON.stringify(data, null, 2));
}

function assertCardSafe(card: OfficialSeedCard): void {
  const bio = buildOfficialBio(card);
  const definition = buildOfficialDefinition(card);
  const scenario = buildOfficialScenario(card);
  const first = buildOfficialFirstMessage(card);
  const rating = rateCharacterContent({
    name: card.name,
    title: card.title,
    summary: bio,
    personality: definition,
    scenario,
    initialMessage: first,
    exampleDialogue: buildOfficialExampleDialogue(card),
    creatorNotes: buildOfficialCreatorNotes(card),
    systemPrompt: buildOfficialSystemPrompt(card),
    tags: card.tags,
    attire: card.attire,
  });
  if (rating.isNsfw) {
    throw new Error(`Official card ${card.name} failed content rating: ${rating.reasons.join('; ')}`);
  }
  if (!isPlayStoreSafe(bio, definition, scenario, first, card.attire)) {
    throw new Error(`Official card ${card.name} failed playStoreSafe checks`);
  }
  if (!definition.includes('OPEN-WORLD SANDBOX POLICY') || !scenario.includes('complete freedom')) {
    throw new Error(`Official card ${card.name} missing open-world policy text`);
  }
  if (/<[^>]+>|\[\d+\]|&nbsp;/i.test(`${bio}${definition}${scenario}${first}`)) {
    throw new Error(`Official card ${card.name} contains HTML/citation artifacts`);
  }
}

async function nexusSystemUserId(prisma: PrismaClient): Promise<{ id: string; email: string }> {
  // Prefer email, then username — avoid full-row updates (schema/DB drift on optional columns).
  const existing =
    (await prisma.user.findUnique({ where: { email: NEXUS_EMAIL }, select: { id: true, email: true } }).catch(() => null))
    || (await prisma.user.findFirst({ where: { username: NEXUS_USERNAME }, select: { id: true, email: true } }).catch(() => null));
  if (existing) return { id: existing.id, email: existing.email || NEXUS_EMAIL };

  try {
    const created = await prisma.user.create({
      data: {
        email: NEXUS_EMAIL,
        username: NEXUS_USERNAME,
        displayName: NEXUS_DISPLAY,
        name: NEXUS_DISPLAY,
        bio: 'Platform profile for Nexus AI character cards.',
        termsAcceptedAt: new Date(),
        termsAccepted: true,
      },
      select: { id: true, email: true },
    });
    return { id: created.id, email: created.email };
  } catch (err) {
    const again = await prisma.user.findFirst({
      where: { OR: [{ email: NEXUS_EMAIL }, { username: NEXUS_USERNAME }] },
      select: { id: true, email: true },
    });
    if (again) return { id: again.id, email: again.email || NEXUS_EMAIL };
    throw err;
  }
}

function supabaseAdmin(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || process.env.SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function ensureCardImagesBucket(admin: SupabaseClient): Promise<void> {
  const existing = await admin.storage.getBucket(CARD_IMAGES_BUCKET);
  if (existing.error || !existing.data) {
    const created = await admin.storage.createBucket(CARD_IMAGES_BUCKET, {
      public: true,
      fileSizeLimit: 20 * 1024 * 1024,
      allowedMimeTypes: ['image/png', 'image/jpeg', 'image/webp'],
    });
    if (created.error && !/already exists/i.test(created.error.message)) {
      throw created.error;
    }
  }
}

function isRateLimitError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /429|rate.?limit|too many requests|timeout|ECONNRESET|503|502/i.test(message);
}

async function withBackoff<T>(label: string, run: () => Promise<T>): Promise<T> {
  let last: unknown;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      return await run();
    } catch (err) {
      last = err;
      if (!isRateLimitError(err) || attempt === MAX_RETRIES - 1) throw err;
      const wait = Math.min(60_000, 1_000 * 2 ** attempt);
      console.warn(`  ${label} rate-limit/transient — backoff ${wait}ms (attempt ${attempt + 1}/${MAX_RETRIES})`);
      await sleep(wait);
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

async function generateFalPortrait(prompt: string, userHash: string): Promise<string> {
  const key = process.env.FAL_KEY?.trim();
  if (!key) {
    throw new Error(
      'FAL_KEY is not configured. Nexus portraits use fal-ai/flux-2 (not OpenRouter/OpenAI image APIs). Add FAL_KEY to nextjs_space/.env then re-run --test-portraits.',
    );
  }
  fal.config({ credentials: key });
  return withBackoff('fal.ai', async () => {
    const result = await fal.subscribe(FAL_TEXT_MODEL, {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      input: {
        prompt: `${prompt}. Strict anti-same-face: vary bone structure and features from all prior Nexus portraits. Negative cues to avoid: ${OFFICIAL_PORTRAIT_NEGATIVE}`,
        guidance_scale: 3.5,
        num_inference_steps: 28,
        image_size: { width: 1024, height: 1024 },
        num_images: 1,
        enable_safety_checker: true,
        output_format: 'png',
        user: userHash.slice(0, 256),
      } as any,
      logs: false,
    });
    const url = (result.data as { images?: Array<{ url?: string }> })?.images?.[0]?.url;
    if (!url) throw new Error('fal.ai returned no image');
    return url;
  });
}

async function uploadPortraitToSupabase(opts: {
  falImageUrl: string;
  ownerId: string;
  stem: string;
}): Promise<string> {
  const admin = supabaseAdmin();
  if (!admin) throw new Error('Supabase storage requires NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY');
  await ensureCardImagesBucket(admin);

  const res = await fetch(opts.falImageUrl, { signal: AbortSignal.timeout(45_000) });
  if (!res.ok) throw new Error(`Failed to download fal image (${res.status})`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (!bytes.length) throw new Error('Empty fal image download');

  const objectPath = `cards/${opts.ownerId}/official/${opts.stem}-${Date.now()}.png`;
  const uploaded = await admin.storage.from(CARD_IMAGES_BUCKET).upload(objectPath, bytes, {
    contentType: 'image/png',
    upsert: true,
  });
  if (uploaded.error) throw uploaded.error;
  const pub = admin.storage.from(CARD_IMAGES_BUCKET).getPublicUrl(uploaded.data.path);
  if (!pub.data.publicUrl) throw new Error('Supabase did not return a public URL');
  return pub.data.publicUrl;
}

async function upsertSupabaseCharacter(opts: {
  character: {
    id: string;
    name: string;
    title: string;
    summary: string;
    personality: string;
    scenario: string;
    initialMessage: string;
    tags: string;
    avatar: string;
    visibility: string;
  };
  ownerLocalId: string;
}): Promise<void> {
  const admin = supabaseAdmin();
  if (!admin) {
    console.warn('  Supabase not configured — skipping cloud upsert');
    return;
  }
  await admin.from('profiles').upsert({ id: opts.ownerLocalId }, { onConflict: 'id' });
  const row = {
    local_id: opts.character.id,
    user_id: opts.ownerLocalId,
    name: opts.character.name,
    title: opts.character.title,
    summary: opts.character.summary,
    personality: opts.character.personality,
    scenario: opts.character.scenario,
    greeting: opts.character.initialMessage,
    tags: opts.character.tags,
    avatar: opts.character.avatar,
    nsfw: false,
    visibility: opts.character.visibility,
    updated_at: new Date().toISOString(),
  };
  const first = await admin.from('characters').upsert(row, { onConflict: 'local_id' }).select('local_id,avatar,greeting');
  if (first.error) throw new Error(`Supabase characters upsert failed: ${first.error.message}`);
  const stored = first.data?.[0];
  if (!stored?.avatar) throw new Error('Supabase upsert missing avatar_url binding');
}

function buildCharacterData(card: OfficialSeedCard, avatar: string, ownerId: string) {
  const summary = buildOfficialBio(card);
  const personality = buildOfficialDefinition(card);
  return {
    name: card.name,
    title: card.title,
    summary,
    personality,
    scenario: buildOfficialScenario(card),
    initialMessage: buildOfficialFirstMessage(card),
    exampleDialogue: buildOfficialExampleDialogue(card),
    customRules: JSON.stringify({
      openWorld: true,
      sandboxPolicy: OPEN_WORLD_SANDBOX_POLICY,
      genre: card.genre,
      nsfw: false,
    }),
    systemPrompt: buildOfficialSystemPrompt(card),
    creatorNotes: buildOfficialCreatorNotes(card),
    tags: card.tags,
    avatar,
    nsfw: false,
    creator: NEXUS_DISPLAY,
    ownerId,
    visibility: 'PUBLIC' as const,
    moderated: false,
  };
}

async function renderAndUpload(card: OfficialSeedCard, ownerId: string): Promise<string> {
  const stem = `${String(card.batchIndex).padStart(3, '0')}-${card.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
  const prompt = buildOfficialImagePrompt(card);
  const falUrl = await generateFalPortrait(prompt, hashUserId(ownerId));
  return uploadPortraitToSupabase({ falImageUrl: falUrl, ownerId, stem });
}

async function loadExistingNames(prisma: PrismaClient, ownerId: string): Promise<Set<string>> {
  const rows = await prisma.character.findMany({
    where: {
      OR: [
        { ownerId },
        { creator: NEXUS_DISPLAY },
        { creator: 'NexusAI' },
        { id: { startsWith: 'nexus-' } },
      ],
    },
    select: { name: true },
  });
  return new Set(rows.map((r) => r.name.toLowerCase()));
}

async function runTestPortraits(prisma: PrismaClient): Promise<void> {
  const owner = await nexusSystemUserId(prisma);
  const sample = OFFICIAL_OPENWORLD_CARDS.slice(0, 3);
  for (const card of sample) assertCardSafe(card);

  console.log('Image provider: fal.ai');
  console.log(`Model slug: ${FAL_TEXT_MODEL}`);
  console.log('Style lock: OFFICIAL_PORTRAIT_STYLE (shared 2.5D/3D look; UNIQUE face/skin/traits per card)');
  console.log('Naming: modern genres = real-world names; high_fantasy/isekai = Celtic/Welsh/Norse only');
  console.log('Generating 3 TEST portraits only — no card publish. Review URLs before running the remaining 47.\n');

  const progress = await readProgress();
  progress.testPortraits = [];

  for (const card of sample) {
    console.log(`[test ${card.batchIndex}/3] ${card.genre} · ${card.name}`);
    const url = await renderAndUpload(card, owner.id);
    progress.testPortraits.push({ name: card.name, url, at: new Date().toISOString() });
    await writeProgress(progress);
    console.log(`  OK  ${url}`);
    await sleep(DELAY_MS);
  }

  console.log('\n========== STYLE-LOCK TEST PORTRAIT URLs ==========');
  for (const row of progress.testPortraits) {
    console.log(`${row.name}\n  ${row.url}`);
  }
  console.log('===================================================');
  console.log('Reply with visual confirmation to continue the remaining 47 cards.');
}

async function runBatch(prisma: PrismaClient, args: Args): Promise<void> {
  const owner = await nexusSystemUserId(prisma);
  const existing = await loadExistingNames(prisma, owner.id);
  assertOfficialOpenworldRoster(existing);

  const progress = await readProgress();
  const slice = OFFICIAL_OPENWORLD_CARDS.filter((c) => c.batchIndex >= args.from && c.batchIndex <= args.to);
  let done = 0;

  for (let i = 0; i < slice.length; i += args.batchSize) {
    const chunk = slice.slice(i, i + args.batchSize);
    console.log(`\n-- chunk ${Math.floor(i / args.batchSize) + 1}: cards ${chunk[0].batchIndex}–${chunk[chunk.length - 1].batchIndex} --`);

    for (const card of chunk) {
      if (args.resume && progress.completed[card.id]?.avatarUrl) {
        console.log(`[${card.batchIndex}/50] SKIP (resume) ${card.name}`);
        continue;
      }
      console.log(`[${card.batchIndex}/50] ${card.genre} · ${card.name}`);
      assertCardSafe(card);

      let avatar: string | null = progress.completed[card.id]?.avatarUrl ?? null;
      if (!args.textOnly) {
        avatar = await renderAndUpload(card, owner.id);
      }
      if (!avatar) throw new Error(`Refusing to publish ${card.name} without avatar_url`);

      const data = buildCharacterData(card, avatar, owner.id);
      await prisma.character.upsert({
        where: { id: card.id },
        update: data,
        create: { id: card.id, ...data },
      });

      if (!args.skipCloud) {
        await upsertSupabaseCharacter({
          character: {
            id: card.id,
            name: data.name,
            title: data.title,
            summary: data.summary,
            personality: data.personality,
            scenario: data.scenario,
            initialMessage: data.initialMessage,
            tags: data.tags,
            avatar: data.avatar,
            visibility: data.visibility,
          },
          ownerLocalId: owner.id,
        });
      }

      progress.completed[card.id] = {
        name: card.name,
        avatarUrl: avatar,
        prismaId: card.id,
        at: new Date().toISOString(),
      };
      await writeProgress(progress);
      done += 1;
      console.log(`  upserted ${card.id} · avatar bound`);
      await sleep(DELAY_MS);
    }
  }

  console.log(`\nFinished official open-world batch slice: ${done} cards written (${args.from}–${args.to}).`);
}

async function main(): Promise<void> {
  process.chdir(appRoot());
  const args = parseArgs(process.argv.slice(2));
  const prisma = new PrismaClient();

  try {
    if (args.check || args.testPortraits || (!args.textOnly && args.from >= 1)) {
      // Warm assert with live names when DB is available.
      try {
        const owner = await nexusSystemUserId(prisma);
        const existing = await loadExistingNames(prisma, owner.id);
        assertOfficialOpenworldRoster(existing);
      } catch (err) {
        if (args.check) throw err;
        assertOfficialOpenworldRoster();
        console.warn(`Live-name collision check skipped: ${err instanceof Error ? err.message : err}`);
      }
    } else {
      assertOfficialOpenworldRoster();
    }

    for (const card of OFFICIAL_OPENWORLD_CARDS) assertCardSafe(card);

    if (args.check) {
      console.log(`Official open-world roster OK: ${OFFICIAL_OPENWORLD_CARDS.length} cards.`);
      console.log('Mix: superhero=15, high_fantasy=7, isekai=7, cyberpunk=7, slice_of_life=7, academy=7');
      console.log(`Portrait engine: fal-ai/flux-2 (FAL_KEY ${process.env.FAL_KEY?.trim() ? 'SET' : 'MISSING'})`);
      console.log(`Would process [${args.from}–${args.to}] in batches of ${args.batchSize}.`);
      console.log(OFFICIAL_OPENWORLD_CARDS.map((c) => `${c.batchIndex}. ${c.genre} · ${c.name}`).join('\n'));
      return;
    }

    if (args.testPortraits) {
      await runTestPortraits(prisma);
      return;
    }

    await runBatch(prisma, args);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
