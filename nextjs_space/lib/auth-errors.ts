import 'server-only';
import { NextResponse } from 'next/server';

/** Recovery failure whose message is safe to show to the person signing in. */
export class AuthFlowError extends Error {
  constructor(message: string, readonly code: string, readonly status = 500) {
    super(message);
    this.name = 'AuthFlowError';
  }
}

const DB_UNREACHABLE = new Set(['P1000', 'P1001', 'P1002', 'P1008', 'P1017', 'P2024', 'P2028']);

/** Maps a thrown error to a specific, client-safe response. Raw database text stays in the logs. */
export function authErrorResponse(scope: string, action: string, err: unknown): NextResponse {
  if (err instanceof AuthFlowError) {
    console.error(`[${scope}] ${err.code}: ${err.message}`);
    return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
  }
  console.error(`[${scope}] error:`, err);
  const e = err as { code?: string; errorCode?: string; name?: string } | null;
  const code = e?.code || e?.errorCode || '';

  let status = 500;
  let outCode = 'AUTH_INTERNAL_ERROR';
  // Prisma messages can include query details, so only their code is shown.
  const raw = err instanceof Error && !e?.name?.startsWith('Prisma') ? err.message.replace(/\w+:\/\/\S+/g, '[url]').slice(0, 200) : '';
  let error = `${action} because of an unexpected server error${code ? ` (${code})` : e?.name ? ` (${e.name})` : ''}${raw ? `: ${raw}` : '. Details are in the server logs.'}`;

  if (DB_UNREACHABLE.has(code) || e?.name === 'PrismaClientInitializationError') {
    status = 503;
    outCode = 'DATABASE_UNAVAILABLE';
    error = `${action} because the account database is unreachable${code ? ` (${code})` : ''}. Check DATABASE_URL and that the database is running.`;
  } else if (code === 'P2021' || code === 'P2022') {
    outCode = 'DATABASE_SCHEMA_MISMATCH';
    error = `${action} because the account database is missing a required table or column (${code}).`;
  } else if (code === 'P2025') {
    status = 404;
    outCode = 'ACCOUNT_NOT_FOUND';
    error = `${action} because that account no longer exists.`;
  }
  return NextResponse.json({ error, code: outCode }, { status });
}
