// The win (design system: "A win cascades the foundations once; no confetti").
// The cascade is the shipped one; the others (ink trail, share grid, shuffle back, royal procession,
// flip wave, seal: design canvas row "Win animations") are tried in the Lab → Drag & motion → Win.
// Every foundation deals its cards off the top, king first, one after another: each card leaves
// its pile, arcs out across the felt, lands with one soft bounce and fades. The win screen opens
// while the last cards are still falling; a tap anywhere skips to it.

import { P } from './boot.js';
import { INK_STEP_MS } from './motion.js';
import { t } from './strings.js';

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
export function cascade(host, foundations, { steps = false, style = 'cascade', arrivals = null, moves = 0 } = {}) {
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

  const ctx = { host, board, layer, cards, br, floor, stagger, steps, foundations, arrivals, moves };
  const { anims, end, after } = (STYLES[style] || cascadeStyle)(ctx);

  // A silent marker on the same clock as the cards: when it finishes, the win screen opens.
  const marker = layer.animate([{ opacity: 1 }, { opacity: 1 }], { duration: Math.max(200, end * OPEN_AT) });
  const cleanup = Promise.all(anims.map((a) => a.finished.catch(() => {}))).then(() => { layer.remove(); after && after(); });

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

function cascadeStyle({ layer, cards, br, floor, stagger, steps }) {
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
  return { anims, end };
}

// ---------- the other wins (Lab → Win animation; design canvas W1–W6) ----------
export const WIN_STYLES = ['cascade', 'trail', 'grid', 'shuffle', 'court', 'flip', 'seal'];
const HOLD_MS = 1200; // what a finished picture stays up for before the layer goes
const beat = (ms) => Math.max(1, Math.round(ms / INK_STEP_MS)) * INK_STEP_MS;
/** Timing on e-ink: whole beats, held frames. */
const timing = (steps, duration, delay, easing) => steps
  ? { duration: beat(duration), delay: Math.round(delay / INK_STEP_MS) * INK_STEP_MS, easing: `steps(${beat(duration) / INK_STEP_MS}, jump-start)`, fill: 'both' }
  : { duration, delay, easing, fill: 'both' };
function cardEl(layer, c, x, y, w, faceDown = false) {
  const el = faceDown ? P.PlayingCard({ faceDown: true }) : P.PlayingCard({ rank: c.rank, suit: c.suit });
  if (!faceDown) el.dataset.rank = c.rank;
  el.style.setProperty('--card-width', w + 'px');
  el.style.left = x + 'px'; el.style.top = y + 'px';
  layer.appendChild(el);
  return el;
}
/** Keeps the finished picture up for a moment, on the same clock as the cards. */
const hold = (layer, until) => layer.animate([{ opacity: 1 }, { opacity: 1 }], { duration: until + HOLD_MS });
/** Hides the real foundations while their cards are elsewhere; gives them back after. */
function hidePiles(ctx) {
  const els = ctx.foundations.map((f) => ctx.board.querySelector(`[data-pile="${f.pid}"]`)).filter(Boolean);
  els.forEach((el) => { el.style.visibility = 'hidden'; });
  return () => els.forEach((el) => { el.style.visibility = ''; });
}

// W1 · Ink trail: the cascade's arcs, but each card leaves stamped copies (nothing is ever erased).
function trailStyle({ layer, cards, br, floor, steps }) {
  const few = cards.filter((c) => c.k < 4); // kings, queens, jacks and tens: a picture, not 52 × stamps
  const stamps = steps ? 12 : 22, gap = steps ? INK_STEP_MS * 2 : 260, every = steps ? INK_STEP_MS : 55;
  const anims = [];
  few.forEach((c, n) => {
    const reach = (0.35 + ((n * 37) % 23) / 40) * br.width * c.side;
    const drop = floor - c.y - c.h;
    for (let s = 1; s <= stamps; s++) {
      const u = s / stamps;
      const y = u <= 0.7 ? drop * (u / 0.7) ** 2 - c.h * 0.6 * Math.sin(Math.PI * u / 0.7) * (1 - u / 0.7) : drop - drop * 0.12 * Math.sin(Math.PI * (u - 0.7) / 0.3);
      const el = cardEl(layer, c, c.x + reach * u, c.y + y, c.w);
      anims.push(el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 1, delay: n * gap + s * every, fill: 'both' }));
    }
  });
  const end = few.length ? (few.length - 1) * gap + stamps * every : 0;
  anims.push(hold(layer, end));
  return { anims, end };
}

