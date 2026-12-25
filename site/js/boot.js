// Shared start-up for every page: settings, content packs, theme, service worker.
import { initPWA } from './pwa.js';
import { track } from './analytics.js';
import { loadCopy, localizeDesignSystem, t } from './strings.js';
import { applyLab, recorderOn } from './lab.js';
import { showRecorder } from './recorder.js';
import { initDwell } from './dwell.js';
import { sharedTable } from './shared.js';
import { configureSound, sound } from './sound.js';
import { loadPacks, userPacks, applyPackSounds, onPacksChange } from './packs.js';
import { offerPackFromAddress } from './pack-screens.js';

export const P = window.Parlor;

// Settings rows the app adds to the design system's schema (its panel shows them like its own).
// Added before settings load so saved values validate. Labels come from copy/en.json in boot().
const NEXT_CARDS = { key: 'nextCards', label: 'nextCards', type: 'toggle', def: false };
// Game bar at the top or the bottom of the table (like a phone browser's address bar).
const BAR_POSITION = { key: 'barPosition', label: 'barPosition', type: 'choice', options: [['top', 'top'], ['bottom', 'bottom']], def: 'top' };
const RANK_COLORS = { key: 'rankColors', label: 'rankColors', type: 'toggle', def: false };
// E-ink mode, for e-ink screens: white table, black lines, hollow red suits, no glows or motion
// (app.css → html[data-ink]). It sits over any theme pack and Day/Night, so turning it off restores them.
const INK = { key: 'ink', label: 'ink', type: 'toggle', def: false };
// Easy to read: the biggest card corners (bigger than the design system's Large index, which it turns
// on underneath): rank and suit fill the top of the card, cards fan further apart (app.css → html[data-easy]).
const EASY = { key: 'easyRead', label: 'easyRead', type: 'toggle', def: false };
// Fill the screen: spacing as shares of the screen, and the side rail on any wide screen (app.css → html[data-fill]).
const FILL = { key: 'fillScreen', label: 'fillScreen', type: 'toggle', def: false };
const WIN_ANIMATION = { key: 'winAnimation', label: 'winAnimation', type: 'toggle', def: true };
// Low: the cards start mid-screen and the bar sits at the bottom (lying down, one-handed).
const TABLE_POSITION = { key: 'tablePosition', label: 'tablePosition', type: 'choice', options: [['top', 'top'], ['low', 'low']], def: 'top' };
const TRACKPAD = { key: 'trackpad', label: 'trackpad', type: 'toggle', def: false };
// Hover to click (dwell.js): rest the pointer to click, or hover and press the click key. The wait and
// key rows only show while it's on (table.js → openSettings).
const HOVER_CLICK = { key: 'hoverClick', label: 'hoverClick', type: 'choice', options: [['off', 'off'], ['on', 'on'], ['key', 'key']], def: 'off' };
const HOVER_WAIT = { key: 'hoverWait', label: 'hoverWait', type: 'choice', options: [[300, '300'], [600, '600'], [900, '900'], [1500, '1500'], [2500, '2500']], def: 900 };
const HOVER_KEY = { key: 'hoverKey', label: 'hoverKey', type: 'choice', options: [['space', 'space'], ['enter', 'enter'], ['f', 'f'], ['none', 'none']], def: 'space' };
// Right-click (or two-finger click) on a card: play its best move, show its moves (the hover popup), or nothing.
const RIGHT_CLICK = { key: 'rightClick', label: 'rightClick', type: 'choice', options: [['best', 'best'], ['moves', 'moves'], ['off', 'off']], def: 'best' };
const ADDED_ROWS = [['play', NEXT_CARDS, 'hints'], ['play', TRACKPAD, 'input'], ['play', HOVER_CLICK, 'trackpad'], ['play', HOVER_WAIT, 'hoverClick'], ['play', HOVER_KEY, 'hoverWait'], ['play', RIGHT_CLICK, 'hoverKey'], ['appearance', TABLE_POSITION, 'cardSize'], ['appearance', BAR_POSITION, 'tablePosition'], ['appearance', FILL, 'barPosition'], ['appearance', INK, 'theme'], ['appearance', EASY, 'cardStyle'], ['appearance', RANK_COLORS, 'fourColor'], ['appearance', WIN_ANIMATION, 'reduceMotion']];
for (const [group, row, after] of ADDED_ROWS) {
  const g = P.settings.schema.find((x) => x.id === group);
  if (g && !g.rows.some((r) => r.key === row.key)) {
    const at = g.rows.findIndex((r) => r.key === after);
    g.rows.splice(at < 0 ? g.rows.length : at + 1, 0, row);
  }
}

