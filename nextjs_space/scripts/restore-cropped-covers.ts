/**
 * Audits every character cover, persona avatar, and profile image for missing,
 * unreachable, transformed, stale, or pre-cropped URLs, and points cropped ones
 * at a pixel-verified, fuller copy of the same picture.
 *
 * From nextjs_space:
 *   npm run covers:audit
 *   npm run covers:restore
 *   npm run covers:restore -- --only=<id>,<id> --hold=<id>,<id>
 *   npm run covers:restore -- --originals=<folder> --owner=<user id>
 *
 * `--originals` also searches a local folder for same-named source files of one
 * owner's records. A verified match is uploaded to that owner's storage folder.
 *
 * Dry run by default. Only image fields change, and `updatedAt` is kept.
 * Every replacement must pass the same VLM moderation gate as a normal save;
 * if moderation is unavailable or unsure about maturity the record is left alone. Without a local
 * OPENROUTER_API_KEY the same model and prompt run through fal (FAL_KEY).
 */
import { randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { config as loadEnv } from 'dotenv';
import sharp from 'sharp';
import {
  centerRegion, imagesInText, isCropOf, looksLegacyCropped, meanDiff,
  parseStoredImageName, pickCandidate, sameStem, untransformedUrl, visibleShare, type Candidate,
} from '../lib/cover-restore';
import { GRID_COVER_FOLDER } from '../lib/grid-cover';

loadEnv({ path: path.join(process.cwd(), '.env') });
loadEnv({ path: path.join(process.cwd(), '.env.local'), override: true });

const BUCKET = 'card-images';
const SITE = (process.env.NEXUS_HEALTHCHECK_BASE_URL || 'https://www.nexusairoleplay.com').replace(/\/$/, '');
const IMAGE_EXT = /\.(png|jpe?g|webp)$/i;
const MIME: Record<string, string> = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };
const MAX_UPLOAD = 20 * 1024 * 1024;
const BACKUP = path.join(process.cwd(), 'data', 'cover-restore-backup.jsonl');
const LOCAL = 'local:';
// Uploads made after the cropper was removed can carry the same -WxH suffix.
const CROPPER_REMOVED = new Date('2026-11-21T00:00:00Z');

const apply = process.argv.includes('--apply');
const args = (name: string) => process.argv.filter((a) => a.startsWith(`--${name}=`)).map((a) => a.slice(name.length + 3));
const ids = (name: string) => new Set(args(name).flatMap((a) => a.split(',')).filter(Boolean));
const only = ids('only');
const hold = ids('hold');
const originalsDir = args('originals')[0];
const originalsOwner = args('owner')[0];

type Img = { url: string; buf: Buffer; width: number; height: number; format: string; small: Buffer; sw: number; sh: number };

async function fetchBytes(url: string, range?: string): Promise<Buffer | null> {
  if (url.startsWith(LOCAL)) return fs.readFileSync(url.slice(LOCAL.length));
  if (url.startsWith('/') && !url.startsWith('//')) url = SITE + url;
  if (!/^https:\/\//.test(url)) return null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { headers: range ? { range } : {}, signal: AbortSignal.timeout(45_000) });
      if (res.ok) return Buffer.from(await res.arrayBuffer());
      if (res.status < 500) return null;
    } catch { /* retry once */ }
  }
  return null;
}

const cache = new Map<string, Promise<Img | null>>();
const unreadable = new Set<string>();
function load(url: string): Promise<Img | null> {
  let hit = cache.get(url);
  if (!hit) {
    hit = (async () => {
      const buf = await fetchBytes(url);
      try {
        if (!buf) throw new Error('unreachable');
        const m = await sharp(buf).metadata();
        if (!m.width || !m.height) throw new Error('no size');
        if ((m.orientation ?? 1) > 1) throw new Error('rotated');
        // Compare on a reduced copy; decoding full-size files per pair is slow.
        const scale = Math.min(1, 256 / Math.min(m.width, m.height));
        const sw = Math.max(1, Math.round(m.width * scale));
        const sh = Math.max(1, Math.round(m.height * scale));
        const small = await sharp(buf).flatten({ background: '#000' }).resize(sw, sh, { fit: 'fill' }).png().toBuffer();
        return { url, buf, width: m.width, height: m.height, format: m.format ?? '', small, sw, sh };
      } catch {
        unreadable.add(url);
        return null;
      }
    })();
    cache.set(url, hit);
  }
  return hit;
}

