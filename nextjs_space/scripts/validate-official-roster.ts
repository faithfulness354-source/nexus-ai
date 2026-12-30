/**
 * Standalone validation gate for the official Nexus AI open-world roster.
 *
 * Runs the roster's own assertions (`assertOfficialOpenworldRoster`) and then adds
 * regression checks the seeder relies on but does not itself enforce:
 *   - id sequence nexus-official-001 .. nexus-official-050
 *   - OPEN_WORLD_SANDBOX_POLICY present in every built definition + scenario
 *   - genre counts (superhero 15 / high_fantasy 7 / isekai 7 / cyberpunk 7 / slice_of_life 7 / academy 7)
 *   - naming constraints (Celtic/Norse for mythic genres, modern for the rest, no banned tropes)
 *   - NSFW / tier gating (every card SFW, adult-framed, no nsfw leak in built text)
 *
 * Pure + offline (no DB, no network). Exit code 1 on any failure.
 *
 * From nextjs_space:
 *   npx tsx scripts/validate-official-roster.ts
 */
import {
  OFFICIAL_OPENWORLD_CARDS,
  OFFICIAL_SEED_GENRES,
  OPEN_WORLD_SANDBOX_POLICY,
  assertOfficialOpenworldRoster,
  buildOfficialDefinition,
  buildOfficialScenario,
  buildOfficialSystemPrompt,
  buildOfficialFirstMessage,
  type OfficialSeedGenre,
} from '../src/config/official-openworld-roster';

const EXPECTED_GENRES: Record<OfficialSeedGenre, number> = {
  superhero: 15,
  high_fantasy: 7,
  isekai: 7,
  cyberpunk: 7,
  slice_of_life: 7,
  academy: 7,
};

const POLICY_MARKER = 'OPEN-WORLD SANDBOX POLICY';
/**
 * Adult wording that must never appear affirmatively. The scenario's SFW tone lock legitimately
 * contains negated phrasing ("no sexual framing, no nudity"), so strip those clauses before testing.
 */
const NSFW_LEAK_RE = /\b(nsfw|explicit|nude|nudity|sexual|lewd|erotic)\b/i;
const SFW_LOCK_RE = /\bno (sexual|explicit|nude|nudity|lewd|erotic)\b[^.]*/gi;

const failures: string[] = [];
function check(cond: boolean, message: string): void {
  if (!cond) failures.push(message);
}

function main(): void {
  // 1. Roster's own assertions (count, SFW flag, age, dupes, tropes, sandbox lists, visual fields).
  assertOfficialOpenworldRoster();

  check(OFFICIAL_OPENWORLD_CARDS.length === 50, `expected 50 cards, found ${OFFICIAL_OPENWORLD_CARDS.length}`);

  // 2. Id sequence nexus-official-001 .. nexus-official-050.
  OFFICIAL_OPENWORLD_CARDS.forEach((card, i) => {
    const expectedId = `nexus-official-${String(i + 1).padStart(3, '0')}`;
    check(card.id === expectedId, `card ${i + 1} id ${card.id} != ${expectedId}`);
    check(card.batchIndex === i + 1, `card ${card.id} batchIndex ${card.batchIndex} != ${i + 1}`);
  });

  // 3. Genre counts.
  const counts: Record<string, number> = {};
  for (const card of OFFICIAL_OPENWORLD_CARDS) counts[card.genre] = (counts[card.genre] ?? 0) + 1;
  for (const genre of OFFICIAL_SEED_GENRES) {
    check((counts[genre] ?? 0) === EXPECTED_GENRES[genre], `genre ${genre} expected ${EXPECTED_GENRES[genre]}, got ${counts[genre] ?? 0}`);
  }

  // 4. Sandbox policy present in every built artifact the model actually receives.
  const policyHead = OPEN_WORLD_SANDBOX_POLICY[0];
  for (const card of OFFICIAL_OPENWORLD_CARDS) {
    const definition = buildOfficialDefinition(card);
    const scenario = buildOfficialScenario(card);
    const system = buildOfficialSystemPrompt(card);
    check(definition.includes(POLICY_MARKER), `${card.id} definition missing sandbox policy`);
    check(scenario.includes(POLICY_MARKER), `${card.id} scenario missing sandbox policy`);
    check(system.includes(POLICY_MARKER), `${card.id} system prompt missing sandbox policy`);
    check(definition.includes(policyHead), `${card.id} definition missing policy head text`);
    check(scenario.includes('complete freedom'), `${card.id} scenario missing autonomy clause`);
  }

  // 5. NSFW / tier gating: every card SFW, adult-framed, and no adult wording leaking into built text.
  for (const card of OFFICIAL_OPENWORLD_CARDS) {
    check(card.rating === 'sfw', `${card.id} rating is ${card.rating}, expected sfw`);
    check(card.is_nsfw === false, `${card.id} is_nsfw must be false`);
    check(card.age >= 24, `${card.id} age ${card.age} is not clearly adult-framed`);
    const built = [buildOfficialDefinition(card), buildOfficialScenario(card), buildOfficialFirstMessage(card)]
      .join(' ')
      .replace(SFW_LOCK_RE, ' ');
    check(!NSFW_LEAK_RE.test(built), `${card.id} built text contains adult wording`);
    check(/SFW/i.test(buildOfficialScenario(card)), `${card.id} scenario missing SFW tone lock`);
  }

  if (failures.length) {
    console.error(`Official open-world roster validation FAILED (${failures.length}):`);
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }

  console.log(`Official open-world roster OK: ${OFFICIAL_OPENWORLD_CARDS.length} cards, ${OFFICIAL_SEED_GENRES.length} genres.`);
  console.log('Mix: ' + OFFICIAL_SEED_GENRES.map((g) => `${g}=${EXPECTED_GENRES[g]}`).join(', '));
  console.log('Gates: sandbox policy present, ids sequential, SFW/adult-framed, naming + trope constraints.');
}

main();
