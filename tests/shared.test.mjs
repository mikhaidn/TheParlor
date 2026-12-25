// node tests/shared.test.mjs — a table on several screens: games go from one to another as text and come back the same.
import assert from 'node:assert/strict';
import { P } from './node-env.mjs';
import { createEngine } from '../site/js/engine.js';
import { packMoves, unpackMoves } from '../site/js/shared.js';
import { solution } from './fixtures.mjs';

const E = createEngine(P, 'parlor.rules.freecell');
const moves = [];
let state = E.initial(1);
for (const m of solution(1, 'parlor.rules.freecell')) {
  moves.push({ from: m.from, index: m.index, to: m.to, ...(moves.length === 3 ? { chain: true } : {}) });
  state = E.apply(state, m);
  for (let a = E.nextAuto(state, 'safe'); a; a = E.nextAuto(state, 'safe')) { moves.push(a); state = E.apply(state, a); }
}
const text = packMoves(moves);
const back = unpackMoves(E, 1, text);
assert.deepEqual(back.moves, moves);
assert.ok(E.isWon(back.state));
// What a connection carries in one message (PlokminTools: 16,000 characters).
assert.ok(JSON.stringify(text).length < 8000, `${JSON.stringify(text).length} characters`);

// It comes from another device: anything the rules don't allow is refused whole.
assert.deepEqual(unpackMoves(E, 1, []).moves, []);
for (const bad of [null, 'x', [5], ['tableau.0 6'], ['tableau.0 99 cell.0'], ['tableau.9 0 cell.0'], ['tableau.0 0 cell.0'], ['tableau.0 6 nowhere.0'], [...text.slice(0, 5), text[0].replace(/ \d+ /, ' 0 ')]]) {
  assert.equal(unpackMoves(E, 1, bad), null, JSON.stringify(bad));
}
for (const deal of [0, 1.5, '1', null, 1e9]) assert.equal(unpackMoves(E, deal, []), null);
console.log(`shared: ${moves.length} moves in ${JSON.stringify(text).length} characters, there and back; bad ones refused`);
