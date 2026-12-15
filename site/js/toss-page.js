// Card Toss (site/toss/): flick ten cards into a top hat. The throw itself is in site/js/toss.js.
//
//  · Touch or mouse: flick up anywhere on the room. Speed sets the distance, direction sets the aim,
//    a curved swipe bends the flight.
//  · Trackpad (Settings → Trackpad): the same pad and cursor as the card tables. Tap to hold the card,
//    then flick; tap again to put it down. The cursor also presses every button.
//  · Keyboard: left / right to aim, hold Space for strength, let go to throw.
//
// Drawing: the room and the hat are two canvases, redrawn only when the size, theme or distance
// changes. The cards are the design system's own cards, so theme packs dress them, placed by a
// transform worked out from the same camera. Layers: room · cards behind the hat · back of the hat ·
// cards in it · front of the hat · cards nearer than it.

import { boot, P, getSettings, setSettings } from './boot.js';
import { menuSheet, openSettings, toast } from './table.js';
import { read, write } from './store.js';
import { t } from './strings.js';
import { tune } from './lab.js';
import { attachTrackpad } from './trackpad.js';
import { sound } from './sound.js';
import { copyText } from './share.js';
import { inkSteps, INK_STEP_MS, reduceMotion } from './motion.js';
import { reloadApp } from './pwa.js';
import { CARD, DT, FEEL, FEEL_RANGE, GOOD_FLICK, HAT, HOLD, WALL, cleanFeel, isShippedFeel, launch, readFlick, step, throwCard } from './toss.js';

await boot('../');

const KEY = 'parlor.toss.v1';
const ROUND = 10;
const BASE_W = 112, BASE_H = BASE_W * 1.39; // cards are built this size and scaled down into the room
const CURSOR_ID = 9137;                      // the on-screen trackpad's pointer (trackpad.js)

const saved = read(KEY, null) || {};
let feel = cleanFeel(saved.feel);
let best = Number.isInteger(saved.best) ? saved.best : null;
const save = () => write(KEY, { v: 1, best, feel });

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

// ---------- the page ----------
const host = document.getElementById('game');
host.classList.add('pa-game', 'pa-toss');
const table = el('div', 'pl-fc pl-tablebox');
const stage = el('div', 'pa-toss-stage');
const room = el('canvas', 'pa-toss-room'), hatBack = el('canvas', 'pa-toss-hatback'), hatFront = el('canvas', 'pa-toss-hatfront');
const dots = el('div', 'pa-toss-dots'); dots.setAttribute('role', 'img');
const say = el('div', 'pa-toss-say'); say.setAttribute('role', 'status'); say.setAttribute('aria-live', 'polite');
const meter = el('div', 'pa-toss-meter'); meter.hidden = true; meter.append(el('span'));
const end = el('div', 'pa-toss-end'); end.hidden = true;
const feelBox = el('section', 'pa-toss-feel'); feelBox.hidden = true;
stage.tabIndex = 0;
stage.setAttribute('role', 'application');
stage.setAttribute('aria-label', t('toss.stageLabel'));
for (const c of [room, hatBack, hatFront]) c.setAttribute('aria-hidden', 'true');
stage.append(room, hatBack, hatFront, dots, say, meter, end, feelBox);
const pad = el('div', 'pa-trackpad'); pad.setAttribute('aria-label', t('lab.trackpad.label'));
const padBtns = el('div', 'pa-pad-btns');
pad.append(el('span', '', t('toss.padHelp')), padBtns);
let trackpad = null, bar = null;
host.append(table);
table.append(stage);

