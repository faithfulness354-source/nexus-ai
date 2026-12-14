export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

import { NextResponse } from 'next/server';
import {
  authorizeCronRequest,
  keepAliveHeaders,
  pingKeepAlive,
} from '@/lib/keep-alive';

/**
 * Lightweight Supabase/Postgres wake probe for free-tier inactivity pause prevention.
 * Vercel Cron (Hobby: once daily) and external monitors (e.g. every 6h) should hit this.
 */
export async function GET(request: Request) {
  const authz = authorizeCronRequest(request);
  if (!authz.allowed) {
    return NextResponse.json(
      { ok: false, db: 'unavailable', error: authz.reason, timestamp: new Date().toISOString() },
      { status: 401, headers: keepAliveHeaders() },
    );
  }

  const result = await pingKeepAlive();
  if (!result.ok) {
    return NextResponse.json(
      {
        ok: false,
        db: 'unavailable',
        error: result.error,
        latencyMs: result.latencyMs,
        timestamp: result.timestamp,
      },
      { status: 503, headers: keepAliveHeaders() },
    );
  }

  return NextResponse.json(
    {
      ok: true,
      db: 'awake',
      latencyMs: result.latencyMs,
      timestamp: result.timestamp,
      via: result.via,
    },
    { status: 200, headers: keepAliveHeaders() },
  );
}

export async function POST(request: Request) {
  return GET(request);
}
