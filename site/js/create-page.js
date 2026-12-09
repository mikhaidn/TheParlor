// The pack maker, /create/ (design canvas → "Card Creator", "Sound Studio", "Pixel art for the very lazy").
//   hub      · CC3: name, a live preview, and a row each for felt, card back, court cards and sounds
//   back     · CC1 photo, PX1 mirror doodle or PX2 pattern
//   courts   · CC2 three portraits, or PX3 one face (Parlor adds the crowns)
//   felt     · a photo, softened so cards stay readable
//   sounds   · SS1 every slot: play it, record it
//   record   · SS2 a few takes, trimmed and levelled; one plays at random
// Everything saves straight into a pack on this device (packs.js savePack); ?edit=<id> opens one.

import { boot, P, getSettings, setSettings } from './boot.js';
import { toast } from './table.js';
import { t, tp } from './strings.js';
import { getPack, newPackId, savePack, exportPack, themeOf, wav } from './packs.js';
import { SLOTS, audioContext, playBuffer, previewSlot } from './sound.js';
import { pixelEditor, PALETTE, mirrorBack, tileBack, tileFelt, courtFace, courtFaces, CROWNS } from './pixel.js';
import { cropper } from './crop.js';
import { recordTake, tidy, bars } from './mic.js';

await boot('../');

const main = document.getElementById('create');
const q = new URLSearchParams(location.search);
let packId = q.get('edit') && getPack(q.get('edit')) ? q.get('edit') : null;
let draftName = packId ? getPack(packId).pack.name : t('create.defaultName');
const names = { pack: t('packs.names.pack'), deck: t('packs.names.deck'), felt: t('packs.names.felt') };

// ---------- little builders ----------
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
const pill = (label, onclick, on = false, extra = {}) => h('button', { type: 'button', class: 'pa-pill' + (on ? ' is-on' : ''), 'aria-pressed': String(on), onclick, ...extra }, label);
const primary = (label, onclick, extra = {}) => { const b = P.Button({ label, variant: 'primary', onClick: onclick }); Object.entries(extra).forEach(([k, v]) => b.setAttribute(k, v)); return b; };
const quiet = (label, onclick) => P.Button({ label, variant: 'quiet', onClick: onclick });
function backIcon() {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', '22'); s.setAttribute('height', '22'); s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  for (const [k, v] of Object.entries({ d: 'M15 6l-6 6 6 6', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.9', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) p.setAttribute(k, v);
  s.appendChild(p);
  return s;
}
/** One screen: a header with back, the body, and a footer of buttons. */
function screen(title, onBack, body, foot) {
  const back = h('button', { type: 'button', class: 'pl-icon-btn pa-make-back', 'aria-label': t('create.back'), onclick: onBack }, backIcon());
  main.replaceChildren(h('section', { class: 'pa-make' },
    h('header', { class: 'pa-make-head' }, back, h('h1', { class: 'pa-make-title' }, title)),
    h('div', { class: 'pa-make-body' }, body),
    h('footer', { class: 'pa-make-foot' }, foot)));
  main.querySelector('.pa-make-body').scrollTop = 0;
}
function chooseFile(accept, onFile) {
  const input = h('input', { type: 'file', accept, hidden: true, class: 'pa-make-file' });
  input.addEventListener('change', () => { const f = input.files[0]; input.remove(); if (f) onFile(f); });
  document.body.appendChild(input);
  input.click();
}
const saved = () => (packId ? getPack(packId) : null);
async function save(changes) {
  if (!packId) packId = newPackId(draftName);
  try {
    await savePack(packId, { name: draftName, ...changes }, names);
    history.replaceState(null, '', '?edit=' + encodeURIComponent(packId));
    toast(t('create.saved'));
  } catch { toast(t('create.saveFailed')); }
}
function tabs(list, current, onPick) {
  return h('div', { class: 'pa-tabs', role: 'tablist' }, list.map(([id, label]) => h('button', { type: 'button', role: 'tab', class: 'pa-tab', 'aria-selected': String(id === current), onclick: () => onPick(id) }, label)));
}
function palette(ed) {
  const row = h('div', { class: 'pa-palette' });
  const draw = () => row.replaceChildren(...PALETTE.map((c, i) => h('button', { type: 'button', class: 'pa-swatch', style: `background:${c}`, 'aria-label': t('create.colour', { n: i + 1 }), 'aria-pressed': String(ed.color === c),
    onclick: () => { ed.color = c; if (ed.tool === 'eraser') ed.tool = 'pencil'; draw(); toolsRedraw && toolsRedraw(); } })));
  let toolsRedraw = null;
  row.link = (f) => { toolsRedraw = f; };
  draw();
  return row;
}
function tools(ed, pal, extra = []) {
  const row = h('div', { class: 'pa-tools' });
  const draw = () => row.replaceChildren(
    ...['pencil', 'fill', 'eraser'].map((k) => pill(t('create.tool.' + k), () => { ed.tool = k; draw(); }, ed.tool === k)),
    pill(t('create.tool.undo'), () => ed.undo()), ...extra);
  pal.link(draw);
  draw();
  return row;
}
function slotName(slot) { return t('create.slot.' + slot); }