const actions = () => [
  { label: t('toss.again'), onClick: newRound },
  { label: t('common.menu'), onClick: openMenu },
];
function renderBar() {
  const next = P.GameBar({
    game: t('games.toss'), deal: isShippedFeel(feel) ? t('toss.round') : t('toss.roundFeel'),
    stats: [{ label: t('toss.inHat'), value: hits() }, { label: t('toss.left'), value: Math.max(0, ROUND - thrown) }, { label: t('toss.best'), value: best ?? '–' }],
    actions: actions(),
  });
  // Keep the same buttons while a round is on: a card landing mid-press must not swap one out.
  if (bar) for (const c of ['.pl-bar-deal', '.pl-bar-stats']) bar.querySelector(c).replaceWith(next.querySelector(c));
  else { table.prepend(next); bar = next; }
  dots.replaceChildren(...Array.from({ length: ROUND }, (_, i) => el('span', cards[i]?.s?.result ? 'is-' + cards[i].s.result : '')));
  dots.setAttribute('aria-label', t('toss.dots', { n: hits(), of: ROUND }));
}
function syncPad() {
  const on = !!getSettings().play.trackpad;
  host.classList.toggle('pa-pad-on', on);
  if (on && !trackpad) {
    padBtns.replaceChildren(...actions().map((a) => { const b = el('button', 'pa-pad-btn', a.label); b.type = 'button'; b.addEventListener('click', a.onClick); return b; }));
    table.append(pad);
    trackpad = attachTrackpad(host, pad, () => ({ speed: tune('trackpad.speed'), tapClick: tune('trackpad.click') !== 'secondOnly', onFinger: padFinger }));
    cursorToCard();
  } else if (!on && trackpad) { trackpad.destroy(); trackpad = null; pad.remove(); putDown(); }
}

/** The pad's cursor waits on the card in hand, so every flick starts with the whole room ahead of it. */
function cursorToCard() {
  if (!trackpad || !W) return;
  const r = stage.getBoundingClientRect(), p = project(HOLD.x, HOLD.y, HOLD.z);
  trackpad.moveTo(r.left + p.x, r.top + p.y);
}

// ---------- camera ----------
const CAM = { y: 1.95, z: -1.45, down: 0.36 };
const SIN = Math.sin(CAM.down), COS = Math.cos(CAM.down);
let W = 0, H = 0, F = 1, CY = 0;
function project(x, y, z) {
  const dy = y - CAM.y, dz = z - CAM.z, depth = Math.max(0.2, dz * COS - dy * SIN);
  return { x: W / 2 + F * x / depth, y: CY - F * (dy * COS + dz * SIN) / depth, s: F / depth };
}
function measure() {
  const r = stage.getBoundingClientRect();
  W = r.width; H = r.height;
  if (!W || !H) return;
  // Wide enough to fill a phone, short enough that the hat and the card in hand both fit.
  F = Math.min(W * 1.5, H * 1.05);
  // The card in hand sits 0.29 F below the middle line and is drawn about 0.1 F tall either side:
  // keep it low for a thumb, but clear of the bottom edge (and the phone's home swipe).
  CY = Math.min(H * 0.62, H - F * 0.4 - Math.min(56, H * 0.06));
  drawRoom(); drawHat(); cursorToCard();
}

// ---------- the room and the hat ----------
const SPADE = P.Suit({ suit: 'spades' }).querySelector('path').getAttribute('d');
const css = (name) => getComputedStyle(document.body).getPropertyValue('--' + name).trim();
const ink = () => document.documentElement.hasAttribute('data-ink');
function canvas(c) {
  const k = Math.min(3, devicePixelRatio || 1);
  c.width = Math.round(W * k); c.height = Math.round(H * k);
  const g = c.getContext('2d'); g.setTransform(k, 0, 0, k, 0, 0); g.clearRect(0, 0, W, H);
  return g;
}
function shape(g, pts) { g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y))); g.closePath(); }
const ring = (r, y, from = 0, to = Math.PI * 2, cz = feel.distance, n = 48) => Array.from({ length: n + 1 }, (_, i) => { const a = from + (to - from) * i / n; return project(Math.cos(a) * r, y, cz + Math.sin(a) * r); });

