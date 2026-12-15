// Parlor Lab: admin tunables and a sandbox (design: Parlor Daily canvas → "Proposed: Parlor Lab").
//
// Turn on: open any page with ?lab=1 (remembered), or tap the Parlor wordmark on the launcher
// 7 times. ?lab=0 turns it off. It's not a lock: this is a static site, anyone with the flag gets
// in, so nothing private lives here.
//
// One registry: every knob has today's shipped value as its default. Overrides live in
// localStorage (parlor.lab.v1), never in the Settings or Stats files. They always apply on the
// /lab/ page; in real games only while "Apply to my games" is on, and then the game bar shows
// LAB and wins don't count toward stats or the streak.
//
// Export gives a JSON file to paste into chat or a PR to make the values the new defaults.

import { MOTION } from './motion.js';
import { read, write } from './store.js';
import { note } from './recorder.js';

const KEY = 'parlor.lab.v1';
const DEFAULT_MOTION = { ...MOTION };
const EASES = { smooth: 'cubic-bezier(0.45, 0, 0.25, 1)', 'ease-out': 'ease-out', linear: 'linear' };

/** Every knob, in panel order. Labels and help live in copy/en.json → lab.knob.<key>. */
export const TUNABLES = [
  { group: 'input', key: 'drag.threshold', def: 6, min: 0, max: 24, step: 1, unit: 'px' },
  { group: 'input', key: 'tap.doubleMs', def: 400, min: 150, max: 700, step: 10, unit: 'ms' },
  { group: 'input', key: 'drop.rule', def: 'overlap', options: ['overlap', 'pointer'] },
  { group: 'lift', key: 'lift.momentum', def: DEFAULT_MOTION.liftMomentum, min: 0, max: 24, step: 0.5, unit: 'deg' },
  { group: 'lift', key: 'lift.maxTilt', def: DEFAULT_MOTION.maxTilt, min: 0, max: 20, step: 1, unit: 'deg' },
  { group: 'drop', key: 'drop.ms', def: DEFAULT_MOTION.dropMs, min: 0, max: 600, step: 10, unit: 'ms' },
  { group: 'drop', key: 'drop.overshoot', def: DEFAULT_MOTION.dropOvershoot, min: 0, max: 30, step: 1, unit: 'pct' },
  { group: 'auto', key: 'auto.ms', def: DEFAULT_MOTION.autoMs, min: 0, max: 600, step: 10, unit: 'ms' },
  { group: 'auto', key: 'auto.stagger', def: DEFAULT_MOTION.autoStagger, min: 0, max: 200, step: 10, unit: 'ms' },
  { group: 'auto', key: 'auto.easing', def: 'smooth', options: ['smooth', 'ease-out', 'linear'] },
  { group: 'other', key: 'tap.ms', def: DEFAULT_MOTION.tapMs, min: 0, max: 600, step: 10, unit: 'ms' },
  { group: 'other', key: 'undo.ms', def: DEFAULT_MOTION.undoMs, min: 0, max: 600, step: 10, unit: 'ms' },
  { group: 'layout', key: 'card.fan', def: 26, min: 14, max: 40, step: 1, unit: 'px' },
  // The win animation (site/js/celebrate.js): the shipped cascade, or one of the design canvas's W1–W6.
  { group: 'win', key: 'win.style', def: 'cascade', options: ['cascade', 'trail', 'grid', 'shuffle', 'court', 'flip', 'seal'] },
  { group: 'flags', key: 'share.format', def: 'squares', options: ['squares', 'bars', 'short'] },
  { group: 'trackpad', key: 'trackpad.mode', def: 'off', options: ['off', 'on'] },
  { group: 'trackpad', key: 'trackpad.speed', def: 2.2, min: 1, max: 4, step: 0.1, unit: 'x' },
  { group: 'trackpad', key: 'trackpad.click', def: 'tapOrSecond', options: ['tapOrSecond', 'secondOnly'] },
  // Mac trackpad and mouse (site/js/table.js): on by default; only mouse/trackpad pointers use them.
  { group: 'desk', key: 'desk.hover', def: 'on', options: ['on', 'off'] },
  { group: 'desk', key: 'desk.secondary', def: 'best', options: ['best', 'moves', 'off'] },
  { group: 'desk', key: 'desk.force', def: 'best', options: ['best', 'off'] },
  { group: 'desk', key: 'desk.twoFinger', def: 'undo', options: ['undo', 'drag', 'off'] },
  { group: 'desk', key: 'desk.swipe', def: 'right', options: ['right', 'left'] },
  { group: 'desk', key: 'desk.dragSpeed', def: 1, min: 0.3, max: 3, step: 0.1, unit: 'x' },
  { group: 'desk', key: 'desk.dropMs', def: 220, min: 80, max: 800, step: 20, unit: 'ms' },
  { group: 'desk', key: 'desk.pinch', def: 'cards', options: ['cards', 'off'] },
  // Hover to click (site/js/dwell.js): rest the pointer to click; resting on a card lists its moves.
  { group: 'dwell', key: 'dwell.mode', def: 'off', options: ['off', 'on', 'key'] },
  { group: 'dwell', key: 'dwell.ms', def: 900, min: 300, max: 3000, step: 100, unit: 'ms' },
  { group: 'dwell', key: 'dwell.key', def: 'space', options: ['space', 'enter', 'f', 'none'] },
  // The input recorder (site/js/recorder.js): its pill shows on every page while this is on.
  { group: 'recorder', key: 'rec.mode', def: 'off', options: ['off', 'on'] },
];
export const GROUPS = ['input', 'lift', 'drop', 'auto', 'other', 'layout'];

