export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

import { timingSafeEqual } from 'crypto';
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' } as const;

/** Constant-time compare so a wrong-length/guess token cannot be distinguished by timing. */
function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

function bearerToken(request: Request): string {
  const header = request.headers.get('authorization') ?? '';
  return header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
}

/**
 * Read-only Supabase keep-alive for the `nexus` schema (free-tier pause prevention).
 *
 * Auth: requires `Authorization: Bearer <CRON_SECRET>`. If `CRON_SECRET` is unset, or the
 * token does not match, the request is rejected with 401 (fail closed — never fail open).
 * The probe runs a single lightweight read-only query and returns no row data and no secrets.
 */
export async function GET(request: Request) {
  const expected = (process.env.CRON_SECRET ?? '').trim();
  const provided = bearerToken(request);

  if (!expected || !provided || !safeEqual(provided, expected)) {
    return NextResponse.json(
      { ok: false, error: 'Unauthorized', timestamp: new Date().toISOString() },
      { status: 401, headers: NO_STORE },
    );
  }

  const started = Date.now();
  try {
    // Single lightweight read-only query against the nexus schema. No writes.
    await prisma.$queryRaw`SELECT id FROM nexus."User" LIMIT 1`;
    return NextResponse.json(
      { ok: true, schema: 'nexus', latencyMs: Date.now() - started, timestamp: new Date().toISOString() },
      { status: 200, headers: NO_STORE },
    );
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        schema: 'nexus',
        error: err instanceof Error ? err.message : 'keep-alive query failed',
        latencyMs: Date.now() - started,
        timestamp: new Date().toISOString(),
      },
      { status: 503, headers: NO_STORE },
    );
  }
}
