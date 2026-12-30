import 'server-only';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { supabaseAnonKey, usableSupabaseUrl } from '@/lib/supabase/env';

let admin: SupabaseClient | null = null;
let adminKey = '';

export function isSupabaseConfigured(): boolean {
  return Boolean(usableSupabaseUrl() && supabaseAnonKey() && process.env.SUPABASE_SERVICE_ROLE_KEY?.trim());
}

/** Service-role client. Stays on the server and bypasses row security for sync. */
export function supabaseAdmin(): SupabaseClient | null {
  const url = usableSupabaseUrl();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? '';
  if (!url || !key) return null;
  if (!admin || adminKey !== key) {
    admin = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
      accessToken: async () => key,
    });
    adminKey = key;
  }
  return admin;
}

let authAdmin: SupabaseClient | null = null;
let authAdminKey = '';

/**
 * Service-role client for `auth.admin` calls. The shared client above sets
 * `accessToken`, which makes supabase-js throw on any access to `.auth`.
 */
export function supabaseAuthAdmin(): SupabaseClient | null {
  const url = usableSupabaseUrl();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? '';
  if (!url || !key) return null;
  if (!authAdmin || authAdminKey !== key) {
    authAdmin = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    authAdminKey = key;
  }
  return authAdmin;
}

/** Single-use client that signs in as one user, so no shared client ever holds that session. */
export function supabaseSignInClient(): SupabaseClient | null {
  const url = usableSupabaseUrl();
  const key = supabaseAnonKey();
  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
