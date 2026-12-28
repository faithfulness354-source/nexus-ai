import 'server-only';
import { summaryPrompt, extractiveSummary, truncateTokens, SUMMARY_TOKEN_LIMIT } from '@/lib/payload-router';
import { resolveOpenRouterKey } from '@/lib/vision/vlm';
import { OPENROUTER_DEFAULT_MODEL, usableOpenRouterModel } from '@/lib/types';
import { saveConversationSummary } from '@/lib/supabase/conversation-summary';
import { shouldFoldSummary, LIVE_WINDOW_MESSAGES, type SummaryTurn } from '@/lib/chat/token-optimizer';
import { estimateTokens } from '@/lib/tokens';

const SUMMARY_TIMEOUT_MS = 20_000;

/**
 * Cheap model used to fold old turns into the rolling summary. Override with
 * OPENROUTER_SUMMARY_MODEL; otherwise reuse the configured OpenRouter default.
 */
export function summaryModel(): string {
  return (
    usableOpenRouterModel(process.env.OPENROUTER_SUMMARY_MODEL) ||
    usableOpenRouterModel(process.env.OPENROUTER_MODEL_NAME) ||
    usableOpenRouterModel(OPENROUTER_DEFAULT_MODEL) ||
    OPENROUTER_DEFAULT_MODEL
  );
}

/** One non-streaming OpenRouter call. Returns '' when no key is set or the call fails. */
async function foldViaModel(
  previous: string,
  batch: SummaryTurn[],
  charName: string,
  userName: string,
): Promise<string> {
  const key = await resolveOpenRouterKey();
  if (!key) return '';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SUMMARY_TIMEOUT_MS);
  try {
    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
        'HTTP-Referer': 'https://nexus-roleplay.app',
        'X-Title': 'Nexus AI Memory',
      },
      body: JSON.stringify({
        model: summaryModel(),
        temperature: 0.3,
        max_tokens: SUMMARY_TOKEN_LIMIT,
        messages: summaryPrompt(previous, batch, charName, userName),
      }),
    });
    if (!res.ok) return '';
    const json: any = await res.json().catch(() => null);
    return String(json?.choices?.[0]?.message?.content ?? '').trim();
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

export interface RefreshSummaryOptions {
  sessionId: string;
  owner: { id: string; email: string };
  /** The full turn list including the just-saved assistant reply. */
  messages: SummaryTurn[];
  previous: string;
  upTo: number;
  windowSize?: number;
  charName: string;
  userName: string;
}

/**
 * Folds the oldest unsummarized turns into `conversation_summary` once the thread is long enough
 * (past 16 messages, or every 8 new turns). Best-effort background work: it never throws into the
 * chat response, and falls back to an extractive summary when the cheap model call fails.
 */
export async function refreshConversationSummary(opts: RefreshSummaryOptions): Promise<void> {
  try {
    const windowSize = opts.windowSize ?? LIVE_WINDOW_MESSAGES;
    const olderCount = Math.max(0, opts.messages.length - windowSize);
    const unsummarized = olderCount - Math.max(0, opts.upTo);
    if (!shouldFoldSummary(opts.messages.length, unsummarized, Boolean((opts.previous ?? '').trim()))) return;

    const batch = opts.messages.slice(Math.max(0, opts.upTo), olderCount);
    if (!batch.length) return;

    let summary = await foldViaModel(opts.previous, batch, opts.charName, opts.userName);
    if (!summary || summary.startsWith('[Error')) summary = extractiveSummary(opts.previous, batch);
    summary = truncateTokens(summary, SUMMARY_TOKEN_LIMIT);
    if (!summary) return;

    await saveConversationSummary(opts.sessionId, opts.owner, summary, olderCount);
    console.log(
      `[memory] conversation_summary session=${opts.sessionId} upTo=${olderCount} ` +
      `folded=${batch.length} tokens≈${estimateTokens(summary)}`,
    );
  } catch (err) {
    console.error('[memory] conversation summary update failed:', err instanceof Error ? err.message : err);
  }
}
