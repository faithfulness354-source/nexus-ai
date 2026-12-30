/**
 * Shared rules for the 2:3 covers shown on browse-grid cards.
 * Safe to import on the client and the server.
 */

export const GRID_COVER_RATIO = 2 / 3;

/** Pre-rendered 2:3 copies live under this storage folder. */
export const GRID_COVER_FOLDER = 'grid-covers';

const PLACEHOLDER_VALUES = new Set(['null', 'undefined', 'none', 'n/a', 'na', 'false', '0', 'ccdefault:', 'about:blank', '#']);

/**
 * Returns a usable image address, or '' for empty, placeholder, and malformed values
 * such as "null", "ccdefault:", or a path on someone's computer.
 */
export function cleanCoverUrl(value: unknown): string {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  if (!raw || PLACEHOLDER_VALUES.has(raw.toLowerCase())) return '';
  if (/^data:image\/(png|jpe?g|webp|gif|avif);base64,[a-z0-9+/=\s]+$/i.test(raw)) return raw;
  if (raw.startsWith('/')) return raw.startsWith('//') || raw.includes('\\') || raw === '/' ? '' : raw;
  try {
    const url = new URL(raw);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname ? raw : '';
  } catch {
    return '';
  }
}

/** The original image a card shows: the avatar, then the banner. */
export function coverSource(card: { avatar?: unknown; banner?: unknown }): string {
  return cleanCoverUrl(card.avatar) || cleanCoverUrl(card.banner);
}

export interface GridCoverFields {
  /** Pre-rendered 2:3 copy of the cover, when one exists. */
  gridCover?: string | null;
  /** Original cover addresses the server found unreachable or unreadable. */
  brokenCovers?: string[];
}

export interface CoverCandidate {
  src: string;
  /** True when `src` is already a 2:3 derivative. */
  normalized: boolean;
}

/** Images to try in order. When every one fails the card shows its placeholder. */
export function coverCandidates(card: { avatar?: unknown; banner?: unknown } & GridCoverFields): CoverCandidate[] {
  const broken = new Set(Array.isArray(card.brokenCovers) ? card.brokenCovers : []);
  const out: CoverCandidate[] = [];
  const add = (src: string, normalized: boolean) => {
    if (src && !broken.has(src) && !out.some((c) => c.src === src)) out.push({ src, normalized });
  };
  add(cleanCoverUrl(card.gridCover), true);
  add(cleanCoverUrl(card.avatar), false);
  add(cleanCoverUrl(card.banner), false);
  return out;
}

/** Up to two initials for the placeholder cover. */
export function coverInitials(name: unknown): string {
  const words = String(name ?? '').split(/[\s&_\-–—]+/).map((w) => w.replace(/^[^\p{L}\p{N}]+/u, '')).filter(Boolean);
  const picked = words.length > 2 && words[0].toLowerCase() === 'the' ? words.slice(1) : words;
  return picked.slice(0, 2).map((w) => Array.from(w)[0].toUpperCase()).join('') || '?';
}

/** Stable hue for a card's placeholder, so each card keeps its own colour. */
export function coverHue(seed: unknown): number {
  let hash = 0;
  for (const ch of String(seed ?? '')) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0;
  // Stay in the blue-to-magenta range of the app palette.
  return 190 + (hash % 140);
}