function drawRoom() {
  const g = canvas(room), bw = ink();
  const line = project(0, 0, WALL).y, half = 6;
  const wall = (x, y) => project(x, y, WALL);
  g.fillStyle = css('felt'); g.fillRect(0, 0, W, line + 1);
  if (!bw) {
    // Striped paper above the rail, panels below it.
    g.fillStyle = css('felt-deep'); g.globalAlpha = 0.45;
    for (let x = -half; x < half; x += 0.5) { const a = wall(x, 9), b = wall(x + 0.25, 0.95); g.fillRect(a.x, 0, b.x - a.x, b.y); }
    g.globalAlpha = 1; g.fillRect(0, wall(0, 0.95).y, W, line - wall(0, 0.95).y + 1);
  }
  g.strokeStyle = css('felt-line'); g.globalAlpha = bw ? 1 : 0.5; g.lineWidth = 1;
  for (let x = -half; x < half; x += 0.95) { const a = wall(x + 0.1, 0.8), b = wall(x + 0.85, 0.2); g.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y); }
  // A framed spade hangs over the hat, where the wall is tall enough to keep it clear of the words.
  if (wall(0, 3).y > 92) {
    const a = wall(-0.62, 3), b = wall(0.62, 1.5), w = b.x - a.x, h = b.y - a.y, f = Math.max(3, w * 0.045);
    g.globalAlpha = 1; g.fillStyle = css('brass'); g.fillRect(a.x - f, a.y - f, w + f * 2, h + f * 2);
    g.fillStyle = css('felt-deep'); g.fillRect(a.x, a.y, w, h);
    g.strokeStyle = css('felt-line'); g.globalAlpha = 0.6; g.strokeRect(a.x + f, a.y + f, w - f * 2, h - f * 2);
    const k = h * 0.56 / 24; g.save(); g.translate((a.x + b.x) / 2 - 12 * k, (a.y + b.y) / 2 - 12 * k); g.scale(k, k);
    g.globalAlpha = bw ? 1 : 0.85; g.fillStyle = css('brass'); g.fill(new Path2D(SPADE)); g.restore();
  }
  g.globalAlpha = 1; g.fillStyle = css('brass');
  g.fillRect(0, wall(0, 0.95).y - 1.5, W, 3);
  g.fillStyle = bw ? '#000' : css('card-edge'); g.globalAlpha = bw ? 1 : 0.22; g.fillRect(0, line - 5, W, bw ? 2 : 5); g.globalAlpha = 1;

  // Floorboards running away from the player, and a rug under the hat.
  if (bw) { g.fillStyle = '#fff'; g.fillRect(0, line, W, H - line); }
  else {
    const floor = g.createLinearGradient(0, line, 0, H);
    floor.addColorStop(0, '#2f2118'); floor.addColorStop(1, '#4a3424');
    g.fillStyle = floor; g.fillRect(0, line, W, H - line);
    g.strokeStyle = 'rgba(0,0,0,.3)'; g.lineWidth = 1;
    for (let x = -half; x <= half; x += 0.32) { const a = project(x, 0, WALL), b = project(x, 0, -0.6); g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke(); }
  }
  const rug = (rx, rz) => { shape(g, Array.from({ length: 61 }, (_, i) => { const a = Math.PI * 2 * i / 60; return project(Math.cos(a) * rx, 0, feel.distance + Math.sin(a) * rz); })); };
  rug(1.25, 0.95); g.fillStyle = bw ? '#fff' : css('card-back'); g.fill();
  g.strokeStyle = css('brass'); g.lineWidth = 2; rug(1.17, 0.88); g.stroke();
  g.lineWidth = 1; g.globalAlpha = 0.7; rug(1.08, 0.8); g.stroke(); g.globalAlpha = 1;
  if (!bw) {
    // Lamplight on the hat, the corners of the room in shadow.
    const c = project(0, 0.4, feel.distance), R = Math.max(W, H) * 0.75;
    const lamp = g.createRadialGradient(c.x, c.y, 0, c.x, c.y, R);
    lamp.addColorStop(0, 'rgba(255,224,160,.26)'); lamp.addColorStop(0.35, 'rgba(255,214,140,.06)'); lamp.addColorStop(1, 'rgba(0,0,0,.5)');
    g.fillStyle = lamp; g.fillRect(0, 0, W, H);
  }
}
function drawHat() {
  const bw = ink(), r = HAT.r, o = HAT.r + HAT.brim, h = HAT.h;
  const silk = bw ? '#000' : '#17181a', edge = bw ? '#000' : '#3d4045';
  const PI = Math.PI;
  // Back half: the far brim and the lining seen through the opening.
  let g = canvas(hatBack);
  const shadow = project(0, 0, feel.distance);
  if (!bw) { g.fillStyle = 'rgba(0,0,0,.38)'; shape(g, ring(0.5, 0)); g.fill(); g.fillStyle = 'rgba(0,0,0,.3)'; g.beginPath(); g.ellipse(shadow.x + 8, shadow.y + 4, shadow.s * 0.62, shadow.s * 0.2, 0, 0, PI * 2); g.fill(); }
  shape(g, ring(o, h)); g.fillStyle = silk; g.fill(); g.strokeStyle = edge; g.lineWidth = 1.5; g.stroke();
  shape(g, ring(r, h));
  if (bw) g.fillStyle = '#fff';
  else { const a = project(0, h, feel.distance - r), b = project(0, h, feel.distance + r); const lin = g.createLinearGradient(0, b.y, 0, a.y); lin.addColorStop(0, css('card-back')); lin.addColorStop(1, '#1c070b'); g.fillStyle = lin; }
  g.fill(); g.strokeStyle = bw ? '#000' : css('brass'); g.lineWidth = bw ? 2 : 1.2; g.stroke();
  // Front half: the near brim and the crown below it.
  g = canvas(hatFront);
  const foot = ring(r * 0.94, 0, PI, PI * 2);
  shape(g, [...ring(r * 0.97, h, PI, PI * 2), ...foot.reverse()]);
  const L = project(-r, h / 2, feel.distance).x, R = project(r, h / 2, feel.distance).x;
  const side = g.createLinearGradient(L, 0, R, 0);
  side.addColorStop(0, '#0b0c0d'); side.addColorStop(0.28, bw ? '#0b0c0d' : '#3a3d42'); side.addColorStop(0.42, '#1b1c1f'); side.addColorStop(1, '#08090a');
  g.fillStyle = side; g.fill();
  shape(g, [...ring(r * 0.972, h - 0.05, PI, PI * 2), ...ring(r * 0.965, h - 0.15, PI, PI * 2).reverse()]);
  g.fillStyle = bw ? '#fff' : css('card-back'); g.fill(); // the ribbon
  shape(g, [...ring(o, h, PI, PI * 2), ...ring(r, h, PI, PI * 2).reverse()]);
  g.fillStyle = silk; g.fill();
  g.strokeStyle = edge; g.lineWidth = 1.5; g.beginPath(); ring(o, h, PI, PI * 2).forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y))); g.stroke();
  g.strokeStyle = bw ? '#fff' : css('brass'); g.lineWidth = 1.2; g.beginPath(); ring(r, h, PI, PI * 2).forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y))); g.stroke();
}

