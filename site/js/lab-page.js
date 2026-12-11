// Parlor Lab page (design: Parlor Daily canvas → "Lab · Drag & motion", "Lab · Theme & type").
// A real sandbox table on the left, tunables on the right. Everything here saves to
// parlor.lab.v1 (site/js/lab.js) and takes effect immediately; Export copies only what changed.

import { boot, P, getSettings, setSettings } from './boot.js';
import { mountGame, toast } from './table.js';
import { randomDeal, FOUNDATION_SUITS } from './engine.js';
import { cascade } from './celebrate.js';
import { inkSteps } from './motion.js';
import { copyText } from './share.js';
import { t, tp } from './strings.js';
import { TUNABLES, GROUPS, TOKENS, FONTS, labState, setLab, resetLab, applyLab, exportLab, importLab, overrideCount, contrast, tunable, tune } from './lab.js';
import { attachTrackpad } from './trackpad.js';
import { showRecorder } from './recorder.js';
import { readPack, installPack, removePack, exportPack, buildTemplate, userPacks, PackError } from './packs.js';

await boot('../');

const h = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.flat().filter((x) => x != null && x !== false));
  return e;
};
const msgKey = (key) => key.replace('.', '_');
const fmt = (k, v) => (k.unit ? t('lab.unit.' + k.unit, { v: Number.isInteger(v) ? v : Number(v).toFixed(1) }) : t('lab.option.' + v));

// The shipped colour of every token in both themes, read before any override applies.
const BASE = { light: {}, dark: {} };
{
  const root = document.documentElement, labCss = document.getElementById('parlor-lab-css'), theme = root.getAttribute('data-theme');
  labCss?.setAttribute('media', 'not all');
  for (const th of ['light', 'dark']) {
    root.setAttribute('data-theme', th);
    const cs = getComputedStyle(root);
    for (const { name } of TOKENS) BASE[th][name] = cs.getPropertyValue('--' + name).trim().toLowerCase();
  }
  root.setAttribute('data-theme', theme);
  labCss?.removeAttribute('media');
}

let tab = 'controls';
let view = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';

// ---------- the sandbox table ----------
const stage = h('section', { class: 'lab-stage', 'aria-label': t('lab.sandbox') });
const tableHost = h('div', { class: 'lab-table' });
let game;
const nextDeal = () => game.newDeal(randomDeal());
game = mountGame(tableHost, {
  rulesId: 'parlor.rules.freecell', deal: randomDeal(), resume: false, restartInMenu: true,
  noTrackpad: true, // the Lab has its own pad, driven by the Flags tab
  title: t('lab.sandbox'),
  onWin: () => { toast(t('lab.solved')); setTimeout(nextDeal, 900); },
  menu: () => [{ label: t('lab.newDeal'), onClick: nextDeal }],
});
const sample = h('div', { class: 'lab-sample', 'aria-hidden': 'true' },
  h('div', {}, h('span', { class: 'pa-label' }, t('lab.sample.label')), h('b', {}, t('lab.sample.value')), h('span', { class: 'lab-sample-note' }, t('lab.sample.note'))),
  h('span', { class: 'pa-btn pa-btn-primary' }, t('lab.sample.button')));
// Trackpad mode (Flags tab): a pad under the table that steers a cursor over it (site/js/trackpad.js).
const pad = h('div', { class: 'pa-trackpad', 'aria-label': t('lab.trackpad.label') }, h('span', {}, t('lab.trackpad.help')));
let trackpad = null;
function syncTrackpad() {
  const on = tune('trackpad.mode') === 'on';
  pad.hidden = !on;
  if (on && !trackpad) trackpad = attachTrackpad(tableHost, pad, () => ({ speed: tune('trackpad.speed'), tapClick: tune('trackpad.click') !== 'secondOnly' }));
  else if (!on && trackpad) { trackpad.destroy(); trackpad = null; }
  trackpad?.refresh();
}
stage.append(h('p', { class: 'lab-stage-help' }, t('lab.sandboxHelp')), tableHost, pad, sample);