// W2 · Share grid: every card flies to its square and takes the colour of the quarter it went home in.
const QUARTERS = ['#5fa86b', '#e2c04a', '#e08a3c', '#c9503f'];
const QUARTERS_INK = ['#e4e4e4', '#b0b0b0', '#6e6e6e', '#222222'];
function gridStyle({ layer, cards, br, steps, foundations, arrivals, moves }) {
  const cell = Math.min(30, Math.floor((br.width - 24) / 13)), sq = cell - 4;
  const x0 = br.left + (br.width - cell * 13) / 2 + 2, y0 = br.top + Math.min(br.height * 0.32, 180);
  const colours = steps ? QUARTERS_INK : QUARTERS;
  const anims = [];
  let i = 0;
  foundations.forEach((f, r) => {
    const src = cards.find((c) => c.i === r);
    if (!src) return;
    for (let col = 0; col < 13; col++) {
      const rank = RANKS[col];
      const at = arrivals && moves ? arrivals[rank + f.suit[0].toUpperCase()] : 0;
      const q = at ? Math.min(3, Math.floor(((at - 1) / moves) * 4)) : Math.min(3, Math.max(0, Math.floor((col + ((r * 7 + col * 5) % 4) - 1) / 3.6)));
      const el = document.createElement('span');
      el.className = 'pa-win-sq';
      Object.assign(el.style, { left: x0 + col * cell + 'px', top: y0 + r * cell + 'px', width: sq + 'px', height: sq + 'px' });
      layer.appendChild(el);
      const dx = src.x + src.w / 2 - (x0 + col * cell + sq / 2), dy = src.y + src.h / 2 - (y0 + r * cell + sq / 2);
      anims.push(el.animate([
        { transform: `translate(${dx}px, ${dy}px) scale(2.2)`, background: '#fbf7ec' },
        { offset: 0.7, transform: 'none', background: '#fbf7ec' },
        { transform: 'none', background: colours[q] },
      ], timing(steps, 700, steps ? r * INK_STEP_MS * 4 : i * 35, 'cubic-bezier(.3,0,.2,1)')));
      i++;
    }
  });
  const end = steps ? 3 * INK_STEP_MS * 4 + beat(700) : (i - 1) * 35 + 700;
  anims.push(hold(layer, end + 600));
  return { anims, end };
}

// W3 · Shuffle back: everything sweeps into one deck in the middle, riffles once and waits.
function shuffleStyle(ctx) {
  const { layer, cards, br, steps } = ctx;
  const w = cards[0] ? cards[0].w : 60, h = cards[0] ? cards[0].h : 84;
  const cx = br.left + br.width / 2 - w / 2, cy = br.top + Math.min(br.height * 0.35, 220) - h / 2;
  const deck = cards.filter((c, n) => n % 2 === 0); // 26 backs read as a full deck
  const anims = deck.map((c, n) => {
    const el = cardEl(layer, c, cx, cy - n * 0.6, w, true);
    const side = n % 2 ? 1 : -1;
    return el.animate([
      { transform: `translate(${c.x - cx}px, ${c.y - cy}px)` },
      { offset: 0.35, transform: 'none' },
      { offset: 0.5, transform: `translateX(${side * w * 0.8}px) rotate(${side * 6}deg)` },
      { offset: 0.62, transform: `translateX(${side * w * 0.8}px) rotate(${side * 6}deg)` },
      { offset: 0.8, transform: 'none' },
      { transform: 'none' },
    ], timing(steps, 2200, steps ? 0 : n * 25, 'cubic-bezier(.45,0,.25,1)'));
  });
  const end = steps ? beat(2200) : (deck.length - 1) * 25 + 2200;
  anims.push(hold(layer, end));
  return { anims, end, after: hidePiles(ctx) };
}

// W4 · Royal procession: the jacks, queens and kings step off the piles, line up and bow once.
function courtStyle(ctx) {
  const { layer, cards, br, steps } = ctx;
  const court = cards.filter((c) => ['K', 'Q', 'J'].includes(c.rank)).sort((a, b) => a.i - b.i || 'JQK'.indexOf(a.rank) - 'JQK'.indexOf(b.rank));
  const w = court[0] ? court[0].w : 60;
  const step = Math.min(w * 0.85, (br.width - w - 16) / Math.max(1, court.length - 1));
  const x0 = br.left + (br.width - (step * (court.length - 1) + w)) / 2, y = br.top + Math.min(br.height * 0.35, 220);
  const anims = court.map((c, n) => {
    const x = x0 + n * step;
    const el = cardEl(layer, c, x, y, w);
    el.style.zIndex = n;
    return el.animate([
      { transform: `translate(${c.x - x}px, ${c.y - y}px)` },
      { offset: 0.45, transform: 'none' },
      { offset: 0.62, transform: 'none' },
      { offset: 0.72, transform: 'translateY(6px) rotate(-7deg)' },
      { offset: 0.84, transform: 'none' },
      { transform: 'none' },
    ], timing(steps, 2600, steps ? Math.floor(n / 4) * INK_STEP_MS : n * 90, 'cubic-bezier(.45,0,.25,1)'));
  });
  const end = steps ? 2 * INK_STEP_MS + beat(2600) : (court.length - 1) * 90 + 2600;
  anims.push(hold(layer, end));
  return { anims, end };
}