// ---------- cards ----------
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'], SUITS = ['spades', 'hearts', 'clubs', 'diamonds'];
let cards = [];      // this round's ten: { node, face, back, shade, s } — s is the flight (toss.js), null in hand
let thrown = 0, over = false, streak = 0;
const hits = () => cards.filter((c) => c.s?.result === 'in').length;

function makeCard({ rank, suit }) {
  const node = el('div', 'pa-toss-card'), shade = el('div', 'pa-toss-shade');
  const face = P.PlayingCard({ rank, suit, size: BASE_W }), back = P.PlayingCard({ faceDown: true, size: BASE_W });
  node.setAttribute('aria-hidden', 'true'); node.hidden = true; shade.hidden = true;
  node.append(face, back);
  stage.append(shade, node);
  return { node, face, back, shade, s: null };
}

/** Put a card where the camera sees it: its centre, its width and its height each projected. */
function place(c, s) {
  const ct = Math.cos(s.tilt), st = Math.sin(s.tilt), ca = Math.cos(s.turn), sa = Math.sin(s.turn), cr = Math.cos(s.roll), sr = Math.sin(s.roll);
  // Flat card: width along x, height along z. Turn about its own face, then roll, then tilt up.
  const axis = (a, b) => { const x = a * cr, y1 = a * sr; return [x, y1 * ct + b * st, b * ct - y1 * st]; };
  const u = axis(ca, sa), v = axis(-sa, ca);
  const half = (d, k) => { const a = project(s.x + d[0] * k, s.y + d[1] * k, s.z + d[2] * k), b = project(s.x - d[0] * k, s.y - d[1] * k, s.z - d[2] * k); return [a.x - b.x, a.y - b.y]; };
  const [ux, uy] = half(u, CARD.w / 2), [vx, vy] = half(v, -CARD.h / 2), m = project(s.x, s.y, s.z);
  let a = ux / BASE_W, b = uy / BASE_W;
  const cc = vx / BASE_H, d = vy / BASE_H;
  const down = a * d - b * cc < 0;          // turned over: show the back, the right way round
  if (down) { a = -a; b = -b; }
  c.face.hidden = down; c.back.hidden = !down;
  c.node.style.transform = `matrix(${a.toFixed(4)},${b.toFixed(4)},${cc.toFixed(4)},${d.toFixed(4)},${(m.x - (a * BASE_W + cc * BASE_H) / 2).toFixed(2)},${(m.y - (b * BASE_W + d * BASE_H) / 2).toFixed(2)})`;
  const near = s.z < feel.distance;
  const inside = s.state === 'sink' || (s.state === 'done' && s.result === 'in');
  c.node.style.zIndex = inside ? 3 : s.onBrim || s.y >= HAT.h || near ? 5 : 1;
  // A shadow on the floor says how far away it is while it flies.
  const air = s.state === 'fly' && s.y > 0.02;
  c.shade.hidden = !air;
  if (air) {
    const f = project(s.x, 0, s.z), w = f.s * 0.26;
    c.shade.style.transform = `translate(${(f.x - w / 2).toFixed(1)}px,${(f.y - w * 0.16).toFixed(1)}px) scale(${(w / 100).toFixed(3)})`;
    c.shade.style.zIndex = near ? 4 : 1;
  }
}

