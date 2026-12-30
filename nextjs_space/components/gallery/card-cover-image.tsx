'use client';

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
  loading?: 'lazy' | 'eager';
  /** Extra classes for the decorative backdrop, such as a drift animation. */
  backdropClassName?: string;
}

/**
 * Two-layer auto-fit image used for every card, gallery, and avatar:
 * - blurred / darkened backdrop fills any spare space in the frame
 * - foreground uses object-contain so the whole image stays visible at any aspect ratio
 * `isolate` keeps both layers beneath badges and controls placed over the frame.
 */
export function CardCoverImage({
  src,
  alt,
  className,
  blurPx = 0,
  imgKey,
  onError,
  naturalClassName,
  loading = 'lazy',
  backdropClassName,
}: CardCoverImageProps) {
  return (
    <span
      className={cn(
        'relative isolate flex items-center justify-center overflow-hidden bg-gradient-to-br from-violet-900/60 via-slate-900 to-fuchsia-900/40',
        className,
      )}
    >
      <img
        aria-hidden
        data-fit-backdrop=""
        src={src}
        alt=""
        loading={loading}
        decoding="async"
        draggable={false}
        className={cn('pointer-events-none absolute inset-0 h-full w-full scale-110 object-cover blur-md brightness-50', backdropClassName)}
      />
      <img
        key={imgKey || src}
        data-fit-image=""
        src={src}
        alt={alt}
        loading={loading}
        decoding="async"
        className={cn(
          'object-contain object-center',
          naturalClassName ? cn('relative block h-auto w-full max-w-full', naturalClassName) : 'absolute inset-0 h-full w-full max-h-full max-w-full',
        )}
        style={blurPx > 0 ? { filter: `blur(${blurPx}px)` } : undefined}
        onError={onError}
      />
    </span>
  );
}