// ---------- hub (CC3) ----------
function hub() {
  const s = saved(), m = s ? s.pack.media : { images: {}, sounds: {} };
  const name = h('input', { id: 'pack-name', class: 'pa-input', value: draftName, maxlength: '60', autocomplete: 'off' });
  name.addEventListener('change', async () => { draftName = name.value.trim() || t('create.defaultName'); if (packId) await save({}); });
  const art = h('div', { class: 'pa-pack-preview pa-make-preview' });
  if (s) P.defs.use(art, themeOf(s.pack)); else P.defs.use(art, { deck: 'parlor.deck.classic', table: 'parlor.table.baize' });
  if (s && m.images.felt) art.style.backgroundImage = `url("${URL.createObjectURL(s.files[m.images.felt])}")`;
  art.append(P.PlayingCard({ faceDown: true, size: 52 }), P.PlayingCard({ rank: 'Q', suit: 'diamonds', size: 52 }), P.PlayingCard({ rank: 'K', suit: 'clubs', size: 52 }), P.PlayingCard({ rank: '7', suit: 'spades', size: 52 }));
  art.querySelectorAll('.pl-card:not(.pl-down)').forEach((c) => { const r = c.querySelector('.pl-rank'); if (r) c.dataset.rank = r.textContent.trim(); });
  const courts = ['jack', 'queen', 'king'].filter((k) => m.images[k]).length;
  const nSounds = Object.keys(m.sounds).length;
  const row = (label, sub, go) => h('button', { type: 'button', class: 'pa-make-row', onclick: go },
    h('span', { class: 'pa-inside-text' }, h('strong', {}, label), h('span', {}, sub)), h('span', { class: 'pa-chev', 'aria-hidden': 'true' }, '›'));
  const yours = (k) => (m.images[k] ? t('packs.ui.yours') : t('packs.ui.parlors'));
  screen(packId ? t('create.editTitle') : t('create.newTitle'), () => { location.href = '../'; }, [
    h('label', { class: 'pa-label', for: 'pack-name' }, t('create.name')), name,
    art,
    h('div', { class: 'pa-make-rows' },
      row(t('packs.ui.felt'), yours('felt'), () => felt()),
      row(t('packs.ui.back'), yours('back'), () => back()),
      row(t('packs.ui.courts'), courts ? t('create.courtsN', { n: courts }) : t('packs.ui.parlors'), () => courtsView()),
      row(t('packs.ui.sounds'), t('packs.ui.soundsCount', { n: nSounds, of: SLOTS.length }), () => sounds())),
    h('p', { class: 'pl-set-help' }, t('create.hubNote')),
  ], [
    quiet(t('create.export'), async () => { if (!packId) await save({}); const b = await exportPack(packId); const a = h('a', { href: URL.createObjectURL(b), download: packId + '.parlor' }); document.body.appendChild(a); a.click(); a.remove(); }),
    primary(t('create.usePack'), async () => {
      if (!packId) await save({});
      const p = getPack(packId).pack, { deck, table } = themeOf(p), st = getSettings();
      setSettings({ ...st, appearance: { ...st.appearance, deck, table } });
      location.href = '../';
    }),
  ]);
}