function newRound() {
  cards.forEach((c) => { c.node.remove(); c.shade.remove(); });
  const deck = RANKS.flatMap((rank) => SUITS.map((suit) => ({ rank, suit })));
  for (let i = deck.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [deck[i], deck[j]] = [deck[j], deck[i]]; }
  cards = deck.slice(0, ROUND).map(makeCard);
  thrown = 0; over = false; streak = 0; aim = 0; charge = null; grip = null; putDown(); meter.hidden = true;
  end.hidden = true; say.textContent = ''; say.className = 'pa-toss-say';
  if (thrown === 0 && !read(KEY + '.seen', false)) speak(t(getSettings().play.trackpad ? 'toss.howHold' : 'toss.how'), 'is-how');
  sound('deal');
  renderBar();
}

// ---------- throwing ----------
let grip = null;                          // the finger holding the card: { id, path, x0, y0 }
const hand = { x: 0, y: -0.5, turn: 0 };  // where the card in hand has drifted to, chasing the finger
let aim = 0, charge = null;               // keyboard: aim in radians, when Space went down
const inHand = () => (!over && thrown < ROUND ? cards[thrown] : null);

function toss(flick) {
  const c = inHand();
  if (!c) return;
  putDown();
  c.s = throwCard(launch(flick, feel));
  c.s.x += hand.x; c.s.y += Math.max(-0.1, hand.y); c.s.turn = hand.turn;
  if (reduceMotion()) c.s.turnV = 0;
  thrown++;
  Object.assign(hand, { x: 0, y: -0.5, turn: 0 }); // the next card comes up from below
  write(KEY + '.seen', true);
  if (say.classList.contains('is-how')) speak('');
  sound('draw');
  renderBar();
}