// W5 · Flip wave: the deck lays itself out face up, then turns face down in a wave from the top left.
function flipStyle(ctx) {
  const { layer, cards, br, steps } = ctx;
  const cell = Math.min((cards[0] ? cards[0].w : 60) * 0.66, (br.width - 16) / 13);
  const w = cell - 4, h = w * 1.4;
  const x0 = br.left + (br.width - cell * 13) / 2, y0 = br.top + Math.min(br.height * 0.25, 140);
  const lay = steps ? 4 * INK_STEP_MS : 900, flipAt = lay + (steps ? INK_STEP_MS : 400), edge = steps ? INK_STEP_MS : 140;
  const wave = (r, c) => (r + c) * (steps ? INK_STEP_MS : 55);
  const D = flipAt + wave(3, 12) + edge * 2 + 200;
  const anims = [];
  cards.slice(0, 52).forEach((c, n) => {
    const r = Math.floor(n / 13), col = n % 13, x = x0 + col * cell, y = y0 + r * (h + 6);
    const f = (flipAt + wave(r, col)) / D, e = edge / D, start = `translate(${c.x - x}px, ${c.y - y}px)`;
    const front = cardEl(layer, c, x, y, w);
    const back = cardEl(layer, c, x, y, w, true);
    anims.push(front.animate([
      { offset: 0, transform: start }, { offset: lay / D, transform: 'none' },
      { offset: f, transform: 'none' }, { offset: f + e, transform: 'scaleX(0)' }, { offset: 1, transform: 'scaleX(0)' },
    ], { duration: D, fill: 'both', easing: steps ? `steps(${Math.round(D / INK_STEP_MS)}, jump-start)` : 'linear' }));
    anims.push(back.animate([
      { offset: 0, transform: 'scaleX(0)' }, { offset: f + e, transform: 'scaleX(0)' },
      { offset: Math.min(1, f + 2 * e), transform: 'none' }, { offset: 1, transform: 'none' },
    ], { duration: D, fill: 'both', easing: steps ? `steps(${Math.round(D / INK_STEP_MS)}, jump-start)` : 'linear' }));
  });
  anims.push(hold(layer, D));
  return { anims, end: D, after: hidePiles(ctx) };
}

// W6 · Seal: a dated brass seal presses onto the felt, once.
const SVG = 'http://www.w3.org/2000/svg';
function svg(tag, attrs, parent) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (parent) parent.appendChild(el);
  return el;
}
function sealStyle({ layer, br, steps }) {
  const size = Math.min(220, br.width * 0.5, br.height * 0.5);
  const ink = steps || document.documentElement.hasAttribute('data-ink');
  const fill = ink ? '#ffffff' : '#d4ad55', line = ink ? '#000000' : '#2a2110';
  const s = svg('svg', { width: size, height: size, viewBox: '0 0 200 200', role: 'img', 'aria-label': t('win.sealWord') });
  s.classList.add('pa-win-seal');
  Object.assign(s.style, { left: br.left + (br.width - size) / 2 + 'px', top: br.top + Math.min(br.height * 0.3, 180) - size / 2 + 'px' });
  const defs = svg('defs', {}, s);
  svg('path', { id: 'pa-seal-ring', d: 'M100 100 m-74 0 a74 74 0 1 1 148 0 a74 74 0 1 1 -148 0' }, defs);
  svg('circle', { cx: 100, cy: 100, r: 96, fill, stroke: line, 'stroke-width': ink ? 3 : 0 }, s);
  svg('circle', { cx: 100, cy: 100, r: 88, fill: 'none', stroke: line, 'stroke-width': 2 }, s);
  svg('circle', { cx: 100, cy: 100, r: 58, fill: 'none', stroke: line, 'stroke-width': 1.5 }, s);
  const ring = svg('text', { 'font-size': 13, 'font-weight': 600, 'letter-spacing': 3, fill: line, 'font-family': 'var(--font-ui, sans-serif)' }, s);
  const path = svg('textPath', { href: '#pa-seal-ring' }, ring);
  const name = t('win.sealRing').toUpperCase();
  path.textContent = `${name} · ${name} · ${name} ·`;
  const word = svg('text', { x: 100, y: 104, 'text-anchor': 'middle', 'font-size': 26, 'font-weight': 600, fill: line, 'font-family': 'var(--font-display, serif)' }, s);
  word.textContent = t('win.sealWord');
  const date = svg('text', { x: 100, y: 124, 'text-anchor': 'middle', 'font-size': 12, 'font-weight': 600, fill: line, 'font-family': 'var(--font-ui, sans-serif)' }, s);
  date.textContent = new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).toUpperCase();
  layer.appendChild(s);
  const frames = [
    { transform: 'scale(1.7) rotate(-14deg)', opacity: 0 },
    { offset: 0.55, transform: 'scale(.94) rotate(-8deg)', opacity: 1 },
    { offset: 0.7, transform: 'rotate(-8deg)', opacity: 1 },
    { transform: 'rotate(-8deg)', opacity: 1 },
  ];
  const anims = [s.animate(steps ? [frames[0], { transform: 'rotate(-8deg)', opacity: 1 }] : frames, timing(steps, steps ? INK_STEP_MS : 700, 0, 'cubic-bezier(.3,0,.2,1)'))];
  anims.push(hold(layer, 900));
  return { anims, end: 900 };
}

const STYLES = { cascade: cascadeStyle, trail: trailStyle, grid: gridStyle, shuffle: shuffleStyle, court: courtStyle, flip: flipStyle, seal: sealStyle };
