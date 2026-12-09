// Pack screens (design canvas → "Packs you can add"):
//   K1 · Settings → Theme packs: an "Add a pack" tile, "Yours" on added packs, and a "Make your own" card.
//   K2 · Check a pack before it goes in: preview, Hear it, what's inside, what was skipped, what it replaces.
//   K3 · A pack from a link (?pack=…): the same check, as "A friend sent a pack".
//   K4 · Make a pack: the template, the steps, Watch a folder (computers), your packs with Share and Remove.
// The file format and storage are in packs.js.

import { P, getSettings, setSettings } from './boot.js';
import { t } from './strings.js';
import { readPack, readPackUrl, readFolder, folderStamp, installPack, removePack, exportPack, buildTemplate, userPacks, themeOf, PackError } from './packs.js';
import { audioContext, playBuffer } from './sound.js';

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const button = (label, onClick, variant = 'quiet') => P.Button({ label, variant, onClick });
const errText = (e) => (e instanceof PackError ? t(e.key, e.vars) : t('packs.err.notZip'));
const day = (ms) => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(ms));
let toastFn = () => {};
/** table.js hands over its toast (avoids importing table.js here). */
export function useToast(fn) { toastFn = fn; }

function download(blob, name) {
  const a = el('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/** Use a pack's deck and felt. */
function usePack(pack) {
  const { deck, table } = themeOf(pack);
  const s = getSettings();
  setSettings({ ...s, appearance: { ...s.appearance, deck, table } });
}

// ---------- K1: extras for Settings → Theme packs ----------
/** The "Add a pack" tile, at the end of the picker grid. */
export function addPackTile(onChange) {
  const b = el('button', 'pa-theme pa-theme-add');
  b.type = 'button';
  b.append(plusIcon(), el('span', null, t('packs.ui.addTile')));
  b.addEventListener('click', () => chooseFile(onChange));
  return b;
}
/** The "Make your own" card under the picker. */
export function makeYourOwn(onChange) {
  const box = el('div', 'pa-make-own');
  box.append(el('strong', null, t('packs.ui.makeTitle')), el('p', 'pl-set-help', t('packs.ui.makeHelp')));
  const row = el('div', 'pa-pill-row');
  const create = pill(t('packs.ui.create'), () => { location.href = makerUrl(); });
  create.classList.add('is-on');
  row.append(create, pill(t('packs.ui.studio'), () => { location.href = makerUrl('?view=sounds'); }), pill(t('packs.ui.downloadTemplate'), downloadTemplate), pill(t('packs.ui.makeOpen'), () => openMakePack(onChange)));
  box.appendChild(row);
  const mine = userPacks();
  if (mine.length) box.appendChild(el('p', 'pl-set-help', t('packs.ui.onThisPhone')));
  return box;
}
/** The pack maker page (site/create/), from any page: found next to the app's manifest. */
export function makerUrl(params = '') {
  const m = document.querySelector('link[rel="manifest"]');
  return new URL('create/' + params, m ? m.href : location.href).href;
}
function pill(label, onClick) { const b = el('button', 'pa-pill', label); b.type = 'button'; b.addEventListener('click', onClick); return b; }
function plusIcon() {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', '22'); s.setAttribute('height', '22'); s.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  for (const [k, v] of Object.entries({ d: 'M12 5v14M5 12h14', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round' })) path.setAttribute(k, v);
  s.appendChild(path);
  return s;
}

async function downloadTemplate() {
  try {
    const blob = await buildTemplate(t('packs.readme').split('\n'), { pack: t('packs.names.pack'), deck: t('packs.names.deck'), felt: t('packs.names.felt') });
    download(blob, t('packs.templateFile'));
  } catch { toastFn(t('packs.err.template')); }
}

function chooseFile(onChange) {
  const input = el('input');
  input.type = 'file'; input.accept = '.parlor,.zip,.json,application/zip,application/json'; input.hidden = true;
  input.className = 'pa-pack-file';
  input.addEventListener('change', async () => {
    const f = input.files[0]; input.remove();
    if (!f) return;
    try { confirmPack({ ...(await readPack(f)), bytes: f.size, fileName: f.name }, { onChange }); }
    catch (e) { toastFn(errText(e)); }
  });
  document.body.appendChild(input);
  input.click();
}

