// The win (design system: "A win cascades the foundations once; no confetti").
// Every foundation deals its cards off the top, king first, one after another: each card leaves
// its pile, arcs out across the felt, lands with one soft bounce and fades. The win screen opens
// while the last cards are still falling; a tap anywhere skips to it.

import { P } from './boot.js';
import { INK_STEP_MS } from './motion.js';

const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const FLIGHT_MS = 1500;     // one card, from its pile to gone
const SPREAD_MS = 2000;     // the whole cascade starts within this
const STAGGER_MAX = 45;     // ms between cards
const OPEN_AT = 0.7;        // the win screen opens this far through the cascade

/**
 * Run the cascade over a rendered board. foundations: [{ pid, suit, count, cards? }], cards top first
 * (the real cards, for piles that aren't one suit from ace to king, like a discard pile).
 * Resolves when it's time to open the win screen (early if the player taps).
 * Waits on animation clocks rather than timers, so test playback rates apply.
 */
export function cascade(host, foundations, { steps = false } = {}) {
  const board = host.querySelector('.pl-board');
  if (!board || !foundations.length) return Promise.resolve();
  const br = board.getBoundingClientRect();
  // A fixed layer over the screen, clipped, so falling cards never make the page scroll.
  const layer = document.createElement('div');
  layer.className = 'pa-cascade';
  layer.setAttribute('aria-hidden', 'true');
  host.appendChild(layer);
  const floor = innerHeight;
  const cards = [];
  const total = foundations.reduce((n, f) => n + f.count, 0);
  const stagger = Math.min(STAGGER_MAX, SPREAD_MS / Math.max(1, total));
  const depth = Math.max(...foundations.map((f) => f.count));
  for (let k = 0; k < depth; k++) {
    foundations.forEach((f, i) => {
      if (k >= f.count) return;
      const src = board.querySelector(`[data-pile="${f.pid}"]`);
      if (!src) return;
      const r = src.getBoundingClientRect();
      const real = f.cards && f.cards[k];
      cards.push({ rank: real ? real.rank : RANKS[12 - (k % 13)], suit: real ? real.suit : f.suit, x: r.left, y: r.top, w: r.width, h: r.height, side: i < foundations.length / 2 ? -1 : 1, i, k });
    });
  }

  const anims = cards.map((c, n) => {
    const el = P.PlayingCard({ rank: c.rank, suit: c.suit });
    el.dataset.rank = c.rank; // rank colors, when that setting is on
    el.style.setProperty('--card-width', c.w + 'px');
    el.style.left = c.x + 'px';
    el.style.top = c.y + 'px';
    layer.appendChild(el);
    // Out and down: steady sideways speed, gravity, one bounce at the floor.
    const reach = (0.35 + ((n * 37) % 23) / 40) * br.width * c.side;
    const drop = floor - c.y - c.h;
    // E-ink (steps): a handful of held positions instead of a smooth arc, no fade, and the cards leave
    // in waves (one from each pile) on a shared beat, so the screen changes all at once each time.
    const frames = [];
    const frameCount = steps ? 6 : 18;
    for (let s = 0; s <= frameCount; s++) {
      const t = s / frameCount;
      // first 70%: fall to the floor; last 30%: a small hop, then rest
      let y;
      if (t <= 0.7) { const u = t / 0.7; y = drop * u * u - c.h * 0.6 * Math.sin(Math.PI * u) * (1 - u); }
      else { const u = (t - 0.7) / 0.3; y = drop - drop * 0.12 * Math.sin(Math.PI * u); }
      frames.push({
        transform: `translate(${(reach * t).toFixed(1)}px, ${y.toFixed(1)}px) rotate(${(c.side * 18 * t).toFixed(1)}deg)`,
        opacity: steps ? (s === frameCount ? 0 : 1) : t < 0.82 ? 1 : 1 - (t - 0.82) / 0.18,
        offset: t,
        ...(steps ? { easing: 'steps(1, jump-end)' } : {}),
      });
    }
    if (steps) return el.animate(frames, { duration: frameCount * INK_STEP_MS, delay: c.k * INK_STEP_MS * 2, easing: 'linear', fill: 'both' });
    return el.animate(frames, { duration: FLIGHT_MS, delay: n * stagger, easing: 'linear', fill: 'both' });
  });

  const end = !cards.length ? 0 : steps ? (Math.max(...cards.map((c) => c.k)) * 2 + 6) * INK_STEP_MS : (cards.length - 1) * stagger + FLIGHT_MS;
  // A silent marker on the same clock as the cards: when it finishes, the win screen opens.
  const marker = layer.animate([{ opacity: 1 }, { opacity: 1 }], { duration: Math.max(200, end * OPEN_AT) });
  const cleanup = Promise.all(anims.map((a) => a.finished.catch(() => {}))).then(() => layer.remove());

  return new Promise((resolve) => {
    let done = false;
    const go = () => {
      if (done) return;
      done = true;
      removeEventListener('pointerdown', skip, true);
      removeEventListener('keydown', skip, true);
      resolve();
    };
    const skip = () => { anims.forEach((a) => { try { a.finish(); } catch { /* gone */ } }); go(); };
    addEventListener('pointerdown', skip, true);
    addEventListener('keydown', skip, true);
    marker.finished.then(go, go);
    cleanup.then(go);
  });
}