// Klondike and Spider options: their own groups in Settings, like the design system's FreeCell group.
const KLONDIKE = { id: 'klondike', title: 'klondike', rows: [{ key: 'draw', label: 'draw', type: 'choice', options: [[1, '1'], [3, '3']], def: 1 }] };
const SPIDER = { id: 'spider', title: 'spider', rows: [{ key: 'suits', label: 'suits', type: 'choice', options: [[1, '1'], [2, '2'], [4, '4']], def: 1 }] };
for (const g of [KLONDIKE, SPIDER]) if (!P.settings.schema.some((x) => x.id === g.id)) P.settings.schema.push(g);

// Sound (site/js/sound.js): its own group, right after Appearance. Off until the player turns it on;
// Volume only shows while it's on (table.js → openSettings).
const SOUND = { id: 'sound', title: 'sound', rows: [
  { key: 'on', label: 'on', type: 'toggle', def: false },
  { key: 'volume', label: 'volume', type: 'choice', options: [[1, '1'], [2, '2'], [3, '3']], def: 2 },
] };
if (!P.settings.schema.some((x) => x.id === SOUND.id)) {
  const at = P.settings.schema.findIndex((x) => x.id === 'appearance');
  P.settings.schema.splice(at < 0 ? P.settings.schema.length : at + 1, 0, SOUND);
}

// Theme packs (decks and felts) and the Baker's Game ruleset. Everything is free for now: there's no
// store or achievement record yet to check ownership against (design/system/content-model.md).
const PACKS = ['parchment.pack.json', 'midnight.pack.json', 'gilded.pack.json', 'bakers-game.pack.json'];

/** Theme packs offered in Settings: a deck and a felt that go together. */
export const THEMES = [
  { id: 'classic', deck: 'parlor.deck.classic', table: 'parlor.table.baize' },
  { id: 'parchment', deck: 'parlor.deck.parchment', table: 'parlor.table.baize' },
  { id: 'midnight', deck: 'parlor.deck.midnight', table: 'parlor.table.midnight' },
  { id: 'gilded', deck: 'parlor.deck.gilded', table: 'parlor.table.baize' },
];

// Parlor Lab values (site/js/lab.js): ?lab=1 / ?lab=0, motion numbers, CSS overrides.
applyLab();

let settings = P.settings.load();

export function getSettings() { return settings; }

export function setSettings(next) {
  const was = settings.sound || {};
  settings = P.settings.validate(next).settings;
  const now = settings.sound || {};
  P.settings.save(settings);
  applyAll();
  // Turning sound on or changing the volume plays a card going home, so the player hears the level.
  if (now.on && (!was.on || now.volume !== was.volume)) sound('home', { rank: 8 });
  return settings;
}

/** Settings → Fill the screen. The big screen of a shared table (shared.js) always does. */
const filled = () => !!settings.appearance.fillScreen || !!sharedTable()?.big;

// The design system applies its own settings; the app's extra appearance rows are applied here.
function applyAll() {
  const ink = !!settings.appearance.ink;
  document.documentElement.toggleAttribute('data-ink', ink);
  // E-ink smears moving pictures, so E-ink mode also means Reduce motion unless that's set to Off.
  // …but moves still show as a few held frames (motion.js inkSteps), unless Reduce motion is set On.
  document.documentElement.toggleAttribute('data-ink-steps', ink && settings.appearance.reduceMotion === 'system');
  const easy = !!settings.appearance.easyRead;
  document.documentElement.toggleAttribute('data-easy', easy);
  const shown = { ...settings.appearance };
  if (ink && shown.reduceMotion === 'system') shown.reduceMotion = 'on';
  if (easy) shown.cardStyle = 'large-index';
  P.settings.apply({ ...settings, appearance: shown });
  document.documentElement.toggleAttribute('data-fill', filled());
  applySide();
  const low = settings.appearance.tablePosition === 'low';
  document.documentElement.setAttribute('data-bar', low || settings.appearance.barPosition === 'bottom' ? 'bottom' : 'top');
  document.documentElement.setAttribute('data-table-pos', low ? 'low' : 'top');
  document.documentElement.toggleAttribute('data-rank-colors', !!settings.appearance.rankColors);
  configureSound(settings.sound);
  applyPackSounds(settings);
  requestAnimationFrame(keepOffTop);
}

// Side rail (app.css → html[data-side]): a phone on its side always; with Fill the screen, any screen wider than 3:2 (an iPad on its side runs out of width first, so it keeps the bar on top).
const PHONE_SIDE = matchMedia('(orientation: landscape) and (max-height: 500px)'), WIDE = matchMedia('(min-aspect-ratio: 3/2)');
function applySide() {
  document.documentElement.toggleAttribute('data-side', PHONE_SIDE.matches || (filled() && WIDE.matches));
}
addEventListener('resize', applySide); // before the table's own resize listener measures (boot.js loads first)

