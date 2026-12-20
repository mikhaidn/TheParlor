import { boot, P } from './boot.js';
import { onPWAChange, promptInstall, applyUpdate } from './pwa.js';
import { openSettings } from './table.js';
import { read, write, remove, formatTime } from './store.js';
import { dailyNumber, summary } from './daily.js';
import { t, tp } from './strings.js';
import { userPacks, onPacksChange } from './packs.js';
import { labState, setLab } from './lab.js';

await boot('./');

// Parlor Lab (site/js/lab.js): tap the wordmark 7 times to turn it on. The wordmark links to this
// page anyway, so taps here only count. While Lab is on, a LAB link sits next to Settings.
{
  let taps = 0, timer;
  document.querySelector('.pa-brand')?.addEventListener('click', (e) => {
    e.preventDefault();
    taps++; clearTimeout(timer); timer = setTimeout(() => { taps = 0; }, 2500);
    if (taps >= 7) { setLab({ on: true }); location.href = 'lab/'; }
  });
  if (labState().on) {
    const a = Object.assign(document.createElement('a'), { className: 'pa-icon-link pa-lab-link', href: 'lab/', textContent: t('lab.chip') });
    a.setAttribute('aria-label', t('lab.open'));
    document.querySelector('.pa-head-actions')?.prepend(a);
  }
}

const go = (href) => () => { location.href = href; };

/** Klondike and Spider tiles: resume a game in progress, else stats, else what the game is. */
function solitaireTile(game) {
  const saved = read('parlor.game.' + game, null);
  const st = read('parlor.stats.' + game, null);
  const meta = saved && saved.moves?.length && !saved.won ? t('launcher.freecellResume', { deal: saved.deal })
    : st?.won ? t('launcher.freecellStats', { won: st.won, best: formatTime(st.best) })
      : t('launcher.' + game + 'Meta');
  return { game, meta, href: game + '/' };
}

/** Card Toss (toss/): the best round so far, else what the game is. */
function tossMeta() {
  const n = read('parlor.toss.v1', null)?.best;
  return n ? t('launcher.tossBest', { n }) : t('launcher.tossMeta');
}
/** A top hat with cards landing in it, drawn with the tile glyphs' own parts. */
function tossGlyph() {
  const NS = 'http://www.w3.org/2000/svg';
  const part = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  const card = (x, y, turn, cls) => part('rect', { x, y, width: 13, height: 18, rx: 1.5, class: cls, transform: `rotate(${turn} ${x + 6.5} ${y + 9})` });
  return [
    card(26, 10, -32, 'g-card'), card(47, 24, -14, 'g-card'), card(60, 22, 10, 'g-back'),
    part('path', { d: 'M42 40h36l-3 24q-15 4-30 0z', class: 'g-hat' }),
    part('path', { d: 'M42.6 45h34.8l-.7 5H43.3z', class: 'g-hat-band' }),
    part('rect', { x: 34, y: 37, width: 52, height: 5, rx: 2.5, class: 'g-hat' }),
    card(84, 8, 24, 'g-back'),
  ];
}