// ---------- K2 / K3: check a pack before it goes in ----------
export function confirmPack(r, { link = null, onChange } = {}) {
  const { pack, files, warnings } = r;
  const m = pack.media;
  const urls = [];
  const url = (path) => { const u = URL.createObjectURL(files[path]); urls.push(u); return u; };

  // Preview: the pack's felt, a back and two court cards, drawn from the files before anything is saved.
  P.defs.register(pack);
  const { deck, table } = themeOf(pack);
  const art = el('div', 'pa-pack-preview');
  P.defs.use(art, { deck, table });
  if (m.images.felt) art.style.backgroundImage = `url("${url(m.images.felt)}")`;
  const back = P.PlayingCard({ faceDown: true, size: 52 });
  if (m.images.back) Object.assign(back.querySelector('.pl-back').style, { backgroundImage: `url("${url(m.images.back)}")`, backgroundSize: 'cover', backgroundPosition: 'center' });
  const court = (rank, suit, key) => {
    const c = P.PlayingCard({ rank, suit, size: 52 });
    const frame = c.querySelector('.pl-court');
    if (m.images[key] && frame) {
      const tint = m.tintCourts ? (suit === 'hearts' || suit === 'diamonds' ? 'rgba(214,96,74,.28)' : 'rgba(74,120,160,.24)') : null;
      frame.style.background = `${tint ? `linear-gradient(${tint}, ${tint}), ` : ''}url("${url(m.images[key])}") center / cover no-repeat`;
      frame.style.backgroundBlendMode = 'multiply';
      frame.querySelector('.pl-court-letter')?.style.setProperty('opacity', '0');
    }
    return c;
  };
  art.append(back, court('Q', 'diamonds', 'queen'), court('K', 'clubs', 'king'), P.PlayingCard({ rank: '7', suit: 'spades', size: 52 }));
  const soundSlots = Object.keys(m.sounds);
  if (soundSlots.length) {
    const hear = el('button', 'pa-pill pa-hear', t('packs.ui.hear'));
    hear.type = 'button';
    let i = 0;
    hear.addEventListener('click', async () => {
      const slot = soundSlots[i++ % soundSlots.length], ctx = audioContext();
      if (!ctx) return;
      try { playBuffer(await ctx.decodeAudioData(await files[m.sounds[slot][0]].arrayBuffer())); } catch { /* unplayable take */ }
    });
    art.appendChild(hear);
  }

  // What's inside.
  const inside = el('div', 'pa-inside');
  inside.appendChild(el('h3', 'pl-h3', t('packs.ui.inside')));
  const has = (k) => !!m.images[k];
  const courts = ['jack', 'queen', 'king'].filter(has);
  const line = (ok, label, sub) => {
    const row = el('div', 'pa-inside-row' + (ok ? ' is-yours' : ''));
    row.append(el('span', 'pa-inside-mark', ok ? '✓' : '·'), el('span', 'pa-inside-text'));
    row.lastChild.append(el('strong', null, label), el('span', null, sub));
    inside.appendChild(row);
  };
  line(has('back'), t('packs.ui.back'), has('back') ? t('packs.ui.yours') : t('packs.ui.parlors'));
  line(has('felt'), t('packs.ui.felt'), has('felt') ? t('packs.ui.yours') : t('packs.ui.parlors'));
  line(courts.length > 0, t('packs.ui.courts'), courts.length ? t('packs.ui.courtsSome', { list: courts.map((k) => t('packs.ui.' + k)).join(', ') }) : t('packs.ui.parlors'));
  line(soundSlots.length > 0, t('packs.ui.sounds'), t('packs.ui.soundsCount', { n: soundSlots.length, of: 10 }));

  const kids = [];
  if (link) kids.push(el('p', 'pa-pack-kicker', t('packs.ui.fromFriend')));
  kids.push(el('p', 'pa-pack-meta', [link ? t('packs.ui.fromHost', { host: link }) : r.fileName, pack.author && pack.author.name ? t('packs.ui.by', { name: pack.author.name }) : null, r.bytes >= 1e5 ? t('packs.ui.mb', { mb: (r.bytes / 1e6).toFixed(1) }) : null].filter(Boolean).join(' · ')));
  kids.push(art, inside);
  if (warnings.length) {
    const w = el('div', 'pa-pack-warn');
    w.append(...warnings.map((x) => el('p', null, t(x.key, x.vars))));
    kids.push(w);
  }
  const old = userPacks().find((p) => p.id === pack.id);
  if (old) kids.push(el('p', 'pl-set-help', t('packs.ui.replaces', { name: old.name, date: day(old.at) })));
  if (link) kids.push(el('p', 'pl-set-help', t('packs.ui.safe')));

  let close;
  const done = () => { urls.forEach((u) => URL.revokeObjectURL(u)); };
  const add = button(link ? t('packs.ui.addUse') : t('packs.ui.add'), async () => {
    try {
      await installPack(r);
      usePack(pack);
      close();
      toastFn(t('packs.added', { name: pack.name }));
      onChange && onChange();
    } catch (e) { toastFn(errText(e)); }
  }, 'primary');
  const cancel = button(link ? t('packs.ui.notNow') : t('packs.ui.cancel'), () => close());
  const sheet = P.Sheet({ title: t('packs.ui.addTitle', { name: pack.name }), className: 'pa-pack-sheet', children: kids, footer: [cancel, add], onClose: () => close() });
  close = P.openSheet(sheet, done);
  return close;
}

