/**
 * Finds card covers that the old upload cropper center-cropped and points them
 * at a pixel-verified, fuller copy of the same picture.
 *
 * From nextjs_space:
 *   npm run covers:audit
 *   npm run covers:restore
 *   npm run covers:restore -- --only=<id>,<id>
 *
 * Dry run by default. Only `avatar` and `banner` change, and `updatedAt` is kept.
 * Every replacement must pass the same VLM moderation gate as a normal save;
 * if moderation is unavailable or unsure about maturity the record is left alone. Without a local
 * OPENROUTER_API_KEY the same model and prompt run through fal (FAL_KEY).
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { config as loadEnv } from 'dotenv';
import sharp from 'sharp';
import {
  centerRegion, imagesInText, isCropOf, looksLegacyCropped, meanDiff,
  parseStoredImageName, pickCandidate, visibleShare, type Candidate,
} from '../lib/cover-restore';

loadEnv({ path: path.join(process.cwd(), '.env') });
loadEnv({ path: path.join(process.cwd(), '.env.local'), override: true });

const BUCKET = 'card-images';
const SITE = (process.env.NEXUS_HEALTHCHECK_BASE_URL || 'https://www.nexusairoleplay.com').replace(/\/$/, '');
const IMAGE_EXT = /\.(png|jpe?g|webp)$/i;
const BACKUP = path.join(process.cwd(), 'data', 'cover-restore-backup.jsonl');
const apply = process.argv.includes('--apply');
const only = new Set(process.argv.filter((a) => a.startsWith('--only=')).flatMap((a) => a.slice(7).split(',')));
// Uploads made after the cropper was removed can carry the same -WxH suffix.
const CROPPER_REMOVED = new Date('2026-11-21T00:00:00Z');

type Img = { url: string; buf: Buffer; width: number; height: number };

async function fetchBytes(url: string, range?: string): Promise<Buffer | null> {
  if (url.startsWith('/') && !url.startsWith('//')) {
    const root = path.resolve('public');
    const file = path.resolve(root, '.' + decodeURIComponent(url.split('?')[0]));
    if (file.startsWith(root + path.sep) && fs.existsSync(file)) return fs.readFileSync(file);
    url = SITE + url;
  }
  if (!/^https:\/\//.test(url)) return null;
  try {
    const res = await fetch(url, { headers: range ? { range } : {}, signal: AbortSignal.timeout(45_000) });
    return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

const cache = new Map<string, Promise<Img | null>>();
function load(url: string): Promise<Img | null> {
  let hit = cache.get(url);
  if (!hit) {
    hit = (async () => {
      const buf = await fetchBytes(url);
      if (!buf) return null;
      try {
        const m = await sharp(buf).metadata();
        if (!m.width || !m.height || (m.orientation ?? 1) > 1) return null;
        return { url, buf, width: m.width, height: m.height };
      } catch {
        return null;
      }
    })();
    cache.set(url, hit);
  }
  return hit;
}

const thumb = (img: ReturnType<typeof sharp>) => img.flatten({ background: '#000' }).resize(32, 32, { fit: 'fill' }).toColourspace('srgb').raw().toBuffer();

async function pool<T>(items: T[], n: number, fn: (item: T) => Promise<void>) {
  const queue = [...items];
  await Promise.all(Array.from({ length: n }, async () => {
    while (queue.length) await fn(queue.shift() as T);
  }));
}

async function main() {
  const { prisma } = await import('../lib/db');
  const { supabaseAdmin } = await import('../lib/supabase/admin');
  const { moderatePersonaImage, parseModerationReply, VLM_MODERATION_PROMPT } = await import('../lib/vision/image-moderation');
  const { configuredVlmModel, resolveOpenRouterKey } = await import('../lib/vision/vlm');
  const direct = !!(await resolveOpenRouterKey());
  const falKey = process.env.FAL_KEY?.trim();

  // Without a local OpenRouter key, reach the same model through fal's OpenRouter router.
  const moderateOnce = async (data: string) => {
    if (direct || !falKey) return moderatePersonaImage(data);
    try {
      const res = await fetch('https://fal.run/openrouter/router/vision', {
        method: 'POST',
        signal: AbortSignal.timeout(60_000),
        headers: { 'Content-Type': 'application/json', Authorization: `Key ${falKey}` },
        body: JSON.stringify({
          model: configuredVlmModel(),
          system_prompt: VLM_MODERATION_PROMPT,
          prompt: 'Moderate this persona/character image. Apply the multi-signal underage rule and SFW/NSFW visual nudity rules. Return JSON only.',
          image_urls: [data],
          temperature: 0,
          max_tokens: 500,
        }),
      });
      if (!res.ok) { console.error('  moderation request failed:', res.status, (await res.text()).slice(0, 200)); return parseModerationReply(''); }
      const out = String((await res.json())?.output ?? '');
      // A reply missing the required fields must not count as a pass.
      if (!/"is_underage_or_childlike"\s*:\s*(true|false)/.test(out) || !/"has_visual_nudity"\s*:\s*(true|false)/.test(out)) return parseModerationReply('');
      return parseModerationReply(out);
    } catch (err) {
      console.error('  moderation request failed:', err instanceof Error ? err.message : err);
      return parseModerationReply('');
    }
  };
  const admin = supabaseAdmin();
  if (!admin) throw new Error('Supabase storage is not configured');

  const listFolder = async (prefix: string): Promise<string[]> => {
    const { data, error } = await admin.storage.from(BUCKET).list(prefix, { limit: 1000 });
    if (error) throw new Error(error.message);
    return (data ?? []).filter((f) => f.id && IMAGE_EXT.test(f.name))
      .map((f) => admin.storage.from(BUCKET).getPublicUrl(`${prefix}/${f.name}`).data.publicUrl);
  };

  const rows = await prisma.character.findMany({ orderBy: { id: 'asc' } });
  const official = rows.filter((r) => r.id.startsWith('nexus-official-'));
  console.log(`characters: ${rows.length}; nexus-official-*: ${official.length}`);

  // Generated catalog cards: compare with the generator's own records.
  const generated = new Map<string, string>();
  const genDir = path.join('data', 'generated-cards');
  if (fs.existsSync(genDir)) {
    for (const f of fs.readdirSync(genDir).filter((n) => n.endsWith('.json'))) {
      const card = JSON.parse(fs.readFileSync(path.join(genDir, f), 'utf8'));
      if (card.id && card.avatar) generated.set(card.id, card.avatar);
    }
  }
  const progressFile = path.join('data', 'official-seed-progress.json');
  if (fs.existsSync(progressFile)) {
    const done = JSON.parse(fs.readFileSync(progressFile, 'utf8')).completed ?? {};
    for (const [id, v] of Object.entries<any>(done)) if (v?.avatarUrl) generated.set(id, v.avatarUrl);
  }

  const dims: Record<string, number> = {};
  const problems: string[] = [];
  const catalog = rows.filter((r) => generated.has(r.id) || r.id.startsWith('nexus-official-') || (r.avatar ?? '').startsWith('/nexus_assets/'));
  await pool(catalog, 8, async (r) => {
    const url = r.avatar ?? '';
    const expected = generated.get(r.id);
    if (expected && expected !== url) problems.push(`${r.id} differs from generator record ${expected} (now ${url})`);
    const head = url ? await fetchBytes(url.startsWith('/') ? SITE + url : url, 'bytes=0-65535') : null;
    if (!head) { problems.push(`${r.id} unreachable ${url}`); return; }
    const m = await sharp(head).metadata().catch(() => null);
    const key = m ? `${m.width}x${m.height}` : 'unknown';
    dims[key] = (dims[key] ?? 0) + 1;
    const local = path.join(os.homedir(), 'Pictures', 'NexusAI_Images', url.replace(/^\/nexus_assets\/images\//, ''));
    if (m && url.startsWith('/nexus_assets/images/') && fs.existsSync(local)) {
      const o = await sharp(local).metadata();
      if (o.width !== m.width || o.height !== m.height) problems.push(`${r.id} live ${key} but generator output is ${o.width}x${o.height}`);
    }
  });
  console.log(`generated catalog cards: ${catalog.length}`, dims);
  for (const p of problems) console.log('  STALE', p);

  const uploadsDir = path.join('public', 'uploads');
  const uploads = fs.existsSync(uploadsDir) ? fs.readdirSync(uploadsDir).filter((n) => IMAGE_EXT.test(n)).map((n) => `/uploads/${n}`) : [];

  const moderated = new Map<string, ReturnType<typeof moderatePersonaImage>>();
  const moderate = async (img: Img) => {
    let hit = moderated.get(img.url);
    if (!hit) {
      hit = (async () => {
        // Same full frame, downscaled so large originals fit the moderator's size limit.
        const small = await sharp(img.buf).resize(1536, 1536, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 90 }).toBuffer();
        const data = `data:image/jpeg;base64,${small.toString('base64')}`;
        const first = await moderateOnce(data);
        return first.unavailable ? moderateOnce(data) : first;
      })();
      moderated.set(img.url, hit);
    }
    return hit;
  };

  const restored: string[] = [];
  for (const r of rows) {
    if (catalog.includes(r)) continue;
    const covers = [...new Set([r.avatar, r.banner].filter((u): u is string => !!u))];
    if (!covers.length) { console.log(`\n${r.id} ${r.name.trim()}: no cover`); continue; }
    console.log(`\n${r.id} ${r.name.trim()} (${r.nsfw ? 'NSFW' : 'SFW'}, ${r.visibility})`);

    const gallery = Array.isArray(r.gallery) ? (r.gallery as any[]).map((g) => g?.url).filter((u) => typeof u === 'string') : [];
    const text = [r.summary, r.creatorNotes, r.personality, r.scenario, r.initialMessage, r.exampleDialogue, r.customRules].join('\n');
    const own = new Set<string>([...gallery, ...imagesInText(text)]);
    const folder = r.ownerId ? await listFolder(`cards/${r.ownerId}`) : [];
    const sources = [...new Set([...own, ...folder, ...uploads])];
    await pool(sources, 8, async (u) => { await load(u); });

    const next: { avatar?: string; banner?: string } = {};
    for (const url of covers) {
      const fields = (['avatar', 'banner'] as const).filter((f) => r[f] === url);
      const cover = await load(url);
      if (!cover) { console.log(`  UNREADABLE ${fields.join('+')} ${url}`); continue; }
      const size = `${cover.width}x${cover.height}`;
      const legacy = looksLegacyCropped(url) && r.createdAt < CROPPER_REMOVED;
      const stem = parseStoredImageName(url).stem;
      const coverPx = await thumb(sharp(cover.buf));
      const found: Candidate[] = [];
      for (const u of sources) {
        const c = await load(u);
        if (!c || u === url) continue;
        const share = visibleShare(c.width, c.height, cover.width, cover.height);
        if (share > 0.95) continue;
        // Another square crop is not a source. A 2:3 gallery copy may have been downscaled.
        const cropped = looksLegacyCropped(u);
        if (cropped && c.width >= c.height) continue;
        const region = centerRegion(c.width, c.height, cover.width, cover.height);
        if (!cropped && region.width + 2 < cover.width) continue; // the old cropper never upscaled
        const centerPx = await thumb(sharp(c.buf).extract(region));
        if (isCropOf(coverPx, centerPx, parseStoredImageName(u).stem === stem)) {
          found.push({ url: u, width: c.width, height: c.height, share, diff: meanDiff(coverPx, centerPx), onCard: own.has(u) });
        }
      }
      const best = pickCandidate(found);
      if (!best) {
        console.log(`  ${legacy ? 'NO SOURCE' : 'ORIGINAL '} ${fields.join('+')} ${size} ${url}`);
        continue;
      }
      console.log(`  MATCH ${fields.join('+')} ${size} ${url}\n     -> ${best.width}x${best.height} diff=${best.diff.toFixed(2)} ${best.onCard ? 'on card' : 'storage only'} ${best.url}`);
      if (!legacy) { console.log('  SKIP cover was not produced by the old cropper'); continue; }
      if (r.moderated) { console.log('  SKIP card is under moderation'); continue; }
      if (only.size && !only.has(r.id)) { console.log('  SKIP not listed in --only'); continue; }
      const verdict = await moderate((await load(best.url))!);
      if (verdict.unavailable) { console.log('  SKIP moderation unavailable'); continue; }
      if (verdict.isUnderageOrChildlike) { console.log('  BLOCKED moderation: underage'); continue; }
      if (!r.nsfw && verdict.hasVisualNudity) { console.log('  BLOCKED moderation: nudity on SFW card'); continue; }
      // Unattended restores are stricter than a normal save: any doubt about maturity holds the record.
      const maturity = [verdict.facialMaturity, verdict.bodyMaturity, verdict.overallPresentation];
      if (maturity.some((m) => m !== 'adult')) { console.log(`  HELD moderation unsure about maturity (${maturity.join('/')})`); continue; }
      console.log(`  moderation passed (${verdict.facialMaturity}/${verdict.bodyMaturity}/${verdict.overallPresentation}, nudity=${verdict.hasVisualNudity})`);
      for (const f of fields) next[f] = best.url;
    }

    if (!apply || !Object.keys(next).length) continue;
    fs.mkdirSync(path.dirname(BACKUP), { recursive: true });
    fs.appendFileSync(BACKUP, JSON.stringify({ at: new Date().toISOString(), id: r.id, before: { avatar: r.avatar, banner: r.banner }, after: next }) + '\n');
    const res = await prisma.character.updateMany({
      where: { id: r.id, avatar: r.avatar, banner: r.banner, updatedAt: r.updatedAt },
      data: { ...next, updatedAt: r.updatedAt },
    });
    if (res.count !== 1) { console.log('  SKIP record changed during the run'); continue; }
    // Keep the cloud mirror in step so a later library pull cannot bring the crop back.
    const cloud = await admin.from('characters').update(next).eq('local_id', r.id).select('local_id');
    if (cloud.error) throw new Error(`cloud mirror update failed for ${r.id}: ${cloud.error.message}`);
    restored.push(r.id);
    console.log(`  RESTORED (cloud rows: ${cloud.data?.length ?? 0})`);
  }
  console.log(apply ? `\nrestored: ${restored.join(', ') || 'none'}` : '\ndry run, nothing written');
  await prisma.$disconnect();
}

main().then(() => process.exit(0)).catch((err) => { console.error(err instanceof Error ? err.message : err); process.exit(1); });
