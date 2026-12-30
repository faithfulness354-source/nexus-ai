export const dynamic = 'force-dynamic';

import { after, NextResponse } from 'next/server';
import { getViewer } from '@/lib/access';
import { isSupabaseConfigured } from '@/lib/supabase/admin';
import { INBOUND_SYNC_ENABLED } from '@/lib/supabase/apply';
import { mintCloudSession } from '@/lib/supabase/identity';
import { pushLocalAccount } from '@/lib/supabase/sync';

function reply(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

function unavailable() {
  return reply({ configured: true, authenticated: false, error: 'Cloud session is unavailable. Try again later.' }, 503);
}

/** Turns the local login into a Supabase session the browser can use for direct writes. */
export async function GET() {
  try {
    if (!isSupabaseConfigured()) return reply({ configured: false });
    const viewer = await getViewer();
    if (!viewer?.user.email) return reply({ configured: true, authenticated: false }, 401);
    const session = await mintCloudSession(viewer.user.email, viewer.user.id);
    if (!session) return unavailable();
    const owner = { id: viewer.user.id, email: viewer.user.email };
    after(() => pushLocalAccount(owner).catch((error: unknown) => {
      console.error('Cloud push failed', error instanceof Error ? error.message : '');
    }));
    return reply({ configured: true, authenticated: true, inboundSync: INBOUND_SYNC_ENABLED, ...session });
  } catch (error) {
    console.error('GET /api/supabase/session error:', error instanceof Error ? error.message : 'unknown');
    return unavailable();
  }
}