const thumbs = new Map<string, Promise<Buffer>>();
function thumb(img: Img, aspectOf?: Img): Promise<Buffer> {
  const key = `${img.url}|${aspectOf ? `${aspectOf.width}x${aspectOf.height}` : 'full'}`;
  let hit = thumbs.get(key);
  if (!hit) {
    const base = sharp(img.small);
    const region = aspectOf ? base.extract(centerRegion(img.sw, img.sh, aspectOf.width, aspectOf.height)) : base;
    hit = region.resize(32, 32, { fit: 'fill' }).toColourspace('srgb').raw().toBuffer();
    thumbs.set(key, hit);
  }
  return hit;
}

async function pool<T>(items: T[], n: number, fn: (item: T) => Promise<void>) {
  const queue = [...items];
  await Promise.all(Array.from({ length: n }, async () => {
    while (queue.length) await fn(queue.shift() as T);
  }));
}

const stemOf = (url: string) => (url.startsWith(LOCAL)
  ? path.basename(url.slice(LOCAL.length)).replace(/\.[^.]+$/, '')
  : parseStoredImageName(url).stem);
const show = (url: string) => (url.startsWith(LOCAL) ? url.slice(LOCAL.length) : url);

function localImages(dir: string, depth = 0): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      // Skip checkouts, which only hold copies of the stored crops.
      if (depth < 5 && !/^(\.|node_modules$)/.test(e.name) && !fs.existsSync(path.join(full, '.git'))) out.push(...localImages(full, depth + 1));
    } else if (IMAGE_EXT.test(e.name)) out.push(LOCAL + full);
  }
  return out;
}

async function findSource(cover: Img, sources: string[], own: Set<string>): Promise<Candidate | null> {
  const stem = stemOf(cover.url);
  const coverPx = await thumb(cover);
  const found: Candidate[] = [];
  for (const u of new Set(sources)) {
    if (u === cover.url) continue;
    const c = await load(u);
    if (!c) continue;
    const share = visibleShare(c.width, c.height, cover.width, cover.height);
    if (share > 0.95) continue;
    // Another square crop is not a source. A 2:3 gallery copy may have been downscaled.
    const cropped = !u.startsWith(LOCAL) && looksLegacyCropped(u);
    if (cropped && (c.width >= c.height || Math.max(c.width, c.height) < 1200)) continue;
    const region = centerRegion(c.width, c.height, cover.width, cover.height);
    if (!cropped && region.width + 2 < cover.width) continue; // the old cropper never upscaled
    const centerPx = await thumb(c, cover);
    if (isCropOf(coverPx, centerPx, sameStem(stemOf(u), stem))) {
      found.push({ url: u, width: c.width, height: c.height, share, diff: meanDiff(coverPx, centerPx), onCard: own.has(u) });
    }
  }
  return pickCandidate(found);
}

type Kind = 'character' | 'persona' | 'profile';
type Target = {
  kind: Kind; id: string; name: string; owner: string | null; createdAt: Date; updatedAt: Date;
  fields: Record<string, string | null>; allowNudity: boolean; moderated: boolean; note: string; own: Set<string>;
};