// E-ink mode is for e-ink readers, and some of their browsers run pull-to-refresh themselves, which
// no touch cancelling reaches (trackpad.js, table.js). They only offer it with the page at the very top,
// so on a game page keep it 1px down (app.css makes the game 1px taller than the screen).
function keepOffTop() {
  if (scrollY < 1 && document.documentElement.hasAttribute('data-ink') && document.querySelector('.pa-game')) scrollTo(0, 1);
}
for (const type of ['scroll', 'resize', 'touchstart']) addEventListener(type, keepOffTop, { passive: true, capture: true });

// Packs added on this device (site/js/packs.js) join the theme picker after the built-in ones.
function syncUserThemes() {
  for (let i = THEMES.length - 1; i >= 0; i--) if (THEMES[i].user) THEMES.splice(i, 1);
  for (const p of userPacks()) THEMES.push({ id: p.id, name: p.name, deck: p.deck, table: p.table, user: true });
}

/**
 * @param {string} root relative path from the page to the site root, e.g. './' or '../'
 */
export async function boot(root) {
  applyAll();
  await loadCopy(root);
  localizeDesignSystem(P);
  NEXT_CARDS.label = t('settingsRows.nextCards');
  NEXT_CARDS.help = t('settingsRows.nextCardsHelp');
  BAR_POSITION.label = t('settingsRows.barPosition');
  BAR_POSITION.help = t('settingsRows.barPositionHelp');
  BAR_POSITION.options = [['top', t('settingsRows.barTop')], ['bottom', t('settingsRows.barBottom')]];
  TABLE_POSITION.label = t('settingsRows.tablePosition');
  TABLE_POSITION.help = t('settingsRows.tablePositionHelp');
  TABLE_POSITION.options = [['top', t('settingsRows.tableTop')], ['low', t('settingsRows.tableLow')]];
  KLONDIKE.title = t('settingsRows.klondikeGroup');
  Object.assign(KLONDIKE.rows[0], { label: t('settingsRows.klondikeDraw'), help: t('settingsRows.klondikeDrawHelp'), options: [[1, t('settingsRows.drawOne')], [3, t('settingsRows.drawThree')]] });
  SPIDER.title = t('settingsRows.spiderGroup');
  Object.assign(SPIDER.rows[0], { label: t('settingsRows.spiderSuits'), help: t('settingsRows.spiderSuitsHelp') });
  SOUND.title = t('settingsRows.soundGroup');
  Object.assign(SOUND.rows[0], { label: t('settingsRows.soundOn'), help: t('settingsRows.soundOnHelp') });
  Object.assign(SOUND.rows[1], { label: t('settingsRows.soundVolume'), options: [[1, t('settingsRows.volumeQuiet')], [2, t('settingsRows.volumeMedium')], [3, t('settingsRows.volumeLoud')]] });
  for (const row of [HOVER_CLICK, HOVER_WAIT, HOVER_KEY, RIGHT_CLICK]) {
    row.label = t('settingsRows.' + row.key); row.help = t('settingsRows.' + row.key + 'Help');
    row.options = row.options.map(([v]) => [v, t(`settingsRows.${row.key}_${v}`)]);
  }
  for (const row of [INK, EASY, FILL, RANK_COLORS, WIN_ANIMATION, TRACKPAD]) { row.label = t('settingsRows.' + row.key); row.help = t('settingsRows.' + row.key + 'Help'); }
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => P.settings.apply(settings));

  await Promise.all(PACKS.map(async (f) => {
    try {
      const res = await fetch(root + 'content/packs/' + f);
      if (res.ok) P.defs.register(await res.json());
    } catch { /* offline before first cache: built-ins still work */ }
  }));
  await loadPacks();
  syncUserThemes();
  onPacksChange(() => { syncUserThemes(); applyAll(); });
  applyAll(); // again, now that pack decks/tables exist
  offerPackFromAddress(); // ?pack=<link> offers that pack (no wait: the page carries on)
  if (recorderOn()) showRecorder();
  initDwell(() => settings.play); // hover to click: idle until Settings → Hover to click turns it on

  initPWA(root);
  track('page_view', {
    ref: new URLSearchParams(location.search).get('ref') || new URLSearchParams(location.search).get('source') || null,
    display_mode: matchMedia('(display-mode: standalone)').matches ? 'standalone' : 'browser',
  });
  return settings;
}
