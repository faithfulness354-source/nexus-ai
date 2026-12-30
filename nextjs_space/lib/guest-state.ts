'use client';

import { NSFW_COOKIE } from '@/lib/nsfw-cookie';
import { readStoredNsfwView, writeNsfwView } from '@/lib/nsfw-view';
import { clearPersonaName } from '@/lib/persona';

/** Drops identity and 18+ state left in the browser, so a signed-out visitor starts clean. */
export function clearGuestState(): void {
  if (typeof window === 'undefined') return;
  try {
    clearPersonaName();
    window.localStorage.removeItem('nexus.lastPersonaId');
  } catch { /* private mode */ }
  try {
    window.sessionStorage.removeItem('age_verified');
  } catch { /* private mode */ }
  if (readStoredNsfwView() || document.cookie.includes(`${NSFW_COOKIE}=1`)) writeNsfwView(false);
}