// ---------- header ----------
const countEl = h('span', { class: 'lab-count' });
const applyId = 'lab-apply-label';
const applyToggle = P.Toggle({ checked: labState().apply, labelledBy: applyId, onChange: (v) => { setLab({ apply: v }); refresh(); } });
const tabs = ['controls', 'motion', 'theme', 'flags'].map((id) => h('button', {
  type: 'button', role: 'tab', class: 'lab-tab', 'data-tab': id, onclick: () => { tab = id; renderPanel(); },
}, t('lab.tabs.' + id)));
const header = h('header', { class: 'lab-head' },
  h('div', { class: 'lab-brand' }, h('a', { href: '../', class: 'lab-brand-name' }, t('pages.brand')), h('span', { class: 'lab-chip' }, t('lab.chip'))),
  h('nav', { class: 'lab-tabs', role: 'tablist', 'aria-label': t('lab.tabsLabel') }, tabs),
  h('div', { class: 'lab-head-actions' },
    countEl,
    h('label', { class: 'lab-apply' }, h('span', { id: applyId }, t('lab.applyToGames')), applyToggle),
    h('button', { type: 'button', class: 'lab-ghost', onclick: () => { resetLab(); refresh(); renderPanel(); } }, t('lab.resetAll')),
    h('button', { type: 'button', class: 'lab-ghost', onclick: () => { setLab({ on: false, apply: false }); location.href = '../'; } }, t('lab.turnOff'))));

const panel = h('aside', { class: 'lab-panel', 'aria-label': t('lab.tunables') });
document.getElementById('lab').replaceChildren(header, h('main', { class: 'lab-main' }, stage, panel));

/** After any change: put values into effect, redraw the table, update counts and the export. */
function refresh() {
  applyLab();
  game.render();
  const s = labState(), n = overrideCount(s);
  countEl.textContent = n ? tp('lab.changes', n) : t('lab.noChanges');
  applyToggle.setValue(s.apply);
  const out = document.getElementById('lab-export');
  if (out) out.value = exportLab(s);
  syncTrackpad();
  if (s.v['rec.mode'] === 'on') showRecorder(); // shows at once; hides from the next page load when turned off
}

// ---------- knobs ----------
function knobRow(k) {
  const s = labState(), value = k.key in s.v ? s.v[k.key] : k.def;
  const id = 'knob-' + msgKey(k.key);
  const valueEl = h('span', { class: 'lab-value' });
  const resetBtn = h('button', { type: 'button', class: 'lab-reset' }, t('lab.reset'));
  const show = (v) => {
    valueEl.textContent = fmt(k, v);
    const changed = v !== k.def;
    valueEl.classList.toggle('is-changed', changed);
    resetBtn.hidden = !changed;
  };
  const set = (v) => {
    const cur = labState().v, next = { ...cur };
    if (v === k.def) delete next[k.key]; else next[k.key] = v;
    setLab({ v: next }); show(v); refresh();
  };
  let control;
  if (k.options) {
    control = P.Segmented({ label: t('lab.knob.' + msgKey(k.key)), value, options: k.options.map((o) => [o, t('lab.option.' + o)]), onChange: set });
    resetBtn.addEventListener('click', () => { control.setValue(k.def); set(k.def); });
  } else {
    control = h('input', { type: 'range', id, min: k.min, max: k.max, step: k.step, value, class: 'lab-range' });
    control.addEventListener('input', () => set(Number(control.value)));
    resetBtn.addEventListener('click', () => { control.value = k.def; set(k.def); });
  }
  show(value);
  return h('div', { class: 'lab-knob' },
    h('div', { class: 'lab-knob-head' }, k.options ? h('span', { class: 'lab-knob-label' }, t('lab.knob.' + msgKey(k.key))) : h('label', { for: id, class: 'lab-knob-label' }, t('lab.knob.' + msgKey(k.key))), valueEl),
    control,
    h('div', { class: 'lab-knob-foot' }, h('code', {}, k.key), h('span', {}, t('lab.shipped', { value: fmt(k, k.def) })), resetBtn));
}

function motionPanel() {
  return [h('section', { class: 'lab-group' },
    h('h3', {}, t('lab.group.win')),
    h('p', { class: 'lab-note' }, t('lab.groupNote.win')),
    knobRow(tunable('win.style')),
    h('button', { type: 'button', class: 'pl-btn pl-btn-primary', id: 'lab-play-win', onclick: playWin }, t('lab.playWin'))),
  ...GROUPS.map((g) => h('section', { class: 'lab-group' },
    h('h3', {}, t('lab.group.' + g)),
    ['lift', 'drop', 'auto'].includes(g) ? h('p', { class: 'lab-note' }, t('lab.groupNote.' + g)) : null,
    TUNABLES.filter((k) => k.group === g).map(knobRow)))];
}
/** Lab → Win: play the chosen win over the sandbox table, as if every foundation were full. */
function playWin() {
  const piles = FOUNDATION_SUITS.map((suit, i) => ({ pid: `foundation.${i}`, suit, count: 13 }));
  cascade(tableHost, piles, { steps: inkSteps(), style: tune('win.style') }).catch(() => {});
}