// ---------- card back (CC1, PX1, PX2) ----------
let backTab = 'photo';
function back() {
  const body = [tabs([['photo', t('create.tab.photo')], ['doodle', t('create.tab.doodle')], ['pattern', t('create.tab.pattern')]], backTab, (id) => { backTab = id; back(); })];
  let use;
  if (backTab === 'photo') {
    const crop = cropper({ aspect: 5 / 7, width: 220, safe: 0.07 });
    let border = 'brass';
    const borders = h('div', { class: 'pa-pill-row' });
    const drawB = () => borders.replaceChildren(...['brass', 'thin', 'none'].map((b) => pill(t('create.border.' + b), () => { border = b; drawB(); }, border === b)));
    drawB();
    body.push(h('p', { class: 'pa-make-lead' }, t('create.backPhotoLead')), h('div', { class: 'pa-center' }, crop.el),
      h('div', { class: 'pa-pill-row pa-center' }, pill(t('create.choosePhoto'), () => chooseFile('image/*', (f) => crop.load(f).catch(() => toast(t('create.badPhoto'))))), pill('−', () => crop.zoom(1 / 1.15), false, { 'aria-label': t('create.zoomOut') }), pill('+', () => crop.zoom(1.15), false, { 'aria-label': t('create.zoomIn') })), // copy-ok: zoom symbols, labelled
      borders);
    use = async () => { if (!crop.ready) { toast(t('create.pickFirst')); return; } await save({ images: { back: await crop.render(500, 700, { border }) } }); hub(); };
  } else if (backTab === 'doodle') {
    const ed = pixelEditor({ mode: 'mirror', cell: 16 });
    const pal = palette(ed);
    const mirrors = h('div', { class: 'pa-pill-row' });
    const drawM = () => mirrors.replaceChildren(h('span', { class: 'pa-label' }, t('create.mirror')), ...[[4, 'four'], [2, 'two'], [0, 'off']].map(([n, k]) => pill(t('create.mirrorOpt.' + k), () => { ed.setMirror(n); drawM(); }, ed.mirror === n)));
    drawM();
    body.push(h('p', { class: 'pa-make-lead' }, t('create.doodleLead')), h('div', { class: 'pa-center pa-pixel-frame' }, ed.el), pal, tools(ed, pal, [pill(t('create.tool.surprise'), () => ed.surprise())]), mirrors);
    use = async () => { await save({ images: { back: await mirrorBack(ed.cells) } }); hub(); };
  } else {
    const ed = pixelEditor({ mode: 'tile', cell: 24 });
    ed.color = PALETTE[3]; ed.starter('diamonds');
    const pal = palette(ed);
    let onFelt = false;
    const sw = P.Toggle({ label: t('create.tileFelt'), checked: false, onChange: (v) => { onFelt = v; } });
    body.push(h('p', { class: 'pa-make-lead' }, t('create.tileLead')), h('div', { class: 'pa-center pa-pixel-frame' }, ed.el),
      h('div', { class: 'pa-pill-row' }, h('span', { class: 'pa-label' }, t('create.startFrom')), ed.starters.map((k) => pill(t('create.starter.' + k), () => ed.starter(k)))),
      pal, tools(ed, pal),
      h('div', { class: 'pa-watch' }, h('div', { class: 'pa-step-text' }, h('strong', {}, t('create.tileFelt')), h('p', { class: 'pl-set-help' }, t('create.tileFeltHelp'))), sw));
    use = async () => {
      const images = { back: await tileBack(ed.cells) };
      if (onFelt) images.felt = await tileFelt(ed.cells, feltColor());
      await save({ images }); hub();
    };
  }
  screen(t('packs.ui.back'), hub, body, [quiet(t('create.useParlors'), async () => { await save({ images: { back: null } }); hub(); }), primary(t('create.useBack'), () => use())]);
}