/** On start: a ?pack=<link> in the address offers that pack (K3). The address is tidied either way. */
export async function offerPackFromAddress() {
  const q = new URLSearchParams(location.search);
  const src = q.get('pack');
  if (!src) return;
  q.delete('pack');
  history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : '') + location.hash);
  let host = '';
  try { host = new URL(src, location.href).host; } catch { toastFn(t('packs.err.fetch')); return; }
  try { confirmPack(await readPackUrl(new URL(src, location.href).href), { link: host }); }
  catch (e) { toastFn(errText(e)); }
}

// ---------- K4: make a pack ----------
let watching = null; // { dir, stamp, timer, name }

export function openMakePack(onChange) {
  const body = [];
  const step = (n, title, help, extra) => {
    const s = el('div', 'pa-step');
    s.append(el('span', 'pa-step-n', String(n)));
    const txt = el('div', 'pa-step-text');
    txt.append(el('strong', null, title), el('p', 'pl-set-help', help));
    if (extra) txt.appendChild(extra);
    s.appendChild(txt);
    return s;
  };
  body.push(step(1, t('packs.ui.step1'), t('packs.ui.step1Help'), pill(t('packs.templateFile'), downloadTemplate)));
  body.push(step(2, t('packs.ui.step2'), t('packs.ui.step2Help')));
  body.push(step(3, t('packs.ui.step3'), t('packs.ui.step3Help')));

  if ('showDirectoryPicker' in window) {
    const row = el('div', 'pa-watch');
    const txt = el('div', 'pa-step-text');
    const status = el('p', 'pl-set-help', watching ? t('packs.ui.watchingName', { name: watching.name }) : t('packs.ui.watchHelp'));
    txt.append(el('strong', null, t('packs.ui.watch')), status);
    const sw = P.Toggle({ label: t('packs.ui.watch'), checked: !!watching, onChange: async (on) => {
      if (!on) { stopWatching(); status.textContent = t('packs.ui.watchHelp'); return; }
      try {
        const dir = await window.showDirectoryPicker({ id: 'parlor-pack' });
        await startWatching(dir, (name) => { status.textContent = t('packs.ui.watchingName', { name }); draw(); onChange && onChange(); });
      } catch (e) {
        if (e instanceof PackError) toastFn(errText(e)); // a cancelled folder picker says nothing
        sw.setValue(false);
      }
    } });
    row.append(txt, sw);
    body.push(row);
  }

  const list = el('div', 'pa-your-packs');
  const draw = () => {
    const packs = userPacks();
    list.replaceChildren(el('h3', 'pl-h3', t('packs.ui.yourPacks')));
    if (!packs.length) { list.appendChild(el('p', 'pl-set-help', t('lab.packs.none'))); return; }
    for (const p of packs) {
      const row = el('div', 'pa-your-pack');
      row.dataset.pack = p.id;
      const txt = el('div', 'pa-step-text');
      txt.append(el('strong', null, p.name), el('span', 'pl-set-help', t('packs.ui.idAdded', { id: p.id, date: day(p.at) })));
      row.append(txt,
        pill(t('packs.ui.edit'), () => { location.href = makerUrl('?edit=' + encodeURIComponent(p.id)); }),
        pill(t('packs.ui.share'), async () => {
          const blob = await exportPack(p.id), name = p.id + '.parlor';
          const file = new File([blob], name, { type: 'application/zip' });
          if (navigator.canShare && navigator.canShare({ files: [file] })) { try { await navigator.share({ files: [file], title: p.name }); return; } catch { /* cancelled */ return; } }
          download(blob, name);
        }),
        pill(t('packs.ui.remove'), async () => {
          if (getSettings().appearance.deck === p.deck) { const s = getSettings(); setSettings({ ...s, appearance: { ...s.appearance, deck: 'parlor.deck.classic', table: 'parlor.table.baize' } }); }
          await removePack(p.id); draw(); toastFn(t('packs.removed', { name: p.name })); onChange && onChange();
        }));
      list.appendChild(row);
    }
  };
  draw();
  body.push(list);

  let close;
  const sheet = P.Sheet({ title: t('packs.ui.makeSheet'), className: 'pa-pack-sheet', children: body, onClose: () => close(),
    footer: [button(t('common.close'), () => close()), button(t('packs.ui.add'), () => { close(); chooseFile(onChange); }, 'primary')] });
  close = P.openSheet(sheet);
}

async function startWatching(dir, onReload) {
  stopWatching();
  const load = async () => {
    const r = await readFolder(dir);
    await installPack(r);
    usePack(r.pack);
    return r.pack.name;
  };
  const name = await load();
  watching = { dir, name, stamp: await folderStamp(dir), timer: 0 };
  onReload(name);
  toastFn(t('packs.ui.reloaded', { name }));
  watching.timer = setInterval(async () => {
    if (!watching || document.hidden) return;
    try {
      const stamp = await folderStamp(dir);
      if (stamp === watching.stamp) return;
      watching.stamp = stamp;
      watching.name = await load();
      onReload(watching.name);
      toastFn(t('packs.ui.reloaded', { name: watching.name }));
    } catch (e) { toastFn(errText(e)); }
  }, 1500);
}
function stopWatching() { if (watching) clearInterval(watching.timer); watching = null; }