// ---------- theme ----------
function themePanel() {
  const rows = [];
  const value = (name) => labState().tokens[view][name] || BASE[view][name];
  const paint = () => rows.forEach((r) => r.update());
  const themeSeg = P.Segmented({ label: t('lab.themeLabel'), value: view, options: [['light', t('lab.themeDay')], ['dark', t('lab.themeNight')]],
    onChange: (v) => { view = v; document.documentElement.setAttribute('data-theme', v); renderPanel(); } });
  const groups = ['table', 'cards', 'chrome'].map((g) => h('section', { class: 'lab-group' },
    h('h3', {}, t('lab.tokenGroup.' + g)),
    TOKENS.filter((x) => x.group === g).map((tok) => {
      const input = h('input', { type: 'color', class: 'lab-color', 'aria-label': t('lab.tokenColor', { name: tok.name }) });
      const sub = h('span', { class: 'lab-token-sub' });
      const chip = tok.check ? h('span', { class: 'lab-chip-check' }) : null;
      const resetBtn = h('button', { type: 'button', class: 'lab-reset' }, t('lab.reset'));
      const row = h('div', { class: 'lab-token' }, input, h('div', { class: 'lab-token-text' }, h('code', {}, tok.name), sub), chip, resetBtn);
      row.update = () => {
        const v = value(tok.name), changed = !!labState().tokens[view][tok.name];
        if (document.activeElement !== input) input.value = v;
        sub.textContent = v + (changed ? ' · ' + t('lab.was', { value: BASE[view][tok.name] }) : '') + (tok.check ? ' · ' + t('lab.against', { token: tok.check[0] }) : '');
        resetBtn.hidden = !changed;
        if (chip) {
          const r = contrast(v, value(tok.check[0])), ok = r >= tok.check[1];
          chip.textContent = ok ? t('lab.pass', { ratio: r.toFixed(1) }) : t('lab.below', { ratio: r.toFixed(1), min: tok.check[1] });
          chip.classList.toggle('is-low', !ok);
        }
      };
      const set = (v) => {
        const s = labState(), tokens = { ...s.tokens, [view]: { ...s.tokens[view] } };
        if (!v || v === BASE[view][tok.name]) delete tokens[view][tok.name]; else tokens[view][tok.name] = v;
        setLab({ tokens }); refresh(); paint();
      };
      input.addEventListener('input', () => set(input.value.toLowerCase()));
      resetBtn.addEventListener('click', () => { set(null); input.value = BASE[view][tok.name]; });
      rows.push(row);
      return row;
    })));
  const fontSelect = (role, labelKey) => {
    const id = 'font-' + role;
    const sel = h('select', { id, class: 'lab-select' }, FONTS[role].map((f, i) => h('option', { value: f }, i === 0 ? t('lab.fontShipped', { font: f }) : f)));
    sel.value = labState().fonts[role] || FONTS[role][0];
    sel.addEventListener('change', () => {
      const fonts = { ...labState().fonts };
      if (sel.value === FONTS[role][0]) delete fonts[role]; else fonts[role] = sel.value;
      setLab({ fonts }); refresh();
    });
    return h('label', { for: id, class: 'lab-field' }, h('span', {}, t(labelKey)), sel);
  };
  setTimeout(paint);
  return [
    h('section', { class: 'lab-group' }, h('h3', {}, t('lab.themeLabel')), themeSeg),
    ...groups,
    h('section', { class: 'lab-group' }, h('h3', {}, t('lab.type')), fontSelect('display', 'lab.fontDisplay'), fontSelect('ui', 'lab.fontUi'), h('p', { class: 'lab-note' }, t('lab.fontNote'))),
  ];
}

function flagsPanel() {
  return [
    h('section', { class: 'lab-group' }, h('h3', {}, t('lab.tabs.flags')), h('p', { class: 'lab-note' }, t('lab.flagsHelp')), knobRow(tunable('share.format'))),
    packsGroup(),
  ];
}