// ---------- court cards (CC2, PX3) ----------
let courtTab = 'photos';
function courtsView() {
  const s = saved(), m = s ? s.pack.media : { images: {}, tintCourts: true };
  const body = [tabs([['photos', t('create.tab.photos')], ['doodle', t('create.tab.doodle')]], courtTab, (id) => { courtTab = id; courtsView(); })];
  let foot;
  if (courtTab === 'photos') {
    body.push(h('p', { class: 'pa-make-lead' }, t('create.courtsLead')));
    body.push(h('div', { class: 'pa-court-slots' }, ['jack', 'queen', 'king'].map((k) => {
      const b = h('button', { type: 'button', class: 'pa-court-slot', onclick: () => cropCourt(k) },
        m.images[k] ? h('img', { src: URL.createObjectURL(s.files[m.images[k]]), alt: '' }) : h('span', {}, '+'), // copy-ok: a plus sign
        h('strong', {}, t('packs.ui.' + k)));
      b.setAttribute('aria-label', t('create.courtSlot', { card: t('packs.ui.' + k) }));
      return b;
    })));
    const sw = P.Toggle({ label: t('create.tint'), checked: m.tintCourts !== false, onChange: (v) => save({ tintCourts: v }) });
    body.push(h('div', { class: 'pa-watch' }, h('div', { class: 'pa-step-text' }, h('strong', {}, t('create.tint')), h('p', { class: 'pl-set-help' }, t('create.tintHelp'))), sw));
    foot = [quiet(t('create.useParlors'), async () => { await save({ images: { jack: null, queen: null, king: null } }); courtsView(); }), primary(t('common.done'), hub)];
  } else {
    const ed = pixelEditor({ mode: 'face', cell: 14 });
    ed.starter('smile');
    const pal = palette(ed);
    body.push(h('p', { class: 'pa-make-lead' }, t('create.faceLead')), h('div', { class: 'pa-center pa-pixel-frame' }, ed.el),
      h('div', { class: 'pa-pill-row' }, h('span', { class: 'pa-label' }, t('create.startFrom')), ed.starters.map((k) => pill(t('create.starter.' + k), () => ed.starter(k)))),
      pal, tools(ed, pal));
    foot = [quiet(t('create.useParlors'), async () => { await save({ images: { jack: null, queen: null, king: null } }); hub(); }),
      primary(t('create.useFace'), async () => { await save({ images: await courtFaces(ed.cells) }); hub(); })];
  }
  screen(t('packs.ui.courts'), hub, body, foot);
}
/** One court card's picture: a photo, or its own pixel face (with that card's crown). */
function cropCourt(key) {
  const card = t('packs.ui.' + key);
  let tab = 'photo', close;
  const crop = cropper({ aspect: 340 / 448, width: 200, safe: 0 });
  const ed = pixelEditor({ mode: 'face', cell: 13 });
  ed.starter('smile');
  const pal = palette(ed);
  const holder = h('div', { class: 'pa-court-edit' });
  const draw = () => {
    holder.replaceChildren(tabs([['photo', t('create.tab.photo')], ['doodle', t('create.tab.doodle')]], tab, (id) => { tab = id; draw(); }),
      ...(tab === 'photo'
        ? [h('p', { class: 'pa-make-lead' }, t('create.courtCropLead')), h('div', { class: 'pa-center' }, crop.el),
          h('div', { class: 'pa-pill-row pa-center' }, pill(t('create.choosePhoto'), () => chooseFile('image/*', (f) => crop.load(f).catch(() => toast(t('create.badPhoto'))))))]
        : [h('p', { class: 'pa-make-lead' }, t('create.courtDoodleLead', { card })), h('div', { class: 'pa-center pa-pixel-frame' }, ed.el),
          h('div', { class: 'pa-pill-row' }, ed.starters.map((k) => pill(t('create.starter.' + k), () => ed.starter(k)))), pal, tools(ed, pal)]));
  };
  draw();
  const sheet = P.Sheet({ title: t('create.courtPhoto', { card }), className: 'pa-pack-sheet', onClose: () => close(), children: [holder],
    footer: [quiet(t('packs.ui.cancel'), () => close()), primary(t('create.useThis'), async () => {
      let blob;
      if (tab === 'photo') { if (!crop.ready) { toast(t('create.pickFirst')); return; } blob = await crop.render(340, 448); }
      else blob = await courtFace(ed.cells, CROWNS[key]);
      await save({ images: { [key]: blob } }); close(); courtsView();
    })] });
  close = P.openSheet(sheet);
}

