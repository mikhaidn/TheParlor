// Input recorder (Parlor Lab → Flags → Record inputs). A small pill on every page records what your
// hands did (pointer, trackpad wheel / pinch / force, right-click, keys) next to what the game did
// (moves, refusals, toasts), with the deal and moves so a session can be replayed exactly.
// Mark adds a note ("I expected…"); Copy puts the whole log on the clipboard to paste into chat.
// Nothing is sent anywhere. The log lives in sessionStorage, so it survives a reload, not a new tab.
//
// Format: one line per event, "t  kind  details". t = ms since Start. Pointer moves are only kept
// while a button is down (sampled), or when the pointer crosses into another pile.

import { t } from './strings.js';

const KEY = 'parlor.rec.v1';
const MAX = 2500;
let rec = load();
let context = null; // () => ({ page, rulesId, deal, moves, settings })
let pill = null;

function load() { try { return JSON.parse(sessionStorage.getItem(KEY)) || null; } catch { return null; } }
function save() { try { sessionStorage.setItem(KEY, JSON.stringify(rec)); } catch { /* full: keep going in memory */ } }
const now = () => Math.round(performance.timeOrigin + performance.now() - rec.t0);
export const recording = () => !!(rec && rec.on);

/** A line from the game itself: note('move', 'tableau.3[5] → cell.0'). No-op unless recording. */
export function note(kind, details = '') {
  if (!recording()) return;
  rec.lines.push(`${now()}\t${kind}\t${details}`);
  if (rec.lines.length > MAX) rec.lines.splice(0, rec.lines.length - MAX);
  queueSave();
  paint();
}
let saveTimer = 0;
function queueSave() { clearTimeout(saveTimer); saveTimer = setTimeout(save, 300); }

/** The game page tells the recorder how to describe the game (deal, moves) when copying. */
export function setContext(fn) { context = fn; }

function start() {
  rec = { on: true, t0: Math.round(performance.timeOrigin + performance.now()), started: new Date().toISOString(), lines: [] };
  note('start', location.pathname + location.search);
  save(); paint();
}
function stop() { if (!rec) return; note('stop'); rec.on = false; save(); paint(); }

function header() {
  const c = context ? context() : {};
  const mm = (q) => (matchMedia(q).matches ? 'yes' : 'no');
  return [
    `# Parlor input log v1 · started ${rec.started}`,
    `# page ${location.pathname}${location.search} · ${navigator.userAgent}`,
    `# screen ${screen.width}x${screen.height}@${devicePixelRatio} · viewport ${innerWidth}x${innerHeight} · fine pointer ${mm('(pointer: fine)')} · hover ${mm('(hover: hover)')} · touch points ${navigator.maxTouchPoints}`,
    c.rulesId ? `# game ${c.rulesId} · deal ${c.deal} · moves ${JSON.stringify(c.moves || [])}` : '# game: none on this page', // copy-ok: log text for developers, not shown in the UI
    c.settings ? `# settings ${JSON.stringify(c.settings)}` : '',
    c.lab ? `# lab ${JSON.stringify(c.lab)}` : '',
    '# t(ms)\tkind\tdetails',
  ].filter(Boolean).join('\n');
}
function text() { return header() + '\n' + rec.lines.join('\n') + '\n'; }

async function copy() {
  const out = text();
  try { await navigator.clipboard.writeText(out); flash(t('lab.rec.copied')); return; } catch { /* fall back */ }
  // No clipboard access: show the text, selected, to copy by hand.
  const ta = document.createElement('textarea');
  ta.className = 'pa-rec-text'; ta.value = out; ta.readOnly = true;
  const close = Object.assign(document.createElement('button'), { type: 'button', className: 'pa-rec-btn', textContent: t('common.done') });
  const box = document.createElement('div'); box.className = 'pa-rec-sheet'; box.append(ta, close);
  close.onclick = () => box.remove();
  document.body.appendChild(box); ta.focus(); ta.select();
}
function mark() {
  const what = prompt(t('lab.rec.markPrompt'));
  if (what != null) note('MARK', what);
}
function flash(msg) {
  if (!pill) return;
  const s = pill.querySelector('.pa-rec-state');
  s.textContent = msg; setTimeout(paint, 1400);
}

