import 'server-only';
import { createHash } from 'crypto';
import dns from 'dns/promises';
import { readFile } from 'fs/promises';
import net from 'net';
import path from 'path';
import { after } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { GRID_COVER_FOLDER, cleanCoverUrl, coverSource, type GridCoverFields } from '@/lib/grid-cover';
import { inspectCover, moderationSample, renderGridCover } from '@/lib/grid-cover-render';
import { savePublicUpload } from '@/lib/local-upload';
import { supabaseAdmin } from '@/lib/supabase/admin';
import {
  VLM_MODERATION_PROMPT, moderatePersonaImage, parseModerationReply, type ImageModerationResult,
} from '@/lib/vision/image-moderation';
import { configuredVlmModel, resolveOpenRouterKey } from '@/lib/vision/vlm';

/**
 * Pre-rendered 2:3 covers for browse-grid cards.
 *
 * Records are keyed by the original image address, so the original on the card is
 * never changed and a replaced cover can never show an old copy.
 */

const BUCKET = 'card-images';
const MAX_BYTES = 20 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;
const RETRY_BROKEN_MS = 6 * 60 * 60_000;
const RETRY_PENDING_MS = 60 * 60_000;

/**
 * ready: `url` holds the 2:3 copy. native: the original is already 2:3 or animated.
 * broken: missing or unreadable. held: kept out for review. pending: retry later.
 */
export type CoverStatus = 'ready' | 'native' | 'broken' | 'held' | 'pending';

export interface CoverRecord {
  sourceKey: string;
  status: CoverStatus;
  url: string;
  mode: string;
  detail: string;
  updatedAt: Date;
}

export interface CoverCard {
  avatar?: string | null;
  banner?: string | null;
  nsfw?: boolean | null;
  moderated?: boolean | null;
}

// Pooled connections can lose their search_path, so raw SQL names the schema.
function schemaName(): string {
  try {
    const s = new URL(process.env.DATABASE_URL ?? '').searchParams.get('schema') ?? '';
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(s) ? s : 'public';
  } catch {
    return 'public';
  }
}
const TABLE_NAME = `"${schemaName()}"."GridCover"`;
const TABLE = Prisma.raw(TABLE_NAME);

