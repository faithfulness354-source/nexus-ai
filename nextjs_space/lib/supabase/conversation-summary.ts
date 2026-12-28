import 'server-only';
import { prisma } from '@/lib/db';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { cloudUserId, ensureCloudUser } from '@/lib/supabase/identity';

export interface ConversationSummary {
  summary: string;
  upTo: number;
}

type Owner = { id: string; email: string };

/**
 * Reads the rolling `conversation_summary` from Supabase (`chats.conversation_summary`), which is the
 * source of truth for long sessions. Falls back to the Prisma `ChatSession.memorySummary` mirror when
 * the cloud is unreachable or has not been written yet.
 */
export async function loadConversationSummary(sessionId: string, owner: Owner): Promise<ConversationSummary> {
  const mirror = await prisma.chatSession
    .findUnique({ where: { id: sessionId }, select: { memorySummary: true, memorySummaryUpTo: true } })
    .catch(() => null);
  const local: ConversationSummary = {
    summary: (mirror?.memorySummary ?? '').trim(),
    upTo: mirror?.memorySummaryUpTo ?? 0,
  };

  const admin = supabaseAdmin();
  if (!admin || !sessionId) return local;
  try {
    const { data, error } = await admin
      .from('chats')
      .select('conversation_summary, conversation_summary_up_to')
      .eq('local_id', sessionId)
      .eq('user_id', cloudUserId(owner.id))
      .maybeSingle();
    if (error || !data) return local;
    const cloud: ConversationSummary = {
      summary: typeof data.conversation_summary === 'string' ? data.conversation_summary.trim() : '',
      upTo: Number.isFinite(Number(data.conversation_summary_up_to)) ? Number(data.conversation_summary_up_to) : 0,
    };
    // Supabase wins when it has a summary or is ahead of the local mirror.
    return cloud.summary || cloud.upTo > local.upTo ? cloud : local;
  } catch {
    return local;
  }
}

/**
 * Writes `conversation_summary` to Supabase, then mirrors it to `ChatSession.memorySummary`.
 * Best-effort: a failed cloud write still leaves the local mirror consistent.
 */
export async function saveConversationSummary(
  sessionId: string,
  owner: Owner,
  summary: string,
  upTo: number,
): Promise<void> {
  const clean = (summary ?? '').trim();
  const safeUpTo = Number.isFinite(upTo) ? Math.max(0, Math.floor(upTo)) : 0;

  const admin = supabaseAdmin();
  if (admin) {
    try {
      const userId = await ensureCloudUser(owner.email, owner.id);
      if (userId) {
        const session = await prisma.chatSession.findUnique({
          where: { id: sessionId },
          select: { characterId: true, title: true, model: true, provider: true },
        });
        await admin.from('chats').upsert({
          local_id: sessionId,
          user_id: userId,
          character_local_id: session?.characterId ?? null,
          title: session?.title ?? 'New Chat',
          model: session?.model ?? '',
          provider: session?.provider ?? '',
          conversation_summary: clean,
          conversation_summary_up_to: safeUpTo,
          updated_at: new Date().toISOString(),
        }, { onConflict: 'local_id' });
      }
    } catch (error) {
      console.error('[supabase] conversation summary write failed', error instanceof Error ? error.message : 'unknown');
    }
  }

  await prisma.chatSession
    .update({ where: { id: sessionId }, data: { memorySummary: clean, memorySummaryUpTo: safeUpTo } })
    .catch((error: unknown) => {
      console.error('[memory] Prisma mirror update failed', error instanceof Error ? error.message : 'unknown');
    });
}
