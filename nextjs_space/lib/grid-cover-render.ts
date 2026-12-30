import sharp, { type Sharp } from 'sharp';
import { GRID_COVER_RATIO } from './grid-cover';

/** Renders the 2:3 copy of a cover that browse-grid cards display. Server only. */

export const GRID_COVER_WIDTH = 600;
export const GRID_COVER_HEIGHT = 900;

/** Within 1% of 2:3 the original already fits. */
const NATIVE_TOLERANCE = 0.01;
/** A crop may remove at most 15% of the frame. Other shapes are padded whole. */
const MIN_KEPT = 0.85;
const MAX_PIXELS = 50_000_000;
const SUPPORTED = new Set(['jpeg', 'png', 'webp', 'gif', 'avif', 'heif']);

export type CoverPlan = 'native' | 'crop' | 'pad';

/** Share of the frame left after cropping straight to 2:3. */
export function keptShare(width: number, height: number): number {
  const ratio = width / height;
  return Math.min(ratio, GRID_COVER_RATIO) / Math.max(ratio, GRID_COVER_RATIO);
}

export function planCover(width: number, height: number): CoverPlan {
  if (Math.abs(width / height - GRID_COVER_RATIO) / GRID_COVER_RATIO <= NATIVE_TOLERANCE) return 'native';
  return keptShare(width, height) >= MIN_KEPT ? 'crop' : 'pad';
}

export type CoverInspection =
  | { ok: true; width: number; height: number; plan: CoverPlan; animated: boolean }
  | { ok: false; reason: string };

const open = (buf: Buffer) => sharp(buf, { limitInputPixels: MAX_PIXELS, failOn: 'error' });

export async function inspectCover(buf: Buffer): Promise<CoverInspection> {
  try {
    const meta = await open(buf).metadata();
    if (!meta.format || !SUPPORTED.has(meta.format)) return { ok: false, reason: `unsupported format ${meta.format ?? 'unknown'}` };
    const width = meta.autoOrient?.width ?? meta.width ?? 0;
    const height = meta.autoOrient?.height ?? meta.height ?? 0;
    if (width < 32 || height < 32) return { ok: false, reason: `image too small (${width}x${height})` };
    const animated = (meta.pages ?? 1) > 1;
    if (!animated) {
      // Decoding the whole file catches truncated uploads and single-colour blanks.
      const thumb = await open(buf).flatten({ background: '#000' }).resize(64, 64, { fit: 'fill' }).toColourspace('srgb').raw().toBuffer();
      let low = 255;
      let high = 0;
      for (const v of thumb) { if (v < low) low = v; if (v > high) high = v; }
      if (high - low < 6) return { ok: false, reason: 'blank image' };
    }
    return { ok: true, width, height, plan: planCover(width, height), animated };
  } catch (err) {
    return { ok: false, reason: `unreadable image (${err instanceof Error ? err.message.slice(0, 80) : 'decode failed'})` };
  }
}

/**
 * Crops to `ratio` around the most salient region. When trimming height the window
 * stays near the top, where faces usually are.
 */
async function focalCrop(buf: Buffer, width: number, height: number, ratio: number): Promise<Buffer> {
  const wide = width / height > ratio;
  const cropW = wide ? Math.max(1, Math.round(height * ratio)) : width;
  const cropH = wide ? height : Math.max(1, Math.round(width / ratio));

  // Find the focal window on a reduced copy.
  const scale = Math.min(1, 400 / Math.max(width, height));
  const sw = Math.max(8, Math.round(width * scale));
  const sh = Math.max(8, Math.round(height * scale));
  const small = await sharp(buf).resize(sw, sh, { fit: 'fill' }).toBuffer();
  const tw = wide ? Math.max(1, Math.min(sw - 1, Math.round(sh * ratio))) : sw;
  const th = wide ? sh : Math.max(1, Math.min(sh - 1, Math.round(sw / ratio)));
  const { info } = await sharp(small)
    .resize(tw, th, { fit: 'cover', position: sharp.strategy.attention })
    .toBuffer({ resolveWithObject: true });
  const slack = wide ? sw - tw : sh - th;
  const offset = Math.abs((wide ? info.cropOffsetLeft : info.cropOffsetTop) ?? slack / 2);
  let at = slack > 0 ? Math.min(1, offset / slack) : 0.5;
  // Blend toward the centre across the width and toward the top down the height.
  at = wide ? 0.5 + (at - 0.5) * 0.7 : Math.min(at, 0.25);

  return sharp(buf).extract({
    left: wide ? Math.round((width - cropW) * at) : 0,
    top: wide ? 0 : Math.round((height - cropH) * at),
    width: cropW,
    height: cropH,
  }).toBuffer();
}

export interface RenderedCover {
  bytes: Buffer;
  mode: 'crop' | 'pad';
  width: number;
  height: number;
}

/** Produces an exact 2:3 WebP. The caller handles sources that are already 2:3. */
export async function renderGridCover(buf: Buffer, width: number, height: number): Promise<RenderedCover> {
  const W = GRID_COVER_WIDTH;
  const H = GRID_COVER_HEIGHT;
  const { data: base, info } = await open(buf)
    .autoOrient()
    .resize(1800, 1800, { fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#13131f' })
    .toColourspace('srgb')
    .png({ compressionLevel: 1 })
    .toBuffer({ resolveWithObject: true });

  const mode = planCover(width, height) === 'pad' ? 'pad' : 'crop';
  let out: Sharp;
  if (mode === 'crop') {
    const cropped = await focalCrop(base, info.width, info.height, GRID_COVER_RATIO);
    out = sharp(cropped).resize(W, H, { fit: 'fill' });
  } else {
    // Keep the whole frame: group art and title lettering often reach the edges.
    const front = await sharp(base).resize(W, H, { fit: 'inside' }).toBuffer({ resolveWithObject: true });
    const backdrop = await sharp(base)
      .resize(60, 90, { fit: 'cover' })
      .blur(5)
      .modulate({ brightness: 0.7, saturation: 0.9 })
      .toBuffer();
    const backdropFull = await sharp(backdrop).resize(W, H, { fit: 'fill', kernel: 'cubic' }).blur(8).toBuffer();
    out = sharp(backdropFull).composite([{
      input: front.data,
      left: Math.round((W - front.info.width) / 2),
      top: Math.round((H - front.info.height) / 2),
    }]);
  }
  const bytes = await out.webp({ quality: 82 }).toBuffer();
  return { bytes, mode, width: W, height: H };
}

/** Small JPEG data URL of the full frame for the moderation check. */
export async function moderationSample(buf: Buffer): Promise<string> {
  const small = await open(buf).autoOrient().resize(1024, 1024, { fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#000' }).jpeg({ quality: 88 }).toBuffer();
  return `data:image/jpeg;base64,${small.toString('base64')}`;
}
