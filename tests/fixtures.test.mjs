// node tests/fixtures.test.mjs — the stored solutions (tests/fixtures/solutions.json) are complete
// and still win at the table with today's rules engine. If this fails: node tools/make-fixtures.mjs
import assert from 'node:assert/strict';
import { P } from './node-env.mjs';
import { createEngine } from '../site/js/engine.js';
import { dealFor } from '../site/js/daily.js';
import { NEEDED, RULES, REGENERATE, E2E_DATE, E2E_TIME, E2E_TIMEZONE, loadFixtures, solution, solves, e2eDaily } from './fixtures.mjs';

const E = createEngine(P, RULES);
const fx = loadFixtures();
const today = await e2eDaily();
const stale = `Run: ${REGENERATE}`;
assert.equal(fx.e2eDate, E2E_DATE, `fixtures were made for e2e date ${fx.e2eDate}, tests/fixtures.mjs says ${E2E_DATE}. ${stale}`);
assert.equal(fx.e2eTime, E2E_TIME, stale);
assert.equal(fx.e2eTimezone, E2E_TIMEZONE, stale);
assert.equal(fx.e2eDaily, today, `e2e date ${E2E_DATE} is Daily #${today}, fixtures say #${fx.e2eDaily}. ${stale}`);

let n = 0, unsolved = 0;
const seen = new Set();
for (const need of NEEDED) {
  const daily = need.daily === 'e2eToday' ? today : need.daily;
  const deal = daily != null ? dealFor(daily) : need.deal;
  if (seen.has(deal)) continue;
  seen.add(deal);
  const moves = solution(deal, RULES, { allowUnsolved: !need.for.startsWith('e2e') });
  if (!moves) { unsolved++; continue; }
  assert.ok(solves(E, deal, moves), `stored solution for deal ${deal} (${need.for}) no longer wins. ${stale}`);
  n++;
}
console.log(`fixtures: ok · ${n} stored solutions win${unsolved ? ` · ${unsolved} stored as unsolved (skipped by replay-code)` : ''} · e2e today = Daily #${today} (${E2E_DATE})`);