const scale = (e) => (e.pointerId === CURSOR_ID ? tune('trackpad.speed') : 1); // the cursor outruns the finger
const onPanel = (e) => e.target.closest?.('button, input, .pa-toss-feel, .pa-toss-end');
const sample = (g, e) => {
  const now = performance.now(), last = g.path[g.path.length - 1];
  const p = { x: e.clientX / g.k, y: e.clientY / g.k, t: now };
  if (last) g.travel += Math.hypot(p.x - last.x, p.y - last.y);
  g.path.push(p); g.start ??= p;
  while (g.path.length > 2 && now - g.path[0].t > 400) g.path.shift();
};
const takeUp = (id, k) => ({ id, k, path: [], travel: 0 });

// Trackpad only: a tap holds the card, with nothing pressed, and the next stroke on the pad throws it.
let heldAt = 0; // when it was picked up; 0 = not held
function hold() {
  heldAt = performance.now();
  cards[thrown].face.classList.add('is-selected');
  cursorToCard();
  if (say.classList.contains('is-how')) speak('');
}
function putDown() {
  heldAt = 0;
  for (const c of cards) c.face.classList.remove('is-selected');
}

table.addEventListener('pointerdown', (e) => {
  // The room hears every pointer. The pad's cursor can also be resting on the bar: a tap there counts too.
  if (!stage.contains(e.target) && e.pointerId !== CURSOR_ID) return;
  if (onPanel(e) || grip || !inHand() || e.button > 0) return;
  e.preventDefault(); stage.classList.add('by-touch'); stage.focus({ preventScroll: true }); // no focus ring for a finger
  grip = takeUp(e.pointerId, scale(e));
  sample(grip, e);
  sound('pick');
});
addEventListener('pointermove', (e) => { if (grip && e.pointerId === grip.id) sample(grip, e); }, { capture: true, passive: true });

function letGo(up) {
  const g = grip; grip = null;
  const flick = up ? readFlick(g.path, performance.now()) : null;
  const onPad = g.id === CURSOR_ID, still = g.travel < 8;
  if (flick) toss(flick);
  else if (onPad && up && still) {
    // A tap on the pad: pick the card up, or put a held one back (a double-tap still just picks it up).
    if (!g.stroke) { if (!heldAt) hold(); else if (performance.now() - heldAt > 400) putDown(); }
  } else if (onPad ? !still : g.path.length > 4) speak(t('toss.flickUp'));
  if (onPad && !still) cursorToCard();
}
for (const type of ['pointerup', 'pointercancel']) addEventListener(type, (e) => {
  if (grip && e.pointerId === grip.id) letGo(type === 'pointerup');
}, true);
/** The pad's steering finger: with a card held, its next stroke is the throw. */
function padFinger(what) {
  if (what === 'down') { if (heldAt && !grip && inHand()) grip = { ...takeUp(CURSOR_ID, tune('trackpad.speed')), stroke: true }; }
  else if (grip?.stroke) letGo(what === 'up');
}
// Keep the browser from scrolling, pulling to refresh or swiping back mid-flick.
for (const type of ['touchstart', 'touchmove']) stage.addEventListener(type, (e) => { if (e.cancelable && !e.target.closest('button, input, .pa-toss-feel, .pa-toss-end')) e.preventDefault(); }, { passive: false });
stage.addEventListener('contextmenu', (e) => e.preventDefault());

// Keyboard: the bar fills and empties while Space is down, so holding longer isn't always stronger.
const FILL_MS = 900;
const strength = (ms) => { const p = (ms / FILL_MS) % 2; return p > 1 ? 2 - p : p; };
stage.addEventListener('keydown', (e) => {
  stage.classList.remove('by-touch');
  if (e.target !== stage || !inHand()) return;
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); aim = Math.max(-0.5, Math.min(0.5, aim + (e.key === 'ArrowLeft' ? -0.04 : 0.04))); }
  else if (e.key === 'Escape') putDown();
  else if (e.key === ' ') { e.preventDefault(); if (charge == null) { charge = performance.now(); meter.hidden = false; } }
});
stage.addEventListener('keyup', (e) => {
  if (e.key !== ' ' || charge == null) return;
  e.preventDefault();
  const p = strength(performance.now() - charge);
  charge = null; meter.hidden = true;
  toss({ speed: GOOD_FLICK * (0.3 + p * 1.6), angle: aim, curve: 0 });
});
stage.addEventListener('blur', () => { charge = null; meter.hidden = true; });

