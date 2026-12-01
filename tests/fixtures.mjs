// Stored solver output for the deals the tests play, so no test solves a deal at run time.
// Deals are deterministic (a deal number, or a Daily number, is always the same layout), so a
// solution found once stays valid until the rules engine changes.
//
//   tests/fixtures/solutions.json   written by `node tools/make-fixtures.mjs` — don't edit by hand
//
// To add a deal a test needs: add it to NEEDED below, run `node tools/make-fixtures.mjs`, commit.
// To move the e2e "today": change E2E_DATE below, run the tool, commit.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const FIXTURES_PATH = fileURLToPath(new URL('./fixtures/solutions.json', import.meta.url));
export const REGENERATE = 'node tools/make-fixtures.mjs';
export const RULES = 'parlor.rules.freecell';

/**
 * The fixed "today" for tests/e2e.py (America/Chicago, mid-afternoon so a run never crosses
 * midnight). Every e2e context except calendar() (which pins its own Jan 21 2027) sees this date,
 * so "today's Daily" is the same deal on every run. 2026-11-30 is Daily #6.
 */
export const E2E_DATE = '2026-11-30';
export const E2E_TIME = '15:00:00';
export const E2E_TIMEZONE = 'America/Chicago';

/**
 * Every deal a test plays: { deal } is a FreeCell deal number, { daily } a Daily number
 * (tools/make-fixtures.mjs turns it into a deal with dealFor()). `e2eToday` is filled in from E2E_DATE.
 * limit is the solver's node limit (default 400000, what e2e used to solve with). The replay-code
 * test keeps its old 60000: a Daily the solver can't crack by then is stored as unsolved and skipped,
 * as before (Daily #8 takes ~80 s to give up at 60000, and far longer at 400000).
 */
export const NEEDED = [
  { deal: 1, for: 'e2e play(): FreeCell deal 1' },
  { daily: 'e2eToday', for: 'e2e play() + replays(): the pinned "today" Daily' },
  { daily: 50, for: 'e2e calendar(): late solve of Daily #50' },
  { deal: 617, limit: 60000, for: 'replay-code test: restart + mode change on a plain deal' },
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((daily) => ({ daily, limit: 60000, for: 'replay-code test: real Daily solves round-trip' })),
];

export const key = (deal, rulesId = RULES) => `${rulesId}:${deal}`;

let cache = null;
export function loadFixtures(path = process.env.PARLOR_FIXTURES || FIXTURES_PATH) {
  if (cache && cache.path === path) return cache.data;
  let data;
  try { data = JSON.parse(readFileSync(path, 'utf8')); } catch (e) {
    throw new Error(`Can't read ${path} (${e.code || e.message}). Run: ${REGENERATE}`);
  }
  cache = { path, data };
  return data;
}

/**
 * The stored table-move solution [{ from, index, to }] for a deal. Throws (never solves) if it's missing.
 * A deal the solver couldn't crack within its limit is stored as moves: null; that throws too unless
 * allowUnsolved, which returns null instead.
 */
export function solution(deal, rulesId = RULES, { allowUnsolved = false } = {}) {
  const s = loadFixtures().solutions?.[key(deal, rulesId)];
  if (!s) throw new Error(`No stored solution for ${key(deal, rulesId)} in tests/fixtures/solutions.json. Add it to NEEDED in tests/fixtures.mjs if it's new, then run: ${REGENERATE}`);
  if (!s.moves && !allowUnsolved) throw new Error(`${key(deal, rulesId)} has no solution within the solver limit (${s.note || 'unsolved'}). Pick another deal for the test.`);
  return s.moves || null;
}

/** The Daily number of the pinned e2e date. */
export async function e2eDaily() {
  const { dailyNumber } = await import('../site/js/daily.js');
  const [y, m, d] = E2E_DATE.split('-').map(Number);
  return dailyNumber(new Date(y, m - 1, d));
}

/** Plays a table-move solution the way the table does (safe auto-moves after each move); true if it wins. */
export function solves(E, deal, moves) {
  const settle = (s) => { for (let a = E.nextAuto(s, 'safe'); a; a = E.nextAuto(s, 'safe')) s = E.apply(s, a); return s; };
  let s = E.initial(deal);
  for (const m of moves) {
    const r = E.check(s, m.from, m.index, m.to);
    if (!r.ok || r.to !== m.to) return false;
    s = settle(E.apply(s, m));
  }
  return E.isWon(s);
}
