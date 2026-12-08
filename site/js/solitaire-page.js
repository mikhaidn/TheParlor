// Klondike, Spider, TriPeaks and Pyramid pages (site/<game>/): which game comes from <body data-game>.
// Numbered deals like FreeCell (?deal=N), a saved game that survives reloads, stats per game.
// The Settings option (Klondike draw, Spider suits) applies from the next new game.
import { boot, P, getSettings } from './boot.js';
import { mountGame } from './table.js';
import { solitaireRules, isSolitaire } from './solitaire.js';
import { read, write, formatTime, recordStats, markPlayed, persist } from './store.js';
import { t } from './strings.js';
import { labActive } from './lab.js';

await boot('../');
const GAMES = ['klondike', 'spider', 'tripeaks', 'pyramid'];
const GAME = GAMES.includes(document.body.dataset.game) ? document.body.dataset.game : 'klondike';
const countStats = (key, r) => (labActive() ? (read(key, null) || { played: 0, won: 0, streak: 0, best: null }) : recordStats(key, r));

const storageKey = 'parlor.game.' + GAME;
const statsKey = 'parlor.stats.' + GAME;
const lastKey = 'parlor.lastDeal.' + GAME;
const MAX_DEAL = 1000000;
const name = t('games.' + GAME);

const rulesNow = () => (GAME === 'tripeaks' || GAME === 'pyramid' ? 'parlor.rules.' + GAME
  : solitaireRules(GAME, GAME === 'klondike' ? getSettings().klondike?.draw : getSettings().spider?.suits));
const knownRules = (id) => (GAME === 'tripeaks' || GAME === 'pyramid' ? id === rulesNow() : isSolitaire(id));
const randomDeal = () => 1 + Math.floor(Math.random() * MAX_DEAL);

const params = new URLSearchParams(location.search);
const asked = parseInt(params.get('deal'), 10);
const saved = read(storageKey);
const resuming = !(asked > 0) && saved && saved.moves?.length && !saved.won && knownRules(saved.rulesId);
const firstDeal = asked > 0 ? Math.min(asked, MAX_DEAL) : resuming ? saved.deal : randomDeal();
const firstRules = resuming ? saved.rulesId : rulesNow();

function setUrl(deal) {
  const u = new URL(location.href);
  u.searchParams.set('deal', deal);
  history.replaceState(null, '', u);
}

const host = document.getElementById('game');
const ctl = mountGame(host, {
  rulesId: firstRules, deal: firstDeal, title: name, storageKey,
  onStart: () => markPlayed(statsKey),
  onWin: showWin,
  onNewGame: () => newGame(true),
  menu: () => [
    { label: t('common.newGame'), onClick: () => newGame(), primary: true },
    { label: t('freecell.restart'), onClick: () => confirmLeave(() => ctl.newDeal(ctl.deal, ctl.rulesId)) },
    { label: t('freecell.chooseDeal'), onClick: chooseDeal },
    { label: t('common.allGames'), onClick: () => confirmLeave(() => { location.href = '../'; }, true) },
  ],
});
write(lastKey, firstDeal);
setUrl(firstDeal);

function start(deal) {
  write(lastKey, deal);
  ctl.newDeal(deal, rulesNow());
  setUrl(deal);
}

function confirmLeave(then, keep) {
  if (keep || !ctl.inProgress || !getSettings().play.confirmNewGame) return then();
  let close;
  close = P.openSheet(P.Sheet({
    title: t('freecell.leaveTitle'),
    children: [Object.assign(document.createElement('p'), { className: 'pl-p', textContent: t('freecell.leaveBody') })],
    footer: [
      P.Button({ label: t('freecell.leave'), variant: 'primary', onClick: () => { close(); countStats(statsKey, { won: false }); then(); } }),
      P.Button({ label: t('freecell.keepPlaying'), onClick: () => close() }),
    ],
    onClose: () => close(),
  }));
}

function newGame(skipConfirm) {
  if (skipConfirm) { if (ctl.inProgress) countStats(statsKey, { won: false }); return start(randomDeal()); }
  confirmLeave(() => start(randomDeal()));
}

function chooseDeal() {
  let close;
  const input = Object.assign(document.createElement('input'), { type: 'number', min: 1, max: MAX_DEAL, inputMode: 'numeric', value: ctl.deal, className: 'pa-input' });
  input.setAttribute('aria-label', t('freecell.chooseLabel'));
  Object.assign(input.style, { width: '100%', minHeight: '44px', font: '600 18px var(--font-ui)', padding: '0 12px', borderRadius: '10px', border: '1px solid var(--line)', background: 'var(--surface)', color: 'var(--ink)' });
  const go = () => { const n = parseInt(input.value, 10); if (n > 0) { close(); confirmLeave(() => start(Math.min(n, MAX_DEAL))); } };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  close = P.openSheet(P.Sheet({
    title: t('freecell.chooseTitle'),
    children: [Object.assign(document.createElement('p'), { className: 'pl-p', textContent: t('solitaire.chooseBody') }), input],
    footer: [P.Button({ label: t('freecell.deal'), variant: 'primary', onClick: go })],
    onClose: () => close(),
  }));
  input.select();
}

function showWin(result) {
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
    onDealAgain: () => { close(); start(randomDeal()); },
    onReplay: () => { close(); ctl.newDeal(ctl.deal, ctl.rulesId); },
    onHome: () => { location.href = '../'; },
  }));
}
