// Klondike and Spider: deals, moves and auto-moves. Same interface as the FreeCell engine in
// engine.js, so table.js plays them unchanged, plus a stock (tap to draw / deal).
// No DOM here; P only supplies Parlor.defs (layouts, names) and Parlor.rules.canMove.
//
// Cards carry an id (rank + suit letter, plus the deck copy in Spider) so two decks animate apart.
// Move shapes stay { from, index, to }; the zones say what a move means:
//   stock → waste        Klondike draw (cards flip face up, reversed)
//   waste → stock        Klondike redeal (face down, reversed)
//   stock → tableau.0    Spider deal: one card face up onto every column
//   tableau → foundation Spider: a full king-to-ace run goes home (always automatic)
// A move off a column turns the newly exposed card face up as part of the same move,
// so undo (drop the move, replay from the deal) needs nothing extra.

import { rankN, isRed, follows, cardId } from './engine.js';

// Same order as engine.js's FOUNDATION_SUITS (kept here: engine.js imports this module, so a
// top-level read of its exports would run before they exist).
const FOUNDATION_SUITS = ['spades', 'hearts', 'diamonds', 'clubs'];

const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const zoneOf = (pid) => pid.split('.')[0];
const idxOf = (pid) => +pid.split('.')[1];
const pileOf = (state, pid) => (state[zoneOf(pid)] || [])[idxOf(pid)] || [];
const clone = (s) => { const o = {}; for (const k of Object.keys(s)) o[k] = s[k].map((p) => p.slice()); return o; };

export const SOLITAIRE = {
  'parlor.rules.klondike': { game: 'klondike', draw: 1 },
  'parlor.rules.klondike-3': { game: 'klondike', draw: 3 },
  'parlor.rules.spider': { game: 'spider', suits: 1 },
  'parlor.rules.spider-2': { game: 'spider', suits: 2 },
  'parlor.rules.spider-4': { game: 'spider', suits: 4 },
};
export const isSolitaire = (id) => Object.prototype.hasOwnProperty.call(SOLITAIRE, id);
/** The ruleset id for a game and its setting (Klondike draw 1/3, Spider 1/2/4 suits). */
export function solitaireRules(game, opt) {
  if (game === 'klondike') return opt === 3 ? 'parlor.rules.klondike-3' : 'parlor.rules.klondike';
  return opt === 4 ? 'parlor.rules.spider-4' : opt === 2 ? 'parlor.rules.spider-2' : 'parlor.rules.spider';
}

const LAYOUTS = {
  klondike: { kind: 'layout', id: 'parlor.layout.klondike', version: '1.0.0', name: 'Klondike', columns: 7, zones: [
    { id: 'stock', kind: 'stock', row: 1, col: 1, count: 1, fan: 'none', label: '↺' },
    { id: 'waste', kind: 'waste', row: 1, col: 2, count: 1, fan: 'right' },
    { id: 'foundation', kind: 'foundation', row: 1, col: 4, count: 4, suits: FOUNDATION_SUITS },
    { id: 'tableau', kind: 'tableau', row: 2, col: 1, count: 7, fan: 'down' },
  ] },
  spider: { kind: 'layout', id: 'parlor.layout.spider', version: '1.0.0', name: 'Spider', columns: 10, zones: [
    { id: 'foundation', kind: 'foundation', row: 1, col: 1, count: 8, fan: 'none', label: 'K' },
    { id: 'stock', kind: 'stock', row: 1, col: 10, count: 1, fan: 'none' },
    { id: 'tableau', kind: 'tableau', row: 2, col: 1, count: 10, fan: 'down' },
  ] },
};
const ZONES = {
  klondike: {
    stock: { pickUp: 'none', build: 'none', empty: 'none' },
    waste: { pickUp: 'top', build: 'none', empty: 'none' },
    foundation: { pickUp: 'none', build: 'up-same-suit', empty: 'A' },
    tableau: { pickUp: 'run', run: 'down-alternate', build: 'down-alternate', empty: 'K' },
  },
  spider: {
    stock: { pickUp: 'none', build: 'none', empty: 'none' },
    foundation: { pickUp: 'none', build: 'none', empty: 'none' },
    tableau: { pickUp: 'run', run: 'down-same-suit', build: 'down-any-suit', empty: 'any' },
  },
};
const NAMES = { klondike: 'Klondike', spider: 'Spider' }; // copy-ok: definition names; the app shows en.json titles

