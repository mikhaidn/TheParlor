// TriPeaks and Pyramid: deals, moves and hints, with the same interface as the other engines.
// Their cards overlap in peaks and a pyramid, so instead of a design-system layout each engine
// gives a free layout (engine.free): every pile's spot in card units, drawn by table.js.
//
// TriPeaks: tap any uncovered card one rank above or below the waste card (king and ace wrap).
//   Covered cards are face down and turn up once both cards over them are gone. Tap the stock to
//   turn its next card onto the waste. Clear all three peaks to win. Moves: peak.i → waste.0,
//   stock.0 → waste.0.
// Pyramid: pair two uncovered cards that add up to 13 (J 11, Q 12, K 13 alone) to clear them.
//   The waste's top card can pair too. Tap the stock to draw; tap it empty to turn the waste
//   back over. Clear the pyramid to win. Moves: X → Y pairs (both go to the discard),
//   X → foundation.0 (a king), stock.0 → waste.0, waste.0 → stock.0.

import { rankN, cardId } from './engine.js';

const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const SUITS = ['spades', 'hearts', 'diamonds', 'clubs'];
const zoneOf = (pid) => pid.split('.')[0];
const idxOf = (pid) => +pid.split('.')[1];
const pileOf = (state, pid) => (state[zoneOf(pid)] || [])[idxOf(pid)] || [];
const clone = (s) => { const o = {}; for (const k of Object.keys(s)) o[k] = s[k].map((p) => p.slice()); return o; };
const top = (p) => p[p.length - 1];

export const PEAKS = { 'parlor.rules.tripeaks': 'tripeaks', 'parlor.rules.pyramid': 'pyramid' };
export const isPeaks = (id) => Object.prototype.hasOwnProperty.call(PEAKS, id);
const NAMES = { tripeaks: 'TriPeaks', pyramid: 'Pyramid' }; // copy-ok: definition names; the app shows en.json titles

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function deck(seed) {
  const cards = [];
  for (const suit of SUITS) for (const rank of RANKS) cards.push({ rank, suit, faceDown: false, id: rank + suit[0].toUpperCase() });
  const rnd = mulberry32(seed * 2246822519 + 7);
  for (let i = cards.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [cards[i], cards[j]] = [cards[j], cards[i]]; }
  return cards;
}

// ---------- TriPeaks geometry: rows of 3, 6, 9 and 10 cards ----------
const TP_ROWS = [[0, 3], [3, 6], [9, 9], [18, 10]]; // [first index, count]
function tpRow(i) { return i < 3 ? 0 : i < 9 ? 1 : i < 18 ? 2 : 3; }
/** The two cards lying over peak card i (none for the bottom row). */
function tpCovers(i) {
  const r = tpRow(i);
  if (r === 0) return [3 + 2 * i, 4 + 2 * i];
  if (r === 1) { const j = i - 3, p = j >> 1; return [9 + j + p, 10 + j + p]; }
  if (r === 2) { const m = i - 9; return [18 + m, 19 + m]; }
  return [];
}
function tpX(i) {
  const r = tpRow(i);
  if (r === 0) return 3 * i + 1.5;
  if (r === 1) { const j = i - 3; return 3 * (j >> 1) + 1 + (j & 1); }
  if (r === 2) return i - 9 + 0.5;
  return i - 18;
}

// ---------- Pyramid geometry: 7 rows ----------
const PY_ROW = []; const PY_COL = [];
for (let r = 0, k = 0; r < 7; r++) for (let c = 0; c <= r; c++, k++) { PY_ROW[k] = r; PY_COL[k] = c; }
const pyIdx = (r, c) => (r * (r + 1)) / 2 + c;
function pyCovers(i) { const r = PY_ROW[i], c = PY_COL[i]; return r === 6 ? [] : [pyIdx(r + 1, c), pyIdx(r + 1, c + 1)]; }