// ---------- felt: a photo, or a pattern (every picture can be pixel art) ----------
let feltTab = 'photo';
const feltColor = () => { const tb = P.defs.get(themeOf(saved()?.pack || { definitions: [] }).table) || P.defs.get('parlor.table.baize'); return (tb.felt && (tb.felt.light || tb.felt)) || '#1f5b43'; };
function felt() {
  const body = [tabs([['photo', t('create.tab.photo')], ['pattern', t('create.tab.pattern')]], feltTab, (id) => { feltTab = id; felt(); })];
  let use;
  if (feltTab === 'photo') {
    const crop = cropper({ aspect: 1, width: 240, safe: 0 });
    body.push(h('p', { class: 'pa-make-lead' }, t('create.feltLead')), h('div', { class: 'pa-center' }, crop.el),
      h('div', { class: 'pa-pill-row pa-center' }, pill(t('create.choosePhoto'), () => chooseFile('image/*', (f) => crop.load(f).catch(() => toast(t('create.badPhoto')))))));
    use = async () => { if (!crop.ready) { toast(t('create.pickFirst')); return; } await save({ images: { felt: await crop.render(1024, 1024, { blur: 10, darken: 0.35 }) } }); hub(); };
  } else {
    const ed = pixelEditor({ mode: 'tile', cell: 24 });
    ed.color = PALETTE[3]; ed.starter('dots');
    const pal = palette(ed);
    let strength = 0.16;
    const strengths = h('div', { class: 'pa-pill-row' });
    const drawS = () => strengths.replaceChildren(h('span', { class: 'pa-label' }, t('create.strength')), ...[[0.1, 'faint'], [0.16, 'soft'], [0.26, 'bold']].map(([v, k]) => pill(t('create.strengthOpt.' + k), () => { strength = v; drawS(); }, strength === v)));
    drawS();
    body.push(h('p', { class: 'pa-make-lead' }, t('create.feltPatternLead')), h('div', { class: 'pa-center pa-pixel-frame' }, ed.el),
      h('div', { class: 'pa-pill-row' }, h('span', { class: 'pa-label' }, t('create.startFrom')), ed.starters.map((k) => pill(t('create.starter.' + k), () => ed.starter(k)))),
      pal, tools(ed, pal), strengths);
    use = async () => { await save({ images: { felt: await tileFelt(ed.cells, feltColor(), strength) } }); hub(); };
  }
  screen(t('packs.ui.felt'), hub, body, [quiet(t('create.useParlors'), async () => { await save({ images: { felt: null } }); hub(); }), primary(t('create.useFelt'), () => use())]);
}

// ---------- sounds (SS1) ----------
async function playSlot(slot) {
  const s = saved(), list = s && s.pack.media.sounds[slot];
  try {
    if (list && list.length) { const ctx = audioContext(); playBuffer(await ctx.decodeAudioData(await s.files[list[Math.floor(Math.random() * list.length)]].arrayBuffer())); }
    else await previewSlot(slot);
  } catch { /* nothing to play */ }
}
function sounds() {
  const s = saved(), m = s ? s.pack.media.sounds : {};
  const rows = SLOTS.map((slot) => h('div', { class: 'pa-slot', 'data-slot': slot },
    h('button', { type: 'button', class: 'pa-round', 'aria-label': t('create.play', { slot: slotName(slot) }), onclick: () => playSlot(slot) }, '▶'), // copy-ok: play symbol, labelled
    h('span', { class: 'pa-inside-text' }, h('strong', {}, slotName(slot)), h('span', { class: m[slot] ? 'is-yours' : '' }, m[slot] ? tp('create.takesYours', m[slot].length) : t('packs.ui.parlors'))),
    h('button', { type: 'button', class: 'pa-round pa-slot-rec', 'aria-label': t('create.recordSlot', { slot: slotName(slot) }), onclick: () => record(slot) }, h('span', {}))));
  screen(t('create.studio'), hub, [h('p', { class: 'pa-make-lead' }, t('create.studioLead')), h('div', { class: 'pa-slots' }, rows)],
    [quiet(t('create.resetAll'), async () => { await save({ sounds: Object.fromEntries(SLOTS.map((k) => [k, null])) }); sounds(); }), primary(t('common.done'), hub)]);
}

