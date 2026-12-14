import 'server-only';
import { supabaseAdmin, isSupabaseConfigured } from '@/lib/supabase/admin';
import { prisma } from '@/lib/db';

export const KEEP_ALIVE_TIMEOUT_MS = 4000;

export type KeepAliveResult =
  | { ok: true; db: 'awake'; latencyMs: number; timestamp: string; via: 'supabase' | 'prisma' }
  | { ok: false; db: 'unavailable'; latencyMs: number; timestamp: string; error: string };

const NO_STORE = {
  'Cache-Control': 'no-store, max-age=0',
} as const;

export function keepAliveHeaders(extra?: HeadersInit): HeadersInit {
  return { ...NO_STORE, ...(extra ?? {}) };
}

/** True when CRON_SECRET is set and the request carries a matching Bearer or ?secret=. */
export function authorizeCronRequest(request: Request): { allowed: boolean; reason?: string } {
  const expected = process.env.CRON_SECRET?.trim() ?? '';
  if (!expected) return { allowed: true };

  const header = request.headers.get('authorization') ?? '';
  const bearer = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  let querySecret = '';
  try {
    querySecret = new URL(request.url).searchParams.get('secret')?.trim() ?? '';
  } catch {
    querySecret = '';
  }

  if (bearer && bearer === expected) return { allowed: true };
  if (querySecret && querySecret === expected) return { allowed: true };
  return { allowed: false, reason: 'Unauthorized keep-alive probe. Provide Authorization: Bearer <CRON_SECRET> or ?secret=.' };
}

/**
 * Minimal wake/read against Supabase (`characters.id`) with a hard 4s abort.
 * Falls back to Prisma `SELECT 1` when the service-role client is not configured,
 * so DATABASE_URL-only deploys still keep the pooler warm.
 */
export async function pingKeepAlive(timeoutMs = KEEP_ALIVE_TIMEOUT_MS): Promise<KeepAliveResult> {
  const started = Date.now();
  const timestamp = () => new Date().toISOString();
  const signal = AbortSignal.timeout(timeoutMs);

  if (isSupabaseConfigured()) {
    const admin = supabaseAdmin();
    if (!admin) {
      return {
        ok: false,
        db: 'unavailable',
        latencyMs: Date.now() - started,
        timestamp: timestamp(),
        error: 'Supabase service-role client is not available.',
      };
    }
    try {
      const query = admin.from('characters').select('id').limit(1).abortSignal(signal);
      const { data, error } = await query;
      const latencyMs = Date.now() - started;
      if (error) {
        return {
          ok: false,
          db: 'unavailable',
          latencyMs,
          timestamp: timestamp(),
          error: error.message || 'Supabase characters probe failed.',
        };
      }
      void data;
      return { ok: true, db: 'awake', latencyMs, timestamp: timestamp(), via: 'supabase' };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        db: 'unavailable',
        latencyMs: Date.now() - started,
        timestamp: timestamp(),
        error: /aborted|timeout/i.test(message)
          ? `Supabase keep-alive timed out after ${timeoutMs}ms`
          : message,
      };
    }
  }

  try {
    await Promise.race([
      prisma.$queryRaw`SELECT 1`,
      new Promise<never>((_, reject) => {
        const onAbort = () => reject(new Error(`Prisma keep-alive timed out after ${timeoutMs}ms`));
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      }),
    ]);
    return {
      ok: true,
      db: 'awake',
      latencyMs: Date.now() - started,
      timestamp: timestamp(),
      via: 'prisma',
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      db: 'unavailable',
      latencyMs: Date.now() - started,
      timestamp: timestamp(),
      error: message,
    };
  }
}
