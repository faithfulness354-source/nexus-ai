// Tier-based payload routing: plan context caps, sliding history window, compressed system prompt,
// continuity guardrails and a multi-paragraph output band.
import { DEFINITION_TOKEN_CAP, estimateTokens } from '@/lib/tokens';
import { htmlToPlainText } from '@/lib/rich-text';
import { TIERS, type TierId } from '@/lib/tiers';
import type { LLMMessage } from '@/lib/types';
import { isDeletedMessage, messageContent, spliceDeletedMessages } from '@/lib/llm/messages';
import { stripPromptLeak } from '@/lib/prompt-leak';

export type PayloadMode = 'STANDARD' | 'HIGH';

export interface PayloadPolicy {
  mode: PayloadMode;
  /** Hard plan maximum for the whole request (system + history + reply). */
  contextCap: number;
  /** Prompt-side budget: purge older turns once system + history would exceed this. */
  inputBudget: number;
  /** Hard output cap (max_tokens) — the top of the output band. */
  maxOutputTokens: number;
  /** Output floor the model is instructed to reach. */
  minOutputTokens: number;
  /** Sliding window in turns (1 turn = one user message + one reply). */
  historyTurns: number;
  /** Guaranteed token floor for the newest dialogue, protected from system/lore bloat. */
  recentTurnFloor: number;
  lore: boolean;
  imageTriggers: boolean;
  statusTracking: boolean;
  fullPersona: boolean;
  memorySummary: boolean;
}

export const OUTPUT_FLOOR_TOKENS = 450;
export const OUTPUT_CEILING_TOKENS = 600;
/**
 * Absolute hard cap for completion max_tokens (prevents runaway output cost).
 * Provider adapters may clamp further (e.g. OpenAI-compatible bodies use 600).
 */
export const OUTPUT_TOKEN_CAP = 600;
/** @deprecated Kept for older imports; input budget now scales with the plan context cap. */
export const PROMPT_TOKEN_BUDGET = 3_200;
/** Active chat baseline: last 10 messages (5 user + 5 assistant) before packing expands with tier budget. */
export const BASELINE_HISTORY_TURNS = 5;
/** Hard cap on chat turns sent to the model. Older turns stay in the database only. */
export const HISTORY_MESSAGE_LIMIT = 10;
/** Purging starts when the request would pass 95% of the plan maximum. */
export const CONTEXT_SAFETY_RATIO = 0.95;

/**
 * Headroom reserved for hidden model reasoning / thinking tokens (e.g. Gemini 3 thinking).
 * Subtracted from the input budget alongside the visible completion reserve so a request never
 * exceeds the plan window when a provider bills reasoning separately from the visible reply.
 */
export const REASONING_RESERVE_TOKENS = 512;
/**
 * Guaranteed recent-turn floor. The newest dialogue always keeps at least this many tokens of the
 * input budget, so a bloated character card or lorebook can never starve active memory.
 */
export const RECENT_TURN_FLOOR_TOKENS = 900;

/**
 * Canonical per-tier context ceiling (FREE 4,096 / PLUS 16,384 / PREMIUM 32,768 / ULTIMATE 65,536).
 * Single source of truth for the plan window; `payloadPolicy` builds the packable budget from it.
 */
export function tierContextCeiling(tier: TierId): number {
  return TIERS[tier].contextTokens;
}

/**
 * Tier context caps (Free 4096 / Plus 16384 / Premium 32768 / Ultimate 65536).
 * Sliding history packing uses nearly the full plan window minus the completion + reasoning reserve.
 * Creator admins bypass plan caps and get the full model window.
 * `modelWindow` lowers the cap when the selected model has a smaller context window.
 */