// ---------- record a slot (SS2) ----------
async function record(slot) {
  const s = saved();
  const takes = []; // { raw: AudioBuffer|null, buf: AudioBuffer, blob: Blob|null }
  if (s && s.pack.media.sounds[slot]) {
    const ctx = audioContext();
    for (const path of s.pack.media.sounds[slot]) { try { const buf = await ctx.decodeAudioData(await s.files[path].arrayBuffer()); takes.push({ raw: null, buf, blob: s.files[path] }); } catch { /* skip */ } }
  }
  const opts = { trim: true, even: true, soft: true };
  const wave = h('canvas', { class: 'pa-wave', width: '660', height: '240', 'aria-hidden': 'true' });
  const status = h('p', { class: 'pl-set-help pa-center-text' }, t('create.stopsItself'));
  const takeRow = h('div', { class: 'pa-pill-row' });
  const chips = h('div', { class: 'pa-pill-row' });
  const MAX = 3;
  function drawWave(buf, level = 0) {
    const g = wave.getContext('2d'); g.clearRect(0, 0, 660, 240);
    g.fillStyle = '#17462f'; g.fillRect(0, 0, 660, 240);
    const b = buf ? bars(buf, 48) : new Array(48).fill(level * 0.6);
    g.fillStyle = '#cfe3d7';
    b.forEach((v, i) => { const hh = Math.max(4, v * 200); g.fillRect(12 + i * 13.5, 120 - hh / 2, 9, hh); });
  }
  function drawTakes() {
    takeRow.replaceChildren(...takes.map((tk, i) => h('span', { class: 'pa-take' },
      pill(t('create.take', { n: i + 1 }), () => { drawWave(tk.buf); playBuffer(tk.buf); }, true),
      h('button', { type: 'button', class: 'pa-take-x', 'aria-label': t('create.removeTake', { n: i + 1 }), onclick: () => { takes.splice(i, 1); drawTakes(); } }, '×'))), // copy-ok: a cross, labelled
    ...(takes.length < MAX ? [h('span', { class: 'pa-pill is-empty' }, t('create.take', { n: takes.length + 1 }))] : []));
    saveBtn.textContent = takes.length ? tp('create.saveTakes', takes.length) : t('create.saveNone');
    saveBtn.disabled = !takes.length;
    recBtn.disabled = takes.length >= MAX;
  }
  const drawChips = () => chips.replaceChildren(...['trim', 'even', 'soft'].map((k) => pill((opts[k] ? '✓ ' : '') + t('create.tidy.' + k), () => { // copy-ok: a tick
    opts[k] = !opts[k]; drawChips();
    for (const tk of takes) if (tk.raw) { const b = tidy(tk.raw, opts); if (b) { tk.buf = b; tk.blob = null; } }
    if (takes.length) drawWave(takes[takes.length - 1].buf);
  }, opts[k])));
  const recBtn = h('button', { type: 'button', class: 'pa-rec-big', 'aria-label': t('create.recordTake') }, h('span', {}));
  recBtn.addEventListener('click', async () => {
    if (recBtn.classList.contains('is-recording') || takes.length >= MAX) return;
    recBtn.classList.add('is-recording'); status.textContent = t('create.recording');
    try {
      const raw = await recordTake((lv) => drawWave(null, lv));
      const buf = tidy(raw, opts);
      if (!buf) { status.textContent = t('create.nothingHeard'); drawWave(null); }
      else { takes.push({ raw, buf, blob: null }); drawWave(buf); status.textContent = t('create.stopsItself'); drawTakes(); }
    } catch { status.textContent = t('create.noMic'); }
    recBtn.classList.remove('is-recording');
  });
  const saveBtn = primary(t('create.saveNone'), async () => {
    await save({ sounds: { [slot]: takes.map((tk) => tk.blob || new Blob([wav(tk.buf)], { type: 'audio/wav' })) } });
    sounds();
  });
  drawChips(); drawWave(takes.length ? takes[takes.length - 1].buf : null);
  screen(slotName(slot), sounds, [
    h('p', { class: 'pa-make-lead' }, t('create.tip.' + slot)),
    wave, chips,
    h('h3', { class: 'pl-h3' }, t('create.takes')), takeRow,
    h('div', { class: 'pa-center' }, recBtn), status,
  ], [quiet(t('create.useParlors'), async () => { await save({ sounds: { [slot]: null } }); sounds(); }), saveBtn]);
  drawTakes();
}

// Start where the link says (?view=sounds from "Open Sound Studio"), else the hub.
const start = q.get('view');
if (start === 'sounds') sounds(); else if (start === 'back') back(); else hub();
