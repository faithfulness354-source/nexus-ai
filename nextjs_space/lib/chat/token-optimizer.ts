import 'server-only';
import { isDeletedMessage, messageContent } from '@/lib/llm/messages';
import { PERSONA_VISUAL_KEYWORDS } from '@/lib/hubs';

/**
 * Token-optimization pipeline for long-running roleplay sessions.
 * Pure helpers only — no I/O — so the route stays the single orchestration point.
 */

/** Verbatim dialogue window sent to the model. Older turns live in `conversation_summary`. */
export const LIVE_WINDOW_MESSAGES = 12;
/** Folding starts once the thread grows past this many messages. */
export const SUMMARY_TRIGGER_TOTAL = 16;
/** Fold older turns in batches, so summarization runs at most once per this many new turns. */
export const SUMMARY_BATCH = 8;
/** Heavy persona/lore entries load only when a trigger hits this many recent turns. */
export const CONDITIONAL_WINDOW = 4;

export interface SummaryTurn {
  role: string;
  content: string;
}

/** Newest `count` turns only; everything older is represented by the rolling summary. */
export function windowForModel<T>(messages: T[], count = LIVE_WINDOW_MESSAGES): T[] {
  return messages.slice(-Math.max(1, count));
}

/**
 * Text of the last `count` live turns plus the pending user line. Used to gate heavy
 * persona/lore context so it is injected only when its trigger keywords are actually in play.
 */
export function guardWindowText(
  messages: Array<{ role?: string; content?: unknown; deleted?: unknown }>,
  extra = '',
  count = CONDITIONAL_WINDOW,
): string {
  const live = (messages ?? []).filter((message) => !isDeletedMessage(message));
  const recent = live.slice(-Math.max(1, count)).map((message) => messageContent(message.content));
  return [...recent, extra].map((part) => part.trim()).filter(Boolean).join('\n');
}

/**
 * True when the oldest unsummarized turns should be folded into `conversation_summary`.
 * The first fold bootstraps once the thread passes 16 messages; after that, folding runs
 * every 8 new turns so the cheap summarizer is not called on every single turn.
 */
export function shouldFoldSummary(totalMessages: number, unsummarizedOlder: number, hasSummary = false): boolean {
  if (unsummarizedOlder < 1) return false;
  if (unsummarizedOlder >= SUMMARY_BATCH) return true;
  return !hasSummary && totalMessages > SUMMARY_TRIGGER_TOTAL;
}

/** True when a persona is directly addressed (meeting, appearance, introduction) in the guard window. */
export function hasPersonaTrigger(windowText: string): boolean {
  const text = (windowText ?? '').toLowerCase();
  if (!text) return false;
  return PERSONA_VISUAL_KEYWORDS.some((keyword) => new RegExp(`\\b${keyword}\\b`, 'i').test(text));
}

export interface TokenReport {
  sessionId: string;
  /** Tokens the unguarded, full-thread prompt would have sent. */
  rawTokens: number;
  /** Tokens actually sent after windowing, guarding, and summary folding. */
  optimizedTokens: number;
  rawMessages: number;
  optimizedMessages: number;
  loreRaw: number;
  loreKept: number;
  summaryTokens: number;
  personaHeavy: boolean;
}

/** Prints raw vs. optimized input tokens for the turn so the savings are verifiable in the server log. */
export function reportTokenSavings(report: TokenReport): void {
  const saved = Math.max(0, report.rawTokens - report.optimizedTokens);
  const pct = report.rawTokens > 0 ? Math.round((saved / report.rawTokens) * 100) : 0;
  console.log(
    `[tokens] session=${report.sessionId} raw=${report.rawTokens} optimized=${report.optimizedTokens} ` +
    `saved=${saved} (${pct}%) messages=${report.rawMessages}->${report.optimizedMessages} ` +
    `lore=${report.loreRaw}->${report.loreKept} summary=${report.summaryTokens}t persona=${report.personaHeavy ? 'full' : 'anchor'}`,
  );
}