// Mirrors supabase/migrations/20261230160000_grid_cover.sql. One statement per call.
const TABLE_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS ${TABLE_NAME} (
    "sourceKey" text PRIMARY KEY,
    "status" text NOT NULL,
    "url" text NOT NULL DEFAULT '',
    "mode" text NOT NULL DEFAULT '',
    "detail" text NOT NULL DEFAULT '',
    "updatedAt" timestamp(3) NOT NULL DEFAULT now()
  )`,
  `ALTER TABLE ${TABLE_NAME} ENABLE ROW LEVEL SECURITY`,
];

let tableReady: Promise<void> | null = null;

function ensureTable(): Promise<void> {
  tableReady ??= (async () => {
    const [{ found }] = await prisma.$queryRaw<{ found: string | null }[]>`SELECT to_regclass(${TABLE_NAME}::text)::text AS found`;
    if (found) return;
    for (const statement of TABLE_STATEMENTS) await prisma.$executeRawUnsafe(statement);
  })().catch((err) => {
    tableReady = null;
    throw err;
  });
  return tableReady;
}

export const coverKey = (src: string) => createHash('sha256').update(src).digest('hex').slice(0, 40);

export async function readCoverRecords(sources: string[]): Promise<Map<string, CoverRecord>> {
  const keys = [...new Set(sources.filter(Boolean).map(coverKey))];
  if (!keys.length) return new Map();
  await ensureTable();
  const rows = await prisma.$queryRaw<CoverRecord[]>`
    SELECT "sourceKey", "status", "url", "mode", "detail", "updatedAt" FROM ${TABLE} WHERE "sourceKey" = ANY(${keys}::text[])`;
  return new Map(rows.map((r) => [r.sourceKey, r]));
}

async function writeRecord(src: string, status: CoverStatus, fields: { url?: string; mode?: string; detail?: string } = {}, overrideHold = false): Promise<CoverRecord> {
  await ensureTable();
  const record: CoverRecord = { sourceKey: coverKey(src), status, url: fields.url ?? '', mode: fields.mode ?? '', detail: (fields.detail ?? '').slice(0, 200), updatedAt: new Date() };
  await prisma.$executeRaw`
    INSERT INTO ${TABLE} AS g ("sourceKey", "status", "url", "mode", "detail", "updatedAt")
    VALUES (${record.sourceKey}, ${record.status}, ${record.url}, ${record.mode}, ${record.detail}, ${record.updatedAt})
    ON CONFLICT ("sourceKey") DO UPDATE SET
      "status" = EXCLUDED."status", "url" = EXCLUDED."url", "mode" = EXCLUDED."mode",
      "detail" = EXCLUDED."detail", "updatedAt" = EXCLUDED."updatedAt"
    WHERE g."status" <> 'held' OR ${overrideHold}`;
  return record;
}

/** Keeps a cover out of the pipeline until someone releases it. */
export async function holdCover(src: string, detail = 'held for review'): Promise<void> {
  const clean = cleanCoverUrl(src);
  if (clean) await writeRecord(clean, 'held', { detail }, true);
}

export async function releaseCover(src: string): Promise<void> {
  const clean = cleanCoverUrl(src);
  if (clean) await writeRecord(clean, 'pending', { detail: 'released' }, true);
}

export function needsWork(record: CoverRecord | undefined, now = Date.now()): boolean {
  if (!record) return true;
  const age = now - new Date(record.updatedAt).getTime();
  if (record.status === 'broken') return age > RETRY_BROKEN_MS;
  if (record.status === 'pending') return age > RETRY_PENDING_MS;
  return false;
}

// ---- Loading ----

type Loaded = { kind: 'ok'; buf: Buffer } | { kind: 'broken' | 'retry'; reason: string };

function isPrivateIp(ip: string): boolean {
  const v = ip.toLowerCase();
  if (net.isIPv4(v)) {
    const [a, b, c] = v.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || (b === 0 && c === 0))) || (a === 198 && (b === 18 || b === 19));
  }
  // Only global unicast IPv6 is allowed, which excludes mapped and local addresses.
  return !/^[23]/.test(v) || v.startsWith('2002:') || v.startsWith('2001:0:') || v.startsWith('2001::');
}

function siteOrigin(): string {
  const configured = (process.env.NEXUS_HEALTHCHECK_BASE_URL || '').trim();
  if (configured) return configured.replace(/\/$/, '');
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  return vercel ? `https://${vercel}` : 'https://www.nexusairoleplay.com';
}

async function readBody(res: Response): Promise<Buffer | null> {
  if (Number(res.headers.get('content-length') ?? 0) > MAX_BYTES) return null;
  if (!res.body) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let size = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) { await reader.cancel(); return null; }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

async function fetchRemote(raw: string): Promise<Loaded> {
  try {
    let url = new URL(raw);
    for (let hop = 0; hop < 4; hop++) {
      if (url.protocol !== 'https:' && url.protocol !== 'http:') return { kind: 'broken', reason: 'unsupported address' };
      if (url.port && url.port !== '443' && url.port !== '80') return { kind: 'retry', reason: 'non-standard port' };
      const host = url.hostname.replace(/^\[|\]$/g, '');
      const addrs = await dns.lookup(host, { all: true }).catch((err: NodeJS.ErrnoException) => err);
      if (!Array.isArray(addrs)) return { kind: addrs.code === 'ENOTFOUND' ? 'broken' : 'retry', reason: `cannot resolve ${host}` };
      if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) return { kind: 'retry', reason: 'private address' };
      const res = await fetch(url, {
        redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: { Accept: 'image/*', 'User-Agent': 'NexusAI cover pipeline' },
      });
      const location = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && location) {
        await res.body?.cancel();
        url = new URL(location, url);
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel();
        // Supabase answers 400 for a missing object.
        const gone = res.status === 400 || res.status === 404 || res.status === 410;
        return { kind: gone ? 'broken' : 'retry', reason: `HTTP ${res.status}` };
      }
      const buf = await readBody(res);
      if (!buf) return { kind: 'retry', reason: 'image larger than 20 MB' };
      return buf.length ? { kind: 'ok', buf } : { kind: 'broken', reason: 'empty file' };
    }
    return { kind: 'retry', reason: 'too many redirects' };
  } catch (err) {
    return { kind: 'retry', reason: err instanceof Error ? err.message.slice(0, 120) : 'fetch failed' };
  }
}

