'use client';

import { useState } from 'react';
import { cn } from '@/lib/utils';
import { CardCoverImage } from '@/components/gallery/card-cover-image';

const GRADIENTS = [
  'from-violet-600 to-fuchsia-500',
  'from-indigo-600 to-violet-500',
  'from-purple-600 to-pink-500',
  'from-slate-600 to-violet-600',
  'from-fuchsia-600 to-rose-500',
];

function pick(name: string) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return GRADIENTS[h % GRADIENTS.length];
}

export function CharacterAvatar({ src, name, className }: { src?: string | null; name?: string | null; className?: string }) {
  const [failed, setFailed] = useState('');
  const label = (name ?? '?').trim() || '?';
  const showImage = !!src && failed !== src;
  return (
    // A circle would clip the image's corners, so pictured avatars use a softened square.
    <div className={cn('relative shrink-0 flex items-center justify-center font-bold text-white bg-gradient-to-br', showImage ? 'rounded-[4px]' : 'rounded-full', pick(label), className)}>
      {showImage ? (
        <CardCoverImage src={src} alt={`${label} avatar`} className="absolute inset-0 h-full w-full" onError={() => setFailed(src)} />
      ) : (
        <span>{label.slice(0, 1).toUpperCase()}</span>
      )}
    </div>
  );
}
