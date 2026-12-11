// node tests/solitaire.test.mjs — Klondike and Spider rules (site/js/solitaire.js) without a browser.
import assert from 'node:assert/strict';
import { P } from './node-env.mjs';
const { createEngine } = await import('../site/js/engine.js');

const count = (s) => Object.values(s).flat(2).length;
const ids = (s) => Object.values(s).flat(2).map((c) => c.id);
const card = (rank, suit, extra = {}) => ({ rank, suit, id: rank + suit[0].toUpperCase() + (extra.copy ?? ''), faceDown: false, ...extra });

// ---------- Klondike: the deal ----------
{
  const k = createEngine(P, 'parlor.rules.klondike');
  assert.equal(k.game, 'klondike');
  const s = k.initial(42);
  assert.equal(count(s), 52);
  assert.equal(new Set(ids(s)).size, 52, 'every card once');
  assert.deepEqual(s.tableau.map((p) => p.length), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(s.stock[0].length, 24);
  s.tableau.forEach((p) => {
    assert.equal(p[p.length - 1].faceDown, false, 'top card face up');
    p.slice(0, -1).forEach((c) => assert.equal(c.faceDown, true, 'the rest face down'));
  });
  assert.deepEqual(k.initial(42), s, 'Deal #42 is the same every time');
  assert.notDeepEqual(k.initial(43).tableau, s.tableau, 'another deal differs');
}

// ---------- Klondike: drawing and redealing ----------
for (const [id, draw] of [['parlor.rules.klondike', 1], ['parlor.rules.klondike-3', 3]]) {
  const k = createEngine(P, id);
  let s = k.initial(7);
  const top = s.stock[0][s.stock[0].length - 1];
  const m = k.stockMove(s);
  assert.deepEqual(m, { from: 'stock.0', index: 24 - draw, to: 'waste.0' });
  s = k.apply(s, m);
  assert.equal(s.waste[0].length, draw);
  assert.ok(s.waste[0].every((c) => !c.faceDown), 'drawn cards face up');
  assert.equal(s.waste[0][0].id, top.id, 'the stock\'s top card is drawn first');
  for (let n = 0; n < 30 && s.stock[0].length; n++) s = k.apply(s, k.stockMove(s));
  assert.equal(s.stock[0].length, 0);
  const re = k.stockMove(s);
  assert.deepEqual(re, { from: 'waste.0', index: 0, to: 'stock.0' }, 'empty stock redeals the waste');
  const before = s.waste[0].map((c) => c.id);
  s = k.apply(s, re);
  assert.equal(s.waste[0].length, 0);
  assert.ok(s.stock[0].every((c) => c.faceDown));
  assert.deepEqual(s.stock[0].map((c) => c.id), before.reverse(), 'redeal keeps the order the cards come back in');
}

// ---------- Klondike: moves, flips, foundations, the win ----------
{
  const k = createEngine(P, 'parlor.rules.klondike');
  const empty = () => ({ stock: [[]], waste: [[]], foundation: [[], [], [], []], tableau: Array.from({ length: 7 }, () => []) });
  let s = empty();
  s.tableau[0] = [card('5', 'clubs', { faceDown: true }), card('9', 'spades')];
  s.tableau[1] = [card('10', 'hearts')];
  s.tableau[2] = [card('K', 'diamonds')];
  let r = k.check(s, 'tableau.0', 1, 'tableau.1');
  assert.ok(r.ok, '9♠ on 10♥');
  s = k.apply(s, { from: 'tableau.0', index: 1, to: r.to });
  assert.equal(s.tableau[0][0].faceDown, false, 'the card under it turns face up');
  assert.equal(k.check(s, 'tableau.1', 0, 'tableau.3').ok, false, 'only a king starts an empty column');
  assert.ok(k.check(s, 'tableau.2', 0, 'tableau.3').ok, 'a king may');
  assert.equal(k.canPickUp(s, 'tableau.1', 0), true, 'a run picks up');
  assert.equal(k.check(s, 'tableau.1', 0, 'waste.0').ok, false, 'nothing goes to the waste');
  // An ace goes home to its own suit's foundation, wherever it is dropped.
  s.waste[0] = [card('A', 'hearts')];
  r = k.check(s, 'waste.0', 0, 'foundation.0');
  assert.equal(r.ok, true); assert.equal(r.to, 'foundation.1');
  // Safe auto-move: aces and twos always.
  assert.deepEqual(k.nextAuto(s, 'safe'), { from: 'waste.0', index: 0, to: 'foundation.1', auto: true });
  assert.equal(k.nextAuto(s, 'off'), null);
  // Everything face up and the stock gone: the game finishes itself even with auto-move off.
  let w = empty();
  const suits = ['spades', 'hearts', 'diamonds', 'clubs'];
  const ranks = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
  suits.forEach((su, i) => { w.foundation[i] = ranks.slice(0, 12).map((rk) => card(rk, su)); w.tableau[i] = [card('K', su)]; });
  let n = 0;
  for (let a = k.nextAuto(w, 'off'); a; a = k.nextAuto(w, 'off')) { w = k.apply(w, a); n++; }
  assert.equal(n, 4); assert.ok(k.isWon(w));
  assert.equal(k.isWon(empty()), false);
}

// ---------- Klondike: legal moves end with the stock ----------
{
  const k = createEngine(P, 'parlor.rules.klondike');
  const s = k.initial(3);
  const list = k.legalMoves(s);
  assert.ok(list.length > 0);
  assert.equal(list[list.length - 1].kind, 'stock');
  for (const m of list) if (m.kind !== 'stock') assert.ok(k.check(s, m.from, m.index, m.to).ok, `${m.from}→${m.to} is legal`);
}

// ---------- Spider: the deal, by suits ----------
for (const [id, nSuits] of [['parlor.rules.spider', 1], ['parlor.rules.spider-2', 2], ['parlor.rules.spider-4', 4]]) {
  const sp = createEngine(P, id);
  const s = sp.initial(11);
  assert.equal(count(s), 104);
  assert.equal(new Set(ids(s)).size, 104, 'every card has its own id');
  assert.equal(new Set(Object.values(s).flat(2).map((c) => c.suit)).size, nSuits);
  assert.deepEqual(s.tableau.map((p) => p.length), [6, 6, 6, 6, 5, 5, 5, 5, 5, 5]);
  assert.equal(s.stock[0].length, 50);
  assert.equal(s.foundation.length, 8);
}

// ---------- Spider: dealing, runs, going home, the win ----------
{
  const sp = createEngine(P, 'parlor.rules.spider-2');
  let s = sp.initial(5);
  const d = sp.stockMove(s);
  assert.deepEqual(d, { from: 'stock.0', index: 40, to: 'tableau.0' });
  s = sp.apply(s, d);
  assert.equal(s.stock[0].length, 40);
  assert.ok(s.tableau.every((p) => !p[p.length - 1].faceDown), 'one face-up card on every column');
  assert.ok(s.tableau.every((p, i) => p.length === (i < 4 ? 7 : 6)));
  // No deal while a column is empty.
  const e = { ...s, tableau: s.tableau.map((p, i) => (i === 3 ? [] : p)) };
  assert.deepEqual(sp.stockMove(e), { blockedKey: 'solitaire.fillFirst' });
  // Runs: same suit moves together, mixed suits don't; any suit may be built on.
  const t = { stock: [[]], foundation: Array.from({ length: 8 }, () => []), tableau: Array.from({ length: 10 }, () => []) };
  t.tableau[0] = [card('9', 'hearts', { faceDown: true }), card('8', 'spades'), card('7', 'spades'), card('6', 'hearts')];
  t.tableau[1] = [card('9', 'hearts')];
  assert.equal(sp.canPickUp(t, 'tableau.0', 1), false, '8♠ 7♠ 6♥ is not one run');
  assert.equal(sp.canPickUp(t, 'tableau.0', 3), true);
  assert.equal(sp.runStart(t.tableau[0]), 3);
  const t2 = { ...t, tableau: t.tableau.map((p, i) => (i === 0 ? p.slice(0, 3) : p)) };
  assert.ok(sp.check(t2, 'tableau.0', 1, 'tableau.1').ok, '8♠ 7♠ onto 9♥ (any suit)');
  const t3 = sp.apply(t2, { from: 'tableau.0', index: 1, to: 'tableau.1' });
  assert.equal(t3.tableau[0][0].faceDown, false, 'exposed card turns face up');
  assert.equal(sp.check(t2, 'tableau.0', 2, 'foundation.0').ok, false, 'players never move to the foundations');
  assert.equal(sp.check(t2, 'tableau.0', 2, 'foundation.0').reasonKey, 'solitaire.spiderHome');
  // A full king-to-ace run of one suit goes home by itself, even with auto-move off.
  const ranks = ['K', 'Q', 'J', '10', '9', '8', '7', '6', '5', '4', '3', '2', 'A'];
  const h = { stock: [[]], foundation: Array.from({ length: 8 }, () => []), tableau: Array.from({ length: 10 }, () => []) };
  h.tableau[2] = [card('4', 'hearts', { faceDown: true }), ...ranks.map((r) => card(r, 'spades'))];
  const a = sp.nextAuto(h, 'off');
  assert.deepEqual(a, { from: 'tableau.2', index: 1, to: 'foundation.0', auto: true });
  const h2 = sp.apply(h, a);
  assert.equal(h2.foundation[0].length, 13);
  assert.equal(sp.foundationFace(h2.foundation[0]).rank, 'K', 'a finished run shows its king');
  assert.equal(h2.tableau[2][0].faceDown, false);
  // The win: eight finished runs.
  const won = { stock: [[]], foundation: Array.from({ length: 8 }, () => ranks.map((r) => card(r, 'spades'))), tableau: Array.from({ length: 10 }, () => []) };
  assert.ok(sp.isWon(won));
  // Replays rebuild the same state; legal moves are legal.
  const moves = [];
  let st = sp.initial(9);
  for (let n = 0; n < 40; n++) {
    const list = sp.legalMoves(st);
    if (!list.length) break;
    const m = list[0];
    moves.push({ from: m.from, index: m.index, to: m.to });
    if (m.kind !== 'stock') assert.ok(sp.check(st, m.from, m.index, m.to).ok);
    st = sp.apply(st, m);
    for (let x = sp.nextAuto(st, 'safe'); x; x = sp.nextAuto(st, 'safe')) { moves.push(x); st = sp.apply(st, x); }
  }
  assert.deepEqual(sp.replay(9, moves).state, st);
  assert.equal(count(st), 104, 'no card lost or doubled');
}

// ---------- Right-click only sends a card home when it's safe (the auto-move rule) ----------
{
  const fc = createEngine(P, 'parlor.rules.freecell');
  const z = fc.zones;
  const s = fc.initial(1);
  for (const k of Object.keys(s)) s[k] = s[k].map(() => []);
  // foundations in FOUNDATION_SUITS order; find each by suit
  const f = (suit) => fc.allPiles(s).filter((p) => p.startsWith(z.foundation + '.'))[['spades', 'hearts', 'diamonds', 'clubs'].indexOf(suit)];
  const put = (pid, ...cards) => { const [zone, i] = pid.split('.'); s[zone][+i].push(...cards); };
  put(f('hearts'), card('A', 'hearts'), card('2', 'hearts'));
  put(z.tableau + '.0', card('3', 'hearts'));
  assert.equal(fc.safeHome(s, z.tableau + '.0'), false, '3♥ is unsafe while black 2s are out');
  put(f('spades'), card('A', 'spades'), card('2', 'spades'));
  put(f('clubs'), card('A', 'clubs'), card('2', 'clubs'));
  assert.equal(fc.safeHome(s, z.tableau + '.0'), false, 'FreeCell also waits for the ♦ ace');
  put(f('diamonds'), card('A', 'diamonds'));
  assert.equal(fc.safeHome(s, z.tableau + '.0'), true, '3♥ is safe once the black 2s and ♦ ace are home');
  assert.equal(fc.safeHome(s, z.tableau + '.1'), false, 'an empty column has nothing to send');

  const k = createEngine(P, 'parlor.rules.klondike');
  const ks = k.initial(1);
  for (const key of Object.keys(ks)) ks[key] = ks[key].map(() => []);
  ks.foundation[1].push(card('A', 'hearts'), card('2', 'hearts'));
  ks.tableau[0].push(card('3', 'hearts'));
  ks.stock[0].push(card('K', 'clubs', { faceDown: true }));
  assert.equal(k.safeHome(ks, 'tableau.0'), false, 'Klondike: 3♥ unsafe while black 2s are out');
  ks.stock[0] = [];
  assert.equal(k.safeHome(ks, 'tableau.0'), true, 'Klondike: safe once everything is turned up and the stock is gone');
}

console.log('solitaire: ok');