// ---------- what happened ----------
let sayTimer;
function speak(text, cls = '') {
  clearTimeout(sayTimer);
  say.textContent = text; say.className = 'pa-toss-say' + (text ? ' is-on ' + cls : '');
  if (text && !cls.includes('is-how')) sayTimer = setTimeout(() => say.classList.remove('is-on'), 1100);
}
function heard(c, event, before) {
  const now = hits();
  if (now > before) {
    streak = event === 'in' ? streak + 1 : streak;
    sound('home', { rank: Math.min(13, now + 2) });
    speak(event === 'rim' ? t('toss.knockedIn') : streak >= 3 ? t('toss.streak', { n: streak }) : t('toss.in'), 'is-in');
  } else if (event === 'rim' || event === 'knock') sound('place');
  if (c.s.result === 'out' && !c.told) {
    c.told = true; streak = 0;
    if (event === 'floor') sound('place');
    if (now === before) speak(t('toss.miss.' + c.s.why));
  }
  renderBar();
}
function finish() {
  over = true;
  const n = hits(), counts = isShippedFeel(feel), top = counts && n > 0 && (best == null || n > best);
  if (top) { best = n; save(); }
  if (n === ROUND) sound('win');
  speak('');
  const again = P.Button({ label: t('toss.again'), variant: 'primary', onClick: newRound });
  end.replaceChildren(
    el('strong', 'pa-toss-score', t('toss.score', { n, of: ROUND })),
    el('p', '', n === ROUND ? t('toss.perfect') : top ? t('toss.newBest') : counts ? t('toss.bestIs', { n: best ?? 0 }) : t('toss.notCounted')), again);
  end.hidden = false;
  // A last flick can still be on its way up the screen: don't let it press the button.
  again.disabled = true; setTimeout(() => { again.disabled = false; if (!feelBox.contains(document.activeElement)) again.focus({ preventScroll: true }); }, 450);
  renderBar();
}

// ---------- the loop ----------
let last = 0, owed = 0, drawn = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - last) / 1000 || 0); last = now;
  if (!W) return;
  owed += dt;
  const flying = cards.filter((c) => c.s && c.s.state !== 'done');
  const resting = cards.filter((c) => c.s?.state === 'done').map((c) => c.s);
  for (; owed >= DT; owed -= DT) for (const c of flying) {
    const before = hits(), event = step(c.s, feel, resting);
    if (event) heard(c, event, before);
  }
  // E-ink: held frames on one beat, like the card tables.
  if (inkSteps() && now - drawn < INK_STEP_MS) return;
  drawn = now;
  const c = inHand();
  if (c) {
    // The card in hand leans after the finger, and comes back when it's let go.
    const g = grip, p = g?.path.length ? g.path : null, from = g?.start, to = p?.[p.length - 1], k = 1 - Math.exp(-dt * 18);
    const tx = p ? Math.max(-0.3, Math.min(0.3, (to.x - from.x) / W * 0.9)) : 0, ty = p ? Math.max(-0.16, Math.min(0.22, (from.y - to.y) / H * 0.9)) : 0;
    hand.x += (tx - hand.x) * k; hand.y += (ty - hand.y) * k; hand.turn += ((p ? -tx * 0.9 : 0) - aim - hand.turn) * k;
    c.node.hidden = false;
    place(c, { x: HOLD.x + hand.x, y: HOLD.y + hand.y + (heldAt ? 0.04 : 0), z: HOLD.z, tilt: 1.15, roll: 0, turn: hand.turn, state: 'hand' });
  }
  for (const o of cards) if (o.s) { o.node.hidden = false; place(o, o.s); }
  if (charge != null) meter.firstChild.style.transform = `scaleY(${strength(now - charge).toFixed(3)})`;
  if (!over && thrown === ROUND && cards.every((o) => o.s.state === 'done')) finish();
}

