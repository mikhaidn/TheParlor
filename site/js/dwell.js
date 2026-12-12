// Hover to click ("dwell", Settings → Play → Hover to click; Lab → Controls overrides it): rest a mouse or trackpad pointer on
// something and it's clicked after a set time, with a brass ring filling around the pointer. Buttons
// (the game bar, menus, sheets, the home screen) are clicked; a game table registers its own handler
// for cards (a popup of the card's moves, see table.js). After firing, the same thing won't fire
// again until the pointer has left it. Touch and keyboard are never affected.

import { labActive, labState } from './lab.js';
import { note } from './recorder.js';

const resolvers = []; // (el, x, y) → { key, fire } | null, tried in order before the default
let ring = null, cur = null, timer = 0, firedKey = '', hovering = null;

// Modes: on = rest to click (and the key clicks at once); key = hover, then press the key; off.
let play = () => ({});
// Settings decide; a Lab value wins while Lab applies (always on /lab/), so tinkering there still works.
const FROM = { 'dwell.mode': ['hoverClick', 'off'], 'dwell.ms': ['hoverWait', 900], 'dwell.key': ['hoverKey', 'space'] };
function tune(key) {
  const s = labState();
  if (labActive(s) && key in s.v) return s.v[key];
  const [k, def] = FROM[key];
  const v = play()[k];
  return v === undefined ? def : v;
}
const mode = () => tune('dwell.mode');
export const dwellOn = () => mode() !== 'off';
/** The hover wait (Settings → Hover wait; the Lab's value while it applies). */
export const dwellMs = () => tune('dwell.ms');
const KEYS = { space: ' ', enter: 'Enter', f: 'f' };

/** A page part (the game table) claims some elements: return { key, fire } for them, else null. */
export function addDwellTarget(fn) { resolvers.unshift(fn); return () => resolvers.splice(resolvers.indexOf(fn), 1); }

const CLICKABLE = 'button:not([disabled]), a[href], [role="button"]:not([aria-disabled="true"]), [role="radio"], [role="switch"], [role="tab"], [role="menuitem"]';
function resolve(el, x, y) {
  for (const r of resolvers) { const hit = r(el, x, y); if (hit !== undefined) return hit; }
  const b = el.closest && el.closest(CLICKABLE);
  if (!b || b.closest('[data-rec-ui]')) return null;
  return { key: 'el:' + keyOf(b), el: b, fire: () => b.click() };
}
// A key that stays the same while the pointer stays on the same thing, even across re-renders.
function keyOf(el) {
  const id = el.dataset.pile || el.id || el.getAttribute('aria-label') || el.textContent.trim().slice(0, 40);
  return el.tagName + ':' + id;
}

function showRing(x, y) {
  if (!ring) {
    ring = document.createElement('div');
    ring.className = 'pa-dwell';
    ring.setAttribute('aria-hidden', 'true');
    ring.innerHTML = '<svg viewBox="0 0 32 32" width="32" height="32"><circle cx="16" cy="16" r="12" class="pa-dwell-track"></circle><circle cx="16" cy="16" r="12" class="pa-dwell-fill"></circle></svg>'; // copy-ok: markup
    document.body.appendChild(ring);
  }
  ring.style.transform = `translate(${x}px, ${y}px)`;
  ring.style.setProperty('--dwell-ms', tune('dwell.ms') + 'ms');
  ring.classList.remove('is-filling');
  void ring.offsetWidth; // restart the fill
  ring.classList.add('is-filling');
  ring.hidden = false;
}
function hideRing() { if (ring) { ring.hidden = true; ring.classList.remove('is-filling'); } }
function reset() { clearTimeout(timer); timer = 0; cur = null; hideRing(); }

let started = false;
/** Listen once per page; every move checks the knob, so turning it on or off applies at once. */
export function initDwell(getPlay) {
  if (getPlay) play = getPlay;
  if (started) return;
  started = true;
  addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return; // fingers (on the table or on the on-screen trackpad) never hover
    if (e.buttons || !dwellOn()) { if (cur) reset(); hovering = null; return; }
    const hit = resolve(e.target, e.clientX, e.clientY);
    hovering = hit;
    if (!hit) { reset(); firedKey = ''; return; }
    if (mode() !== 'on') return; // key only: no timer
    if (hit.key === firedKey) return; // already fired: leave it first
    if (cur && cur.key === hit.key) { if (ring) ring.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`; return; }
    reset();
    firedKey = '';
    cur = hit;
    showRing(e.clientX, e.clientY);
    timer = setTimeout(() => {
      const h = cur; reset();
      if (!h) return;
      firedKey = h.key;
      note('dwell', h.key);
      h.fire();
    }, tune('dwell.ms'));
  }, { passive: true });
  addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') reset(); }, { capture: true, passive: true });
  // The click key (Space by default): click what the pointer is on now, without waiting.
  addEventListener('keydown', (e) => {
    const want = KEYS[tune('dwell.key')];
    if (!dwellOn() || !want || e.key !== want || e.repeat || !hovering) return;
    if (e.target.closest && e.target.closest('input, textarea, select, [contenteditable]')) return;
    e.preventDefault(); e.stopPropagation();
    const h = hovering; reset();
    firedKey = h.key;
    note('dwell', `${h.key} (key)`);
    h.fire();
  }, true);
  addEventListener('pointerleave', reset);
  document.addEventListener('mouseleave', reset);
  addEventListener('scroll', reset, { passive: true });
}