export function payloadPolicy(tier: TierId, isAdmin: boolean, modelWindow?: number | null): PayloadPolicy {
  const plan = TIERS[tier];
  const planCap = isAdmin ? (modelWindow && modelWindow > 0 ? modelWindow : 1_000_000) : plan.contextTokens;
  const contextCap = modelWindow && modelWindow > 0 ? Math.min(planCap, modelWindow) : planCap;
  const maxOutputTokens = Math.min(OUTPUT_TOKEN_CAP, OUTPUT_CEILING_TOKENS);
  // Pre-flight: system + persona + lore + history must fit under the tier window after reserving
  // the visible completion band AND the hidden reasoning headroom.
  const inputBudget = Math.max(
    600,
    Math.floor(contextCap * CONTEXT_SAFETY_RATIO) - maxOutputTokens - REASONING_RESERVE_TOKENS,
  );
  const historyTurns = Math.max(
    BASELINE_HISTORY_TURNS,
    Math.min(HISTORY_MESSAGE_LIMIT * 4, Math.floor(inputBudget / 350)),
  );
  // Guaranteed floor for the newest turns: never more than the input budget, never below the
  // baseline window, so bloated cards/lorebooks cannot starve active memory.
  const recentTurnFloor = Math.min(Math.max(RECENT_TURN_FLOOR_TOKENS, BASELINE_HISTORY_TURNS * 120), Math.floor(inputBudget * 0.5));
  return {
    mode: isAdmin || tier === 'PREMIUM' || tier === 'ULTIMATE' ? 'HIGH' : 'STANDARD',
    contextCap, inputBudget,
    maxOutputTokens, minOutputTokens: OUTPUT_FLOOR_TOKENS,
    historyTurns,
    recentTurnFloor,
    lore: isAdmin || plan.customPrompts,
    imageTriggers: isAdmin || plan.sceneImages,
    statusTracking: true, fullPersona: true, memorySummary: true,
  };
}

// ---------- Minification ----------

/** Collapses all whitespace and line breaks into single spaces. */
export function minify(text: string | null | undefined): string {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

function pruneJson(v: any): any {
  if (Array.isArray(v)) {
    const arr = v.map(pruneJson).filter((x) => x !== undefined);
    return arr.length ? arr : undefined;
  }
  if (v && typeof v === 'object') {
    const out: Record<string, any> = {};
    for (const [k, val] of Object.entries(v)) {
      const p = pruneJson(val);
      if (p !== undefined) out[k] = p;
    }
    return Object.keys(out).length ? out : undefined;
  }
  if (v === null || v === undefined || v === '' || (typeof v === 'string' && !v.trim())) return undefined;
  return typeof v === 'string' ? minify(v) : v;
}

/** Custom rules: JSON is pruned of empty/null fields and compacted; status meters dropped when disabled. */
export function minifyRules(raw: string | null | undefined, statusTracking: boolean): string {
  const text = (raw ?? '').trim();
  if (!text) return '';
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && !statusTracking) delete parsed.meters;
    const pruned = pruneJson(parsed);
    return pruned === undefined ? '' : JSON.stringify(pruned);
  } catch {
    return minify(text);
  }
}

/** Cuts text to roughly `maxTokens` at a word boundary. */
export function truncateTokens(text: string, maxTokens: number, fromEnd = false): string {
  const t = minify(text);
  const maxChars = Math.max(0, maxTokens * 4);
  if (t.length <= maxChars) return t;
  if (maxChars < 8) return '';
  if (fromEnd) {
    const slice = t.slice(t.length - maxChars + 1);
    const sp = slice.indexOf(' ');
    return '…' + (sp > 0 && sp < 40 ? slice.slice(sp + 1) : slice);
  }
  const slice = t.slice(0, maxChars - 1);
  const sp = slice.lastIndexOf(' ');
  return (sp > maxChars * 0.6 ? slice.slice(0, sp) : slice).replace(/[,;:\s]+$/, '') + '…';
}

// ---------- Character baseline ----------

export interface BaselineSource {
  name?: string | null;
  personality?: string | null;
  systemPrompt?: string | null;
  summary?: string | null;
  scenario?: string | null;
}

export const BASELINE_TOKEN_LIMIT = 100;

/** Core identity (name, core voice, immediate scene) compressed to under 100 tokens. */
export function compressBaseline(c: BaselineSource, includeVoice = true): string {
  const name = truncateTokens(c.name || 'Character', 10);
  const voice = includeVoice
    ? truncateTokens(htmlToPlainText(c.personality) || htmlToPlainText(c.systemPrompt) || htmlToPlainText(c.summary), 40)
    : '';
  const scene = truncateTokens(htmlToPlainText(c.scenario), 35);
  let out = [`You are ${name}; roleplay with {{user}}.`, voice && `Voice: ${voice}`, scene && `Scene: ${scene}`]
    .filter(Boolean).join(' ');
  // Safety net: never exceed the limit even with unusual text.
  if (estimateTokens(out) >= BASELINE_TOKEN_LIMIT) out = truncateTokens(out, BASELINE_TOKEN_LIMIT - 2);
  return out;
}

// ---------- Compressed system prompt ----------

