'use client';

import { useState } from 'react';
import { cleanCoverUrl } from '@/lib/grid-cover';
import { mediaVersionUrl } from '@/lib/media-src';
import { CardCoverImage } from '@/components/gallery/card-cover-image';
import { CoverPlaceholder } from '@/components/gallery/grid-cover';

/** Full-frame cover for the character page: banner, then avatar, then the placeholder. */
export function DetailCover({ id, name, avatar, banner, version }: {
  id: string;
  name: string;
  avatar?: string | null;
  banner?: string | null;
  version?: string;
}) {
  const [failed, setFailed] = useState<string[]>([]);
  const src = [cleanCoverUrl(banner), cleanCoverUrl(avatar)].find((s) => s && !failed.includes(s));

  if (!src) {
    return (
      <div className="relative h-64 w-full overflow-hidden rounded-t-2xl sm:h-80">
        <CoverPlaceholder id={id} name={name} />
      </div>
    );
  }
  return (
    <CardCoverImage
      src={mediaVersionUrl(src, version)}
      alt={`${name} cover`}
      loading="eager"
      className="min-h-40 w-full rounded-t-2xl"
      naturalClassName="max-h-[75vh]"
      onError={() => setFailed((prev) => (prev.includes(src) ? prev : [...prev, src]))}
    />
  );
}