// ---------- packs (site/js/packs.js): the file format, ahead of its own screens ----------
function download(blob, name) {
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
const packText = (e) => (e instanceof PackError ? t(e.key, e.vars) : t('packs.err.notZip'));

function packsGroup() {
  const list = h('div', { class: 'lab-packs' });
  const draw = () => {
    const packs = userPacks();
    list.replaceChildren(...(packs.length ? packs.map((p) => h('div', { class: 'lab-row lab-pack', 'data-pack': p.id },
      h('span', {}, p.name, h('small', { class: 'lab-note' }, ' ' + p.id)),
      h('span', {},
        h('button', { type: 'button', class: 'lab-ghost-dark', onclick: async () => download(await exportPack(p.id), p.id + '.parlor') }, t('lab.packs.export')),
        ' ',
        h('button', { type: 'button', class: 'lab-ghost-dark', onclick: async () => {
          const s = getSettings();
          if (s.appearance.deck === p.deck) setSettings({ ...s, appearance: { ...s.appearance, deck: 'parlor.deck.classic', table: 'parlor.table.baize' } });
          await removePack(p.id); draw(); toast(t('packs.removed', { name: p.name }));
        } }, t('lab.packs.remove'))))) : [h('p', { class: 'lab-note' }, t('lab.packs.none'))]));
  };
  const file = h('input', { type: 'file', accept: '.parlor,.zip,.json,application/zip,application/json', hidden: true, id: 'lab-pack-file', onchange: async () => {
    const f = file.files[0]; file.value = '';
    if (!f) return;
    try {
      const r = await readPack(f);
      await installPack(r);
      draw();
      toast(r.warnings.length ? t('packs.warnings', { list: r.warnings.map((w) => t(w.key, w.vars)).join('; ') }) : t('packs.added', { name: r.pack.name }));
    } catch (e) { toast(packText(e)); }
  } });
  draw();
  return h('section', { class: 'lab-group' }, h('h3', {}, t('lab.packs.title')), h('p', { class: 'lab-note' }, t('lab.packs.note')),
    h('div', { class: 'lab-row' },
      h('button', { type: 'button', class: 'lab-ghost-dark', onclick: async () => download(await buildTemplate(t('packs.readme').split('\n'), { pack: t('packs.names.pack'), deck: t('packs.names.deck'), felt: t('packs.names.felt') }), t('packs.templateFile')) }, t('lab.packs.template')),
      h('button', { type: 'button', class: 'lab-ghost-dark', onclick: () => file.click() }, t('lab.packs.add'))),
    file, list);
}

/** Every way of playing in one place, next to the sandbox table: tweak while the recorder runs. */
function controlsPanel() {
  const knobs = (group) => TUNABLES.filter((k) => k.group === group).map(knobRow);
  return [
    h('section', { class: 'lab-group' }, h('h3', {}, t('lab.group.recorder')), h('p', { class: 'lab-note' }, t('lab.groupNote.recorder')), knobs('recorder')),
    h('section', { class: 'lab-group' }, h('h3', {}, t('lab.group.dwell')), h('p', { class: 'lab-note' }, t('lab.groupNote.dwell')), knobs('dwell')),
    h('section', { class: 'lab-group' }, h('h3', {}, t('lab.group.desk')), h('p', { class: 'lab-note' }, t('lab.groupNote.desk')), knobs('desk')),
    h('section', { class: 'lab-group' }, h('h3', {}, t('lab.group.input')), knobs('input')),
    h('section', { class: 'lab-group' }, h('h3', {}, t('lab.group.trackpad')), h('p', { class: 'lab-note' }, t('lab.groupNote.trackpad')),
      TUNABLES.filter((k) => k.group === 'trackpad').map(knobRow)),
  ];
}

// ---------- export / import ----------
function exportPanel() {
  const out = h('textarea', { id: 'lab-export', class: 'lab-code', readonly: true, rows: 8, 'aria-label': t('lab.exportTitle') });
  out.value = exportLab();
  const input = h('textarea', { class: 'lab-code', rows: 4, placeholder: t('lab.importPlaceholder'), 'aria-label': t('lab.importTitle') });
  return [
    h('section', { class: 'lab-group lab-export' },
      h('div', { class: 'lab-row' }, h('h3', {}, t('lab.exportTitle')),
        h('button', { type: 'button', class: 'lab-ghost-dark', onclick: async () => toast(await copyText(out.value) ? t('lab.copied') : t('lab.copyFailed')) }, t('lab.copyJson'))),
      h('p', { class: 'lab-note' }, t('lab.exportHelp')), out),
    h('section', { class: 'lab-group' },
      h('div', { class: 'lab-row' }, h('h3', {}, t('lab.importTitle')),
        h('button', { type: 'button', class: 'lab-ghost-dark', onclick: () => {
          try { const n = importLab(input.value); input.value = ''; refresh(); renderPanel(); toast(tp('lab.imported', n)); } catch { toast(t('lab.importBad')); }
        } }, t('lab.importApply'))),
      input),
    h('p', { class: 'lab-note lab-foot' }, t('lab.applyHelp')),
    h('p', { class: 'lab-note lab-foot' }, t('lab.notALock')),
  ];
}

function renderPanel() {
  tabs.forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  sample.hidden = tab !== 'theme';
  if (tab !== 'theme') document.documentElement.setAttribute('data-theme', view === 'dark' ? 'dark' : 'light');
  const body = tab === 'controls' ? controlsPanel() : tab === 'motion' ? motionPanel() : tab === 'theme' ? themePanel() : flagsPanel();
  panel.replaceChildren(...body, ...exportPanel());
  refresh();
}

renderPanel();
