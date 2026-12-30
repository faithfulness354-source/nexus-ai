import assert from 'node:assert/strict';
import {
  payloadPolicy,
  tierContextCeiling,
  assembleTierPayload,
  packWithinBudget,
  windowHistory,
  REASONING_RESERVE_TOKENS,
  CONTEXT_SAFETY_RATIO,
} from '@/lib/payload-router';
import {
  windowForModel,
  shouldFoldSummary,
  guardWindowText,
  hasPersonaTrigger,
  LIVE_WINDOW_MESSAGES,
  SUMMARY_BATCH,
  SUMMARY_TRIGGER_TOTAL,
  CONDITIONAL_WINDOW,
} from '@/lib/chat/token-optimizer';
import { estimateTokens } from '@/lib/tokens';

/**
 * Rolling-summary retention + context-budget regression tests.
 * Pure — no DB, no network. Run: npx tsx --conditions=react-server lib/chat/context-budget.test.ts
 */

function bigText(tokens: number): string {
  // ~4 chars/token heuristic in lib/tokens.ts.
  return 'word '.repeat(Math.max(1, tokens));
}

function run() {
  // ---- Tier ceilings are the documented values, and the packable budget reserves output + reasoning.
  const expectedCeilings: Record<string, number> = {
    FREE: 4_096,
    PLUS: 16_384,
    PREMIUM: 32_768,
    ULTIMATE: 65_536,
  };
  for (const [tier, ceiling] of Object.entries(expectedCeilings)) {
    assert.equal(tierContextCeiling(tier as any), ceiling, `${tier} ceiling`);
    const policy = payloadPolicy(tier as any, false, null);
    assert.equal(policy.contextCap, ceiling, `${tier} contextCap`);
    const headroom = Math.floor(ceiling * CONTEXT_SAFETY_RATIO) - policy.maxOutputTokens - REASONING_RESERVE_TOKENS;
    assert.ok(policy.inputBudget <= headroom, `${tier} inputBudget must reserve output + reasoning`);
    assert.ok(policy.inputBudget > 0, `${tier} inputBudget positive`);
    assert.ok(policy.recentTurnFloor > 0, `${tier} recentTurnFloor positive`);
    assert.ok(policy.recentTurnFloor <= Math.floor(policy.inputBudget * 0.5), `${tier} floor within half budget`);
  }

  // A smaller model window lowers the cap below the plan ceiling.
  const lowered = payloadPolicy('ULTIMATE', false, 8_192);
  assert.equal(lowered.contextCap, 8_192, 'model window lowers cap');

  // Admins bypass the plan ceiling (full model window).
  const admin = payloadPolicy('FREE', true, 200_000);
  assert.equal(admin.contextCap, 200_000, 'admin gets full model window');

  // ---- Recent-turn floor: a bloated system prompt cannot starve the newest user turn.
  const floorPolicy = payloadPolicy('FREE', false, null);
  const giantSystem = bigText(20_000); // far larger than the whole FREE window
  const history = [
    { role: 'assistant', content: 'Earlier reply that may be dropped.' },
    { role: 'user', content: 'A middle question that may be dropped.' },
    { role: 'assistant', content: 'Another reply.' },
    { role: 'user', content: 'THE-NEWEST-USER-TURN-MUST-SURVIVE' },
  ];
  const packed = packWithinBudget(giantSystem, history, floorPolicy.inputBudget, floorPolicy.recentTurnFloor);
  const lastMsg = packed.messages[packed.messages.length - 1];
  assert.equal(lastMsg.role, 'user', 'newest user turn is last');
  assert.ok(lastMsg.content.includes('THE-NEWEST-USER-TURN-MUST-SURVIVE'), 'newest user turn survives bloat');
  assert.ok(packed.inputTokens <= floorPolicy.inputBudget, 'packed input stays within budget');
  // System prompt was actually trimmed (not the old no-op behavior).
  const systemMsg = packed.messages[0];
  assert.ok(estimateTokens(systemMsg.content) < estimateTokens(giantSystem), 'system prompt is trimmed under pressure');

  // ---- Normal case: everything fits, nothing purged.
  const smallPolicy = payloadPolicy('ULTIMATE', false, null);
  const fitsHistory = [
    { role: 'user', content: 'Opening question.' },
    { role: 'assistant', content: 'Opening reply.' },
    { role: 'user', content: 'Follow-up question.' },
    { role: 'assistant', content: 'Follow-up reply.' },
  ];
  const small = assembleTierPayload('You are Test. Roleplay with {{user}}.', fitsHistory, smallPolicy);
  assert.equal(small.purged, 0, 'nothing purged when it fits');
  assert.equal(small.messages.filter((m) => m.role !== 'system').length, fitsHistory.length, 'all turns kept');

  // ---- assembleTierPayload reports purged turns when over budget.
  const manyTurns = Array.from({ length: 40 }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
    content: `Turn ${i}: ${bigText(120)}`,
  }));
  const tight = assembleTierPayload(giantSystem, manyTurns, floorPolicy);
  assert.ok(tight.purged > 0, 'older turns are purged under pressure');
  assert.ok(tight.messages.length >= 2, 'system + at least the newest turn remain');

  // ---- windowHistory keeps the last N turns (2 messages per turn).
  const w = windowHistory([1, 2, 3, 4, 5, 6, 7, 8], 2);
  assert.deepEqual(w, [5, 6, 7, 8], 'windowHistory keeps last 2 turns');

  // ---- Rolling summary: folds once past the trigger, then every SUMMARY_BATCH new turns.
  assert.equal(shouldFoldSummary(SUMMARY_TRIGGER_TOTAL + 1, 0, false), false, 'no older turns => no fold');
  assert.equal(shouldFoldSummary(SUMMARY_TRIGGER_TOTAL + 1, SUMMARY_BATCH, false), true, 'batch reached => fold');
  assert.equal(shouldFoldSummary(SUMMARY_TRIGGER_TOTAL + 1, 1, false), true, 'bootstrap fold past trigger');
  assert.equal(shouldFoldSummary(SUMMARY_TRIGGER_TOTAL + 1, 1, true), false, 'already summarized => wait for batch');

  // ---- windowForModel keeps the newest LIVE_WINDOW_MESSAGES verbatim.
  const long = Array.from({ length: 50 }, (_, i) => ({ role: 'user', content: `m${i}` }));
  const live = windowForModel(long, LIVE_WINDOW_MESSAGES);
  assert.equal(live.length, LIVE_WINDOW_MESSAGES, 'live window size');
  assert.equal(live[live.length - 1].content, 'm49', 'newest message retained');

  // ---- Conditional context guard: only the last CONDITIONAL_WINDOW turns feed the trigger scan.
  const guard = guardWindowText(
    Array.from({ length: 10 }, (_, i) => ({ role: 'user', content: `turn ${i}` })),
    'pending',
    CONDITIONAL_WINDOW,
  );
  assert.ok(guard.includes('turn 9') && guard.includes('pending'), 'guard window includes newest + pending');
  assert.ok(!guard.includes('turn 0'), 'guard window excludes old turns');
  assert.equal(hasPersonaTrigger('she changes her outfit'), true, 'persona trigger detected');
  assert.equal(hasPersonaTrigger('the weather is calm'), false, 'no false persona trigger');

  console.log('context-budget.test.ts: OK');
}

run();
