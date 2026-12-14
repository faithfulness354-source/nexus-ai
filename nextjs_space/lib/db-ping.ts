import 'server-only';
import { prisma } from '@/lib/db';

/** Connection / DNS / timeout style failures (not missing-column schema drift). */
export function isDatabaseUnavailableError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  const code = typeof err === 'object' && err && 'code' in err ? String((err as { code?: unknown }).code) : '';
  return (
    code === 'P1001'
    || code === 'P1002'
    || code === 'P1008'
    || code === 'P1017'
    || /Can't reach database server/i.test(message)
    || /Server has closed the connection/i.test(message)
    || /Connection timed out/i.test(message)
    || /connect ECONNREFUSED/i.test(message)
    || /getaddrinfo (ENOTFOUND|EAI_AGAIN)/i.test(message)
    || /NXDOMAIN/i.test(message)
    || /the database system is starting up/i.test(message)
  );
}

let lastPing: { at: number; ok: boolean } | null = null;
const PING_TTL_MS = 15_000;

/**
 * Fast SELECT 1 with a hard wall-clock budget so schema healers do not burn the
 * whole serverless timeout when DATABASE_URL points at a deleted/paused host.
 */
export async function pingDatabase(budgetMs = 2500): Promise<boolean> {
  const now = Date.now();
  if (lastPing && now - lastPing.at < PING_TTL_MS) return lastPing.ok;

  let ok = false;
  try {
    await Promise.race([
      prisma.$queryRaw`SELECT 1`,
      new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error(`Database ping timed out after ${budgetMs}ms`)), budgetMs);
      }),
    ]);
    ok = true;
  } catch (err) {
    console.warn('[db-ping]', err instanceof Error ? err.message.slice(0, 240) : err);
    ok = false;
  }
  lastPing = { at: Date.now(), ok };
  return ok;
}