// Workshop (create/): its own tile, not a corner of Settings → Look. Card editor first; Sound Studio one tap in.
function workshopTile() {
  const packs = userPacks().length;
  const tile = P.GameTile({ game: 'freecell', title: t('launcher.workshopTitle'), meta: packs ? tp('launcher.workshopMine', packs) : t('launcher.workshopMeta'), onClick: go('create/') });
  tile.classList.add('pa-tile-workshop');
  const art = tile.querySelector('.pl-glyph');
  if (art) art.replaceChildren(...workshopGlyph());
  return tile;
}
/** A card with a pixel doodle on it, and sound bars: drawn with the tile glyphs' own parts. */
function workshopGlyph() {
  const NS = 'http://www.w3.org/2000/svg', out = [];
  const rect = (x, y, w, h, cls, rx = 1.5) => { const e = document.createElementNS(NS, 'rect'); for (const [k, v] of Object.entries({ x, y, width: w, height: h, rx, class: cls })) e.setAttribute(k, v); out.push(e); };
  rect(22, 8, 40, 56, 'g-card', 3);
  const px = [[1, 0], [2, 0], [0, 1], [3, 1], [0, 2], [1, 2], [2, 2], [3, 2], [0, 3], [3, 3], [1, 4], [2, 4]];
  for (const [x, y] of px) rect(28 + x * 7, 14 + y * 9, 6, 8, 'g-back', 1);
  [14, 24, 34, 22, 12].forEach((h, i) => rect(74 + i * 8, 40 - h / 2, 5, h, 'g-back', 2));
  return out;
}
// Home you can arrange (Edit, next to Settings): tap a tile to show or hide it, Move up / Move down to
// reorder. Stored on this device as { order, hidden } (parlor.home.v1); games added later join at the
// end, shown. Until it's changed, Home keeps its sections (Today, Games, Make your own); once arranged it
// is one list in the chosen order. Put back as it was forgets the arrangement.
const HOME_KEY = 'parlor.home.v1';
const DEFAULT_ORDER = ['daily', 'freecell', 'bakers', 'klondike', 'spider', 'pyramid', 'tripeaks', 'toss', 'hearts', 'workshop'];
const SECTION = { daily: 'today', workshop: 'make' }; // the rest are Games
function homeConfig() {
  const saved = read(HOME_KEY, null);
  const known = (saved?.order || []).filter((id) => DEFAULT_ORDER.includes(id));
  return {
    custom: !!saved,
    order: known.concat(DEFAULT_ORDER.filter((id) => !known.includes(id))),
    hidden: new Set((saved?.hidden || []).filter((id) => DEFAULT_ORDER.includes(id))),
  };
}
function saveHome(cfg) { write(HOME_KEY, { order: cfg.order, hidden: [...cfg.hidden] }); }
let editing = false;

/** Every tile Home can show: id → what GameTile needs (href null = not playable yet). */
function tileSpecs() {
  const today = dailyNumber();
  const sum = summary(today);
  const fc = read('parlor.stats.freecell', null);
  const saved = read('parlor.game.freecell', null);
  const packs = userPacks().length;
  return {
    daily: {
      game: 'freecell', title: t('launcher.dailyTitle'), href: 'daily/',
      meta: t('launcher.dailyMeta', { n: today, status: sum.today ? t('launcher.dailySolved', { time: formatTime(sum.today.time) }) : sum.streak ? t('launcher.dailyStreak', { count: sum.streak }) : t('launcher.dailyNew') }),
      badge: sum.today ? t('launcher.badgeDone') : t('launcher.badgeNew'),
    },
    freecell: { game: 'freecell', meta: saved && saved.moves?.length && !saved.won ? t('launcher.freecellResume', { deal: saved.deal }) : fc?.won ? t('launcher.freecellStats', { won: fc.won, best: formatTime(fc.best) }) : t('launcher.freecellMeta'), href: 'freecell/' },
    bakers: { game: 'freecell', title: t('launcher.bakersTitle'), meta: t('launcher.bakersMeta'), href: 'freecell/?rules=parlor.rules.bakers-game' },
    klondike: solitaireTile('klondike'),
    spider: solitaireTile('spider'),
    pyramid: solitaireTile('pyramid'),
    tripeaks: solitaireTile('tripeaks'),
    toss: { game: 'freecell', title: t('games.toss'), meta: tossMeta(), href: 'toss/', art: tossGlyph },
    hearts: { game: 'hearts', meta: t('common.comingSoon'), href: null },
    workshop: { game: 'freecell', title: t('launcher.workshopTitle'), meta: packs ? tp('launcher.workshopMine', packs) : t('launcher.workshopMeta'), href: 'create/', art: workshopGlyph, cls: 'pa-tile-workshop' },
  };
}

function toggleShown(id) {
  const cfg = homeConfig();
  if (cfg.hidden.has(id)) cfg.hidden.delete(id); else cfg.hidden.add(id);
  saveHome(cfg); renderHome(`[data-home="${id}"] .pl-tile, [data-home="${id}"].pl-tile`);
}
function move(id, by) {
  const cfg = homeConfig();
  const i = cfg.order.indexOf(id), j = i + by;
  if (j < 0 || j >= cfg.order.length) return;
  [cfg.order[i], cfg.order[j]] = [cfg.order[j], cfg.order[i]];
  saveHome(cfg); renderHome(`[data-home="${id}"] .pa-edit-${by < 0 ? 'up' : 'down'}:not([disabled]), [data-home="${id}"] .pl-tile`);
}

