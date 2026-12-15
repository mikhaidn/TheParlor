import { boot, P } from './boot.js';
import { onPWAChange, promptInstall, applyUpdate } from './pwa.js';
import { openSettings } from './table.js';
import { read, write, formatTime } from './store.js';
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

function renderTiles() {
  const today = dailyNumber();
  const sum = summary(today);
  const fc = read('parlor.stats.freecell', null);
  const saved = read('parlor.game.freecell', null);

  document.getElementById('today').replaceChildren(
    P.GameTile({
      game: 'freecell', title: t('launcher.dailyTitle'),
      meta: t('launcher.dailyMeta', { n: today, status: sum.today ? t('launcher.dailySolved', { time: formatTime(sum.today.time) }) : sum.streak ? t('launcher.dailyStreak', { count: sum.streak }) : t('launcher.dailyNew') }),
      badge: sum.today ? t('launcher.badgeDone') : t('launcher.badgeNew'),
      onClick: go('daily/'),
    }),
  );

  const games = [
    { game: 'freecell', meta: saved && saved.moves?.length && !saved.won ? t('launcher.freecellResume', { deal: saved.deal }) : fc?.won ? t('launcher.freecellStats', { won: fc.won, best: formatTime(fc.best) }) : t('launcher.freecellMeta'), href: 'freecell/' },
    { game: 'freecell', title: t('launcher.bakersTitle'), meta: t('launcher.bakersMeta'), href: 'freecell/?rules=parlor.rules.bakers-game' },
    solitaireTile('klondike'),
    solitaireTile('spider'),
    solitaireTile('pyramid'),
    solitaireTile('tripeaks'),
    { game: 'freecell', title: t('games.toss'), meta: tossMeta(), href: 'toss/', art: tossGlyph },
    { game: 'hearts', meta: t('common.comingSoon') },
  ];
  const grid = document.getElementById('games');
  grid.replaceChildren();
  for (const g of games) {
    const tile = P.GameTile({ game: g.game, title: g.title, meta: g.meta, onClick: g.href ? go(g.href) : undefined });
    if (g.art) tile.querySelector('.pl-glyph')?.replaceChildren(...g.art());
    if (!g.href) { tile.setAttribute('aria-disabled', 'true'); tile.tabIndex = -1; }
    grid.append(tile);
  }
}
renderTiles();
addEventListener('parlor:stats-changed', renderTiles);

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
function renderMake() { document.getElementById('make')?.replaceChildren(workshopTile()); }
renderMake();
onPacksChange(renderMake);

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
