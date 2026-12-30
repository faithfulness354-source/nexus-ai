/**
 * Audits every character cover and builds the 2:3 copies used by the browse grid.
 *
 * From nextjs_space:
 *   npm run covers:grid                      dry run: audit and report what would be built
 *   npm run covers:grid -- --apply           build and store missing copies
 *   npm run covers:grid -- --apply --force   rebuild existing copies
 *   npm run covers:grid -- --apply --hold=<id>,<id>      keep these cards out for review
 *   npm run covers:grid -- --apply --release=<id>,<id>   lift a hold
 *   Options: --only=<id>,<id>  --out=<folder> (dry run: save previews)
 *
 * Original images and character rows are never changed.
 */
import fs from 'fs';
import path from 'path';
import { config as loadEnv } from 'dotenv';
import { cleanCoverUrl, coverSource } from '../lib/grid-cover';

loadEnv({ path: path.join(process.cwd(), '.env') });
loadEnv({ path: path.join(process.cwd(), '.env.local'), override: true });

const apply = process.argv.includes('--apply');
const force = process.argv.includes('--force');
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? '';
const ids = (name: string) => new Set(arg(name).split(',').filter(Boolean));
const only = ids('only');
const hold = ids('hold');
const release = ids('release');
const outDir = arg('out');

async function main() {
  const { prisma } = await import('../lib/db');
  const { holdCover, normalizeCover, releaseCover } = await import('../lib/grid-cover-store');
  const rows = await prisma.character.findMany({
    orderBy: { id: 'asc' },
    select: { id: true, name: true, avatar: true, banner: true, nsfw: true, moderated: true },
  });
  const sourcesOf = (r: { avatar: string | null; banner: string | null }) => [...new Set([cleanCoverUrl(r.avatar), cleanCoverUrl(r.banner)].filter(Boolean))];

  // Record holds before any work, so a shared image is covered whichever card comes first.
  const held = new Set(rows.filter((r) => hold.has(r.id)).flatMap(sourcesOf));
  if (apply) {
    for (const src of held) await holdCover(src);
    for (const r of rows.filter((x) => release.has(x.id))) for (const src of sourcesOf(r)) await releaseCover(src);
  }
  // An image shared with an SFW card follows the SFW rule.
  const sfwSources = new Set(rows.filter((r) => !r.nsfw).flatMap(sourcesOf));

  if (outDir) fs.mkdirSync(outDir, { recursive: true });
  const tally: Record<string, number> = {};
  const report = (status: string, r: { id: string; name: string }, detail: string) => {
    tally[status] = (tally[status] ?? 0) + 1;
    console.log(`${status.padEnd(10)} ${r.id} ${r.name.trim()}  ${detail}`);
  };

  const queue = rows.filter((r) => !only.size || only.has(r.id));
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let r = queue.shift(); r; r = queue.shift()) {
      for (const field of ['avatar', 'banner'] as const) {
        const raw = String(r[field] ?? '').trim();
        if (raw && !cleanCoverUrl(raw)) console.log(`INVALID    ${r.id} ${r.name.trim()}  ${field}=${raw.slice(0, 80)}`);
      }
      if (!coverSource(r)) { report('MISSING', r, 'no cover URL, placeholder shown'); continue; }
      if (r.moderated) { report('SKIPPED', r, 'under moderation'); continue; }
      for (const src of sourcesOf(r)) {
        if (held.has(src)) { report('HELD', r, 'held for review'); break; }
        const res = await normalizeCover(src, { nsfw: !sfwSources.has(src), strict: true, force, dryRun: !apply });
        if (outDir && res.bytes) fs.writeFileSync(path.join(outDir, `${r.id}.webp`), res.bytes);
        const label = res.status === 'ready' ? (res.mode || 'ready').toUpperCase() : res.status.toUpperCase();
        report(label, r, `${res.detail}${res.skipped ? ' (already done)' : ''}${res.status === 'broken' ? ` ${src.slice(0, 120)}` : ''}`);
        if (res.status !== 'broken') break;
      }
    }
  }));

  console.log('\nTotals', tally);
  if (!apply) console.log('dry run, no covers stored');
  await prisma.$disconnect();
}

main().then(() => process.exit(0)).catch((err) => { console.error(err instanceof Error ? err.message : err); process.exit(1); });