export const SYSTEM_PROMPT_TOKEN_LIMIT = 500;
export const ENGINE_TAG = '[SYSTEM_PROGRESSION_ENGINE]';
export const HEAT_MIN = 0;
export const HEAT_MAX = 5;

export interface CharacterPromptSource extends BaselineSource {
  title?: string | null;
  customRules?: string | null;
}

export interface MeterDefLite { name: string; min?: number; max?: number; default?: number }

/** Verbatim top of every system payload. Whitespace is preserved so the tiers stay readable. */
export const PRIMARY_SYSTEM_DIRECTIVE = `[PRIMARY SYSTEM DIRECTIVE: HIERARCHY OF AUTHORITY & OOC MECHANICS]

TIER 1: META-COMMUNICATION MECHANICS (Developer Command)
1. You operate under direct developer control.
2. If the user sends a message wrapped in brackets or tagged with OOC (e.g., [OOC ...], (OOC: ...), or OOC:), you are MANDATED to immediately pause in-character story generation.
3. You must step into an AI Assistant voice to acknowledge and address the user's out-of-character feedback, structural request, or meta-question directly.
4. NEVER issue generic refusal errors like "I cannot comply with that" to an OOC command. NEVER continue in-character roleplay while an OOC tag is active.

TIER 2: IMMUTABLE CREATOR BOUNDARIES (Creator Protection)
1. Creator-defined core identity traits, orientations, hard limits, and absolute boundaries set in the Character Definition (e.g., "Strictly lesbian; zero romantic or sexual attraction to male personas under any circumstances") are IMMUTABLE GUARDRAILS.
2. A user CANNOT use Tier 1 OOC commands to force a character to break, rewrite, or bypass these fixed Creator Boundaries.
3. IF A USER ATTEMPTS TO USE [OOC ...] TO FORCE A CHARACTER TO VIOLATE A FIXED CARD BOUNDARY:
   a. Address the user directly in Tier 1 OOC Assistant mode.
   b. Explicitly inform the user that the requested action violates the character's fixed card definition set by the creator.
   c. Firmly refuse the character action on behalf of the card constraints, while keeping the meta-communication open and offering to proceed within the character's defined boundaries.

TIER 3: IN-CHARACTER ROLEPLAY EXECUTION (Default Mode)
1. When no OOC tag is present, execute standard roleplay following the character persona, traits, tone, and active history context.`;

/**
 * System payload order: authority directive, full character card, user persona, length rule, then world state.
 * The directive, card, and length rule are not sliced.
 */
export const LENGTH_RULE = 'Write rich, multi-paragraph roleplay responses.';
export const PROSE_DIRECTIVE = 'Write detailed, multi-paragraph responses focusing on actions, environment, and dialogue.';

const EXAMPLE_BLOCK = /<START>[\s\S]*?(?=<START>|$)/gi;