export async function loadCover(src: string): Promise<Loaded> {
  if (src.startsWith('data:')) {
    const buf = Buffer.from(src.slice(src.indexOf(',') + 1), 'base64');
    return buf.length > MAX_BYTES ? { kind: 'retry', reason: 'image larger than 20 MB' } : { kind: 'ok', buf };
  }
  if (!src.startsWith('/')) return fetchRemote(src);
  let pathname: string;
  try { pathname = decodeURIComponent(src.split(/[?#]/)[0]); } catch { return { kind: 'broken', reason: 'malformed path' }; }
  if (!/^\/(uploads|nexus_assets|media)\//.test(pathname) || pathname.split('/').includes('..') || pathname.includes('\\')) {
    return { kind: 'retry', reason: 'path outside public media' };
  }
  const root = path.resolve(/*turbopackIgnore: true*/ process.cwd(), 'public');
  const file = path.resolve(/*turbopackIgnore: true*/ root, `.${pathname}`);
  if (!file.startsWith(root + path.sep)) return { kind: 'broken', reason: 'malformed path' };
  try {
    return { kind: 'ok', buf: await readFile(/*turbopackIgnore: true*/ file) };
  } catch {
    // Serverless functions do not bundle public media, so read it from the site.
    return fetchRemote(siteOrigin() + src);
  }
}

// ---- Moderation ----

async function moderate(sample: string): Promise<ImageModerationResult> {
  const falKey = process.env.FAL_KEY?.trim();
  if (!falKey || await resolveOpenRouterKey()) return moderatePersonaImage(sample);
  // Without an OpenRouter key, reach the same model through fal's OpenRouter router.
  try {
    const res = await fetch('https://fal.run/openrouter/router/vision', {
      method: 'POST',
      signal: AbortSignal.timeout(45_000),
      headers: { 'Content-Type': 'application/json', Authorization: `Key ${falKey}` },
      body: JSON.stringify({
        model: configuredVlmModel(),
        system_prompt: VLM_MODERATION_PROMPT,
        prompt: 'Moderate this persona/character image. Apply the multi-signal underage rule and SFW/NSFW visual nudity rules. Return JSON only.',
        image_urls: [sample],
        temperature: 0,
        max_tokens: 500,
      }),
    });
    if (!res.ok) return parseModerationReply('');
    const out = String((await res.json())?.output ?? '');
    if (!/"is_underage_or_childlike"\s*:\s*(true|false)/.test(out) || !/"has_visual_nudity"\s*:\s*(true|false)/.test(out)) return parseModerationReply('');
    return parseModerationReply(out);
  } catch {
    return parseModerationReply('');
  }
}

/** Why a derivative must not be made, or '' when it may. */
function holdReason(v: ImageModerationResult, nsfw: boolean, strict: boolean): string {
  if (v.isUnderageOrChildlike) return 'moderation: underage';
  const axes = [v.facialMaturity, v.bodyMaturity, v.overallPresentation];
  if (axes.includes('childlike') || (strict && axes.some((a) => a !== 'adult'))) return `moderation: maturity ${axes.join('/')}`;
  if (!nsfw && v.hasVisualNudity) return 'moderation: nudity on SFW card';
  return '';
}

// ---- Storing ----

async function storeDerivative(key: string, bytes: Buffer): Promise<string> {
  // The content hash in the name lets the file be cached forever.
  const name = `${key}-${createHash('sha256').update(bytes).digest('hex').slice(0, 10)}.webp`;
  const admin = supabaseAdmin();
  if (!admin) {
    if (process.env.VERCEL) throw new Error('Supabase storage is not configured');
    return savePublicUpload(`grid-${name}`, bytes, 'image/webp');
  }
  const bucket = admin.storage.from(BUCKET);
  const { data, error } = await bucket.upload(`${GRID_COVER_FOLDER}/${name}`, bytes, { contentType: 'image/webp', cacheControl: '31536000', upsert: true });
  if (error) throw new Error(`upload failed: ${error.message}`);
  return bucket.getPublicUrl(data.path).data.publicUrl;
}

export interface NormalizeOptions {
  nsfw?: boolean;
  /** Verdict the save route already obtained for this image. */
  verdict?: ImageModerationResult | null;
  /** Backfills also hold covers whose maturity the moderator is unsure about. */
  strict?: boolean;
  /** Rebuild even when a finished record exists. Holds still apply. */
  force?: boolean;
  /** Inspect and render without writing anything. */
  dryRun?: boolean;
}

export interface NormalizeResult {
  status: CoverStatus;
  detail: string;
  url?: string;
  mode?: string;
  skipped?: boolean;
  bytes?: Buffer;
}

const inFlight = new Map<string, Promise<NormalizeResult>>();

export function normalizeCover(src: string, opts: NormalizeOptions = {}): Promise<NormalizeResult> {
  const running = inFlight.get(src);
  if (running) return running;
  const job = runNormalize(src, opts).finally(() => inFlight.delete(src));
  inFlight.set(src, job);
  return job;
}

async function runNormalize(src: string, opts: NormalizeOptions): Promise<NormalizeResult> {
  const existing = (await readCoverRecords([src])).get(coverKey(src));
  if (existing && (existing.status === 'held' || (!opts.force && !needsWork(existing)))) {
    return { status: existing.status, detail: existing.detail, url: existing.url, mode: existing.mode, skipped: true };
  }
  const finish = async (status: CoverStatus, fields: { url?: string; mode?: string; detail: string; bytes?: Buffer }): Promise<NormalizeResult> => {
    // A failed rebuild keeps the copy that already works.
    if (!opts.dryRun && !(status === 'pending' && existing?.status === 'ready')) await writeRecord(src, status, fields);
    return { status, ...fields };
  };
  try {
    const loaded = await loadCover(src);
    if (loaded.kind !== 'ok') return await finish(loaded.kind === 'broken' ? 'broken' : 'pending', { detail: loaded.reason });
    const info = await inspectCover(loaded.buf);
    if (!info.ok) return await finish('broken', { detail: info.reason });
    const size = `${info.width}x${info.height}`;
    if (info.plan === 'native') return await finish('native', { detail: size });
    if (info.animated) return await finish('native', { mode: 'animated', detail: `${size} animated` });
    if (opts.dryRun) {
      const out = await renderGridCover(loaded.buf, info.width, info.height);
      return { status: 'ready', mode: out.mode, detail: size, bytes: out.bytes };
    }
    let verdict = opts.verdict && !opts.verdict.unavailable ? opts.verdict : null;
    if (!verdict) {
      const sample = await moderationSample(loaded.buf);
      verdict = await moderate(sample);
      if (verdict.unavailable && opts.strict) verdict = await moderate(sample);
    }
    if (verdict.unavailable) return await finish('pending', { detail: `${size} moderation unavailable` });
    const held = holdReason(verdict, opts.nsfw === true, opts.strict === true);
    if (held) return await finish('held', { detail: held });
    const out = await renderGridCover(loaded.buf, info.width, info.height);
    const url = await storeDerivative(coverKey(src), out.bytes);
    return await finish('ready', { url, mode: out.mode, detail: size });
  } catch (err) {
    const detail = err instanceof Error ? err.message.slice(0, 160) : 'render failed';
    console.warn('[grid-cover] normalize failed:', detail);
    return finish('pending', { detail }).catch(() => ({ status: 'pending' as const, detail }));
  }
}

/** Normalizes a card's cover, moving on to the banner when the avatar is broken. */
export async function normalizeCardCover(card: CoverCard, opts: NormalizeOptions = {}): Promise<NormalizeResult | null> {
  if (card.moderated) return null;
  const avatar = cleanCoverUrl(card.avatar);
  const banner = cleanCoverUrl(card.banner);
  const nsfw = card.nsfw === true;
  let result: NormalizeResult | null = null;
  if (avatar) result = await normalizeCover(avatar, { ...opts, nsfw });
  // The save route's verdict covers the avatar only.
  if (banner && banner !== avatar && (!result || result.status === 'broken')) {
    result = await normalizeCover(banner, { ...opts, nsfw, verdict: null });
  }
  return result;
}

// ---- Serving ----

export function gridCoverFields(card: CoverCard, records: Map<string, CoverRecord>): GridCoverFields {
  const brokenCovers: string[] = [];
  for (const src of new Set([cleanCoverUrl(card.avatar), cleanCoverUrl(card.banner)])) {
    if (!src) continue;
    const record = records.get(coverKey(src));
    if (record?.status === 'broken') { brokenCovers.push(src); continue; }
    const gridCover = record?.status === 'ready' && !card.moderated ? record.url : null;
    return { gridCover, ...(brokenCovers.length ? { brokenCovers } : {}) };
  }
  return { gridCover: null, ...(brokenCovers.length ? { brokenCovers } : {}) };
}

function later(task: () => Promise<unknown>): void {
  const run = async () => {
    try { await task(); } catch (err) { console.warn('[grid-cover] background work failed:', err instanceof Error ? err.message : err); }
  };
  try {
    after(run);
  } catch {
    void run();
  }
}

/** Ingest hook for save routes. Runs after the response and never fails the save. */
export function scheduleGridCover(card: CoverCard, verdict?: ImageModerationResult | null): void {
  if (card.moderated || !coverSource(card)) return;
  void later(() => normalizeCardCover(card, { verdict }));
}

let catchingUp = false;
let lastCatchUp = 0;
const CATCH_UP_BATCH = 3;
const CATCH_UP_GAP_MS = 30_000;

/**
 * Adds `gridCover` to listed cards. Covers that arrived another way (cloud sync,
 * seed scripts) are filled in a few at a time after the response.
 */
export async function withGridCovers<T extends CoverCard>(cards: T[]): Promise<(T & GridCoverFields)[]> {
  let records: Map<string, CoverRecord>;
  try {
    records = await readCoverRecords(cards.flatMap((c) => [cleanCoverUrl(c.avatar), cleanCoverUrl(c.banner)]));
  } catch (err) {
    console.warn('[grid-cover] lookup failed:', err instanceof Error ? err.message.slice(0, 160) : err);
    return cards;
  }
  if (!catchingUp && Date.now() - lastCatchUp > CATCH_UP_GAP_MS) {
    const todo = cards.filter((c) => {
      if (c.moderated) return false;
      const first = coverSource(c);
      if (!first) return false;
      const record = records.get(coverKey(first));
      if (needsWork(record)) return true;
      const banner = cleanCoverUrl(c.banner);
      return record?.status === 'broken' && !!banner && banner !== first && needsWork(records.get(coverKey(banner)));
    }).slice(0, CATCH_UP_BATCH);
    if (todo.length) {
      catchingUp = true;
      lastCatchUp = Date.now();
      void later(async () => {
        try {
          for (const card of todo) await normalizeCardCover(card, { strict: true });
        } finally {
          catchingUp = false;
        }
      });
    }
  }
  return cards.map((c) => ({ ...c, ...gridCoverFields(c, records) }));
}
