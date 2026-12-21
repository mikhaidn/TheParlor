// Settings, easier to get around (design canvas → "Settings, slimmer" S2 + "Settings, simpler to
// read" V1 + V3). Nothing is taken away; it's reorganised:
//   · four questions on top (Where are you playing? How do you move cards? How should it look?
//     How much help?), each answer a chip that sets several rows at once
//   · three quick switches (Trackpad, Low table, Sound)
//   · the sections, each its own short page with every row it always had, showing its current value
// The design system's SettingsPanel still draws every control; this moves its rows into pages and
// drives its controls (so its own state stays the one source), it never sets values behind its back.

import { getSettings, setSettings, THEMES } from './boot.js';
import { t } from './strings.js';

const SECTIONS = [
  ['look', ['appearance.theme', 'appearance.ink', 'appearance.cardSize', 'appearance.easyRead', 'appearance.cardStyle', 'appearance.fourColor', 'appearance.rankColors', 'appearance.reduceMotion', 'appearance.winAnimation']],
  ['controls', ['play.input', 'play.trackpad', 'play.hoverClick', 'play.hoverWait', 'play.hoverKey', 'play.rightClick', 'play.leftHanded']],
  ['where', ['appearance.tablePosition', 'appearance.barPosition', 'appearance.fillScreen']],
  ['help', ['play.hints', 'play.nextCards', 'play.autoMove', 'play.confirmNewGame', 'play.showTimer', 'play.showMoves']],
  ['sound', ['sound.on', 'sound.volume']],
  ['games', []],
  ['data', []],
];
const GAME_GROUPS = ['freecell', 'klondike', 'spider'];

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const rowOf = (panel, key) => { const [g, k] = key.split('.'); return panel.querySelector(`#pl-set-${g}-${k}`)?.closest('.pl-set-row') || null; };
const ctlOf = (panel, key) => { const [g, k] = key.split('.'); return panel.querySelector(`[aria-labelledby="pl-set-${g}-${k}"]`); };

/** Set a row through its own control, as a tap would. */
function drive(panel, key, value) {
  const c = ctlOf(panel, key);
  if (!c) return;
  if (c.classList.contains('pl-toggle')) { if ((c.getAttribute('aria-checked') === 'true') !== !!value) c.click(); return; }
  const opt = c.querySelector(`.pl-seg-opt[data-value="${String(value)}"]`);
  if (opt && opt.getAttribute('aria-checked') !== 'true') opt.click();
}
/** What a row is set to, in its own words. */
function valueText(panel, key) {
  const c = ctlOf(panel, key);
  if (!c) return '';
  if (c.classList.contains('pl-toggle')) return c.getAttribute('aria-checked') === 'true' ? t('settingsNav.on') : t('settingsNav.off');
  return c.querySelector('.pl-seg-opt[aria-checked="true"]')?.textContent || '';
}

// The four questions: each answer is a set of rows, and is shown as picked when they all match.
const QUESTIONS = [
  ['where', [
    ['sitting', { 'appearance.tablePosition': 'top', 'appearance.cardSize': 'auto' }],
    ['lying', { 'appearance.tablePosition': 'low' }],
    ['desk', { 'appearance.tablePosition': 'top', 'appearance.cardSize': 'large' }],
  ]],
  ['move', [
    ['tap', { 'play.trackpad': false, 'play.hoverClick': 'off' }],
    ['pad', { 'play.trackpad': true, 'play.hoverClick': 'off' }],
    ['hover', { 'play.trackpad': false, 'play.hoverClick': 'on' }],
  ]],
  ['help', [
    ['none', { 'play.hints': false, 'play.nextCards': false, 'play.autoMove': 'off' }],
    ['hints', { 'play.hints': true, 'play.nextCards': false, 'play.autoMove': 'safe' }],
    ['next', { 'play.hints': true, 'play.nextCards': true, 'play.autoMove': 'safe' }],
    ['auto', { 'play.hints': true, 'play.autoMove': 'always' }],
  ]],
];
const get = (s, key) => { const [g, k] = key.split('.'); return s[g] && s[g][k]; };

/**
 * Reorganise an open Settings panel. themes: () => the Theme packs group (a fresh one each time);
 * extra: the groups the app adds at the end (Your data). Returns { refresh() }: call after a change.
 */