function ensureDefs(P, rulesId) {
  const o = SOLITAIRE[rulesId];
  const L = LAYOUTS[o.game];
  if (!P.defs.get(L.id)) P.defs.register(L);
  if (!P.defs.get(rulesId)) {
    P.defs.register({ kind: 'ruleset', id: rulesId, version: '1.0.0', name: NAMES[o.game], layout: L.id,
      deal: { method: 'shuffled', to: 'tableau', faceUp: false }, zones: ZONES[o.game], runLimit: 'none', autoMove: 'safe' });
  }
  return P.defs.get(rulesId);
}

/** Small seeded generator, so Deal #N is the same layout everywhere. */
function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffle(cards, seed) {
  const rnd = mulberry32(seed * 2654435761);
  for (let i = cards.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [cards[i], cards[j]] = [cards[j], cards[i]]; }
  return cards;
}

export function createSolitaire(P, rulesId) {
  const opt = SOLITAIRE[rulesId];
  const game = opt.game;
  const rs = ensureDefs(P, rulesId);
  const zones = rs.zones;
  const tabIds = (s) => s.tableau.map((_, i) => `tableau.${i}`);

  function initial(deal) {
    const n = Math.max(1, deal | 0);
    if (game === 'klondike') {
      const deck = [];
      for (const suit of FOUNDATION_SUITS) for (const rank of RANKS) deck.push({ rank, suit, faceDown: true, id: rank + suit[0].toUpperCase() });
      shuffle(deck, n);
      const tableau = Array.from({ length: 7 }, () => []);
      for (let row = 0; row < 7; row++) for (let c = row; c < 7; c++) tableau[c].push(deck.pop());
      tableau.forEach((p) => { p[p.length - 1] = { ...p[p.length - 1], faceDown: false }; });
      return { stock: [deck], waste: [[]], foundation: [[], [], [], []], tableau };
    }
    const suits = opt.suits === 4 ? FOUNDATION_SUITS : opt.suits === 2 ? ['spades', 'hearts'] : ['spades'];
    const copies = 8 / suits.length;
    const deck = [];
    for (let c = 0; c < copies; c++) for (const suit of suits) for (const rank of RANKS) deck.push({ rank, suit, faceDown: true, id: rank + suit[0].toUpperCase() + c });
    shuffle(deck, n);
    const tableau = Array.from({ length: 10 }, () => []);
    for (let k = 0; k < 54; k++) tableau[k % 10].push(deck.pop());
    tableau.forEach((p) => { p[p.length - 1] = { ...p[p.length - 1], faceDown: false }; });
    return { stock: [deck], foundation: Array.from({ length: 8 }, () => []), tableau };
  }

  /** Lowest index of the face-up run at the bottom of a column that moves as one. */
  function runStart(p) {
    const run = zones.tableau.run;
    let i = p.length - 1;
    while (i > 0 && !p[i - 1].faceDown && follows(p[i - 1], p[i], run)) i--;
    return i;
  }

  function resolveTarget(state, from, index, to) {
    if (game === 'klondike' && zoneOf(to) === 'foundation') {
      const moving = pileOf(state, from).slice(index);
      if (moving.length === 1) return `foundation.${FOUNDATION_SUITS.indexOf(moving[0].suit)}`;
    }
    return to;
  }

  function check(state, from, index, to) {
    if (game === 'spider' && zoneOf(to) === 'foundation') return { ok: false, reasonKey: 'solitaire.spiderHome', to };
    const target = resolveTarget(state, from, index, to);
    const tz = zoneOf(target);
    if (tz === 'stock' || tz === 'waste') return { ok: false, reasonKey: 'solitaire.notHere', to: target };
    return { ...P.rules.canMove(rs, state, from, index, target), to: target };
  }

  function apply(state, m) {
    const s = clone(state);
    const fz = zoneOf(m.from), tz = zoneOf(m.to);
    const src = s[fz][idxOf(m.from)];
    const moving = src.splice(m.index);
    if (fz === 'stock' && game === 'klondike') {
      s.waste[0].push(...moving.reverse().map((c) => ({ ...c, faceDown: false })));
    } else if (fz === 'stock') {
      // Spider deal: the top card goes to the first column, the next to the second, and so on.
      moving.reverse().forEach((c, k) => { s.tableau[k].push({ ...c, faceDown: false }); });
    } else if (tz === 'stock') {
      s.stock[0].push(...moving.reverse().map((c) => ({ ...c, faceDown: true })));
    } else {
      s[tz][idxOf(m.to)].push(...moving);
    }
    if (fz === 'tableau' && src.length && src[src.length - 1].faceDown) src[src.length - 1] = { ...src[src.length - 1], faceDown: false };
    return s;
  }

  /** What tapping the stock does now: a move, { blockedKey } when it can't, or null. */
  function stockMove(state) {
    const stock = state.stock[0];
    if (game === 'klondike') {
      if (stock.length) return { from: 'stock.0', index: Math.max(0, stock.length - opt.draw), to: 'waste.0' };
      if (state.waste[0].length) return { from: 'waste.0', index: 0, to: 'stock.0' };
      return null;
    }
    if (!stock.length) return null;
    if (state.tableau.some((p) => !p.length)) return { blockedKey: 'solitaire.fillFirst' };
    return { from: 'stock.0', index: stock.length - 10, to: 'tableau.0' };
  }

  function foundationRank(state, suit) {
    const p = state.foundation[FOUNDATION_SUITS.indexOf(suit)] || [];
    return p.length ? rankN(p[p.length - 1].rank) : 0;
  }
  function isSafe(state, card) {
    const r = rankN(card.rank);
    if (r <= 2) return true;
    const opp = FOUNDATION_SUITS.filter((x) => isRed(x) !== isRed(card.suit));
    return opp.every((x) => foundationRank(state, x) >= r - 1);
  }
  function toFoundation(state, from) {
    const p = pileOf(state, from);
    if (!p.length || p[p.length - 1].faceDown) return null;
    const r = check(state, from, p.length - 1, 'foundation.0');
    return r.ok ? { from, index: p.length - 1, to: r.to } : null;
  }
  /** Would sending this pile's top card home be safe (the auto-move rule)? Right-click only does safe ones. */
  function safeHome(state, from) {
    if (game === 'spider') return true; // its runs go home by themselves
    const m = toFoundation(state, from);
    if (!m) return false;
    const done = !state.stock[0].length && !state.waste[0].length && state.tableau.every((p) => p.every((c) => !c.faceDown));
    return done || isSafe(state, pileOf(state, from)[m.index]);
  }
  /** Spider: a king-to-ace run of one suit at the bottom of a column. */
  function fullRun(p) {
    if (p.length < 13) return -1;
    const i = p.length - 13;
    if (p[i].faceDown || p[i].rank !== 'K') return -1;
    for (let k = i + 1; k < p.length; k++) if (p[k].faceDown || !follows(p[k - 1], p[k], 'down-same-suit')) return -1;
    return i;
  }

  /** Next automatic move, or null. mode: 'off' | 'safe' | 'always'. */
  function nextAuto(state, mode) {
    if (game === 'spider') {
      for (const from of tabIds(state)) {
        const i = fullRun(pileOf(state, from));
        if (i < 0) continue;
        const slot = state.foundation.findIndex((p) => !p.length);
        if (slot >= 0) return { from, index: i, to: `foundation.${slot}`, auto: true };
      }
      return null;
    }
    // Everything turned up and the stock gone: finish the game for the player.
    const done = !state.stock[0].length && !state.waste[0].length && state.tableau.every((p) => p.every((c) => !c.faceDown));
    const eff = done ? 'always' : mode;
    if (eff === 'off') return null;
    for (const from of ['waste.0', ...tabIds(state)]) {
      const m = toFoundation(state, from);
      if (!m) continue;
      if (eff === 'always' || isSafe(state, pileOf(state, from)[m.index])) return { ...m, auto: true };
    }
    return null;
  }

  /** Legal moves, most useful first, for hints and "No more moves". The stock comes last. */
  function legalMoves(state) {
    const out = [], seen = new Set();
    const push = (m, kind) => { const k = m.from + '|' + m.index + '|' + m.to; if (!seen.has(k)) { seen.add(k); out.push({ ...m, kind }); } };
    const tabs = tabIds(state);
    if (game === 'klondike') {
      for (const from of ['waste.0', ...tabs]) { const m = toFoundation(state, from); if (m) push(m, 'foundation'); }
      for (const from of tabs) {
        const p = pileOf(state, from); if (!p.length) continue;
        const i = p.findIndex((c) => !c.faceDown);
        if (i < 0) continue;
        for (const to of tabs) {
          if (to === from) continue;
          if (i === 0 && !pileOf(state, to).length) continue; // a king already at the top of a column
          if (check(state, from, i, to).ok) push({ from, index: i, to }, 'build');
        }
      }
      const w = state.waste[0];
      if (w.length) for (const to of tabs) if (check(state, 'waste.0', w.length - 1, to).ok) push({ from: 'waste.0', index: w.length - 1, to }, 'from-waste');
    } else {
      const same = [], other = [], empty = [];
      for (const from of tabs) {
        const p = pileOf(state, from); if (!p.length) continue;
        const r = runStart(p);
        for (let i = r; i < p.length; i++) {
          for (const to of tabs) {
            if (to === from) continue;
            const d = pileOf(state, to);
            if (!d.length) { if (i === r && r > 0) empty.push({ from, index: i, to }); continue; }
            const suited = d[d.length - 1].suit === p[i].suit;
            if (i !== r && !suited) continue;
            if (!check(state, from, i, to).ok) continue;
            // Moving a run off a card it already follows only helps when it lands on its own suit.
            if (i > 0 && !p[i - 1].faceDown && follows(p[i - 1], p[i], 'down-any-suit') && !suited) continue;
            (suited ? same : other).push({ from, index: i, to });
          }
        }
      }
      same.forEach((m) => push(m, 'build-suit'));
      other.forEach((m) => push(m, 'build'));
      if (empty.length) push(empty[0], 'to-empty');
    }
    const st = stockMove(state);
    if (st && !st.blockedKey) push(st, 'stock');
    return out;
  }

  function replay(deal, moves) {
    let state = initial(deal);
    const arrivals = {};
    moves.forEach((m, n) => {
      state = apply(state, m);
      if (zoneOf(m.to) === 'foundation') { const p = pileOf(state, m.to); arrivals[cardId(p[p.length - 1])] = n + 1; }
    });
    return { state, arrivals };
  }

  const z = (id) => zones[zoneOf(id)];
  return {
    rules: rs, rulesId, name: rs.name, game, draw: opt.draw, suits: opt.suits, noReplay: true,
    zones: { foundation: 'foundation', cell: 'cell', tableau: 'tableau', stock: 'stock', waste: game === 'klondike' ? 'waste' : null },
    initial, check, apply, nextAuto, legalMoves, replay, runStart, stockMove, safeHome,
    allPiles: (s) => Object.keys(zones).flatMap((k) => (s[k] || []).map((_, i) => `${k}.${i}`)),
    pile: pileOf,
    canPickUp(state, from, index) {
      const zz = z(from); const p = pileOf(state, from);
      if (!zz || zz.pickUp === 'none' || index < 0 || index >= p.length || p[index].faceDown) return false;
      if (zz.pickUp === 'top') return index === p.length - 1;
      return index >= runStart(p);
    },
    isWon: (s) => s.foundation.every((p) => p.length === 13),
    /** The card a foundation shows: Spider shows the king of a finished run. */
    foundationFace: (p) => (game === 'spider' ? p[0] : p[p.length - 1]),
    /** How many waste cards to draw: draw three fans its top three; draw one squares its top two, so
     *  the next card shows underneath while you drag the top one away. */
    wasteShown: game === 'klondike' ? (opt.draw === 3 ? 3 : 2) : 0,
    /** Highlight next cards only makes sense where foundations build by suit. */
    nextCards: game === 'klondike',
  };
}