// ---------- the pill ----------
function paint() {
  if (!pill) return;
  const on = recording();
  pill.classList.toggle('is-on', on);
  pill.querySelector('.pa-rec-state').textContent = on ? t('lab.rec.on', { n: rec.lines.length }) : rec && rec.lines.length ? t('lab.rec.stopped', { n: rec.lines.length }) : t('lab.rec.off');
  pill.querySelector('[data-act="toggle"]').textContent = on ? t('lab.rec.stop') : t('lab.rec.start');
  pill.querySelectorAll('[data-act="mark"]').forEach((b) => { b.hidden = !on; });
  pill.querySelectorAll('[data-act="copy"]').forEach((b) => { b.hidden = !(rec && rec.lines.length); });
}
export function showRecorder() {
  if (pill) return;
  pill = document.createElement('div');
  pill.className = 'pa-rec';
  pill.setAttribute('data-rec-ui', '');
  const b = (act, label) => {
    const el = Object.assign(document.createElement('button'), { type: 'button', className: 'pa-rec-btn', textContent: label, onclick: () => ({ toggle: () => (recording() ? stop() : start()), mark, copy })[act]() });
    el.dataset.act = act;
    return el;
  };
  const dot = document.createElement('span'); dot.className = 'pa-rec-dot';
  const state = document.createElement('span'); state.className = 'pa-rec-state';
  pill.append(dot, state, b('toggle', ''), b('mark', t('lab.rec.mark')), b('copy', t('lab.rec.copy')));
  document.body.appendChild(pill);
  paint();
  listen();
}

// ---------- what the hands did ----------
const r1 = (v) => Math.round(v);
function where(el) {
  if (!el || !el.closest) return '';
  if (el.closest('[data-rec-ui]')) return 'recorder';
  const pile = el.closest('[data-pile]');
  const card = el.closest('.pl-card');
  const label = card ? card.getAttribute('aria-label') || '' : '';
  if (pile) return `${pile.dataset.pile}${label ? ` "${label}"` : ''}`;
  const btn = el.closest('button, a');
  if (btn) return `button "${(btn.getAttribute('aria-label') || btn.textContent || '').trim().slice(0, 30)}"`;
  if (el.closest('.pa-trackpad')) return 'trackpad pad';
  return el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : el.tagName.toLowerCase();
}
let listening = false;
function listen() {
  if (listening) return;
  listening = true;
  let lastMove = 0, lastPile = '', wheel = null;
  const opt = { capture: true, passive: true };
  const ptr = (e) => {
    if (!recording()) return;
    if (e.target.closest && e.target.closest('[data-rec-ui]')) return;
    const base = `${e.pointerType} id${e.pointerId}${e.isPrimary ? '' : ' 2nd'} btn${e.button} btns${e.buttons} @${r1(e.clientX)},${r1(e.clientY)}`;
    const extra = e.pressure && e.pressure !== 0.5 && e.pressure !== 0 ? ` pressure ${e.pressure.toFixed(2)}` : '';
    if (e.type === 'pointermove') {
      const w = where(e.target);
      const pile = w.split(' ')[0];
      const tm = performance.now();
      if (e.buttons ? tm - lastMove > 50 : pile !== lastPile) { note('move', `${base}${extra} ${w}`); lastMove = tm; }
      lastPile = pile;
      return;
    }
    note(e.type.replace('pointer', 'ptr-'), `${base}${extra} ${where(e.target)}`);
  };
  ['pointerdown', 'pointerup', 'pointercancel', 'pointermove'].forEach((ty) => addEventListener(ty, ptr, opt));
  addEventListener('contextmenu', (e) => { if (recording()) note('right-click', `@${r1(e.clientX)},${r1(e.clientY)} ${where(e.target)}`); }, opt);
  addEventListener('dblclick', (e) => { if (recording()) note('dblclick', where(e.target)); }, opt);
  // Wheel = two-finger scroll and pinch (ctrlKey). Bursts are summed into one line each.
  addEventListener('wheel', (e) => {
    if (!recording()) return;
    if (!wheel) wheel = { dx: 0, dy: 0, n: 0, ctrl: e.ctrlKey, mode: e.deltaMode, at: where(e.target), t0: performance.now() };
    wheel.dx += e.deltaX; wheel.dy += e.deltaY; wheel.n++;
    clearTimeout(wheel.timer);
    wheel.timer = setTimeout(() => {
      const w = wheel; wheel = null;
      note(w.ctrl ? 'pinch' : 'wheel', `${w.n} events over ${r1(performance.now() - w.t0 - 120)}ms · dx ${r1(w.dx)} dy ${r1(w.dy)} · mode ${w.mode} ${w.at}`);
    }, 120);
  }, opt);
  // Safari only: pinch / rotate gestures and Force Touch.
  ['gesturestart', 'gestureend'].forEach((ty) => addEventListener(ty, (e) => { if (recording()) note(ty, `scale ${(+e.scale || 0).toFixed(2)} rotation ${r1(+e.rotation || 0)} ${where(e.target)}`); }, opt));
  ['webkitmouseforcedown', 'webkitmouseforceup'].forEach((ty) => addEventListener(ty, (e) => { if (recording()) note(ty.replace('webkitmouse', ''), `webkitForce ${(+e.webkitForce || 0).toFixed(2)} ${where(e.target)}`); }, opt));
  addEventListener('keydown', (e) => { if (recording() && !e.repeat) note('key', `${e.key}${e.shiftKey ? ' +shift' : ''}${e.metaKey ? ' +cmd' : ''}${e.ctrlKey ? ' +ctrl' : ''} ${where(e.target)}`); }, opt);
}