/** Colour tokens the theme editor offers, with the contrast each must keep (against, minimum). */
export const TOKENS = [
  { group: 'table', name: 'felt' }, { group: 'table', name: 'felt-deep' },
  { group: 'table', name: 'felt-line', check: ['felt', 3] }, { group: 'table', name: 'on-felt', check: ['felt', 4.5] },
  { group: 'table', name: 'on-felt-muted', check: ['felt', 4.5] }, { group: 'table', name: 'hint', check: ['felt', 3] },
  { group: 'cards', name: 'card-face' }, { group: 'cards', name: 'card-edge' },
  { group: 'cards', name: 'suit-red', check: ['card-face', 4.5] }, { group: 'cards', name: 'suit-black', check: ['card-face', 4.5] },
  { group: 'cards', name: 'card-back' }, { group: 'cards', name: 'card-back-line' },
  { group: 'chrome', name: 'surface' }, { group: 'chrome', name: 'surface-raised' },
  { group: 'chrome', name: 'ink', check: ['surface', 4.5] }, { group: 'chrome', name: 'ink-muted', check: ['surface', 4.5] },
  { group: 'chrome', name: 'brass' }, { group: 'chrome', name: 'on-brass', check: ['brass', 4.5] },
];

/** Font choices: family names are proper nouns, the same in every language. */
export const FONTS = {
  display: ['Fraunces', 'Playfair Display', 'Libre Baskerville', 'DM Serif Display'], // copy-ok: font names
  ui: ['Instrument Sans', 'Inter', 'Atkinson Hyperlegible', 'IBM Plex Sans'], // copy-ok: font names
};
const FALLBACK = { display: 'Georgia, serif', ui: 'system-ui, sans-serif' };
const GOOGLE = { // copy-ok: font names
  'Playfair Display': 'Playfair+Display:wght@500;600', 'Libre Baskerville': 'Libre+Baskerville:wght@400;700', // copy-ok: font names
  'DM Serif Display': 'DM+Serif+Display', Inter: 'Inter:wght@400;600', // copy-ok: font names
  'Atkinson Hyperlegible': 'Atkinson+Hyperlegible:wght@400;700', 'IBM Plex Sans': 'IBM+Plex+Sans:wght@400;600', // copy-ok: font names
};

const blank = () => ({ on: false, apply: false, v: {}, tokens: { light: {}, dark: {} }, fonts: {} });

export function labState() {
  const s = { ...blank(), ...(read(KEY, null) || {}) };
  s.v = s.v || {}; s.tokens = { light: {}, dark: {}, ...(s.tokens || {}) }; s.fonts = s.fonts || {};
  return s;
}
export function setLab(patch) {
  const prev = labState();
  const next = { ...prev, ...patch };
  write(KEY, next);
  // The input recorder notes every knob change, so a log says which settings each part was played with.
  if (patch.v) for (const k of new Set([...Object.keys(prev.v || {}), ...Object.keys(next.v || {})])) {
    if (prev.v[k] !== next.v[k]) note('lab', `${k} = ${k in next.v ? JSON.stringify(next.v[k]) : 'default'}`);
  }
  return next;
}
export function resetLab() { const s = labState(); return setLab({ ...blank(), on: s.on, apply: s.apply }); }

export const isLabPage = () => /\/lab\/(index\.html)?$/.test(location.pathname);

/** How many things are changed from the shipped look and feel. */
export function overrideCount(s = labState()) {
  return Object.keys(s.v).length + Object.keys(s.tokens.light).length + Object.keys(s.tokens.dark).length + Object.keys(s.fonts).length;
}

/** True when Lab values are in effect on this page: always on /lab/, in games only with Apply on. */
export function labActive(s = labState()) {
  return isLabPage() || (s.on && s.apply && overrideCount(s) > 0);
}

export function tunable(key) { return TUNABLES.find((x) => x.key === key); }

