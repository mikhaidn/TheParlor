// node tests/peaks.test.mjs — TriPeaks and Pyramid rules (site/js/peaks.js) without a browser.
import assert from 'node:assert/strict';
import { P } from './node-env.mjs';
const { createEngine } = await import('../site/js/engine.js');

const count = (s) => Object.values(s).flat(2).length;
const ids = (s) => Object.values(s).flat(2).map((c) => c.id);
const card = (rank, suit = 'spades', faceDown = false) => ({ rank, suit, faceDown, id: rank + suit[0].toUpperCase() });

// ---------- TriPeaks ----------
{
  const tp = createEngine(P, 'parlor.rules.tripeaks');
  assert.equal(tp.game, 'tripeaks');
  const s = tp.initial(17);
  assert.equal(count(s), 52); assert.equal(new Set(ids(s)).size, 52);
  assert.equal(s.peak.length, 28); assert.equal(s.stock[0].length, 23); assert.equal(s.waste[0].length, 1);
  assert.equal(s.peak.filter((p) => p[0].faceDown).length, 18, 'the top three rows start face down');
  assert.deepEqual(tp.initial(17), s, 'same deal every time');
  // Every move the engine offers is legal, and play goes on until no moves are left.
  let st = s, moves = [];
  for (let n = 0; n < 80; n++) {
    const list = tp.legalMoves(st);
    if (!list.length) break;
    const m = list[0];
    if (m.kind !== 'stock') assert.ok(tp.check(st, m.from, m.index, m.to).ok);
    moves.push({ from: m.from, index: m.index, to: m.to }); st = tp.apply(st, m);
    assert.equal(count(st), 52);
  }
  assert.deepEqual(tp.replay(17, moves).state, st);
  // Rank rules: one up or down, king and ace wrap, any suit; covered cards can't play.
  const e = { peak: Array.from({ length: 28 }, () => []), stock: [[]], waste: [[card('K', 'hearts')]] };
  e.peak[18] = [card('A', 'clubs')]; e.peak[19] = [card('Q')]; e.peak[20] = [card('5')];
  e.peak[9] = [card('J', 'spades', true)];
  assert.ok(tp.check(e, 'peak.18', 0, 'waste.0').ok, 'A on K wraps');
  assert.ok(tp.check(e, 'peak.19', 0, 'waste.0').ok, 'Q on K');
  assert.equal(tp.check(e, 'peak.20', 0, 'waste.0').reasonKey, 'peaks.notAdjacent');
  assert.equal(tp.check(e, 'peak.9', 0, 'waste.0').ok, false, 'covered and face down');
  assert.deepEqual(tp.tapMove(e, 'peak.19'), { from: 'peak.19', index: 0, to: 'waste.0' });
  // Clearing both cards over peak 9 turns it face up.
  let e2 = tp.apply(e, { from: 'peak.18', index: 0, to: 'waste.0' });
  assert.equal(e2.peak[9][0].faceDown, true, 'still covered by peak 19');
  e2 = tp.apply(e2, { from: 'peak.19', index: 0, to: 'waste.0' });
  assert.equal(e2.peak[9][0].faceDown, false, 'uncovered: turns face up');
  assert.equal(tp.stockMove(e2), null, 'no second pass through the stock');
  assert.ok(tp.isWon({ ...e2, peak: e2.peak.map(() => []) }));
  assert.equal(tp.isWon(e2), false);
}

// ---------- Pyramid ----------
{
  const py = createEngine(P, 'parlor.rules.pyramid');
  const s = py.initial(23);
  assert.equal(count(s), 52); assert.equal(new Set(ids(s)).size, 52);
  assert.equal(s.pyr.length, 28); assert.equal(s.stock[0].length, 24);
  assert.ok(s.pyr.every((p) => !p[0].faceDown), 'the pyramid is face up');
  const e = { pyr: Array.from({ length: 28 }, () => []), stock: [[card('3', 'clubs', true)]], waste: [[card('4', 'hearts')]], foundation: [[]] };
  e.pyr[21] = [card('9')]; e.pyr[22] = [card('6', 'diamonds')]; e.pyr[23] = [card('K', 'clubs')]; e.pyr[24] = [card('7')];
  e.pyr[15] = [card('8', 'hearts')]; // row 5, covered by 21 and 22
  assert.ok(py.check(e, 'pyr.21', 0, 'waste.0').ok, '9 + 4 = 13 with the waste card');
  assert.equal(py.check(e, 'pyr.21', 0, 'pyr.22').reasonKey, 'peaks.not13');
  assert.ok(py.check(e, 'pyr.22', 0, 'pyr.24').ok, '6 + 7');
  assert.equal(py.check(e, 'pyr.15', 0, 'pyr.22').ok, false, 'covered by two cards');
  assert.deepEqual(py.tapMove(e, 'pyr.23'), { from: 'pyr.23', index: 0, to: 'foundation.0' }, 'a king goes with one tap');
  assert.equal(py.tapMove(e, 'pyr.21'), null);
  let e2 = py.apply(e, { from: 'pyr.21', index: 0, to: 'waste.0' });
  assert.equal(e2.foundation[0].length, 2); assert.equal(e2.waste[0].length, 0); assert.equal(e2.pyr[21].length, 0);
  // 8♥ is now covered only by 6♦... 8 + 6 isn't 13, but 8 + 5 would be: pair a card with the last one covering it.
  const e3 = { ...e2, pyr: e2.pyr.map((p, i) => (i === 22 ? [card('5', 'diamonds')] : p)) };
  assert.ok(py.check(e3, 'pyr.22', 0, 'pyr.15').ok, 'pair with the only card covering it');
  assert.ok(py.legalMoves(e3).some((m) => m.kind === 'pair' && [m.from, m.to].sort().join() === 'pyr.15,pyr.22'));
  // Stock and redeal.
  let e4 = py.apply(e2, py.stockMove(e2));
  assert.equal(e4.waste[0][0].rank, '3'); assert.equal(e4.waste[0][0].faceDown, false);
  assert.deepEqual(py.stockMove(e4), { from: 'waste.0', index: 0, to: 'stock.0' });
  e4 = py.apply(e4, py.stockMove(e4));
  assert.equal(e4.stock[0].length, 1); assert.ok(e4.stock[0][0].faceDown);
  // Legal moves are legal; replays rebuild the same state; cards are never lost.
  let st = s, moves = [];
  for (let n = 0; n < 60; n++) {
    const list = py.legalMoves(st).filter((m) => m.kind !== 'stock' || n % 3 === 0);
    if (!list.length) break;
    const m = list[0];
    if (m.kind !== 'stock') assert.ok(py.check(st, m.from, m.index, m.to).ok, JSON.stringify(m));
    moves.push({ from: m.from, index: m.index, to: m.to }); st = py.apply(st, m);
    assert.equal(count(st), 52);
  }
  assert.deepEqual(py.replay(23, moves).state, st);
  assert.ok(py.isWon({ ...st, pyr: st.pyr.map(() => []) }));
}
console.log('peaks: ok');
