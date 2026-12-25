import { boot, P, getSettings } from './boot.js';
import { mountGame } from './table.js';
import { randomDeal } from './engine.js';
import { read, write, formatTime, recordStats, markPlayed, persist } from './store.js';
import { t } from './strings.js';
import { labActive } from './lab.js';
import { sharedTable } from './shared.js';
import { setLoudness } from './sound.js';

await boot('../');
// Games played with Lab values applied never count toward stats (site/js/lab.js).
const countStats = (key, r) => (labActive() ? (read(key, null) || { played: 0, won: 0, streak: 0, best: null }) : recordStats(key, r));

// Played on several screens at once (shared.js): nothing about it is saved or counted here.
const shared = sharedTable();

const params = new URLSearchParams(location.search);
if (params.get('deal') === 'daily') location.replace('../daily/#play');

const rulesId = P.defs.get(params.get('rules') || '') ? params.get('rules') : 'parlor.rules.freecell';
const isClassic = rulesId === 'parlor.rules.freecell';
const storageKey = isClassic ? 'parlor.game.freecell' : 'parlor.game.' + rulesId;
const statsKey = 'parlor.stats.' + (isClassic ? 'freecell' : rulesId);
const lastKey = 'parlor.lastDeal.' + rulesId;
const name = P.defs.get(rulesId).name;

function pickDeal() {
  const mode = getSettings().freecell.deal;
  if (mode === 'ascending') return Math.min(32000, (read(lastKey, 0) || 0) + 1);
  return randomDeal();
}

const asked = parseInt(params.get('deal'), 10);
const saved = shared ? null : read(storageKey);
const firstDeal = shared?.start?.deal ? shared.start.deal : asked > 0 ? asked : (saved && saved.moves?.length && !saved.won ? saved.deal : pickDeal());

function setUrl(deal) {
  if (shared) return;
  const u = new URL(location.href);
  u.searchParams.set('deal', deal);
  history.replaceState(null, '', u);
}

const host = document.getElementById('game');
const ctl = mountGame(host, {
  rulesId, deal: firstDeal, title: name, storageKey: shared ? null : storageKey,
  restartInMenu: true, // Restart in the bar, the menu and No more moves, as in the Daily
  onStart: () => shared || markPlayed(statsKey),
  onWin: showWin,
  onChange: shared && ((game) => { closeWin?.(); shared.changed(game); }),
  onHold: shared && ((cards) => shared.held(cards)),
  onDealt: () => closeWin?.(),
  onNewGame: () => newGame(true),
  menu: () => [
    { label: t('common.newGame'), onClick: () => newGame(), primary: true },
    { label: t('freecell.chooseDeal'), onClick: chooseDeal },
    shared ? null : { label: t('common.allGames'), onClick: () => confirmLeave(() => { location.href = '../'; }, true) },
  ],
});
let closeWin = null; // closes the win screen while one is open on a shared table
if (shared) {
  if (shared.start) ctl.follow(shared.start);
  shared.ready({ now: ctl.now, follow: ctl.follow, point: ctl.point, loudness: setLoudness });
} else write(lastKey, firstDeal);
setUrl(firstDeal);

function start(deal) {
  if (!shared) write(lastKey, deal);
  ctl.newDeal(deal);
  setUrl(deal);
}

function confirmLeave(then, keep) {
  // Leaving to the launcher keeps the game saved, so no confirmation is needed.
  if (keep || !ctl.inProgress || !getSettings().play.confirmNewGame) return then();
  let close;
  close = P.openSheet(P.Sheet({
    title: t('freecell.leaveTitle'),
    children: [Object.assign(document.createElement('p'), { className: 'pl-p', textContent: t(shared ? 'freecell.leaveSharedBody' : 'freecell.leaveBody') })],
    footer: [
      P.Button({ label: t('freecell.leave'), variant: 'primary', onClick: () => { close(); if (!shared) countStats(statsKey, { won: false }); then(); } }),
      P.Button({ label: t('freecell.keepPlaying'), onClick: () => close() }),
    ],
    onClose: () => close(),
  }));
}

function newGame(skipConfirm) {
  if (skipConfirm) { if (ctl.inProgress && !shared) countStats(statsKey, { won: false }); return start(pickDeal()); }
  confirmLeave(() => start(pickDeal()));
}

function chooseDeal() {
  let close;
  const input = Object.assign(document.createElement('input'), { type: 'number', min: 1, max: 1000000, inputMode: 'numeric', value: ctl.deal, className: 'pa-input' });
  input.setAttribute('aria-label', t('freecell.chooseLabel'));
  Object.assign(input.style, { width: '100%', minHeight: '44px', font: '600 18px var(--font-ui)', padding: '0 12px', borderRadius: '10px', border: '1px solid var(--line)', background: 'var(--surface)', color: 'var(--ink)' });
  const go = () => { const n = parseInt(input.value, 10); if (n > 0) { close(); confirmLeave(() => start(n)); } };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  close = P.openSheet(P.Sheet({
    title: t('freecell.chooseTitle'),
    children: [Object.assign(document.createElement('p'), { className: 'pl-p', textContent: t('freecell.chooseBody') }), input],
    footer: [P.Button({ label: t('freecell.deal'), variant: 'primary', onClick: go })],
    onClose: () => close(),
  }));
  input.select();
}

function showWin(result) {
  if (shared) return showSharedWin(result);
  const s = countStats(statsKey, { won: true, time: result.time });
  persist();
  let close;
  close = P.openSheet(P.WinDialog({
    title: t('freecell.winTitle'),
    deal: result.deal,
    time: formatTime(result.time),
    moves: result.moves,
    newBest: s.newBest && s.won > 1,
    best: formatTime(s.best),
    streak: s.streak,
    winRate: Math.round((100 * s.won) / Math.max(s.played, s.won)) + '%',
    onDealAgain: () => { close(); start(pickDeal()); },
    onReplay: () => { close(); ctl.restart(); },
    onHome: () => { location.href = '../'; },
  }));
}

/** Everybody at the table solved it together. */
function showSharedWin(result) {
  if (shared.won()) return;
  const close = P.openSheet(P.WinDialog({
    title: t('freecell.winTitle'),
    deal: result.deal,
    time: formatTime(result.time),
    moves: result.moves,
    stats: [],
    onDealAgain: () => start(pickDeal()),
    onReplay: () => ctl.restart(),
  }));
  closeWin = () => { closeWin = null; close(); };
}
