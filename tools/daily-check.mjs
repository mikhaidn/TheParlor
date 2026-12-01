// Optional, slow check of the REAL Dailies (the regular tests use a pinned date and stored solutions):
//  1. solves today's Daily and the next ones (America/Chicago calendar) with the solver, and
//  2. with --e2e, plays today's real Daily end to end in e2e play() + replays(), with those solutions.
//
//   node tools/daily-check.mjs [--days 2] [--limit 400000] [--from N] [--e2e]
//   node tools/test.mjs --daily-check [--days 2]      (starts a static server for the e2e part)
//
// Solutions it finds go to a scratch fixtures file (PARLOR_FIXTURES for e2e), never into
// tests/fixtures/solutions.json. Exits 1 if a Daily has no solution within the limit or e2e fails.
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { P } from '../tests/node-env.mjs';
import { FIXTURES_PATH, RULES, E2E_TIMEZONE, key, solves } from '../tests/fixtures.mjs';
import { createEngine } from '../site/js/engine.js';
import { dailyNumber, dealFor } from '../site/js/daily.js';
import { tableSolution } from './solver.js';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (f, d) => (args.includes(f) ? +args[args.indexOf(f) + 1] : d);
const days = opt('--days', 2), limit = opt('--limit', 400000);

// Today in America/Chicago, whatever the machine's time zone.
const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: E2E_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' })
  .formatToParts(new Date()).map((p) => [p.type, p.value]));
const todayISO = `${parts.year}-${parts.month}-${parts.day}`;
const today = dailyNumber(new Date(+parts.year, +parts.month - 1, +parts.day));
const from = opt('--from', today);

const fx = JSON.parse(readFileSync(FIXTURES_PATH, 'utf8'));
const E = createEngine(P, RULES);
let bad = 0;
console.log(`daily check: Dailies #${from}–#${from + days - 1} (today ${todayISO} is #${today}), solver limit ${limit}`);
for (let n = from; n < from + days; n++) {
  const deal = dealFor(n), k = key(deal);
  const stored = fx.solutions[k]?.moves;
  if (stored && solves(E, deal, stored)) { console.log(`  Daily #${n} (deal ${deal}): ${stored.length} moves (stored)`); continue; }
  const t = performance.now();
  const moves = tableSolution(P, deal, { limit });
  const secs = ((performance.now() - t) / 1000).toFixed(1);
  if (moves) fx.solutions[k] = { for: 'daily-check', daily: n, limit, moves };
  else bad++;
  console.log(`  Daily #${n} (deal ${deal}): ${moves ? moves.length + ' moves' : `NO SOLUTION within ${limit} nodes`} (${secs}s)`);
}
const scratch = join(tmpdir(), 'parlor-daily-check-fixtures.json');
writeFileSync(scratch, JSON.stringify(fx));

if (args.includes('--e2e')) {
  if (!fx.solutions[key(dealFor(today))]?.moves) { console.log(`can't play today's Daily #${today} end to end: no solution`); process.exit(1); }
  console.log(`\nplaying today's real Daily #${today} end to end (e2e play + replays, PARLOR_E2E_DATE=${todayISO})`);
  const r = spawnSync('python3', ['tests/e2e.py', 'play', 'replays'], { cwd: root, stdio: 'inherit', env: { ...process.env, PARLOR_E2E_DATE: todayISO, PARLOR_FIXTURES: scratch } });
  if (r.status !== 0) bad++;
}
if (bad) { console.log(`daily check: ${bad} problem(s)`); process.exit(1); }
console.log('daily check: ok');
