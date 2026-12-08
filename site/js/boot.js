// Shared start-up for every page: settings, content packs, theme, service worker.
import { initPWA } from './pwa.js';
import { track } from './analytics.js';
import { loadCopy, localizeDesignSystem, t } from './strings.js';
import { applyLab } from './lab.js';

export const P = window.Parlor;

// Settings rows the app adds to the design system's schema (its panel shows them like its own).
// Added before settings load so saved values validate. Labels come from copy/en.json in boot().
const NEXT_CARDS = { key: 'nextCards', label: 'nextCards', type: 'toggle', def: false };
// Game bar at the top or the bottom of the table (like a phone browser's address bar).
const BAR_POSITION = { key: 'barPosition', label: 'barPosition', type: 'choice', options: [['top', 'top'], ['bottom', 'bottom']], def: 'top' };
const ADDED_ROWS = [['play', NEXT_CARDS, 'hints'], ['appearance', BAR_POSITION, 'cardSize']];
for (const [group, row, after] of ADDED_ROWS) {
  const g = P.settings.schema.find((x) => x.id === group);
  if (g && !g.rows.some((r) => r.key === row.key)) {
    const at = g.rows.findIndex((r) => r.key === after);
    g.rows.splice(at < 0 ? g.rows.length : at + 1, 0, row);
  }
}

// Packs anyone can use. Paid and earned packs need an ownership check (store or
// achievements) before they're registered — see design/system/content-model.md.
const FREE_PACKS = ['parchment.pack.json', 'bakers-game.pack.json'];

// Parlor Lab values (site/js/lab.js): ?lab=1 / ?lab=0, motion numbers, CSS overrides.
applyLab();

let settings = P.settings.load();

export function getSettings() { return settings; }

export function setSettings(next) {
  settings = P.settings.validate(next).settings;
  P.settings.save(settings);
  applyAll();
  return settings;
}

// The design system applies its own settings; the app's extra appearance rows are applied here.
function applyAll() {
  P.settings.apply(settings);
  document.documentElement.setAttribute('data-bar', settings.appearance.barPosition === 'bottom' ? 'bottom' : 'top');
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
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => P.settings.apply(settings));

  await Promise.all(FREE_PACKS.map(async (f) => {
    try {
      const res = await fetch(root + 'content/packs/' + f);
      if (res.ok) P.defs.register(await res.json());
    } catch { /* offline before first cache: built-ins still work */ }
  }));
  applyAll(); // again, now that pack decks/tables exist

  initPWA(root);
  track('page_view', {
    ref: new URLSearchParams(location.search).get('ref') || new URLSearchParams(location.search).get('source') || null,
    display_mode: matchMedia('(display-mode: standalone)').matches ? 'standalone' : 'browser',
  });
  return settings;
}
