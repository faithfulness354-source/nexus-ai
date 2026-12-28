import 'server-only';
import type { LLMMessage } from '../types';
import { messageContent, normalizeProviderMessages, sanitizeChatHistory } from './messages';

export type CacheControl = { type: 'ephemeral' };

export interface ContentBlock {
  type: 'text';
  text: string;
  cache_control?: CacheControl;
}

/** OpenRouter caps `session_id` at 256 characters. */
const SESSION_ID_MAX = 256;
const EPHEMERAL: CacheControl = { type: 'ephemeral' };

type WireMessage = { role: 'system' | 'user' | 'assistant'; content: string | ContentBlock[] };

/**
 * Stable per-conversation key. OpenRouter uses `session_id` as the sticky-routing key, so every
 * turn of one chat keeps hitting the same provider endpoint and its warm prompt cache.
 */
export function openRouterSessionId(sessionId: string): string {
  const clean = (sessionId ?? '').trim().replace(/[^A-Za-z0-9._-]/g, '');
  if (!clean) return '';
  return `nexus-chat-${clean}`.slice(0, SESSION_ID_MAX);
}

/**
 * Content blocks for the leading system message. The static prefix (authority directive, character
 * card, persona, lore, length rules) carries the `cache_control` breakpoint; the dynamic tail
 * (rolling summary, live status) stays outside it so the cached prefix remains byte-stable.
 */
export function cacheableSystemBlocks(staticPrefix: string, dynamicTail?: string): ContentBlock[] {
  const blocks: ContentBlock[] = [{ type: 'text', text: staticPrefix, cache_control: EPHEMERAL }];
  const tail = (dynamicTail ?? '').trim();
  if (tail) blocks.push({ type: 'text', text: tail });
  return blocks;
}

export interface OpenRouterBodyParams {
  model: string;
  messages: LLMMessage[];
  temperature: number;
  topP: number;
  maxTokens: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  sessionId?: string;
  systemBlocks?: ContentBlock[];
  /** Accepted for signature parity with the OpenAI body builder; serialized text-only like before. */
  images?: unknown[];
}

/** OpenRouter chat-completions body: cacheable system blocks plus the sticky-routing session id. */
export function openRouterChatBody(params: OpenRouterBodyParams): Record<string, unknown> {
  const messages: WireMessage[] = normalizeProviderMessages(sanitizeChatHistory(params.messages)).map((message) => ({
    role: message.role,
    content: String(messageContent(message.content)),
  }));

  if (params.systemBlocks?.length) {
    const systemIndex = messages.findIndex((message) => message.role === 'system');
    const block: WireMessage = { role: 'system', content: params.systemBlocks };
    if (systemIndex >= 0) messages[systemIndex] = block;
    else messages.unshift(block);
  }

  const body: Record<string, unknown> = {
    model: params.model,
    messages,
    stream: true,
    temperature: params.temperature,
    top_p: params.topP,
    max_tokens: params.maxTokens,
  };
  if (params.frequencyPenalty) body.frequency_penalty = params.frequencyPenalty;
  if (params.presencePenalty) body.presence_penalty = params.presencePenalty;

  const session = (params.sessionId ?? '').trim();
  if (session) body.session_id = session.slice(0, SESSION_ID_MAX);
  return body;
}
