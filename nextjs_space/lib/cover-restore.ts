/**
 * Pure helpers for finding the uncropped source of a card cover that the old
 * upload cropper (removed in c39ab5e, 2026-11-20) center-cropped before saving.
 */

export interface StoredImageName {
  /** Original filename stem, without the storage prefix or the size suffix. */
  stem: string;
  width: number | null;
  height: number | null;
}

const UUID_PREFIX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-(?=.)/i;
const TIME_PREFIX = /^\d{13}-(?=.)/;

export function parseStoredImageName(url: string): StoredImageName {
  const file = url.split(/[?#]/)[0].split('/').pop() ?? '';
  let stem = file.replace(/\.[a-z0-9]+$/i, '');
  stem = TIME_PREFIX.test(stem) ? stem.replace(TIME_PREFIX, '') : stem.replace(UUID_PREFIX, '');
  const size = /^(.+)-(\d{2,5})x(\d{2,5})$/.exec(stem);
  if (!size) return { stem, width: null, height: null };
  return { stem: size[1], width: Number(size[2]), height: Number(size[3]) };
}

const near = (a: number, b: number) => Math.abs(a - b) / b < 0.01;

/** True when the filename carries one of the old cropper's fixed output shapes. */
export function looksLegacyCropped(url: string): boolean {
  const { width, height } = parseStoredImageName(url);
  if (!width || !height) return false;
  const ratio = width / height;
  const edge = Math.max(width, height);
  return (ratio === 1 && edge <= 1024) // avatar preset
    || (near(ratio, 2 / 3) && edge <= 1200) // card preset
    || (near(ratio, 16 / 10) && edge <= 1600); // banner preset
}

/** The centered region of a source image that has the cover's aspect ratio. */
export function centerRegion(srcW: number, srcH: number, coverW: number, coverH: number) {
  const aspect = coverW / coverH;
  let width = srcW;
  let height = Math.round(srcW / aspect);
  if (height > srcH) {
    height = srcH;
    width = Math.min(srcW, Math.round(srcH * aspect));
  }
  return { left: Math.round((srcW - width) / 2), top: Math.round((srcH - height) / 2), width, height };
}

/** Share of the source frame that the cover shows. 1 means nothing was cut. */
export function visibleShare(srcW: number, srcH: number, coverW: number, coverH: number): number {
  const r = centerRegion(srcW, srcH, coverW, coverH);
  return (r.width * r.height) / (srcW * srcH);
}

export function meanDiff(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (!a.length || a.length !== b.length) return Infinity;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

export function spread(a: ArrayLike<number>): number {
  let mean = 0;
  for (let i = 0; i < a.length; i++) mean += a[i];
  mean /= a.length || 1;
  let v = 0;
  for (let i = 0; i < a.length; i++) v += (a[i] - mean) ** 2;
  return Math.sqrt(v / (a.length || 1));
}

/**
 * Whether a cover is the centered crop of a candidate. Same-named files get a
 * slightly looser limit. Flat images are rejected because they match anything.
 */
export function isCropOf(cover: ArrayLike<number>, center: ArrayLike<number>, sameStem: boolean): boolean {
  if (spread(cover) < 12) return false;
  return meanDiff(cover, center) <= (sameStem ? 6 : 3);
}

export interface Candidate {
  url: string;
  width: number;
  height: number;
  share: number;
  diff: number;
  onCard: boolean;
}

/** Prefer the copy that shows the most of the frame, then one already on the card, then resolution. */
export function pickCandidate(list: Candidate[]): Candidate | null {
  return [...list].sort((a, b) => {
    if (Math.abs(a.share - b.share) > 0.02) return a.share - b.share;
    if (a.onCard !== b.onCard) return a.onCard ? -1 : 1;
    return b.width * b.height - a.width * a.height || a.diff - b.diff;
  })[0] ?? null;
}

export function imagesInText(text: string | null | undefined): string[] {
  const out: string[] = [];
  const src = String(text ?? '');
  for (const m of src.matchAll(/<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi)) out.push(m[1]);
  for (const m of src.matchAll(/!\[[^\]]*\]\(\s*([^)\s]+)/g)) out.push(m[1]);
  // Bios also render a bare image URL on its own line.
  for (const m of src.matchAll(/^[ \t]*(https:\/\/\S+?\.(?:png|jpe?g|webp|gif|avif)(?:\?\S*)?)[ \t]*$/gim)) out.push(m[1]);
  return [...new Set(out)];
}

/** Upload routes rewrite punctuation differently, so compare names loosely. */
export function sameStem(a: string, b: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
  return norm(a) !== '' && norm(a) === norm(b);
}

/**
 * The untransformed address behind a CDN or resize URL, or null when the URL
 * carries no crop/resize transform.
 */
export function untransformedUrl(url: string): string | null {
  let u: URL;
  try { u = new URL(url, 'https://local.invalid'); } catch { return null; }
  const finish = () => (url.startsWith('/') ? u.pathname + u.search + u.hash : u.toString());
  if (u.pathname === '/_next/image' || u.pathname === '/_vercel/image') {
    return u.searchParams.get('url') || null;
  }
  let changed = false;
  if (u.pathname.includes('/storage/v1/render/image/')) {
    u.pathname = u.pathname.replace('/storage/v1/render/image/', '/storage/v1/object/');
    changed = true;
  }
  for (const key of [...u.searchParams.keys()]) {
    if (/^(w|h|width|height|crop|fit|resize|quality|q|format|fm|auto|dpr)$/i.test(key)) {
      u.searchParams.delete(key);
      changed = true;
    }
  }
  return changed ? finish() : null;
}