export function organise(panel, { themes, extra = [] }) {
  const body = panel.querySelector('.pl-sheet-body');
  const head = panel.querySelector('.pl-sheet-head');
  const title = head.querySelector('.pl-sheet-title');
  const homeTitle = title.textContent;
  const original = [...body.children];

  // Pages: every row moves into its section.
  const pages = {};
  for (const [id, keys] of SECTIONS) {
    const page = el('div', 'pa-set-page'); page.hidden = true; page.dataset.section = id;
    for (const k of keys) { const r = rowOf(panel, k); if (r) page.appendChild(r); }
    pages[id] = page;
  }
  for (const g of GAME_GROUPS) { const grp = panel.querySelector(`#pl-set-${g}-${({ freecell: 'deal', klondike: 'draw', spider: 'suits' })[g]}`)?.closest('.pl-set-group'); if (grp) pages.games.appendChild(grp); }
  const file = panel.querySelector('.pl-set-file');
  if (file) pages.data.appendChild(file);
  extra.forEach((x) => pages.data.appendChild(x));
  // Anything not placed above (a row added later) still gets a page: no setting is ever lost.
  const left = original.flatMap((g) => [...g.querySelectorAll ? g.querySelectorAll('.pl-set-row') : []]).filter((r) => !Object.values(pages).some((p) => p.contains(r)));
  if (left.length) { pages.more = el('div', 'pa-set-page'); pages.more.hidden = true; pages.more.dataset.section = 'more'; left.forEach((r) => pages.more.appendChild(r)); }
  original.forEach((n) => { if (!Object.values(pages).some((p) => p.contains(n))) n.remove(); });

  const home = el('div', 'pa-set-home');
  body.replaceChildren(home, ...Object.values(pages));

  const back = el('button', 'pa-set-back'); // not pl-icon-btn: openSheet wires the first of those to close
  back.type = 'button'; back.setAttribute('aria-label', t('settingsNav.back')); back.hidden = true;
  back.appendChild(chevron());
  head.insertBefore(back, title);
  back.addEventListener('click', () => show(null));

  let themeGroup = null;
  function show(id) {
    home.hidden = !!id;
    for (const [k, p] of Object.entries(pages)) p.hidden = k !== id;
    back.hidden = !id;
    title.textContent = id ? t('settingsNav.section.' + id) : homeTitle;
    if (id === 'look') { const g = themes(); if (themeGroup) themeGroup.replaceWith(g); else pages.look.prepend(g); themeGroup = g; }
    if (!id) drawHome();
    body.scrollTop = 0;
    (id ? back : title).focus?.();
  }

  function drawHome() {
    const s = getSettings();
    home.replaceChildren();
    // The questions.
    for (const [q, answers] of QUESTIONS) {
      const block = el('div', 'pa-question');
      block.appendChild(el('h3', 'pl-h3', t(`settingsNav.q.${q}.title`)));
      const row = el('div', 'pa-pill-row');
      for (const [a, set] of answers) {
        const on = Object.entries(set).every(([k, v]) => get(s, k) === v) && (q !== 'where' || a !== 'sitting' || get(s, 'appearance.cardSize') !== 'large');
        row.appendChild(chip(t(`settingsNav.q.${q}.${a}`), on, () => { for (const [k, v] of Object.entries(set)) drive(panel, k, v); drawHome(); }));
      }
      block.appendChild(row);
      home.appendChild(block);
      if (q === 'move') home.appendChild(lookQuestion(s));
    }
    // Quick switches.
    const quick = el('div', 'pa-question');
    quick.appendChild(el('h3', 'pl-h3', t('settingsNav.quick')));
    for (const [key, label, on, set] of [
      ['appearance.easyRead', 'easy', !!s.appearance.easyRead, (v) => drive(panel, 'appearance.easyRead', v)],
      ['play.trackpad', 'trackpad', !!s.play.trackpad, (v) => drive(panel, 'play.trackpad', v)],
      ['appearance.tablePosition', 'low', s.appearance.tablePosition === 'low', (v) => drive(panel, 'appearance.tablePosition', v ? 'low' : 'top')],
      ['sound.on', 'sound', !!(s.sound && s.sound.on), (v) => drive(panel, 'sound.on', v)],
    ]) {
      const r = el('div', 'pa-quick-row');
      const lab = el('span', 'pa-quick-label', t('settingsNav.quickRow.' + label)); lab.id = 'pa-quick-' + label;
      const sw = window.Parlor.Toggle({ checked: on, labelledBy: lab.id, onChange: (v) => { set(v); drawHome(); } });
      sw.dataset.key = key;
      r.append(lab, sw);
      quick.appendChild(r);
    }
    home.appendChild(quick);
    // The sections, with what each is set to.
    const list = el('div', 'pa-set-sections');
    for (const id of Object.keys(pages)) {
      const b = el('button', 'pa-set-section-row'); b.type = 'button'; b.dataset.section = id;
      const txt = el('span', 'pa-inside-text');
      txt.append(el('strong', null, t('settingsNav.section.' + id)), el('span', null, summary(id, s)));
      b.append(txt, el('span', 'pa-chev', '›')); // copy-ok: a chevron
      b.addEventListener('click', () => show(id));
      list.appendChild(b);
    }
    home.appendChild(list);
  }
  function lookQuestion(s) {
    const block = el('div', 'pa-question');
    block.appendChild(el('h3', 'pl-h3', t('settingsNav.q.look.title')));
    const row = el('div', 'pa-pill-row');
    for (const th of THEMES) {
      const on = s.appearance.deck === th.deck && s.appearance.table === th.table;
      row.appendChild(chip(th.user ? th.name : t('settingsRows.theme.' + th.id), on, () => {
        const cur = getSettings();
        setSettings({ ...cur, appearance: { ...cur.appearance, deck: th.deck, table: th.table } });
        drawHome();
      }));
    }
    row.appendChild(chip(t('settingsNav.q.look.ink'), !!s.appearance.ink, () => { drive(panel, 'appearance.ink', !getSettings().appearance.ink); drawHome(); }));
    row.appendChild(chip(t('settingsNav.q.look.rankColors'), !!s.appearance.rankColors, () => { drive(panel, 'appearance.rankColors', !getSettings().appearance.rankColors); drawHome(); }));
    block.appendChild(row);
    return block;
  }
  function summary(id, s) {
    const v = (k) => valueText(panel, k);
    switch (id) {
      case 'look': { const th = THEMES.find((x) => x.deck === s.appearance.deck && x.table === s.appearance.table); return [s.appearance.ink ? t('settingsRows.ink') : null, th ? (th.user ? th.name : t('settingsRows.theme.' + th.id)) : null, v('appearance.theme')].filter(Boolean).join(' · '); }
      case 'controls': return [v('play.input'), s.play.trackpad ? t('settingsNav.quickRow.trackpad') : null, s.play.hoverClick !== 'off' ? t('settingsRows.hoverClick') : null].filter(Boolean).join(' · ');
      case 'where': return [v('appearance.tablePosition'), v('appearance.barPosition')].join(' · ');
      case 'help': return [s.play.hints ? t('common.hint') : null, s.play.nextCards ? t('settingsRows.nextCards') : null, t('settingsNav.autoMove', { v: v('play.autoMove') })].filter(Boolean).join(' · ');
      case 'sound': return s.sound && s.sound.on ? [t('settingsNav.on'), v('sound.volume')].join(' · ') : t('settingsNav.off');
      case 'games': return t('settingsNav.gamesSummary', { cells: v('freecell.freeCells'), draw: v('klondike.draw'), suits: v('spider.suits') });
      case 'data': return t('settingsNav.dataSummary');
      default: return '';
    }
  }
  drawHome();
  return { refresh: () => { if (!home.hidden) drawHome(); } };
}

function chip(label, on, onClick) {
  const b = el('button', 'pa-pill' + (on ? ' is-on' : ''), label);
  b.type = 'button'; b.setAttribute('aria-pressed', String(on));
  b.addEventListener('click', onClick);
  return b;
}
function chevron() {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', '20'); s.setAttribute('height', '20'); s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  for (const [k, v] of Object.entries({ d: 'M15 6l-6 6 6 6', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.9', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) p.setAttribute(k, v);
  s.appendChild(p);
  return s;
}