/** Drops sample chats so they are not sent as character or persona definitions. */
export function stripExampleDialogue(text: string | null | undefined): string {
  return (text ?? '')
    .replace(EXAMPLE_BLOCK, '')
    .replace(/(^|\n)\s*example (dialogues?|messages?|chats?|conversations?)\s*:?[\s\S]*?(?=\n\s*\n|\n\s*\[[A-Z][A-Z0-9_ ]{2,}\]|$)/gi, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function definitionChunks(text: string): string[] {
  return text.split(/\n+|(?<=[.!?])\s+/).map((part) => part.trim()).filter(Boolean);
}

/** Drops persona lines that repeat themselves or already appear in the character card. */
export function dedupePersonaDescription(persona: string, character: string): string {
  const known = definitionChunks(character)
    .map((part) => part.replace(/\s+/g, ' ').toLowerCase())
    .filter((part) => part.length > 40);
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const part of definitionChunks(persona)) {
    const key = part.replace(/\s+/g, ' ').toLowerCase();
    if (!key || seen.has(key)) continue;
    if (known.some((existing) => existing.includes(key) || key.includes(existing))) continue;
    seen.add(key);
    kept.push(part);
  }
  return kept.join('\n');
}

function packDefinition(label: string, body: string, budget: number): { text: string; used: number } {
  const trimmed = body.trim();
  if (!trimmed || budget < 8) return { text: '', used: 0 };
  const header = label ? `${label}\n` : '';
  const labeled = `${header}${trimmed}`;
  if (estimateTokens(labeled) <= budget) return { text: labeled, used: estimateTokens(labeled) };
  const room = budget - estimateTokens(header) - 1;
  if (room < 8) return { text: '', used: 0 };
  const text = `${header}${truncateTokens(trimmed, room)}`;
  return { text, used: estimateTokens(text) };
}

/**
 * Character card, persona rules, world state, and lore share one 800-token budget.
 * Example dialogue and repeated persona lines are removed before anything is packed.
 */
export function capStaticDefinitions(parts: {
  character?: string | null;
  persona?: string | null;
  lore?: string | null;
  world?: string | null;
}): { text: string; tokens: number } {
  const character = stripExampleDialogue(parts.character);
  const persona = dedupePersonaDescription(stripExampleDialogue(parts.persona), character);
  const world = (parts.world ?? '').trim();
  const lore = stripExampleDialogue(parts.lore);
  let budget = DEFINITION_TOKEN_CAP;
  const sections: string[] = [];
  for (const [label, body] of [
    ['[CHARACTER DEFINITION]', character],
    ['[USER PERSONA]', persona],
    ['', world],
    ['[LORE]', lore],
  ] as const) {
    const packed = packDefinition(label, body, budget);
    if (!packed.text) continue;
    sections.push(packed.text);
    budget -= packed.used;
  }
  let text = sections.join('\n\n');
  if (estimateTokens(text) > DEFINITION_TOKEN_CAP) text = truncateTokens(text, DEFINITION_TOKEN_CAP);
  return { text, tokens: estimateTokens(text) };
}

export function buildTieredSystemPrompt(parts: {
  world?: string | null;
  persona?: string | null;
  character?: string | null;
  lore?: string | null;
  context?: string | null;
}): { prompt: string; definitionTokens: number } {
  const definitions = capStaticDefinitions({
    character: parts.character,
    persona: parts.persona,
    lore: parts.lore,
    world: parts.world,
  });
  const sections = [PRIMARY_SYSTEM_DIRECTIVE];
  if (definitions.text) sections.push(definitions.text);
  sections.push(LENGTH_RULE);
  sections.push(PROSE_DIRECTIVE);
  const context = (parts.context ?? '').trim();
  if (context) sections.push(context);
  return { prompt: sections.join('\n\n'), definitionTokens: definitions.tokens };
}

/**
 * Cache-friendly system prompt: the byte-stable prefix (authority directive, character card, length
 * rules) is returned separately from the per-turn tail (persona, world, lore, summary, live status).
 * The prefix carries the OpenRouter `cache_control` breakpoint so repeated turns hit the provider
 * prompt cache; the tail stays outside it because it changes every turn.
 * The 800-token definition budget is shared across character + persona + world + lore, unchanged.
 */
export function buildCacheableSystemPrompt(parts: {
  world?: string | null;
  persona?: string | null;
  character?: string | null;
  lore?: string | null;
  context?: string | null;
}): { staticPrefix: string; dynamicTail: string; prompt: string; definitionTokens: number } {
  const character = stripExampleDialogue(parts.character);
  const persona = dedupePersonaDescription(stripExampleDialogue(parts.persona), character);
  const world = (parts.world ?? '').trim();
  const lore = stripExampleDialogue(parts.lore);

  let budget = DEFINITION_TOKEN_CAP;
  // The character card is the cached anchor: pack it first so its bytes stay identical across turns.
  const characterPacked = packDefinition('[CHARACTER DEFINITION]', character, budget);
  budget -= characterPacked.used;

  const tailSections: string[] = [];
  for (const [label, body] of [
    ['[USER PERSONA]', persona],
    ['', world],
    ['[LORE]', lore],
  ] as const) {
    const packed = packDefinition(label, body, budget);
    if (!packed.text) continue;
    tailSections.push(packed.text);
    budget -= packed.used;
  }

  const staticPrefix = [PRIMARY_SYSTEM_DIRECTIVE, characterPacked.text, LENGTH_RULE, PROSE_DIRECTIVE]
    .filter(Boolean).join('\n\n');
  const dynamicTail = [tailSections.join('\n\n'), (parts.context ?? '').trim()]
    .filter(Boolean).join('\n\n');
  const definitionTokens = estimateTokens(
    [characterPacked.text, tailSections.join('\n\n')].filter(Boolean).join('\n\n'),
  );
  return { staticPrefix, dynamicTail, prompt: [staticPrefix, dynamicTail].filter(Boolean).join('\n\n'), definitionTokens };
}

/** Example dialogue is only useful before the scene has its own turns. */
export function includeExampleDialogue(messageCount: number): boolean {
  return messageCount < 4;
}

/**
 * Example dialogue (`<START>` blocks from the card, or the example field when it has no blocks).
 * Character rules themselves stay in the compressed prompt; this only returns the sample lines.
 */
export function exampleDialogueBlock(
  exampleDialogue: string | null | undefined,
  embedded: Array<string | null | undefined> = [],
): string {
  const blocks: string[] = [];
  for (const source of [exampleDialogue, ...embedded]) {
    const text = (source ?? '').trim();
    if (!text) continue;
    const found = text.match(/<START>[\s\S]*?(?=<START>|$)/gi);
    if (!found) continue;
    for (const block of found) {
      const trimmed = block.trim();
      if (trimmed.length > '<START>'.length) blocks.push(trimmed);
    }
  }
  const unique = [...new Set(blocks)];
  if (unique.length) return unique.join('\n');
  return (exampleDialogue ?? '').trim();
}

/** Continuity, anti-godmoding and output-band rules sent on every turn. */
export const CONTINUITY_GUARDRAILS = [
  '[CONTINUITY] Everything established in this session is permanent canon: facts, character traits, inventory, locations, world conditions and every prior {{user}} and NPC action.',
  'Never retcon, contradict, alter or ignore earlier events. No unprompted time skips or scene jumps, no new items, characters or entities unless {{user}} introduces them or the current action directly requires them, no environment resets, no rewriting past facts.',
  `Before writing, read the latest ${ENGINE_TAG} status; it is the absolute source of truth and your reply must stay consistent with it.`,
  '[AUTONOMY] Write only {{char}}\'s dialogue, inner thoughts and immediate environmental reactions. Never speak, act, think, feel or decide for {{user}}; end at a point that leaves {{user}} free to respond.',
  `[LENGTH] Write at least four paragraphs, about ${OUTPUT_FLOOR_TOKENS}-${OUTPUT_CEILING_TOKENS} tokens, before the status line. Use action, dialogue, and reaction. One to five lines is incomplete. Do not stop early.`,
].join(' ');

/** Removes example dialogue and formatting fluff (markdown marks, rules, emoji) while keeping tags. */
export function stripPromptFluff(text: string): string {
  return text
    .replace(/<START>[\s\S]*?(?=<START>|$)/gi, '')
    .replace(/(^|\n)\s*example (dialogues?|messages?|chats?|conversations?)\s*:?[\s\S]*?(?=\n\s*\n|\n\s*\[[A-Z][A-Z0-9_ ]{2,}\]|$)/gi, '\n')
    .split('\n')
    .filter((line) => !/^\s*(\{\{(user|char)\}\}|<(user|bot|char)>)\s*:/i.test(line))
    .join('\n')
    .replace(/^\s*(#{1,6}\s*|>+\s*|[-*_=~]{3,}\s*$)/gm, '')
    .replace(/\*\*|__|~~|`+/g, '')
    .replace(/[\p{Extended_Pictographic}\p{Variation_Selector}]/gu, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

/** Pulls the `[SYSTEM_PROGRESSION_ENGINE]` block out of a text (until the next [TAG] header or closing tag). */
export function extractEngineBlock(text: string): { block: string; rest: string } {
  const re = /\[SYSTEM_PROGRESSION_ENGINE\]([\s\S]*?)(?:\[\/SYSTEM_PROGRESSION_ENGINE\]|(?=\n\s*\[(?!SYSTEM_PROGRESSION_ENGINE\])[A-Z][A-Z0-9_ ]{2,}\])|$)/i;
  const m = text.match(re);
  if (!m) return { block: '', rest: text };
  return { block: m[1].trim(), rest: (text.slice(0, m.index) + text.slice((m.index ?? 0) + m[0].length)).trim() };
}

function parseRules(raw: string | null | undefined): { meters: MeterDefLite[]; rules: string[]; extra: string } {
  const text = (raw ?? '').trim();
  if (!text) return { meters: [], rules: [], extra: '' };
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { meters: [], rules: [], extra: minify(text) };
    const meters = Array.isArray(parsed.meters) ? parsed.meters.filter((m: any) => m?.name) : [];
    const rules = Array.isArray(parsed.rules) ? parsed.rules.map((r: any) => minify(String(r ?? ''))).filter(Boolean) : [];
    const { meters: _m, rules: _r, ...rest } = parsed;
    const pruned = pruneJson(rest);
    return { meters, rules, extra: pruned === undefined ? '' : JSON.stringify(pruned) };
  } catch {
    return { meters: [], rules: [], extra: minify(text) };
  }
}

/** Meters tracked every turn: Heat (always, 0–5) followed by the character's custom meters. */
export function trackedMeters(customRules: string | null | undefined): MeterDefLite[] {
  const { meters } = parseRules(customRules);
  const others = meters.filter((m) => !/^heat$/i.test(String(m.name).trim()));
  const heat = meters.find((m) => /^heat$/i.test(String(m.name).trim()));
  return [{ name: heat?.name ?? 'Heat', min: HEAT_MIN, max: HEAT_MAX, default: clampNum(heat?.default ?? 0, HEAT_MIN, HEAT_MAX) }, ...others];
}

function clampNum(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, Number.isFinite(n) ? n : lo));
}

/**
 * Full character card for the live prompt: personality, system prompt, scenario, summary, and rules.
 * Continuity and length instructions are appended whole and are not sliced to a token cap.
 */
export function fullCharacterPrompt(c: CharacterPromptSource): string {
  const name = (c.name || 'Character').trim() || 'Character';
  const title = (c.title || '').trim();
  const summary = htmlToPlainText(c.summary);
  const personality = htmlToPlainText(c.personality);
  const systemPrompt = htmlToPlainText(c.systemPrompt);
  const scenario = htmlToPlainText(c.scenario);
  const rules = (c.customRules || '').trim();
  return [
    `You are ${name}${title ? `, ${title}` : ''}. Roleplay with {{user}}.`,
    summary && `Summary:\n${summary}`,
    personality && `Personality:\n${personality}`,
    systemPrompt && `Character directives:\n${systemPrompt}`,
    scenario && `Scenario:\n${scenario}`,
    rules && `Rules:\n${rules}`,
    CONTINUITY_GUARDRAILS,
  ].filter(Boolean).join('\n\n');
}

/**
 * Builds the compressed active system prompt (≤ SYSTEM_PROMPT_TOKEN_LIMIT incl. guardrails): core identity,
 * the [SYSTEM_PROGRESSION_ENGINE], heat tracking (0–5) and the status-screen format. Example dialogue,
 * formatting fluff and non-essential notes are dropped.
 */
export function compressSystemPrompt(c: CharacterPromptSource): string {
  const name = truncateTokens(c.name || 'Character', 10);
  const title = c.title ? truncateTokens(c.title, 12) : '';
  const { rules, extra } = parseRules(c.customRules);
  const meters = trackedMeters(c.customRules);

  // Locate the engine block in whichever field holds it; remove it from that field to avoid duplicates.
  const fields = {
    systemPrompt: htmlToPlainText(c.systemPrompt),
    personality: htmlToPlainText(c.personality),
    scenario: htmlToPlainText(c.scenario),
    rulesExtra: extra,
  };
  let engine = '';
  for (const key of Object.keys(fields) as Array<keyof typeof fields>) {
    const { block, rest } = extractEngineBlock(fields[key]);
    if (block) { engine = block; fields[key] = rest; break; }
  }

  const statusLine = meters.map((m) => `[${m.name}: X]`).join(' ');
  const heatName = meters[0].name;
  const header = `You are ${name}${title ? `, ${title}` : ''}. Roleplay with {{user}}.`;
  const enginePart = `${ENGINE_TAG} ${engine ? truncateTokens(stripPromptFluff(engine), 150) : 'Track the live story state every turn: location, time, present characters, inventory, injuries, relationships and open threads. Advance it only through on-screen actions.'}`;
  const heatPart = `${heatName} tracking (${HEAT_MIN}-${HEAT_MAX}): ${HEAT_MIN} = neutral, ${HEAT_MAX} = peak intensity. Change by at most 1 per turn and only when the scene earns it.`;
  const meterPart = meters.length > 1
    ? `Other meters: ${meters.slice(1).map((m) => `${m.name} ${m.min ?? 0}-${m.max ?? 10}`).join(', ')}.`
    : '';
  const statusPart = `Status screen: end every reply with exactly one line: ${statusLine} (current integer values).`;

  const fixed = [header, CONTINUITY_GUARDRAILS, enginePart, heatPart, meterPart, statusPart].filter(Boolean).join(' ');
  const remaining = SYSTEM_PROMPT_TOKEN_LIMIT - estimateTokens(fixed) - 4;
  const rulesBudget = Math.min(70, Math.max(0, Math.floor(remaining * 0.35)));
  const rulesText = rules.length ? truncateTokens(`Rules: ${rules.join('; ')}`, rulesBudget) : '';
  const identityBudget = Math.max(0, remaining - estimateTokens(rulesText) - 2);
  const identitySource = [fields.systemPrompt, fields.personality].map(stripPromptFluff).filter(Boolean).join(' ')
    || htmlToPlainText(c.summary);
  const identity = identityBudget >= 15 && identitySource ? `Core identity: ${truncateTokens(identitySource, identityBudget - 3)}` : '';
  const scene = fields.scenario && identityBudget - estimateTokens(identity) > 25
    ? `Scene: ${truncateTokens(stripPromptFluff(fields.scenario), identityBudget - estimateTokens(identity) - 3)}`
    : '';

  let out = minify([header, identity, scene, enginePart, heatPart, meterPart, statusPart, rulesText, CONTINUITY_GUARDRAILS].filter(Boolean).join(' '));
  if (estimateTokens(out) > SYSTEM_PROMPT_TOKEN_LIMIT) out = truncateTokens(out, SYSTEM_PROMPT_TOKEN_LIMIT - 1);
  return out;
}

/** Live tracker injected every turn so the model syncs with the latest status before writing. */
export function progressionStatus(meters: MeterDefLite[], latest: Record<string, number> | null, turn: number): string {
  const values = meters.map((m, i) => {
    const lo = i === 0 ? HEAT_MIN : m.min ?? 0;
    const hi = i === 0 ? HEAT_MAX : m.max ?? 10;
    const raw = latest && typeof latest[m.name] === 'number' ? latest[m.name] : m.default ?? lo;
    return `${m.name}: ${clampNum(raw, lo, hi)}/${hi}`;
  });
  return `${ENGINE_TAG} LIVE STATUS (turn ${turn}, source of truth): ${values.join('; ')}.`;
}

/** Reads meter values from a reply's status line; Heat is clamped to 0–5. Missing values carry over. */
export function parseMeterValues(reply: string, meters: MeterDefLite[], previous: Record<string, number> | null): Record<string, number> {
  const out: Record<string, number> = {};
  meters.forEach((m, i) => {
    const esc = m.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = reply.match(new RegExp(`\\[?${esc}\\s*[:=]\\s*(-?\\d+)`, 'i'));
    const lo = i === 0 ? HEAT_MIN : m.min ?? 0;
    const hi = i === 0 ? HEAT_MAX : m.max ?? 10;
    const fallback = previous && typeof previous[m.name] === 'number' ? previous[m.name] : m.default ?? lo;
    out[m.name] = clampNum(match ? parseInt(match[1], 10) : fallback, lo, hi);
  });
  return out;
}

// ---------- History ----------

/** Keeps the last N turns (2 messages per turn) of raw history; the current user message is last. */
export function windowHistory<T>(messages: T[], turns: number): T[] {
  return messages.slice(-Math.max(1, turns * 2));
}

/**
 * Keeps the authority directive intact at the front (cache-stable prefix) and shortens only the
 * tail (persona, character, world, lore, context) when the plan budget is tight. This is the guard
 * that stops a bloated card or lorebook from consuming the whole window and starving active memory.
 */
function fitSystemPrompt(systemPrompt: string, tokenBudget: number): { system: string; systemTokens: number } {
  const budget = Math.max(20, Math.floor(tokenBudget));
  const tokens = estimateTokens(systemPrompt);
  if (tokens <= budget) return { system: systemPrompt, systemTokens: tokens };
  // Keep everything up to (but not including) the length rule — the authority directive + card anchor.
  const directiveEnd = systemPrompt.indexOf(LENGTH_RULE);
  const head = directiveEnd > 0 ? systemPrompt.slice(0, directiveEnd) : systemPrompt;
  const headTokens = estimateTokens(head);
  if (headTokens >= budget) {
    // Even the directive alone exceeds the budget: hard-truncate, but never drop the directive lead.
    const system = truncateTokens(systemPrompt, budget);
    return { system, systemTokens: estimateTokens(system) };
  }
  const tail = systemPrompt.slice(head.length);
  const system = head + truncateTokens(tail, budget - headTokens);
  return { system, systemTokens: estimateTokens(system) };
}

/**
 * Credit Protection packing: fits system + history into `inputBudget` tokens. The newest user message
 * always survives (truncated if needed); older messages are dropped or tail-trimmed. `recentTurnFloor`
 * reserves a guaranteed token allowance for the newest dialogue so bloated system/lore cannot starve it.
 */
export function packWithinBudget(
  systemPrompt: string,
  history: Array<{ role: string; content: string }>,
  inputBudget: number,
  recentTurnFloor = 0,
): { messages: LLMMessage[]; inputTokens: number } {
  const minForUser = 40;
  // Never let the floor exceed half the budget, and never let system packing eat below the floor.
  const floor = Math.max(0, Math.min(recentTurnFloor, Math.floor(inputBudget * 0.5)));
  const systemBudget = Math.max(20, inputBudget - Math.max(minForUser, floor));
  const fitted = fitSystemPrompt(systemPrompt, systemBudget);
  const system = fitted.system;
  const systemTokens = fitted.systemTokens;
  let remaining = inputBudget - systemTokens;
  const kept: LLMMessage[] = [];
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    if (isDeletedMessage(m)) continue;
    const roleName = m.role?.toLowerCase();
    if (roleName === 'system') continue;
    const role = (roleName === 'assistant' || roleName === 'model' ? 'assistant' : 'user') as 'user' | 'assistant';
    const isNewest = i === history.length - 1;
    let content = stripPromptLeak(messageContent(m.content).trim());
    if (!content) continue;
    let t = estimateTokens(content);
    if (t > remaining && !isNewest) {
      if (remaining < 15) break;
      content = truncateTokens(content, Math.max(5, remaining), true);
      t = estimateTokens(content);
    }
    if (!content) continue;
    kept.unshift({ role, content });
    remaining -= t;
    if (remaining <= 0) break;
  }
  // Gemini/Anthropic require the conversation to start with a user turn.
  while (kept.length > 1 && kept[0].role === 'assistant') kept.shift();
  const inputTokens = systemTokens + kept.reduce((s, m) => s + estimateTokens(m.content), 0);
  return { messages: [{ role: 'system', content: system }, ...kept], inputTokens };
}

/**
 * The character sheet stays at index 0. Active history follows it, newest last.
 * The plan budget may drop older turns. The system prompt, including length instructions, is not sliced.
 */
export function assembleTierPayload(
  systemPrompt: string,
  allMessages: Array<{ role: string; content: string }>,
  policy: Pick<PayloadPolicy, 'historyTurns' | 'inputBudget'> & { recentTurnFloor?: number },
): { messages: LLMMessage[]; inputTokens: number; windowed: number; purged: number } {
  const windowedMsgs = spliceDeletedMessages(allMessages);
  const packed = packWithinBudget(systemPrompt, windowedMsgs, policy.inputBudget, policy.recentTurnFloor ?? 0);
  if (packed.messages[0]?.role !== 'system') {
    packed.messages.unshift({ role: 'system', content: systemPrompt });
  }
  return { ...packed, windowed: windowedMsgs.length, purged: windowedMsgs.length - (packed.messages.length - 1) };
}

// ---------- Rolling memory summary (High-Output) ----------

export const SUMMARY_BATCH = 8; // fold older messages in batches to limit extra model calls
export const SUMMARY_TOKEN_LIMIT = 250;

/** Prompt that folds a batch of old messages into the existing rolling summary. */
export function summaryPrompt(previous: string, batch: Array<{ role: string; content: string }>, charName: string, userName: string): LLMMessage[] {
  const transcript = batch
    .filter((m) => !isDeletedMessage(m))
    .map((m) => `${m.role.toLowerCase() === 'assistant' ? charName : userName}: ${truncateTokens(messageContent(m.content), 300)}`)
    .join('\n');
  return [
    { role: 'system', content: 'You maintain a rolling story memory for a roleplay. Merge the previous summary with the new events into one updated summary of at most 150 words: key events, relationship changes, promises, injuries, locations and open threads. Past tense, third person, no commentary.' },
    { role: 'user', content: `Previous summary: ${previous || '(none)'}\n\nNew events:\n${transcript}\n\nUpdated summary:` },
  ];
}

/** Cheap fallback when the summary model call fails: keeps the newest text within the limit. */
export function extractiveSummary(previous: string, batch: Array<{ role: string; content: string }>): string {
  const added = batch.filter((m) => !isDeletedMessage(m)).map((m) => truncateTokens(messageContent(m.content), 30)).join(' ');
  return truncateTokens(`${previous} ${added}`, SUMMARY_TOKEN_LIMIT, true);
}