/** The value to use for a knob right now. */
export function tune(key, s = labState()) {
  const k = tunable(key);
  if (!k) return undefined;
  return labActive(s) && key in s.v ? s.v[key] : k.def;
}

/** Read ?lab=1 / ?lab=0, then put the current values into effect (motion numbers, CSS). */
export function applyLab() {
  const q = new URLSearchParams(location.search).get('lab');
  if (q === '1') setLab({ on: true });
  else if (q === '0') setLab({ on: false, apply: false });
  if (isLabPage() && !labState().on) setLab({ on: true });
  const s = labState();
  const live = labActive(s);
  const v = (key) => (live && key in s.v ? s.v[key] : tunable(key).def);
  Object.assign(MOTION, DEFAULT_MOTION, {
    liftMomentum: v('lift.momentum'), maxTilt: v('lift.maxTilt'),
    dropMs: v('drop.ms'), dropOvershoot: v('drop.overshoot'),
    autoMs: v('auto.ms'), autoStagger: v('auto.stagger'), autoEase: EASES[v('auto.easing')] || DEFAULT_MOTION.autoEase,
    tapMs: v('tap.ms'), undoMs: v('undo.ms'),
  });
  applyCss(live ? s : blank());
  return s;
}

function applyCss(s) {
  let el = document.getElementById('parlor-lab-css');
  const rule = (sel, map) => (Object.keys(map).length ? `${sel} { ${Object.entries(map).map(([k, val]) => `--${k}: ${val};`).join(' ')} }\n` : '');
  const root = {};
  if ('card.fan' in s.v) root['card-fan'] = s.v['card.fan'] + 'px';
  if (s.fonts.display) root['font-display'] = `"${s.fonts.display}", ${FALLBACK.display}`;
  if (s.fonts.ui) root['font-ui'] = `"${s.fonts.ui}", ${FALLBACK.ui}`;
  // html:root[...] outranks the design system's pack styles ([data-theme][data-table="…"]), so Lab wins.
  const css = rule('html:root', root) + rule('html:root[data-theme="light"]', s.tokens.light) + rule('html:root[data-theme="dark"]', s.tokens.dark);
  if (!css) { el?.remove(); return; }
  if (!el) { el = document.createElement('style'); el.id = 'parlor-lab-css'; document.head.appendChild(el); }
  el.textContent = css;
  for (const fam of [s.fonts.display, s.fonts.ui]) {
    if (!fam || !GOOGLE[fam] || document.querySelector(`link[data-lab-font="${fam}"]`)) continue;
    const l = document.createElement('link');
    l.rel = 'stylesheet'; l.dataset.labFont = fam;
    l.href = `https://fonts.googleapis.com/css2?family=${GOOGLE[fam]}&display=swap`;
    document.head.appendChild(l);
  }
}

/** The export file: only what differs from the shipped values. */
export function exportLab(s = labState()) {
  const out = { app: 'parlor', lab: 1 };
  if (Object.keys(s.v).length) out.overrides = s.v;
  if (Object.keys(s.tokens.light).length || Object.keys(s.tokens.dark).length) out.tokens = s.tokens;
  if (Object.keys(s.fonts).length) out.fonts = s.fonts;
  return JSON.stringify(out, null, 2);
}

/** Read an export back. Unknown keys and out-of-range values are dropped. Returns how many applied. */
export function importLab(text) {
  const data = JSON.parse(text);
  if (!data || data.app !== 'parlor' || data.lab !== 1) throw new Error('not a lab file');
  const v = {};
  for (const [key, val] of Object.entries(data.overrides || {})) {
    const k = tunable(key);
    if (!k) continue;
    if (k.options ? k.options.includes(val) : typeof val === 'number' && val >= k.min && val <= k.max) v[key] = val;
  }
  const hex = /^#[0-9a-f]{6}$/i, names = new Set(TOKENS.map((x) => x.name));
  const tokens = { light: {}, dark: {} };
  for (const th of ['light', 'dark']) for (const [n, c] of Object.entries((data.tokens || {})[th] || {})) if (names.has(n) && hex.test(c)) tokens[th][n] = c;
  const fonts = {};
  for (const role of ['display', 'ui']) if (FONTS[role].includes((data.fonts || {})[role])) fonts[role] = data.fonts[role];
  const s = setLab({ v, tokens, fonts });
  return overrideCount(s);
}

/** WCAG contrast ratio of two #rrggbb colours. */
export function contrast(a, b) {
  const lum = (hex) => {
    const c = [0, 2, 4].map((i) => parseInt(hex.slice(1 + i, 3 + i), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4)));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const x = lum(a), y = lum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** The recorder pill shows on every page while Lab is on and Record inputs is on (not only with Apply). */
export const recorderOn = (s = labState()) => !!s.on && s.v['rec.mode'] === 'on';