function makeTile(id, spec, cfg) {
  const off = cfg.hidden.has(id);
  const tile = P.GameTile({
    game: spec.game, title: spec.title, meta: spec.meta,
    badge: editing ? t(off ? 'launcher.edit.hidden' : 'launcher.edit.shown') : spec.badge,
    onClick: editing ? () => toggleShown(id) : spec.href ? go(spec.href) : undefined,
  });
  if (spec.art) tile.querySelector('.pl-glyph')?.replaceChildren(...spec.art());
  const title = tile.querySelector('.pl-tile-title')?.textContent || id; // the design system names its own games
  if (spec.cls) tile.classList.add(spec.cls);
  if (editing) {
    tile.setAttribute('aria-pressed', String(!off));
    tile.setAttribute('aria-label', t(off ? 'launcher.edit.showLabel' : 'launcher.edit.hideLabel', { game: title }));
    tile.classList.toggle('pa-tile-hidden', off);
  } else if (!spec.href) { tile.setAttribute('aria-disabled', 'true'); tile.tabIndex = -1; }
  if (!editing) { tile.dataset.home = id; return tile; }
  // While editing, each tile carries Move up / Move down under it.
  const item = document.createElement('div');
  item.className = 'pa-edit-item'; item.dataset.home = id;
  const moves = document.createElement('div'); moves.className = 'pa-edit-moves';
  const at = cfg.order.indexOf(id);
  for (const [dir, by] of [['up', -1], ['down', 1]]) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'pa-btn pa-btn-outline pa-edit-' + dir;
    b.textContent = t('launcher.edit.' + dir);
    b.setAttribute('aria-label', t('launcher.edit.' + dir + 'Label', { game: title }));
    b.disabled = by < 0 ? at === 0 : at === cfg.order.length - 1;
    b.addEventListener('click', () => move(id, by));
    moves.appendChild(b);
  }
  item.append(tile, moves);
  return item;
}

/** Draw Home. focusSel: what to put the focus back on after a change made while editing. */
function renderHome(focusSel) {
  const cfg = homeConfig();
  const specs = tileSpecs();
  const grids = { today: document.getElementById('today'), games: document.getElementById('games'), make: document.getElementById('make') };
  Object.values(grids).forEach((g) => g.replaceChildren());
  const ids = cfg.order.filter((id) => editing || !cfg.hidden.has(id));
  const arranged = cfg.custom || editing;
  for (const id of ids) grids[arranged ? 'games' : (SECTION[id] || 'games')].append(makeTile(id, specs[id], cfg));
  // Arranged: one list, no section titles. Sections with nothing left in them go.
  for (const [k, g] of Object.entries(grids)) g.closest('section').hidden = !g.children.length;
  document.getElementById('games-h').hidden = arranged;
  document.getElementById('home-empty').hidden = !!ids.length;
  document.getElementById('edit-bar').hidden = !editing;
  document.getElementById('edit-reset').hidden = !cfg.custom;
  document.getElementById('edit-home').hidden = editing;
  document.querySelector('.pa-page').classList.toggle('pa-editing', editing);
  if (focusSel) document.querySelector(focusSel)?.focus();
}
function setEditing(on) { editing = on; renderHome(on ? '#edit-done' : '#edit-home'); }
renderHome();
addEventListener('parlor:stats-changed', () => renderHome());
onPacksChange(() => renderHome());
document.getElementById('edit-home').addEventListener('click', () => setEditing(true));
document.getElementById('edit-done').addEventListener('click', () => setEditing(false));
document.getElementById('edit-reset').addEventListener('click', () => { remove(HOME_KEY); renderHome('#edit-done'); });

document.getElementById('settings').addEventListener('click', () => openSettings());

// Install / update / iOS hint (design/system/pwa.md §3, §7) — only ever here in the launcher, never mid-game.
const install = document.getElementById('install');
install.addEventListener('click', () => promptInstall());
document.getElementById('update-btn').addEventListener('click', applyUpdate);
document.getElementById('ios-dismiss').addEventListener('click', () => { write('parlor.iosHintSeen', true); document.getElementById('ios-hint').hidden = true; });
onPWAChange((s) => {
  install.hidden = !s.canInstall || s.standalone;
  document.getElementById('update').hidden = !s.updateReady;
  document.getElementById('ios-hint').hidden = !s.iosHint || s.standalone || read('parlor.iosHintSeen', false);
});

fetch('version.json').then((r) => r.ok ? r.json() : null).then((v) => { if (v) document.getElementById('version').textContent = t('launcher.build', { build: v.build }); }).catch(() => {});
