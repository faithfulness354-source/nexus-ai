/**
 * Prefer env so a deleted/rotated Supabase project can be fixed from Vercel
 * without a code redeploy of a hardcoded hostname.
 * Legacy fallback kept only so older Android builds that omit the public URL
 * still resolve the historical project ref.
 */
export const LIVE_SUPABASE_URL = 'https://tlzfucupzqtihszptunx.supabase.co';

export function supabaseUrl(): string {
  const fromEnv = (
    process.env.NEXT_PUBLIC_SUPABASE_URL
    || process.env.SUPABASE_URL
    || process.env.EXPO_PUBLIC_SUPABASE_URL
    || ''
  ).trim();
  return fromEnv || LIVE_SUPABASE_URL;
}

export function supabaseAnonKey(): string {
  return (process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '').trim();
}

/** Live https project URL. Local Supabase hosts stay disconnected. */
export function usableSupabaseUrl(): string {
  const raw = supabaseUrl();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname.endsWith('.local');
    if (url.protocol === 'https:' && !local) return url.origin;
  } catch {
    return '';
  }
  return '';
}
