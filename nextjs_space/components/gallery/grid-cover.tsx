'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Sparkles } from 'lucide-react';
import { coverCandidates, coverHue, coverInitials, type GridCoverFields } from '@/lib/grid-cover';
import { mediaVersionUrl } from '@/lib/media-src';
import { cn } from '@/lib/utils';

interface GridCoverProps extends GridCoverFields {
  id: string;
  name: string;
  avatar?: string | null;
  banner?: string | null;
  version?: string;
  blurPx?: number;
  children?: ReactNode;
}

/** Stand-in artwork for cards with no usable cover. */
export function CoverPlaceholder({ id, name }: { id: string; name: string }) {
  const hue = coverHue(id || name);
  return (
    <div
      data-cover-placeholder=""
      role="img"
      aria-label={`${name || 'Character'} has no cover image`}
      className="absolute inset-0 flex flex-col items-center justify-center gap-3 overflow-hidden"
      style={{
        backgroundImage: `radial-gradient(circle at 25% 20%, hsl(${hue} 85% 65% / 0.55), transparent 55%), radial-gradient(circle at 80% 85%, hsl(${hue + 50} 80% 60% / 0.45), transparent 55%), linear-gradient(160deg, hsl(${hue} 60% 38%), hsl(${hue + 40} 55% 22%))`,
      }}
    >
      <div aria-hidden className="absolute inset-3 rounded-xl border border-white/15" />
      <div aria-hidden className="absolute aspect-square w-[78%] rounded-full border border-white/10" />
      <div aria-hidden className="relative flex aspect-square w-[46%] max-w-36 items-center justify-center rounded-full bg-white/15 shadow-lg shadow-black/20 ring-2 ring-white/40">
        <span className="font-display text-3xl font-bold tracking-wide text-white drop-shadow sm:text-4xl">{coverInitials(name)}</span>
      </div>
      <Sparkles aria-hidden className="relative h-4 w-4 text-white/70" />
    </div>
  );
}

/**
 * Fixed 2:3 cover frame for grid cards. Shows the pre-rendered 2:3 copy when there is
 * one, otherwise the original cropped from the top, and finally a placeholder.
 */
export function GridCover({ id, name, avatar, banner, gridCover, brokenCovers, version, blurPx = 0, children }: GridCoverProps) {
  const [failed, setFailed] = useState<string[]>([]);
  const [loaded, setLoaded] = useState('');
  const imgRef = useRef<HTMLImageElement>(null);

  const current = coverCandidates({ avatar, banner, gridCover, brokenCovers })
    .map((c) => ({ ...c, url: c.normalized ? c.src : mediaVersionUrl(c.src, version || c.src) }))
    .find((c) => !failed.includes(c.url));
  const url = current?.url ?? '';
  const fail = (bad: string) => setFailed((prev) => (prev.includes(bad) ? prev : [...prev, bad]));

  // An image can finish, or fail, before hydration attaches the handlers.
  useEffect(() => {
    const img = imgRef.current;
    if (!img?.complete || !url) return;
    if (img.naturalWidth > 0) setLoaded(url);
    else img.decode().then(() => setLoaded(url), () => { if (imgRef.current === img) fail(url); });
  }, [url]);

  return (
    <div data-grid-cover="" className="relative aspect-[2/3] w-full shrink-0 overflow-hidden rounded-t-2xl bg-secondary">
      {(!current || loaded !== url) && <CoverPlaceholder id={id} name={name} />}
      {current && (
        <img
          ref={imgRef}
          key={url}
          src={url}
          alt={`${name} card image`}
          width={600}
          height={900}
          loading="lazy"
          decoding="async"
          data-cover-fit={current.normalized ? 'normalized' : 'fallback'}
          className={cn('absolute inset-0 h-full w-full', current.normalized ? 'object-cover object-center' : 'object-cover object-top')}
          style={blurPx > 0 ? { filter: `blur(${blurPx}px)`, transform: 'scale(1.05)' } : undefined}
          onLoad={(e) => {
            // Tracking pixels and other 1px stand-ins count as missing.
            if (e.currentTarget.naturalWidth > 0 && e.currentTarget.naturalWidth < 16) fail(url);
            else setLoaded(url);
          }}
          onError={() => fail(url)}
        />
      )}
      {children}
    </div>
  );
}