// ---------- feel ----------
function buildFeel() {
  const head = el('div', 'pa-toss-feel-head');
  const done = P.Button({ label: t('common.done'), variant: 'felt', onClick: () => { feelBox.hidden = true; } });
  head.append(el('h2', '', t('toss.feel.title')), done);
  const rows = Object.entries(FEEL_RANGE).map(([k, r]) => {
    const row = el('label', 'pa-toss-knob'), out = el('output', '', t('toss.feel.value.' + k, { v: feel[k] }));
    const input = Object.assign(el('input'), { type: 'range', min: r.min, max: r.max, step: r.step, value: feel[k] });
    input.addEventListener('input', () => {
      feel = cleanFeel({ ...feel, [k]: Number(input.value) });
      out.textContent = t('toss.feel.value.' + k, { v: feel[k] });
      save();
      if (k === 'distance') { drawRoom(); drawHat(); newRound(); } else renderBar();
    });
    row.append(el('span', '', t('toss.feel.knob.' + k)), input, out);
    return row;
  });
  const foot = el('div', 'pa-toss-feel-foot');
  foot.append(
    P.Button({ label: t('toss.feel.reset'), variant: 'felt', onClick: () => { feel = { ...FEEL }; save(); buildFeel(); drawRoom(); drawHat(); newRound(); } }),
    P.Button({ label: t('toss.feel.copy'), variant: 'felt', onClick: async () => { toast(await copyText(JSON.stringify({ toss: feel })) === false ? t('toss.feel.copyFailed') : t('toss.feel.copied')); } }));
  feelBox.setAttribute('aria-label', t('toss.feel.title'));
  feelBox.replaceChildren(head, ...rows, foot);
}

// ---------- menu ----------
function quick() {
  const box = el('div', 'pa-menu-quick');
  box.append(el('h3', 'pl-h3', t('settingsNav.quickMenu')));
  const s = getSettings();
  for (const [id, on, apply] of [
    ['trackpad', !!s.play.trackpad, (v, c) => ({ ...c, play: { ...c.play, trackpad: v } })],
    ['sound', !!s.sound?.on, (v, c) => ({ ...c, sound: { ...c.sound, on: v } })],
    ['ink', !!s.appearance.ink, (v, c) => ({ ...c, appearance: { ...c.appearance, ink: v } })],
  ]) {
    const row = el('div', 'pa-quick-row'), lab = el('span', 'pa-quick-label', t('settingsNav.quickRow.' + id)); lab.id = 'pa-mq-' + id;
    row.append(lab, P.Toggle({ checked: on, labelledBy: lab.id, onChange: (v) => { setSettings(apply(v, getSettings())); refresh(); } }));
    box.append(row);
  }
  return box;
}
function rules() {
  let close;
  const secs = ['goal', 'throw', 'curve', 'other'].map((k) => { const d = el('div', 'pl-rules-sec'); d.append(el('h3', 'pl-h3', t(`rules.toss.${k}Title`)), el('p', 'pl-p', t('rules.toss.' + k))); return d; });
  close = P.openSheet(P.Sheet({ title: t('rules.toss.title'), className: 'pl-rules', children: secs, footer: [P.Button({ label: t('common.done'), variant: 'primary', onClick: () => close() })], onClose: () => close() }));
}
function openMenu() {
  menuSheet(t('table.menuTitle'), [
    { label: t('toss.newRound'), primary: true, onClick: newRound },
    { label: t('toss.feel.title'), help: t('toss.feel.help'), onClick: () => { buildFeel(); feelBox.hidden = false; } },
    { label: t('common.allGames'), onClick: () => { location.href = '../'; } },
    { label: t('common.howToPlay'), onClick: rules },
    { label: t('settingsNav.allSettings'), help: t('settingsNav.allSettingsHelp'), onClick: () => openSettings(refresh) },
    { label: t('table.reload'), help: t('toss.reloadHelp'), onClick: () => reloadApp() },
  ], quick());
}
function refresh() { syncPad(); renderBar(); measure(); }

newRound();
syncPad();
new ResizeObserver(measure).observe(stage);
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => setTimeout(measure, 0));
requestAnimationFrame(frame);
