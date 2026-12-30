'use client';

import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';

interface CardCoverImageProps {
  src: string;
  alt: string;
  /** Outer frame classes (include aspect-* / absolute inset-0 as needed). */
  className?: string;
  /** Optional extra blur on the foreground (profile style). */
  blurPx?: number;
  imgKey?: string;
  onError?: () => void;
  /**
   * Size the frame from the image's own aspect ratio. Pass the classes that bound the
   * image, such as `max-h-[28rem]`. Without it the image fills a frame of fixed size.
   */
  naturalClassName?: string;
  /**
   * Render only the image at its natural aspect ratio, with no frame or backdrop.
   * `className` then applies to the image itself and defaults to full width.
   * Cap the width on the parent, because globals.css forces `max-width: 100%` on these images
   * inside preview and editor containers (`.card-form`, `[data-image-preview]`).
   */
  natural?: boolean;
  loading?: 'lazy' | 'eager';
  /** Extra classes for the decorative backdrop, such as a drift animation. */
  backdropClassName?: string;
}

/**
 * Two-layer auto-fit image used for editors, galleries, and avatars (grid cards use GridCover):
 * - blurred / darkened backdrop fills any spare space in the frame
 * - foreground uses object-contain so the whole image stays visible at any aspect ratio
 * Only the backdrop layer clips, so no ancestor of the foreground image hides overflow.
 * `isolate` keeps both layers beneath badges and controls placed over the frame.
 * Editors pass `natural` so the layout follows the image's own shape.
 */
export function CardCoverImage({
  src,
  alt,
  className,
  blurPx = 0,
  imgKey,
  onError,
  naturalClassName,
  natural = false,
  loading = 'lazy',
  backdropClassName,
}: CardCoverImageProps) {
  const imgRef = useRef<HTMLImageElement>(null);
  const [loadedSrc, setLoadedSrc] = useState('');
  const [failedSrc, setFailedSrc] = useState('');
  const onErrorRef = useRef(onError);
  useEffect(() => { onErrorRef.current = onError; });

  // An image can finish, or fail, before hydration attaches the handlers.
  useEffect(() => {
    const img = imgRef.current;
    if (img?.complete && img.naturalWidth > 0) setLoadedSrc(src);
    else if (img?.complete && natural) setFailedSrc(src);
    else if (img?.complete && onErrorRef.current) {
      img.decode().catch(() => { if (imgRef.current === img) onErrorRef.current?.(); });
    }
  }, [src, imgKey, natural]);

  if (natural) {
    const loaded = loadedSrc === src;
    return (
      <img
        ref={imgRef}
        key={imgKey || src}
        data-fit-image=""
        src={src}
        alt={alt}
        loading={loading}
        decoding="async"
        className={cn(
          'block h-auto w-full max-w-full rounded-[inherit] object-contain',
          // Hold some space until the image arrives, or for good if it cannot load.
          !loaded && 'min-h-24 min-w-24',
          failedSrc === src && !loaded && 'bg-secondary',
          className,
        )}
        style={blurPx > 0 ? { filter: `blur(${blurPx}px)` } : undefined}
        onLoad={() => setLoadedSrc(src)}
        onError={() => { setFailedSrc(src); onError?.(); }}
      />
    );
  }

  return (
    <span
      className={cn(
        'relative isolate flex items-center justify-center rounded-[inherit] bg-gradient-to-br from-violet-900/60 via-slate-900 to-fuchsia-900/40',
        className,
      )}
    >
      <span aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]">
        {loadedSrc === src && (
          <span
            data-fit-backdrop=""
            className={cn('absolute inset-0 scale-110 bg-cover bg-center bg-no-repeat blur-md brightness-50', backdropClassName)}
            style={{ backgroundImage: `url(${JSON.stringify(src)})` }}
          />
        )}
      </span>
      <img
        ref={imgRef}
        key={imgKey || src}
        data-fit-image=""
        src={src}
        alt={alt}
        loading={loading}
        decoding="async"
        className={cn(
          'rounded-[inherit] object-contain',
          naturalClassName ? cn('relative block h-auto w-full max-w-full', naturalClassName) : 'absolute inset-0 h-full w-full max-h-full max-w-full',
        )}
        style={blurPx > 0 ? { filter: `blur(${blurPx}px)` } : undefined}
        onLoad={() => setLoadedSrc(src)}
        onError={onError}
      />
    </span>
  );
}
