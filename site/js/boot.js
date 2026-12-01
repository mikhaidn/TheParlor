// Shared start-up for every page: settings, content packs, theme, service worker.
import { initPWA } from './pwa.js';
import { track } from './analytics.js';
import { loadCopy, localizeDesignSystem, t } from './strings.js';
import { applyLab } from './lab.js';

export const P = window.Parlor;

// Settings rows the app adds to the design system's schema (its panel shows them like its own).
// Added before settings load so saved values validate. Labels come from copy/en.json in boot().
const NEXT_CARDS = { key: 'nextCards', label: 'nextCards', type: 'toggle', def: false };
{
  const play = P.settings.schema.find((g) => g.id === 'play');
  if (play && !play.rows.some((r) => r.key === NEXT_CARDS.key)) {
    const at = play.rows.findIndex((r) => r.key === 'hints');
    play.rows.splice(at < 0 ? play.rows.length : at + 1, 0, NEXT_CARDS);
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
  P.settings.apply(settings);
  return settings;
}

/**
 * @param {string} root relative path from the page to the site root, e.g. './' or '../'
 */
export async function boot(root) {
  P.settings.apply(settings);
  await loadCopy(root);
  localizeDesignSystem(P);
  NEXT_CARDS.label = t('settingsRows.nextCards');
  NEXT_CARDS.help = t('settingsRows.nextCardsHelp');
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => P.settings.apply(settings));

  await Promise.all(FREE_PACKS.map(async (f) => {
    try {
      const res = await fetch(root + 'content/packs/' + f);
      if (res.ok) P.defs.register(await res.json());
    } catch { /* offline before first cache: built-ins still work */ }
  }));
  P.settings.apply(settings); // again, now that pack decks/tables exist

  initPWA(root);
  track('page_view', {
    ref: new URLSearchParams(location.search).get('ref') || new URLSearchParams(location.search).get('source') || null,
    display_mode: matchMedia('(display-mode: standalone)').matches ? 'standalone' : 'browser',
  });
  return settings;
}
