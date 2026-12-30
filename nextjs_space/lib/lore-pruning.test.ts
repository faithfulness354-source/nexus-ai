import assert from 'node:assert/strict';
import {
  selectLore,
  formatLoreContext,
  keywordHits,
  LORE_TOKEN_BUDGET,
  type LoreEntryData,
} from '@/lib/hubs';
import { estimateTokens } from '@/lib/tokens';

/**
 * Lorebook pruning tests: keyword activation, depth window, priority ordering, and budget cap.
 * Pure — no DB, no network. Run: npx tsx --conditions=react-server lib/lore-pruning.test.ts
 */

function entry(over: Partial<LoreEntryData> & { title: string; content: string }): LoreEntryData {
  return {
    keys: [],
    order: 0,
    priority: 0,
    depth: 4,
    enabled: true,
    ...over,
  };
}

function bigText(tokens: number): string {
  return 'lore '.repeat(Math.max(1, tokens));
}

function run() {
  // ---- Keyword activation: entry fires only when a key hits the recent window.
  const dragon = entry({ title: 'Dragon', keys: ['dragon'], content: 'Dragons hoard gold.' });
  const quiet = entry({ title: 'Quiet', keys: ['unused-keyword'], content: 'Never fires.' });
  const fired = selectLore([dragon, quiet], ['a dragon appears']);
  assert.deepEqual(fired.map((e) => e.title), ['Dragon'], 'only keyword-matching entry fires');

  // ---- Constant entries always fire, even with no keyword hit.
  const constant = entry({ title: 'Rules', keys: [], content: 'Always present.', constant: true });
  const withConstant = selectLore([constant, quiet], ['nothing relevant here']);
  assert.deepEqual(withConstant.map((e) => e.title), ['Rules'], 'constant entry always included');

  // ---- Disabled and empty entries are pruned.
  const disabled = entry({ title: 'Off', keys: ['dragon'], content: 'Disabled.', enabled: false });
  const empty = entry({ title: 'Empty', keys: ['dragon'], content: '   ' });
  const pruned = selectLore([disabled, empty, dragon], ['dragon']);
  assert.deepEqual(pruned.map((e) => e.title), ['Dragon'], 'disabled/empty entries pruned');

  // ---- Depth window: an entry only scans the last `depth` messages.
  const shallow = entry({ title: 'Shallow', keys: ['signal'], content: 'Fires on recent.', depth: 1 });
  const recentOnly = selectLore([shallow], ['signal long ago', 'unrelated recent line']);
  assert.equal(recentOnly.length, 0, 'depth=1 ignores older messages');
  const hitsRecent = selectLore([shallow], ['old line', 'signal now']);
  assert.deepEqual(hitsRecent.map((e) => e.title), ['Shallow'], 'depth=1 sees the newest message');

  // ---- Priority ordering: higher priority is kept first when the budget runs out.
  const low = entry({ title: 'Low', keys: ['x'], content: bigText(200), priority: 1 });
  const high = entry({ title: 'High', keys: ['x'], content: bigText(200), priority: 10 });
  const ordered = selectLore([low, high], ['x'], 260);
  assert.equal(ordered[0].title, 'High', 'higher priority kept first');

  // ---- Budget cap: total kept content stays within the token budget.
  const entries = Array.from({ length: 20 }, (_, i) =>
    entry({ title: `E${i}`, keys: ['x'], content: bigText(100), priority: 20 - i }),
  );
  const capped = selectLore(entries, ['x'], 400);
  const used = capped.reduce((sum, e) => sum + estimateTokens(e.content), 0);
  assert.ok(used <= 400, `kept lore within budget (used ${used})`);
  assert.ok(capped.length < entries.length, 'budget prunes some entries');

  // ---- Default budget constant is honored.
  assert.equal(LORE_TOKEN_BUDGET, 1500);

  // ---- formatLoreContext groups by placement header.
  const personality = entry({ title: 'P', keys: [], content: 'Persona note.', placement: 'personality' });
  const def = entry({ title: 'D', keys: [], content: 'Default note.' });
  const formatted = formatLoreContext([personality, def]);
  assert.ok(formatted.includes('[LORE:PERSONALITY]'), 'personality header present');
  assert.ok(formatted.includes('[LORE]'), 'default header present');
  assert.ok(formatted.indexOf('[LORE:PERSONALITY]') < formatted.indexOf('[LORE]'), 'placement order respected');

  // ---- keywordHits supports plain substring and /regex/ keywords.
  assert.equal(keywordHits('dragon', 'a DRAGON roars'), true, 'case-insensitive substring');
  assert.equal(keywordHits('/drag.n/', 'a dragon roars'), true, 'regex keyword');
  assert.equal(keywordHits('', 'anything'), false, 'empty key never matches');

  console.log('lore-pruning.test.ts: OK');
}

run();