async function main() {
  if (originalsDir && !originalsOwner) throw new Error('--originals needs --owner=<user id> so local files only reach that account');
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
  const bucket = admin.storage.from(BUCKET);

  const listFolder = async (prefix: string): Promise<string[]> => {
    const out: string[] = [];
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await bucket.list(prefix, { limit: 1000, offset });
      if (error) throw new Error(error.message);
      for (const f of data ?? []) {
        const key = prefix ? `${prefix}/${f.name}` : f.name;
        if (key === GRID_COVER_FOLDER) continue; // generated 2:3 grid copies
        if (!f.id) out.push(...await listFolder(key));
        else if (IMAGE_EXT.test(f.name)) out.push(bucket.getPublicUrl(key).data.publicUrl);
      }
      if ((data?.length ?? 0) < 1000) return out;
    }
  };
  const folders = new Map<string, Promise<string[]>>();
  const ownerFolder = (owner: string | null) => {
    if (!owner) return Promise.resolve([]);
    if (!folders.has(owner)) folders.set(owner, listFolder(`cards/${owner}`));
    return folders.get(owner)!;
  };

  const moderated = new Map<string, ReturnType<typeof moderatePersonaImage>>();
  const moderate = (img: Img) => {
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

  const uploaded = new Map<string, string>();
  const publish = async (img: Img, owner: string): Promise<string> => {
    if (!img.url.startsWith(LOCAL)) return img.url;
    const key = `${owner}|${img.url}`;
    if (uploaded.has(key)) return uploaded.get(key)!;
    // Re-encode without metadata. The frame and its size stay the same.
    const bytes = await (img.format === 'png' ? sharp(img.buf).png() : sharp(img.buf).toFormat(img.format as 'webp', { quality: 95 })).toBuffer();
    const stem = stemOf(img.url).replace(/[^a-zA-Z0-9._-]+/g, '-').slice(-60) || 'image';
    const objectPath = `cards/${owner}/${randomUUID()}-${stem}.${img.format === 'jpeg' ? 'jpg' : img.format}`;
    const { data, error } = await bucket.upload(objectPath, bytes, { contentType: MIME[img.format], upsert: false });
    if (error) throw new Error(`upload failed: ${error.message}`);
    const url = bucket.getPublicUrl(data.path).data.publicUrl;
    if (!(await fetchBytes(url, 'bytes=0-1023'))) throw new Error(`uploaded file is unreachable: ${url}`);
    uploaded.set(key, url);
    return url;
  };

  const rows = await prisma.character.findMany({ orderBy: { id: 'asc' } });
  const personas = await prisma.persona.findMany({ orderBy: { id: 'asc' } });
  const users = await prisma.user.findMany({ orderBy: { id: 'asc' }, select: { id: true, name: true, username: true, image: true, banner: true, createdAt: true, updatedAt: true } });
  const stored = await listFolder('');
  const official = rows.filter((r) => r.id.startsWith('nexus-official-'));
  console.log(`characters: ${rows.length} (nexus-official-*: ${official.length}); personas: ${personas.length}; profiles: ${users.length}; stored images: ${stored.length}`);

  const tally: Record<string, number> = {};
  const issues: string[] = [];
  const report = (status: string, t: { kind: string; id: string; name: string }, detail: string, issue = true) => {
    tally[status] = (tally[status] ?? 0) + 1;
    console.log(`  ${status} ${detail}`);
    if (issue) issues.push(`${status} ${t.kind} ${t.id} (${t.name}) ${detail}`);
  };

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
  const catalog = rows.filter((r) => generated.has(r.id) || r.id.startsWith('nexus-official-') || (r.avatar ?? '').startsWith('/nexus_assets/'));
  const recheck = new Set<string>();
  console.log('\nGenerated catalog');
  await pool(catalog, 8, async (r) => {
    const t = { kind: 'character', id: r.id, name: r.name.trim() };
    const url = r.avatar ?? '';
    const expected = generated.get(r.id);
    const flag = (status: string, detail: string) => { report(status, t, detail); recheck.add(r.id); };
    if (!url) return flag('MISSING', `avatar (empty)${expected ? ` generator record ${expected}` : ''}`);
    if (expected && expected !== url) flag('STALE', `avatar ${url} (generator record ${expected})`);
    if (untransformedUrl(url)) flag('TRANSFORMED', `avatar ${url}`);
    if (r.banner && r.banner !== url) recheck.add(r.id);
    const head = await fetchBytes(url, 'bytes=0-65535');
    if (!head) return flag('UNREACHABLE', `avatar ${url}`);
    const m = await sharp(head).metadata().catch(() => null);
    if (!m) return flag('UNREADABLE', `avatar ${url}`);
    const key = `${m.width}x${m.height}`;
    dims[key] = (dims[key] ?? 0) + 1;
    const local = path.join(os.homedir(), 'Pictures', 'NexusAI_Images', url.replace(/^\/nexus_assets\/images\//, ''));
    if (url.startsWith('/nexus_assets/images/') && fs.existsSync(local)) {
      const o = await sharp(local).metadata();
      if (o.width !== m.width || o.height !== m.height) flag('STALE', `avatar ${url} live ${key}, generator output ${o.width}x${o.height}`);
    }
  });
  console.log(`  ${catalog.length} cards`, dims);

  const uploadsDir = path.join('public', 'uploads');
  const uploads = fs.existsSync(uploadsDir) ? fs.readdirSync(uploadsDir).filter((n) => IMAGE_EXT.test(n)).map((n) => `/uploads/${n}`) : [];
  const locals = originalsDir ? localImages(path.resolve(originalsDir)) : [];

  const galleryOf = (g: unknown): string[] => (Array.isArray(g) ? g.map((x: any) => x?.url).filter((u) => typeof u === 'string' && u) : []);
  const targets: Target[] = [
    ...rows.filter((r) => !catalog.includes(r) || recheck.has(r.id)).map((r): Target => ({
      kind: 'character', id: r.id, name: r.name.trim(), owner: r.ownerId, createdAt: r.createdAt, updatedAt: r.updatedAt,
      fields: { avatar: r.avatar, banner: r.banner }, allowNudity: r.nsfw, moderated: r.moderated,
      note: `${r.nsfw ? 'NSFW' : 'SFW'}, ${r.visibility}`,
      own: new Set([...galleryOf(r.gallery), ...imagesInText([r.summary, r.creatorNotes, r.personality, r.scenario, r.initialMessage, r.exampleDialogue, r.customRules].join('\n'))]),
    })),
    // The persona save route only blocks underage images.
    ...personas.map((p): Target => ({
      kind: 'persona', id: p.id, name: p.name.trim(), owner: p.userId, createdAt: p.createdAt, updatedAt: p.updatedAt,
      fields: { avatar: p.avatar }, allowNudity: true, moderated: false, note: 'persona', own: new Set(),
    })),
    ...users.map((u): Target => ({
      kind: 'profile', id: u.id, name: (u.username || u.name || 'unnamed').trim(), owner: u.id, createdAt: u.createdAt, updatedAt: u.updatedAt,
      fields: { image: u.image, banner: u.banner }, allowNudity: false, moderated: false, note: 'profile', own: new Set(),
    })),
  ];

  const restored: string[] = [];
  for (const t of targets) {
    console.log(`\n${t.kind} ${t.id} ${t.name} (${t.note})`);
    const covers = [...new Set(Object.values(t.fields).filter((u): u is string => !!u?.trim()))];
    const next: Record<string, string> = {};
    const expected = t.kind === 'character' ? generated.get(t.id) : undefined;

    const approve = async (img: Img, label: string): Promise<boolean> => {
      if (t.moderated) { report('SKIPPED', t, `${label} (under moderation)`); return false; }
      if (hold.has(t.id)) { report('HELD', t, `${label} (held for review)`); return false; }
      if (only.size && !only.has(t.id)) { report('SKIPPED', t, `${label} (not listed in --only)`); return false; }
      const verdict = await moderate(img);
      if (verdict.unavailable) { report('SKIPPED', t, `${label} (moderation unavailable)`); return false; }
      if (verdict.isUnderageOrChildlike) { report('BLOCKED', t, `${label} (moderation: underage)`); return false; }
      if (!t.allowNudity && verdict.hasVisualNudity) { report('BLOCKED', t, `${label} (moderation: nudity on SFW)`); return false; }
      // Unattended restores are stricter than a normal save: any doubt about maturity holds the record.
      const maturity = [verdict.facialMaturity, verdict.bodyMaturity, verdict.overallPresentation];
      if (maturity.some((m) => m !== 'adult')) { report('HELD', t, `${label} (moderation unsure about maturity: ${maturity.join('/')})`); return false; }
      console.log(`  moderation passed (${maturity.join('/')}, nudity=${verdict.hasVisualNudity})`);
      return true;
    };
    const relink = async (fields: string[], replacement: string, label: string) => {
      const img = await load(replacement);
      if (!img) { report('NO SOURCE', t, `${label} (replacement unreachable: ${replacement})`); return; }
      console.log(`  RELINK ${label}\n     -> ${replacement}`);
      if (await approve(img, label)) for (const f of fields) next[f] = replacement;
    };

    if (!covers.length) {
      if (expected) await relink(['avatar'], expected, 'avatar (empty)');
      else report('MISSING', t, `${Object.keys(t.fields).join('+')} (empty)`);
    } else {
      const sources = [...new Set([...t.own, ...await ownerFolder(t.owner), ...uploads])];
      await pool(sources, 8, async (u) => { await load(u); });
      for (const url of covers) {
        const fields = Object.keys(t.fields).filter((f) => t.fields[f] === url);
        const label = `${fields.join('+')} ${url}`;
        const plain = untransformedUrl(url);
        if (plain) { await relink(fields, plain, label); continue; }
        const cover = await load(url);
        if (!cover) {
          if (expected && expected !== url) await relink(fields, expected, label);
          else report('UNREACHABLE', t, label);
          continue;
        }
        const size = `${cover.width}x${cover.height}`;
        const legacy = looksLegacyCropped(url) && t.createdAt < CROPPER_REMOVED;
        const mine = legacy && t.owner === originalsOwner ? locals.filter((l) => sameStem(stemOf(l), stemOf(url))) : [];
        const best = await findSource(cover, [...sources, ...mine], t.own);
        if (!best) { report(legacy ? 'NO SOURCE' : 'ORIGINAL', t, `${size} ${label}`, legacy); continue; }
        const where = best.url.startsWith(LOCAL) ? 'local file' : best.onCard ? 'on card' : 'storage only';
        console.log(`  MATCH ${size} ${label}\n     -> ${best.width}x${best.height} diff=${best.diff.toFixed(2)} ${where} ${show(best.url)}`);
        if (!legacy) { report('SKIPPED', t, `${label} (not produced by the old cropper)`); continue; }
        const img = (await load(best.url))!;
        if (best.url.startsWith(LOCAL) && (!MIME[img.format] || img.buf.length > MAX_UPLOAD)) { report('SKIPPED', t, `${label} (local file cannot be uploaded)`); continue; }
        if (!(await approve(img, label))) continue;
        const replacement = apply ? await publish(img, t.owner ?? '') : best.url;
        for (const f of fields) next[f] = replacement;
      }
    }

    if (!Object.keys(next).length) continue;
    if (!apply) { tally.RESTORABLE = (tally.RESTORABLE ?? 0) + 1; continue; }
    fs.mkdirSync(path.dirname(BACKUP), { recursive: true });
    fs.appendFileSync(BACKUP, JSON.stringify({ at: new Date().toISOString(), kind: t.kind, id: t.id, before: t.fields, after: next }) + '\n');
    const model: any = t.kind === 'character' ? prisma.character : t.kind === 'persona' ? prisma.persona : prisma.user;
    const res = await model.updateMany({
      where: { id: t.id, ...t.fields, updatedAt: t.updatedAt },
      data: { ...next, updatedAt: t.updatedAt },
    });
    if (res.count !== 1) { report('SKIPPED', t, 'record changed during the run'); continue; }
    let mirrored = 0;
    if (t.kind !== 'profile') {
      // Keep the cloud mirror in step so a later library pull cannot bring the crop back.
      const cloud = await admin.from(t.kind === 'character' ? 'characters' : 'personas').update(next).eq('local_id', t.id).select('local_id');
      if (cloud.error) throw new Error(`cloud mirror update failed for ${t.id}: ${cloud.error.message}`);
      mirrored = cloud.data?.length ?? 0;
    }
    restored.push(`${t.kind} ${t.id}`);
    report('RESTORED', t, `${Object.entries(next).map(([f, u]) => `${f}=${u}`).join(' ')} (cloud rows: ${mirrored})`, false);
  }

  // Cloud mirror rows that disagree with the database or exist only in the mirror.
  console.log('\nCloud mirror');
  const live = new Map(rows.map((r) => [r.id, r]));
  for (const r of await prisma.character.findMany({ where: { id: { in: restored.map((x) => x.split(' ')[1]) } } })) live.set(r.id, r);
  const livePersonas = new Map((await prisma.persona.findMany({ select: { id: true, avatar: true } })).map((p) => [p.id, p]));
  for (const table of ['characters', 'personas'] as const) {
    const cols = table === 'characters' ? 'local_id,name,avatar,banner' : 'local_id,name,avatar';
    const { data, error } = await admin.from(table).select(cols).limit(10000);
    if (error) throw new Error(error.message);
    console.log(`  ${table}: ${data?.length ?? 0} rows`);
    for (const c of (data ?? []) as any[]) {
      const t = { kind: `cloud-${table}`, id: String(c.local_id), name: String(c.name ?? '').trim() };
      const l: any = table === 'characters' ? live.get(t.id) : livePersonas.get(t.id);
      if (!l) { report(c.avatar ? 'CLOUD ONLY' : 'MISSING', t, `avatar ${c.avatar || '(empty)'}`); continue; }
      for (const f of table === 'characters' ? ['avatar', 'banner'] : ['avatar']) {
        if ((l[f] || null) !== (c[f] || null)) report('MIRROR DIFF', t, `${f} ${c[f] || '(empty)'} (database ${l[f] || '(empty)'})`);
      }
    }
  }

  // Gallery reference images are reported only.
  console.log('\nGallery reference images (report only)');
  for (const r of rows) {
    const gallery = galleryOf(r.gallery);
    if (!gallery.length) continue;
    const own = new Set(imagesInText([r.summary, r.creatorNotes].join('\n')));
    const sources = [...own, ...await ownerFolder(r.ownerId), ...uploads].filter((s) => !looksLegacyCropped(s));
    for (const url of gallery) {
      const img = await load(url);
      if (!img) { report('GALLERY UNREACHABLE', { kind: 'character', id: r.id, name: r.name.trim() }, url); continue; }
      if (!looksLegacyCropped(url)) continue;
      const mine = r.ownerId === originalsOwner ? locals.filter((l) => sameStem(stemOf(l), stemOf(url))) : [];
      const all = [...sources, ...mine];
      const best = await findSource(img, all, own);
      let fullFrame = false;
      for (const s of best ? [] : all) {
        const c = await load(s);
        if (c && visibleShare(c.width, c.height, img.width, img.height) > 0.95 && isCropOf(await thumb(img), await thumb(c), sameStem(stemOf(s), stemOf(url)))) { fullFrame = true; break; }
      }
      const status = best ? 'GALLERY CROPPED' : fullFrame ? 'GALLERY FULL FRAME' : 'GALLERY UNVERIFIED';
      tally[status] = (tally[status] ?? 0) + 1;
      if (!fullFrame) console.log(`  ${status} ${r.id} ${url}${best ? ` -> ${show(best.url)}` : ''}`);
    }
  }

  const used = new Set<string>([...rows.flatMap((r) => [r.avatar, r.banner, ...galleryOf(r.gallery), ...imagesInText(r.summary), ...imagesInText(r.creatorNotes)]), ...personas.map((p) => p.avatar), ...users.flatMap((u) => [u.image, u.banner])].filter((u): u is string => !!u));
  const unused = [...stored, ...uploads].filter((u) => !used.has(u));
  console.log(`\nStored images no record uses: ${unused.length} (${unused.filter(looksLegacyCropped).length} from the old cropper)`);
  for (const u of unreadable) console.log(`  could not decode ${show(u)}`);

  console.log('\nNeeds attention:');
  for (const i of issues) console.log(`  ${i}`);
  console.log('\nTotals', tally);
  console.log(apply ? `restored (${restored.length}): ${restored.join(', ') || 'none'}` : 'dry run, nothing written');
  await prisma.$disconnect();
}

main().then(() => process.exit(0)).catch((err) => { console.error(err instanceof Error ? err.message : err); process.exit(1); });
