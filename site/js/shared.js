// One table on several screens: a TV and the phones around it, all showing the same game.
//
// The page that frames this one does the talking between screens (PlokminTools' Game Lobby does,
// tools/freecell there). It is on the same site, so the two pages can simply call each other. It sets
// this before the frame loads:
//
//   window.parlorTable = {
//     big,             true on the screen everybody looks at
//     start,           the game so far, or null for a new one
//     ready(table),    the table is there: { now(), follow(game), point(holds), loudness(0 to 1) }
//     changed(game),   somebody here moved, undid, restarted or dealt
//     held(cards),     the cards picked up here, by id ("QS"); [] when put down
//     won(),           solved. Return true to celebrate in your own way: no win screen here
//   }
//
// Once loudness is called it counts instead of Settings → Sound, on this screen and until it closes.
//
// A game is { deal, moves, time }: moves as short text ("tableau.3 5 cell.1", with "a" after a move the
// table made by itself and "c" inside a chain), time in ms. A shared game is nobody's own: it isn't
// saved on the device and never counts toward stats.

export function sharedTable() {
  try { return (window.parent !== window && window.parent.parlorTable) || null; } catch { return null; } // framed by another site
}

export const packMoves = (moves) => moves.map((m) => [m.from, m.index, m.to, ...(m.auto ? ['a'] : m.chain ? ['c'] : [])].join(' '));

/** The moves again, and where they lead. Null if the rules don't allow one: it came from another device. */
export function unpackMoves(engine, deal, list) {
  if (!Number.isInteger(deal) || deal < 1 || deal > 1e6 || !Array.isArray(list) || list.length > 5000) return null;
  let state = engine.initial(deal);
  const moves = [];
  for (const text of list) {
    const [, from, index, to, mark] = /^(\w+\.\d) (\d+) (\w+\.\d)(?: ([ac]))?$/.exec(text) || [];
    if (!from || +index >= engine.pile(state, from).length) return null;
    const m = { from, index: +index, to };
    const r = engine.check(state, from, m.index, to);
    if (!r.ok || r.to !== to) return null;
    state = engine.apply(state, m);
    moves.push({ ...m, ...(mark === 'a' ? { auto: true } : mark === 'c' ? { chain: true } : {}) });
  }
  return { moves, state };
}
