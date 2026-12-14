export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { getViewer } from '@/lib/access';
import { publicHealth, runHealthChecks } from '@/lib/health';
import { logEvent } from '@/lib/logger';
import { pingDatabase } from '@/lib/db-ping';
import { ensureVisualColumns } from '@/lib/ensure-visual-columns';
import { ensureCreditRpcs } from '@/lib/ensure-credit-rpc';
import { ensureGenerationLimitTables } from '@/lib/ensure-generation-limits';

export async function GET() {
  try {
    // Skip additive schema heal when the DB host is gone — otherwise each DDL attempt
    // waits on TCP/DNS timeouts and Vercel returns an empty 500.
    if (await pingDatabase()) {
      await ensureVisualColumns().catch((err) => {
        console.error('[health] ensureVisualColumns failed:', err instanceof Error ? err.message : err);
      });
      await ensureCreditRpcs().catch((err) => {
        console.error('[health] ensureCreditRpcs failed:', err instanceof Error ? err.message : err);
      });
      await ensureGenerationLimitTables().catch((err) => {
        console.error('[health] ensureGenerationLimitTables failed:', err instanceof Error ? err.message : err);
      });
    }
    const [viewer, report] = await Promise.all([getViewer(), runHealthChecks()]);
    if (report.status === 'down') {
      void logEvent({
        severity: 'CRITICAL',
        source: 'health',
        message: report.checks.database.detail,
        route: '/api/health',
      });
    }
    const connected = report.checks.database.ok;
    const body = viewer?.isCreatorAdmin
      ? { ...report, status: connected ? 'ok' : 'down', db: connected ? 'connected' : 'unavailable' }
      : publicHealth(report);
    return NextResponse.json(body, { status: connected ? 200 : 503 });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Health check failed';
    void logEvent({ severity: 'CRITICAL', source: 'health', message, route: '/api/health', stack: error instanceof Error ? error.stack : '' });
    return NextResponse.json({ status: 'down', db: 'unavailable', time: new Date().toISOString() }, { status: 503 });
  }
}