export function createPeaks(P, rulesId) {
  const game = PEAKS[rulesId];
  const tri = game === 'tripeaks';
  const Z = tri ? 'peak' : 'pyr';
  const covers = tri ? tpCovers : pyCovers;
  const N = 28;

  const covered = (state, i) => covers(i).some((j) => state[Z][j].length);
  /** Can this pile's top card be played right now? */
  function free(state, pid) {
    const z = zoneOf(pid), p = pileOf(state, pid);
    if (!p.length || top(p).faceDown) return false;
    if (z === Z) return !covered(state, idxOf(pid));
    return z === 'waste' && !tri;
  }

  /** Pyramid: free, or covered only by the card it's pairing with. */
  function pairable(state, pid, other) {
    if (free(state, pid)) return true;
    if (zoneOf(pid) !== Z || zoneOf(other) !== Z || !pileOf(state, pid).length) return false;
    const over = covers(idxOf(pid)).filter((j) => state[Z][j].length);
    return over.length === 1 && `${Z}.${over[0]}` === other && free(state, other);
  }

  function initial(deal) {
    const d = deck(Math.max(1, deal | 0));
    const s = { [Z]: Array.from({ length: N }, () => []), stock: [[]], waste: [[]] };
    for (let i = 0; i < N; i++) s[Z][i].push({ ...d.pop(), faceDown: tri && tpRow(i) < 3 });
    if (tri) s.waste[0].push(d.pop());
    else s.foundation = [[]];
    s.stock[0] = d.map((c) => ({ ...c, faceDown: true }));
    return s;
  }

  const adjacent = (a, b) => { const d = Math.abs(rankN(a.rank) - rankN(b.rank)); return d === 1 || d === 12; };
  const sum13 = (a, b) => rankN(a.rank) + rankN(b.rank) === 13;
  const foundationZone = tri ? 'waste' : 'foundation';

  function check(state, from, index, to) {
    const no = (reasonKey) => ({ ok: false, reasonKey, to });
    const fz = zoneOf(from), tz = zoneOf(to);
    const p = pileOf(state, from);
    if (!p.length || index !== p.length - 1) return no('peaks.notFree');
    if (tri ? !free(state, from) : !pairable(state, from, to)) return no(fz === Z ? 'peaks.covered' : 'peaks.notFree');
    const card = top(p);
    if (tri) {
      if (tz !== 'waste') return no('peaks.toWaste');
      const w = top(state.waste[0]);
      return w && adjacent(card, w) ? { ok: true, to: 'waste.0' } : no('peaks.notAdjacent');
    }
    if (tz === 'foundation' || to === from) return card.rank === 'K' ? { ok: true, to: 'foundation.0' } : no('peaks.kingsAlone');
    if (tz === 'stock') return no('peaks.notFree');
    if (!pairable(state, to, from)) return no(tz === Z ? 'peaks.covered' : 'peaks.notFree');
    return sum13(card, top(pileOf(state, to))) ? { ok: true, to } : no('peaks.not13');
  }

  function apply(state, m) {
    const s = clone(state);
    const fz = zoneOf(m.from), tz = zoneOf(m.to);
    const src = s[fz][idxOf(m.from)];
    if (fz === 'stock') {
      s.waste[0].push({ ...src.pop(), faceDown: false });
    } else if (tz === 'stock') {
      s.stock[0] = src.splice(0).reverse().map((c) => ({ ...c, faceDown: true }));
    } else if (!tri && tz !== 'foundation') {
      // A pair: both cards go to the discard, the dragged one first.
      const a = src.pop(), b = s[tz][idxOf(m.to)].pop();
      s.foundation[0].push(a, b);
    } else {
      s[tz][idxOf(m.to)].push(src.pop());
    }
    if (tri) for (let i = 0; i < N; i++) {
      const c = s[Z][i][0];
      if (c && c.faceDown && !covered(s, i)) s[Z][i][0] = { ...c, faceDown: false };
    }
    return s;
  }

  function stockMove(state) {
    if (state.stock[0].length) return { from: 'stock.0', index: state.stock[0].length - 1, to: 'waste.0' };
    if (!tri && state.waste[0].length) return { from: 'waste.0', index: 0, to: 'stock.0' };
    return null;
  }

  /** A single tap: TriPeaks plays the card; Pyramid sends a king home. */
  function tapMove(state, pid) {
    const p = pileOf(state, pid);
    if (!p.length) return null;
    if (tri) {
      const r = check(state, pid, p.length - 1, 'waste.0');
      return r.ok ? { from: pid, index: p.length - 1, to: 'waste.0' } : { reasonKey: r.reasonKey };
    }
    return free(state, pid) && top(p).rank === 'K' ? { from: pid, index: p.length - 1, to: 'foundation.0' } : null;
  }

  function legalMoves(state) {
    const out = [];
    const frees = [...state[Z].map((_, i) => `${Z}.${i}`), 'waste.0'].filter((pid) => free(state, pid));
    if (tri) {
      for (const pid of frees) if (check(state, pid, 0, 'waste.0').ok) out.push({ from: pid, index: 0, to: 'waste.0', kind: 'play' });
    } else {
      for (const pid of frees) if (top(pileOf(state, pid)).rank === 'K') out.push({ from: pid, index: pileOf(state, pid).length - 1, to: 'foundation.0', kind: 'king' });
      for (let a = 0; a < frees.length; a++) for (let b = a + 1; b < frees.length; b++) {
        const x = frees[a], y = frees[b];
        if (sum13(top(pileOf(state, x)), top(pileOf(state, y)))) out.push({ from: x, index: pileOf(state, x).length - 1, to: y, kind: 'pair' });
      }
      // A free card and the one card it still covers.
      for (const x of frees) {
        if (zoneOf(x) !== Z) continue;
        for (let i = 0; i < N; i++) {
          const y = `${Z}.${i}`;
          if (free(state, y) || !state[Z][i].length || !pairable(state, y, x)) continue;
          if (sum13(top(pileOf(state, x)), top(state[Z][i]))) out.push({ from: x, index: 0, to: y, kind: 'pair' });
        }
      }
    }
    const st = stockMove(state);
    if (st) out.push({ ...st, kind: 'stock' });
    return out;
  }

  function replay(deal, moves) {
    let state = initial(deal);
    const arrivals = {};
    moves.forEach((m, n) => {
      state = apply(state, m);
      const fp = state[foundationZone][0];
      if (fp.length) arrivals[cardId(top(fp))] = n + 1;
    });
    return { state, arrivals };
  }

  // Where each pile sits, in card units: x in columns (a card plus a gap), y in card heights.
  const piles = [];
  if (tri) {
    for (let i = 0; i < N; i++) piles.push({ pid: `peak.${i}`, x: tpX(i), y: tpRow(i) * 0.5, kind: 'card' });
    piles.push({ pid: 'stock.0', x: 3, y: 2.75, kind: 'slot' }, { pid: 'waste.0', x: 5.5, y: 2.75, kind: 'stack' });
  } else {
    for (let i = 0; i < N; i++) piles.push({ pid: `pyr.${i}`, x: (6 - PY_ROW[i]) / 2 + PY_COL[i], y: PY_ROW[i] * 0.5, kind: 'card' });
    piles.push({ pid: 'stock.0', x: 0, y: 4.15, kind: 'slot', label: '↺' }, { pid: 'waste.0', x: 1, y: 4.15, kind: 'stack' }, { pid: 'foundation.0', x: 6, y: 4.15, kind: 'stack', label: 'K' });
  }
  const free_ = { cols: tri ? 10 : 7, rows: tri ? 3.8 : 5.2, piles };

  return {
    rules: { id: rulesId, name: NAMES[game], layout: null }, rulesId, name: NAMES[game], game, noReplay: true,
    zones: { foundation: foundationZone, cell: 'cell', tableau: Z, stock: 'stock', waste: tri ? null : 'waste' },
    free: free_, tapOnly: tri, nextCards: false,
    initial, check, apply, stockMove, tapMove, legalMoves, replay,
    nextAuto: () => null,
    runStart: (p) => Math.max(0, p.length - 1),
    allPiles: () => piles.map((x) => x.pid),
    pile: pileOf,
    canPickUp: (state, pid, index) => index === pileOf(state, pid).length - 1 && free(state, pid),
    /** Pyramid's covered cards are dimmed (the design system's "disabled" card). */
    dim: (state, pid) => !tri && zoneOf(pid) === Z && pileOf(state, pid).length > 0 && covered(state, idxOf(pid)),
    isWon: (state) => state[Z].every((p) => !p.length),
    foundationFace: (p) => top(p),
    wasteShown: 2,
  };
}
