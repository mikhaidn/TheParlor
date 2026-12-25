// The playable table: renders Parlor.FreeCellTable from engine state and turns
// pointer (mouse / touch / pen) and keyboard input into moves.
//
// Input model (design/system/pwa.md §6):
//  - tap a card to select it (brass ring), tap a destination to move it
//  - drag a card or run and drop it anywhere over a pile
//  - double-tap / double-click sends a card to its foundation
//  - keyboard: arrows move between piles, Enter/Space picks up and drops,
//    U undo, H hint, Esc clears the selection

import { createEngine, rankN, cardId } from './engine.js';
import { read, write, remove, formatTime } from './store.js';
import { P, getSettings, setSettings, THEMES } from './boot.js';
import { cascade } from './celebrate.js';
import { sound } from './sound.js';
import { addPackTile, makeYourOwn, useToast } from './pack-screens.js';
import { organise } from './settings-home.js';
import { statsGroup } from './stats-file.js';
import { t, tp, dsText, localize } from './strings.js';
import { attachTrackpad } from './trackpad.js';
import { reloadApp } from './pwa.js';
import { note, setContext } from './recorder.js';
import { addDwellTarget } from './dwell.js';
import { encode as encodeReplay } from './replay-code.js';
import { MOTION, springEase, reduceMotion, inkSteps, INK_MS, inkEase } from './motion.js';
import { packMoves, unpackMoves } from './shared.js';
import { tune, labActive, labState, isLabPage } from './lab.js';

// Drag threshold, double-tap window and drop rule are Parlor Lab tunables (site/js/lab.js).

const PAD_MIN = 160; // the trackpad's smallest height; it grows to fill the free felt
const LOW_TOP = 0.36; // Table position Low: where the top row of cards starts, as a share of the screen height

/**
 * Squared piles draw their top two cards, so the card underneath is already there whenever the top
 * one moves (glides home, is dragged away, is undone). A pile drawn as its top card alone looks empty
 * for the length of every such move. The design system draws fan "none" zones as one card, so this
 * returns the layout with those zones as piles; app.css squares them (.pl-zone-foundation etc.).
 */
const STACKED = new Map();
const SQUARED = ['foundation', 'waste'];
export function stackedLayout(id) {
  if (!id) return id;
  if (STACKED.has(id)) return STACKED.get(id);
  const L = P.defs.get(id);
  if (!L) return id;
  const out = { ...L, id: L.id + '.stacked', zones: L.zones.map((z) => (SQUARED.includes(z.kind) && (z.fan || 'none') === 'none' ? { ...z, fan: 'down' } : z)) };
  STACKED.set(id, out);
  return out;
}
/** The top two cards of a pile (for squared piles). */
export const topTwo = (p) => p.slice(-2);

let toastEl, toastTimer;
/** A short message at the bottom of the screen. action: { label, onClick } adds a button (e.g. Undo). */
export function toast(msg, action) {
  note('toast', JSON.stringify(msg));
  if (!toastEl) {
    toastEl = document.createElement('div');
    toastEl.className = 'pa-toast';
    toastEl.setAttribute('role', 'status');
    toastEl.setAttribute('aria-live', 'polite');
    document.body.appendChild(toastEl);
  }
  const text = document.createElement('span');
  text.textContent = msg;
  toastEl.replaceChildren(text);
  toastEl.classList.toggle('has-action', !!action);
  if (action) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'pa-toast-action'; b.textContent = action.label;
    b.addEventListener('click', () => { hideToast(); action.onClick(); });
    toastEl.appendChild(b);
  }
  toastEl.classList.add('is-on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, action ? 5000 : 2200);
}
export function hideToast() {
  if (!toastEl) return;
  toastEl.classList.remove('is-on');
  toastEl.querySelector('.pa-toast-action')?.remove(); // a hidden toast must not leave a second "Undo" around
  clearTimeout(toastTimer);
}

/** Why a move can't be made, for the toast: the app's own words or the design system's. */
function reasonText(r) { return (r && r.reasonKey ? t(r.reasonKey) : dsText(r && r.reason)) || t('table.cantMove'); }

function btn(label, onClick, variant = 'quiet') { return P.Button({ label, variant, onClick }); }
function para(text) { const p = document.createElement('p'); p.className = 'pl-p'; p.textContent = text; return p; }

// fitHeight: columns of FIT_CARDS always fit; fans (share of a card's width) as the design system draws them,
// and the least that still shows a whole corner (Large index has a bigger corner, so a bigger fan).
const ROOMY_GAP = 12; // px between columns when the width isn't what limits the cards (fitHeight)
const FIT_CARDS = 8, FANS = { classic: [0.36, 0.24], 'large-index': [0.5, 0.46], easy: [0.66, 0.62] };

export function menuSheet(title, items, top = null) {
  let close;
  const list = document.createElement('div');
  list.className = 'pa-menu';
  if (top) list.appendChild(top);
  items.filter(Boolean).forEach((it) => {
    const b = btn(it.label, () => { close(); it.onClick(); }, it.primary ? 'primary' : 'quiet');
    if (it.help) {
      const title = document.createElement('span'), sub = document.createElement('span');
      title.textContent = it.label;
      sub.className = 'pa-menu-sub'; sub.textContent = it.help;
      b.classList.add('pa-menu-rich'); b.replaceChildren(title, sub);
    }
    list.appendChild(b);
  });
  const sheet = P.Sheet({ title, children: [list], onClose: () => close() });
  close = P.openSheet(sheet);
  return close;
}

export function openSettings(onChange) {
  let close, nav = null;
  const panel = P.SettingsPanel({
    settings: getSettings(),
    onChange: (next) => {
      // The panel doesn't show deck and table (the theme picker below sets them), so keep the current ones.
      const cur = getSettings().appearance;
      setSettings({ ...next, appearance: { ...next.appearance, deck: cur.deck, table: cur.table } });
      syncHoverRows();
      nav && nav.refresh();
      onChange && onChange();
    },
    onClose: () => close(),
  });
  // Hover wait and click key only matter while Hover to click is on (and the wait only when resting clicks).
  function syncHoverRows() {
    const m = getSettings().play.hoverClick;
    const row = (k) => panel.querySelector('#pl-set-play-' + k)?.closest('.pl-set-row');
    const wait = row('hoverWait'), key = row('hoverKey');
    if (wait) wait.hidden = m !== 'on';
    if (key) key.hidden = m === 'off';
    const vol = panel.querySelector('#pl-set-sound-volume')?.closest('.pl-set-row');
    if (vol) vol.hidden = !getSettings().sound?.on;
  }
  syncHoverRows();
  // Questions, quick switches and short section pages (settings-home.js); every row is still there.
  nav = organise(panel, { themes: () => themeGroup(onChange), extra: [statsGroup(P)] });
  addDone(panel, () => close());
  close = P.openSheet(panel);
}

/** A clear way out at the bottom of a long sheet: "Done" (changes save as they're made). */
function addDone(sheet, onDone) {
  const foot = document.createElement('footer');
  foot.className = 'pl-sheet-foot pa-sheet-done';
  foot.appendChild(P.Button({ label: t('common.done'), variant: 'primary', onClick: onDone }));
  sheet.appendChild(foot);
}

/** Settings → Theme packs: one tap dresses the cards and the felt. */
function themeGroup(onChange) {
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const group = el('div', 'pl-set-group pa-theme-group');
  group.appendChild(el('h3', 'pl-h3', t('settingsRows.themesTitle')));
  group.appendChild(el('p', 'pl-set-help', t('settingsRows.themesHelp')));
  const grid = el('div', 'pa-themes');
  const buttons = [];
  const mark = () => {
    const a = getSettings().appearance;
    buttons.forEach(({ b, th, check }) => {
      const on = a.deck === th.deck && a.table === th.table;
      b.setAttribute('aria-pressed', String(on));
      check.textContent = on ? t('settingsRows.themeInUse') : '';
    });
  };
  for (const th of THEMES) {
    if (!P.defs.get(th.deck) || !P.defs.get(th.table)) continue;
    const b = el('button', 'pa-theme'); b.type = 'button';
    const art = el('span', 'pa-theme-art');
    art.append(P.PlayingCard({ rank: 'A', suit: 'spades', size: 40 }), P.PlayingCard({ rank: 'K', suit: 'hearts', size: 40 }), P.PlayingCard({ faceDown: true, size: 40 }));
    P.defs.use(art, { deck: th.deck, table: th.table });
    art.setAttribute('aria-hidden', 'true');
    const name = el('span', 'pa-theme-name', th.user ? th.name : t('settingsRows.theme.' + th.id));
    const check = el('span', 'pa-theme-check');
    if (th.user) name.appendChild(el('span', 'pa-theme-yours', t('packs.ui.yoursTag')));
    name.appendChild(check);
    b.append(art, name);
    b.addEventListener('click', () => {
      const s = getSettings();
      setSettings({ ...s, appearance: { ...s.appearance, deck: th.deck, table: th.table } });
      mark();
      onChange && onChange();
    });
    buttons.push({ b, th, check });
    grid.appendChild(b);
  }
  mark();
  // Packs you can add (pack-screens.js): an "Add a pack" tile, then "Make your own".
  const changed = () => { group.replaceWith(themeGroup(onChange)); onChange && onChange(); };
  grid.appendChild(addPackTile(changed));
  group.appendChild(grid);
  group.appendChild(makeYourOwn(changed));
  return group;
}

/** Setting "Rank colors": every face-up card gets data-rank, which app.css tints (ace to king). */
export function markRanks(root) {
  // Always marked: Rank colors tints by it (only while on), and pack court pictures find J/Q/K by it.
  root.querySelectorAll('.pl-card:not(.pl-down)').forEach((el) => {
    const r = el.querySelector('.pl-rank');
    if (r) el.dataset.rank = r.textContent.trim();
  });
}

export function openRules(game = 'freecell') {
  let close;
  if (['klondike', 'spider', 'tripeaks', 'pyramid'].includes(game)) {
    // The design system's rules sheet covers FreeCell; these two come from en.json (rules.*).
    const sec = (key) => {
      const d = document.createElement('div'); d.className = 'pl-rules-sec';
      const h = document.createElement('h3'); h.className = 'pl-h3'; h.textContent = t(`rules.${game}.${key}Title`);
      d.append(h, para(t(`rules.${game}.${key}`)));
      return d;
    };
    const keys = game === 'spider' ? ['goal', 'build', 'empty', 'stock', 'suits'] : ['goal', 'build', 'empty', 'stock'];
    const sheet = P.Sheet({ title: t(`rules.${game}.title`), className: 'pl-rules', children: keys.map(sec), onClose: () => close() });
    addDone(sheet, () => close());
    close = P.openSheet(sheet);
    return;
  }
  // The rules sheet's text is the design system's; strings.js translates it as the sheet opens.
  const sheet = P.RulesSheet({ game, onClose: () => close() });
  addDone(sheet, () => close());
  close = P.openSheet(sheet);
}

/**
 * @param {HTMLElement} host
 * @param {object} o
 *   rulesId, deal, title, dealLabel, storageKey, resume,
 *   onStart(), onWin(result), onLeave(), menu(ctl) → [{label,onClick}], onNewGame()
 *   daily: Daily number, written into the replay code (null for numbered deals)
 *   restartInMenu: "Restart" in the game bar and "Restart deal" first in the menu (one tap,
 *                  undoable from the toast, clock keeps running)
 *   startLog: an action log to play out on load (Play from here in a replay)
 *   onChange(game), onHold(cards), onDealt(): for a table on several screens (site/js/shared.js):
 *                  something changed here, cards were picked up here, a new deal came from elsewhere
 *
 * Besides moves[] (what's on the board, auto-moves included), the table keeps an
 * append-only action log for the replay code (site/js/replay-code.js):
 *   { m: [from, index, to] } a player move · 'u' undo · 'r' restart · { a: mode } auto-move setting changed
 */
export function mountGame(host, o) {
  let engine = createEngine(P, o.rulesId);
  let deal = o.deal;
  let moves = [], undos = 0, elapsed = 0, runningSince = null, won = false;
  let log = [], restarts = [], mode0 = null, mode = null;
  let state, selection = null, hint = null, hintTimer = null;
  let press = null, lastTap = { t: 0, pid: null };
  let timeEl = null, tick = null, focusPid = null;

  host.classList.add('pa-game');
  // The input recorder (Lab) describes this game when it copies a log: enough to replay it exactly.
  setContext(() => ({
    rulesId: engine.rulesId, deal,
    moves: moves.map((m) => [m.from, m.index, m.to, m.auto ? 1 : 0]),
    settings: getSettings(), lab: labState().v,
  }));

  // Setting "Trackpad": a pad under the table steers a cursor over it (site/js/trackpad.js). The pad
  // element and its listeners live as long as the game; each render puts it back under the board.
  const pad = o.noTrackpad ? null : document.createElement('div');
  let trackpad = null;
  if (pad) {
    pad.className = 'pa-trackpad';
    pad.setAttribute('aria-label', t('lab.trackpad.label'));
    pad.appendChild(Object.assign(document.createElement('span'), { textContent: t('lab.trackpad.help') }));
  }
  // Trackpad as a controller (design canvas → T1): the game bar's buttons move into the pad as big
  // thumb buttons, and the bar keeps the title, time and moves. The thumb never leaves the pad.
  const padBtns = pad ? Object.assign(document.createElement('div'), { className: 'pa-pad-btns' }) : null;
  if (pad) pad.appendChild(padBtns);
  // A phone on its side (app.css): the pad splits into one each side of the cards, steering the same
  // cursor. The second pad only shows then; it holds the right-hand half of the buttons (Hint, Menu),
  // and the first pad hides its own copies of them.
  const pad2 = pad ? Object.assign(document.createElement('div'), { className: 'pa-trackpad pa-pad-side' }) : null;
  const padBtns2 = pad ? Object.assign(document.createElement('div'), { className: 'pa-pad-btns' }) : null;
  if (pad) { pad2.setAttribute('aria-label', t('lab.trackpad.label')); pad2.appendChild(padBtns2); }
  function syncPad(table, actions = []) {
    const on = !!pad && !!getSettings().play.trackpad;
    host.classList.toggle('pa-pad-on', on);
    if (on) {
      const half = Math.floor(actions.length / 2); // Undo (Restart) on the left · Hint, Menu on the right
      const thumb = (a, i) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'pa-pad-btn'; b.textContent = a.label; b.disabled = !!a.disabled;
        b.dataset.half = i < half ? 'l' : 'r';
        b.addEventListener('click', (e) => { e.stopPropagation(); a.onClick(); });
        return b;
      };
      padBtns.replaceChildren(...actions.map(thumb));
      padBtns2.replaceChildren(...actions.map(thumb).filter((b) => b.dataset.half === 'r'));
      table.append(pad, pad2);
      if (!trackpad) trackpad = attachTrackpad(host, [pad, pad2], () => ({ speed: tune('trackpad.speed'), tapClick: tune('trackpad.click') !== 'secondOnly' }));
    } else if (trackpad) { trackpad.destroy(); trackpad = null; }
  }

  // ---------- persistence ----------
  function now() { return elapsed + (runningSince ? performance.now() - runningSince : 0); }
  function save() {
    if (!o.storageKey) return;
    write(o.storageKey, { v: 1, rulesId: engine.rulesId, deal, moves, undos, elapsed: now(), won, log, restarts, mode0, mode });
  }
  function load() {
    const saved = o.resume !== false && o.storageKey ? read(o.storageKey) : null;
    if (saved && saved.v === 1 && saved.deal === deal && saved.rulesId === engine.rulesId && !saved.won) {
      moves = saved.moves || []; undos = saved.undos || 0; elapsed = saved.elapsed || 0;
      restarts = saved.restarts || [];
      // Saves from before the action log: the moves on the board are the whole story.
      log = saved.log || moves.filter((m) => !m.auto).map((m) => ({ m: [m.from, m.index, m.to] }));
      mode0 = saved.mode0 || (moves.length ? getSettings().play.autoMove : null);
      mode = saved.mode || mode0;
    }
    if (!moves.length && o.startLog) playLog(o.startLog);
    state = engine.replay(deal, moves).state;
    if (moves.length && document.visibilityState === 'visible') startClock();
  }

  // ---------- one table on several screens (site/js/shared.js) ----------
  /** News from another screen that came while a card was held here: it waits until the card is put down. */
  let news = null;
  let holds = [], heldHere = '';
  const game = () => ({ deal, moves: packMoves(moves), time: Math.round(now()) });
  const changed = () => o.onChange && o.onChange(game());
  /** The cards somebody has picked up, here or (loc) as a press sees them. */
  const cardsAt = (loc) => (loc && loc.index >= 0 ? engine.pile(state, loc.pile || loc.pid).slice(loc.index).map(cidOf) : []);
  function tellHold() {
    if (!o.onHold) return;
    const cards = cardsAt(press && press.drag ? press.loc : selection);
    if (cards.join() === heldHere) return;
    heldHere = cards.join();
    o.onHold(cards);
  }
  /** Take over a game as another screen has it. False if it can't be one. */
  function take(g) {
    const read = g && unpackMoves(engine, g.deal, g.moves);
    if (!read) return false;
    const picked = cardsAt(selection).join();
    if (g.deal !== deal) { log = []; restarts = []; mode0 = mode = null; won = false; o.onDealt && o.onDealt(); }
    deal = g.deal; moves = read.moves; state = read.state;
    stopClock();
    elapsed = Math.max(0, +g.time || 0);
    if (won && !engine.isWon(state)) won = false;
    if (moves.length && document.visibilityState === 'visible') startClock();
    if (cardsAt(selection).join() !== picked) selection = null;
    clearHint();
    return true;
  }
  function follow(g) {
    if (press) { news = g; return true; }
    const before = moves, was = deal, rects = snapshotRects();
    if (!take(g)) return false;
    const step = deal === was && moves.length > before.length && before.every((m, i) => m.from === moves[i].from && m.index === moves[i].index && m.to === moves[i].to);
    const fresh = step ? moves.slice(before.length) : [];
    const anim = step ? { autos: fresh.filter((m) => m.auto) } : { kind: 'undo' };
    if (step) moveSounds(fresh[0], { autoCards: [] }); else sound(deal === was ? 'undo' : 'shuffle');
    if (engine.isWon(state) && !won) finish(rects, anim);
    else render(rects, anim);
    return true;
  }
  /** Before a held card lands: the news that waited. False if the cards in the hand aren't there any more. */
  function catchUp() {
    if (!news) return true;
    const held = cardsAt(press.loc).join(), g = news;
    news = null;
    if (!take(g)) return true;
    return cardsAt(press.loc).join() === held && !engine.isWon(state);
  }
  /** Rings the cards others have picked up, in their colour and with their name. */
  function markHolds() {
    host.querySelectorAll('.pa-held').forEach((el) => el.classList.remove('pa-held'));
    host.querySelectorAll('.pa-held-name').forEach((el) => el.remove());
    for (const { name, colour, cards } of holds) {
      cards.forEach((cid, i) => {
        const el = host.querySelector(`.pl-board .pl-card[data-cid="${CSS.escape(cid)}"]`);
        if (!el) return;
        el.classList.add('pa-held');
        el.style.setProperty('--who', colour);
        if (i === cards.length - 1) el.appendChild(Object.assign(document.createElement('span'), { className: 'pa-held-name', textContent: name }));
      });
    }
  }

  // ---------- clock ----------
  function startClock() {
    if (runningSince || won) return;
    runningSince = performance.now();
    clearInterval(tick);
    tick = setInterval(() => { if (timeEl) timeEl.textContent = formatTime(now()); }, 500);
  }
  function stopClock() {
    if (runningSince) { elapsed += performance.now() - runningSince; runningSince = null; }
    clearInterval(tick); tick = null;
  }
  function onVisibility() {
    if (document.visibilityState === 'hidden') { stopClock(); save(); }
    else if (moves.length && !won) startClock();
  }
  document.addEventListener('visibilitychange', onVisibility);
  addEventListener('pagehide', save);

  // ---------- rendering ----------
  function displayState() {
    const s = {};
    for (const k of Object.keys(state)) s[k] = state[k].map((p) => p.slice());
    // Foundations show their top two cards, squared (see stackedLayout): Spider shows the king of a finished run.
    s[engine.zones.foundation] = s[engine.zones.foundation].map((p) => (engine.game === 'spider' ? (p.length ? [engine.foundationFace(p)] : []) : topTwo(p)));
    // Klondike's waste shows its top card, or its top three fanned when drawing three.
    if (engine.zones.waste && s[engine.zones.waste]) s[engine.zones.waste] = s[engine.zones.waste].map((p) => p.slice(-engine.wasteShown));
    if (hint && hint.kind === 'stock') {
      const st = s[engine.zones.stock][0];
      if (st.length) st[st.length - 1] = { ...st[st.length - 1], hint: true };
    } else if (hint) {
      const src = s[hint.from.split('.')[0]][+hint.from.split('.')[1]];
      const off = engine.pile(state, hint.from).length - src.length; // the waste shows only its top cards
      if (hint.from.startsWith(engine.zones.foundation)) { /* never a source */ }
      else for (let i = Math.max(0, hint.index - off); i < src.length; i++) src[i] = { ...src[i], hint: true };
      const dst = s[hint.to.split('.')[0]][+hint.to.split('.')[1]];
      if (dst.length) dst[dst.length - 1] = { ...dst[dst.length - 1], hint: true };
    }
    return s;
  }

  function snapshotRects() {
    const rects = new Map();
    host.querySelectorAll('.pl-card[data-cid]').forEach((el) => {
      if (el.style.visibility === 'hidden') return;
      rects.set(el.dataset.cid, el.getBoundingClientRect());
    });
    // Piles too: cards that weren't drawn before a move (under the stock's top card) glide from their pile.
    host.querySelectorAll('.pl-board > [data-pile]').forEach((el) => rects.set('pile:' + el.dataset.pile, el.getBoundingClientRect()));
    return rects;
  }

  /**
   * Glide cards from where they were (rects) to where they are now.
   * anim: { dragged: Set of card labels that were in the drag ghost, tilt (deg) at release,
   *         autos: auto-moves made after this move, in order, kind: 'undo' }
   */
  function animateFrom(rects, anim = {}) {
    const ink = inkSteps();
    if (!rects || (reduceMotion() && !ink)) return;
    const fz = engine.zones.foundation;
    // Cards going home by themselves: the last arrival on each foundation is the one you see.
    // Only a foundation's top card is drawn, so stagger by those, in the order they arrived.
    const last = new Map();
    (anim.autos || []).forEach((a, i) => last.set(a.to, i));
    const homeOrder = new Map([...last.entries()].sort((x, y) => x[1] - y[1]).map(([pile], rank) => [pile, rank]));
    const autoCount = homeOrder.size;
    const stagger = autoCount > 1 ? Math.min(MOTION.autoStagger, MOTION.autoCascadeMax / (autoCount - 1)) : 0;
    const lead = anim.dragged ? MOTION.dropMs * 0.5 : MOTION.tapMs * 0.5;
    const flown = !ink && anim.autoCards && anim.autoCards.length && anim.autoCards.every((c) => c.single) && flyHome(rects, anim, lead);
    host.querySelectorAll('.pl-board .pl-card[data-cid]').forEach((el) => {
      const label = el.dataset.cid;
      const before = rects.get(label) || (anim.srcPile ? rects.get('pile:' + anim.srcPile) : null);
      if (!before) return;
      const after = el.getBoundingClientRect();
      const dx = before.left - after.left, dy = before.top - after.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
      const pile = el.closest('[data-pile]')?.dataset.pile || '';
      let from = `translate(${dx}px, ${dy}px)`, timing;
      if (ink) {
        // E-ink: every moved card, cards going home included, jumps along on the same few beats.
        timing = { duration: INK_MS, easing: inkEase };
      } else if (anim.dragged && anim.dragged.has(label)) {
        from += ` rotate(${(MOTION.restTilt + (anim.tilt || 0)).toFixed(2)}deg)`;
        timing = { duration: MOTION.dropMs, easing: springEase(MOTION.dropOvershoot) };
      } else if (pile.startsWith(fz) && flown) {
        return; // its flying copy shows the way home
      } else if (pile.startsWith(fz) && homeOrder.has(pile)) {
        timing = { duration: MOTION.autoMs, easing: MOTION.autoEase, delay: lead + homeOrder.get(pile) * stagger, fill: 'backwards' };
      } else if (anim.kind === 'undo') {
        timing = { duration: MOTION.undoMs, easing: MOTION.autoEase };
      } else {
        timing = { duration: MOTION.tapMs, easing: 'ease-out' };
      }
      el.animate([{ transform: from, zIndex: 5 }, { transform: 'none', zIndex: 5 }], timing);
    });
  }

  function render(rects, anim) {
    closePop();
    const s = getSettings();
    const stats = [];
    if (s.play.showTimer) stats.push({ label: t('common.time'), value: formatTime(now()) });
    if (s.play.showMoves) stats.push({ label: t('common.moves'), value: moves.length });
    const actions = [
      { label: t('common.undo'), onClick: undo, disabled: (!moves.length && !restarts.length) || won },
      // One tap, no dialog: Undo in the toast brings the game back.
      o.restartInMenu ? { label: t('table.restartShort'), onClick: restartDeal, disabled: !moves.length || won } : null,
      s.play.hints ? { label: t('common.hint'), onClick: showHint, disabled: won } : null,
      { label: t('common.menu'), onClick: openMenu },
    ].filter(Boolean);

    const shown = displayState();
    const tableProps = {
      layout: stackedLayout(engine.rules.layout),
      state: shown,
      selection: selection ? { pile: selection.pile, index: selection.index } : null,
      hint: hint ? (hint.kind === 'stock' ? hint.from : hint.to) : null,
      leftHanded: s.play.leftHanded,
      cardSize: s.appearance.cardSize,
      bar: { game: o.title || engine.name, deal: (o.dealLabel || t('table.dealLabel', { deal })) + (labActive() && !isLabPage() ? ' · ' + t('lab.chip') : ''), stats, actions },
    };
    const table = engine.free ? freeTable(tableProps) : P.FreeCellTable(tableProps);
    // Redrawing swaps the whole table; on iPhone that could jump a scrolled page back to the top.
    const keepY = scrollY;
    host.replaceChildren(table);
    localize(table);
    timeEl = null;
    table.querySelectorAll('.pl-stat').forEach((st) => {
      if (st.querySelector('.pl-stat-label')?.textContent === t('common.time')) timeEl = st.querySelector('.pl-stat-value');
    });
    table.querySelectorAll('[data-pile]').forEach((el) => {
      el.tabIndex = 0;
      if (el.classList.contains('pl-pile') && el.dataset.pile.startsWith(engine.zones.foundation + '.')) el.removeAttribute('aria-label'); // named below, in en.json words
      if (!el.getAttribute('aria-label')) { const [z, i] = el.dataset.pile.split('.'); el.setAttribute('aria-label', t('table.pile.' + z, { n: +i + 1 })); }
    });
    tagCards(table, shown);
    if (engine.game === 'klondike') table.querySelector(`[data-pile="${engine.zones.waste}.0"]`)?.setAttribute('data-fan', engine.draw === 3 ? 'fan' : 'stack');
    if (s.play.nextCards && engine.nextCards !== false) markNextCards(table);
    markRanks(table);
    if (focusPid) host.querySelector(`[data-pile="${focusPid}"]`)?.focus({ preventScroll: true });
    if (scrollY !== keepY) scrollTo(0, keepY);
    markStock(table);
    syncPad(table, actions);
    placeBoard();
    trackpad?.refresh();
    animateFrom(rects, anim);
    if (hint) requestAnimationFrame(drawHint); else { hintLayer?.remove(); hintLayer = null; }
    markHolds(); tellHold();
  }

  /**
   * Setting "Table position: Low": the cards start about a third of the way down the screen and the
   * bar sits at the bottom. When the columns grow long enough to reach the bar, the board moves up
   * just enough to fit, so nothing goes under the bar or off the screen.
   */
  function placeBoard() {
    const board = host.querySelector('.pl-board');
    if (!board) return;
    board.style.marginTop = '';
    fitHeight(board);
    clearPad(board);
    if (getSettings().appearance.tablePosition !== 'low') return;
    // The board stops above what sits under it: the bar when it's at the bottom (else the screen's
    // bottom edge), less the trackpad's smallest size when it's on (the pad grows into what's left).
    const bar = host.querySelector('.pl-bar');
    const r = board.getBoundingClientRect();
    const barTop = bar && document.documentElement.getAttribute('data-bar') === 'bottom' ? bar.getBoundingClientRect().top : innerHeight - 16;
    const padMin = pad && pad.isConnected ? PAD_MIN + 16 : 0;
    const room = barTop - padMin - 16 - r.bottom;
    const want = innerHeight * LOW_TOP - r.top;
    const offset = Math.max(0, Math.min(want, room));
    if (offset > 0) board.style.marginTop = Math.round(offset) + 'px';
  }
  addEventListener('resize', placeBoard);
  /**
   * Cards fit the screen's height as well as its width (a phone on its side): the card size is
   * capped so a column of FIT_CARDS fits under the top row, and longer columns close up their fan
   * (down to FAN_MIN of a card's width) before the cards get any smaller.
   */
  function fitHeight(board) {
    board.style.removeProperty('--card-cap'); board.style.removeProperty('--card-fan'); board.style.removeProperty('--gap');
    if (engine.free) return;
    const ap = getSettings().appearance;
    const [FAN, FAN_MIN] = FANS[ap.easyRead ? 'easy' : ap.cardStyle] || FANS.classic;
    // Easy to read takes all the room it can: a fixed 8px under the top row (app.css), and cards sized for
    // the deal's own 7-card columns (longer ones close up their fan first).
    const fitCards = ap.easyRead ? 7 : FIT_CARDS, rowGap = (w) => (ap.easyRead ? 8 : Math.max(16, 0.3 * w));
    const bs = getComputedStyle(board);
    const room = innerHeight - parseFloat(getComputedStyle(board.parentElement).paddingBottom) - board.getBoundingClientRect().top;
    const cols = parseFloat(bs.getPropertyValue('--cols')) || 8, gap = parseFloat(bs.columnGap) || 4;
    const sizeCap = parseFloat(bs.getPropertyValue('--card-cap')) || 112; // Settings → Card size
    const cap = Math.min(sizeCap, (board.clientWidth - (cols - 1) * gap) / cols); // the board width (the page also holds the rail)
    const piles = [...board.querySelectorAll(`[data-pile^="${engine.zones.tableau}."]`)];
    const longest = Math.max(fitCards, ...piles.map((p) => p.querySelectorAll(':scope > .pl-card').length));
    // Top row + the gap under it + a column of n cards: 2·1.39w + gap + (n − 1)·f·w.
    const tall = (w, f, n) => 2 * 1.39 * w + rowGap(w) + (n - 1) * f * w;
    const widest = (f, n) => {
      if (ap.easyRead) return (room - 8) / (2.78 + (n - 1) * f);
      const w = room / (3.08 + (n - 1) * f); return w * 0.3 >= 16 ? w : (room - 16) / (2.78 + (n - 1) * f);
    };
    let w = Math.min(cap, widest(FAN, fitCards)), f = FAN;
    if (tall(w, f, longest) > room) f = Math.max(FAN_MIN, (room - tall(w, 0, 1)) / ((longest - 1) * w));
    if (tall(w, f, longest) > room) w = widest(f, longest);
    if (w < sizeCap - 0.5) board.style.setProperty('--card-cap', Math.floor(w) + 'px');
    if (f < FAN) board.style.setProperty('--card-fan', (f * Math.floor(w)).toFixed(1) + 'px');
    // Tight gaps (Easy to read, Fill the screen, the split trackpad) are for when the width is the limit.
    // When the height sets the card size, the spare width goes back between the columns, up to the usual
    // ROOMY_GAP (or the page's own gap, if that's bigger).
    const spare = (board.clientWidth - cols * Math.floor(w)) / (cols - 1);
    if (spare > gap + 0.5) board.style.setProperty('--gap', Math.min(Math.max(ROOMY_GAP, gap), spare).toFixed(1) + 'px');
  }
  /**
   * Keeps the trackpad below the lowest card. On iPhone (WebKit) the board's box doesn't always grow
   * when a column gets longer than it was, so a long column hung over the pad. Measured from layout
   * (offsetTop, not on-screen rects), so cards mid-animation don't count where they're flying.
   */
  function clearPad(board) {
    if (!pad || !pad.isConnected || document.documentElement.hasAttribute('data-side')) return; // side rail (boot.js): the pads are beside the cards
    pad.style.marginTop = '';
    let low = 0;
    for (const c of board.querySelectorAll('.pl-card')) {
      if (c.offsetParent === board) low = Math.max(low, c.offsetTop + c.offsetHeight);
    }
    const over = board.getBoundingClientRect().top + low + 16 - pad.getBoundingClientRect().top;
    if (over > 0.5) pad.style.marginTop = Math.ceil(over) + 'px';
  }

  /**
   * TriPeaks and Pyramid: cards overlap in peaks and a pyramid, which the design system's grid
   * Board can't draw, so the board is built here from the engine's free layout (engine.free):
   * each pile absolutely placed in card units, with the same parts as the design system's table
   * (GameBar, PlayingCard, CardSlot, Pile) and the same [data-pile] structure, so input, animation,
   * the trackpad and Low table all work unchanged.
   */
  function freeTable(props) {
    const root = document.createElement('div');
    root.className = 'pl-fc pl-tablebox';
    if (props.cardSize) root.setAttribute('data-card-size', props.cardSize);
    root.appendChild(P.GameBar(props.bar));
    const L = engine.free;
    const board = document.createElement('div');
    board.className = 'pl-board pa-free-board';
    board.style.setProperty('--cols', L.cols);
    board.style.setProperty('--rows', L.rows);
    board.setAttribute('data-layout', engine.game);
    for (const spot of L.piles) {
      const [zone, i] = spot.pid.split('.');
      const cards = (props.state[zone] || [])[+i] || [];
      const sel = props.selection && props.selection.pile === spot.pid;
      const lit = props.hint === spot.pid;
      let node;
      if (!cards.length) {
        if (spot.kind === 'card') continue; // a cleared card leaves felt, not a slot
        node = P.CardSlot({ kind: zone === engine.zones.foundation ? 'foundation' : 'cell', label: spot.label, hint: lit });
      } else if (spot.kind === 'stack' && cards.length > 1) {
        node = P.Pile({ cards: cards.slice(-2), fan: 'none' });
      } else {
        const c = cards[cards.length - 1];
        node = P.PlayingCard({ rank: c.rank, suit: c.suit, faceDown: c.faceDown, hint: c.hint || lit, selected: sel, disabled: engine.dim ? engine.dim(state, spot.pid) : false });
      }
      node.classList.add('pl-zone', 'pl-zone-' + zone);
      node.setAttribute('data-pile', spot.pid);
      node.style.setProperty('--x', spot.x);
      node.style.setProperty('--y', spot.y);
      board.appendChild(node);
    }
    root.appendChild(board);
    return root;
  }

  /** The stock shows what's left in it: Spider's deals, Klondike's cards. */
  function markStock(table) {
    if (!engine.zones.stock) return;
    const pid = engine.zones.stock + '.0';
    const el = table.querySelector(`[data-pile="${pid}"]`);
    const n = engine.pile(state, pid).length;
    if (!el || !n) return;
    const count = engine.game === 'spider' ? Math.ceil(n / 10) : n;
    el.appendChild(Object.assign(document.createElement('span'), { className: 'pa-stock-count', textContent: String(count) }));
    el.setAttribute('aria-label', engine.game === 'spider' ? tp('table.dealsLeft', count) : tp('table.cardsLeft', count));
  }

  const cidOf = (c) => c.id || cardId(c);

  /**
   * Cards that went home by themselves fly there one after another. Each foundation draws only its
   * top card, so a run like A♠ 2♠ 3♠ would show just the 3♠ moving: instead each card gets a
   * flying copy from where it was to its foundation, landing in order on a copy of what the
   * foundation showed before. Any new render (the next tap) drops the copies at once.
   */
  function flyHome(rects, anim, lead) {
    const list = anim.autoCards;
    const layer = document.createElement('div');
    layer.className = 'pa-flying';
    layer.setAttribute('aria-hidden', 'true');
    const dest = new Map(), real = [];
    for (const pid of new Set(list.map((c) => c.to))) {
      const el = host.querySelector(`[data-pile="${pid}"]`);
      if (!el) return false;
      dest.set(pid, el.getBoundingClientRect());
      real.push(el);
    }
    const copy = (card, r) => {
      const el = P.PlayingCard({ rank: card.rank, suit: card.suit });
      el.dataset.rank = card.rank;
      el.style.setProperty('--card-width', r.width + 'px');
      el.style.left = r.left + 'px'; el.style.top = r.top + 'px';
      layer.appendChild(el);
      return el;
    };
    for (const [pid, r] of dest) { const base = anim.baseTops.get(pid); if (base) copy(base, r); }
    const stagger = list.length > 1 ? Math.min(MOTION.autoStagger, MOTION.autoCascadeMax / (list.length - 1)) : 0;
    const flights = [];
    list.forEach((c, i) => {
      const to = dest.get(c.to), from = rects.get(c.cid) || to;
      const el = copy(c.card, to);
      flights.push(el.animate([{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)` }, { transform: 'none' }],
        { duration: MOTION.autoMs, easing: MOTION.autoEase, delay: lead + i * stagger, fill: 'both' }));
    });
    host.appendChild(layer);
    real.forEach((el) => { el.style.visibility = 'hidden'; });
    Promise.all(flights.map((f) => f.finished.catch(() => {}))).then(() => {
      real.forEach((el) => { el.style.visibility = ''; });
      layer.remove();
    });
    return true;
  }
  /** How long the cards going home take to land, after the move that set them off. */
  function homeTime(anim) {
    const n = (anim.autoCards || []).length;
    if (!n) return 0;
    if (inkSteps()) return INK_MS;
    const stagger = n > 1 ? Math.min(MOTION.autoStagger, MOTION.autoCascadeMax / (n - 1)) : 0;
    return (anim.dragged ? MOTION.dropMs : MOTION.tapMs) * 0.5 + stagger * (n - 1) + MOTION.autoMs;
  }

  /** Give each drawn card its identity (data-cid), so moves animate per card, face-down and doubled decks included. */
  function tagCards(table, shown) {
    eachCard(table, shown, (el, c) => { el.dataset.cid = c.id || cardId(c); });
  }
  /** Walk the drawn cards of every pile with the card each one shows. */
  function eachCard(table, shown, fn) {
    table.querySelectorAll('.pl-board > [data-pile]').forEach((el) => {
      const [zone, i] = el.dataset.pile.split('.');
      const pile = shown[zone] && shown[zone][+i];
      if (!pile || !pile.length) return;
      if (el.classList.contains('pl-card')) { fn(el, pile[pile.length - 1]); return; }
      el.querySelectorAll(':scope > .pl-card').forEach((card, k) => { if (pile[k]) fn(card, pile[k]); });
    });
  }

  /**
   * "Highlight next cards" setting: for each suit, the lowest card that isn't home yet (one above
   * its foundation's top card, an ace when there's none) gets .is-next wherever it sits, buried
   * cards included. Free help, like hints.
   */
  function markNextCards(table) {
    const next = {};
    for (const p of state[engine.zones.foundation]) {
      if (p.length) { const top = p[p.length - 1]; next[top.suit] = Math.max(next[top.suit] || 1, rankN(top.rank) + 1); }
    }
    const isNext = (c) => c && !c.faceDown && rankN(c.rank) === (next[c.suit] || 1);
    table.querySelectorAll('.pl-board > [data-pile]').forEach((el) => {
      const [zone, i] = el.dataset.pile.split('.');
      if (zone === engine.zones.foundation) return;
      const pile = state[zone] && state[zone][+i];
      if (!pile) return;
      const cards = el.classList.contains('pl-card') ? [el] : [...el.querySelectorAll(':scope > .pl-card')];
      const off = pile.length - cards.length; // a squared pile or the waste draws only its top cards
      cards.forEach((card, k) => { if (isNext(pile[off + k])) card.classList.add('is-next'); });
    });
  }

  // ---------- moves ----------
  /** The sounds of a move (site/js/sound.js): the card landing, then each card going home as it lands. */
  function moveSounds(m, anim) {
    const zone = (pid) => pid.split('.')[0];
    const fz = engine.zones.foundation, stock = engine.zones.stock;
    const rankOf = (c) => (c ? rankN(c.rank) : 1);
    const lead = anim.dragged ? 0 : MOTION.tapMs * 0.6;
    if (stock && zone(m.from) === stock) sound(zone(m.to) === engine.zones.tableau ? 'deal' : 'draw');
    else if (stock && zone(m.to) === stock) sound('shuffle');
    else if (zone(m.to) === fz) sound('home', { rank: rankOf(engine.pile(state, m.to).at(-1)), delay: lead });
    else sound('place', { delay: lead });
    const n = anim.autoCards.length;
    const stagger = n > 1 ? Math.min(MOTION.autoStagger, MOTION.autoCascadeMax / (n - 1)) : 0;
    const start = (anim.dragged ? MOTION.dropMs : MOTION.tapMs) * 0.5;
    anim.autoCards.forEach((c, i) => sound('home', { rank: rankOf(c.card), delay: start + i * stagger + MOTION.autoMs * 0.85 }));
  }
  /** A move that isn't allowed: say why, with a soft "no". */
  function refuse(text) { sound('nope'); toast(text); }

  function commit(m, preRects, anim = {}) {
    note('MOVE', `${m.from}[${m.index}] → ${m.to}${anim.why ? ' (' + anim.why + ')' : ''}`);
    const rects = preRects || snapshotRects();
    const autos = [];
    if (!moves.length && !log.length) { startClock(); o.onStart && o.onStart(); }
    const current = getSettings().play.autoMove;
    if (mode0 == null) mode0 = mode = current;
    else if (current !== mode) { log.push({ a: current }); mode = current; }
    log.push({ m: [m.from, m.index, m.to] });
    moves.push({ from: m.from, index: m.index, to: m.to, ...(anim.chain ? { chain: true } : {}) });
    state = engine.apply(state, m);
    // Cards going home by themselves: remember each one and what each foundation showed before,
    // so every card can be seen flying home in turn (flyHome), not just each foundation's last.
    const fz = engine.zones.foundation;
    const baseTops = new Map(state[fz].map((p, i) => [`${fz}.${i}`, p.length ? p[p.length - 1] : null]));
    const autoCards = [];
    for (let a = engine.nextAuto(state, mode); a; a = engine.nextAuto(state, mode)) {
      const run = engine.pile(state, a.from).slice(a.index);
      autoCards.push({ card: run[run.length - 1], cid: cidOf(run[run.length - 1]), to: null, single: run.length === 1 });
      moves.push(a); autos.push(a); state = engine.apply(state, a);
      autoCards[autoCards.length - 1].to = a.to;
    }
    anim = { ...anim, autos, autoCards, baseTops };
    selection = null; clearHint();
    moveSounds(m, anim);
    changed();
    if (navigator.vibrate && !document.documentElement.classList.contains('pl-reduce-motion')) try { navigator.vibrate(8); } catch { /* ignore */ }
    if (engine.isWon(state)) return finish(rects, anim);
    save();
    render(rects, anim);
    if (!engine.legalMoves(state).length) stuck();
  }

  function tryMove(from, index, to, flexible) {
    // Keyboard selections pick up "as much of the run as fits" at the destination.
    if (flexible) {
      const p = engine.pile(state, from);
      let last;
      for (let i = index; i < p.length; i++) { last = engine.check(state, from, i, to); if (last.ok) { commit({ from, index: i, to: last.to }); return last; } }
      return last || { ok: false, reason: t('table.nothingToMove') };
    }
    const r = engine.check(state, from, index, to);
    if (r.ok) commit({ from, index, to: r.to });
    return r;
  }

  function sendHome(pid) {
    const p = engine.pile(state, pid);
    if (!p.length) return false;
    const r = engine.check(state, pid, p.length - 1, engine.zones.foundation + '.0');
    if (r.ok) { commit({ from: pid, index: p.length - 1, to: r.to }); return true; }
    return false;
  }

  function undo() {
    if (won) return;
    if (!moves.length) {
      // Straight after a restart, undo brings the game back.
      if (!restarts.length) return;
      moves = restarts.pop();
    } else {
      // One undo takes back a move and its auto-moves, or a whole hover-home chain (marked chain).
      // The action log gets one 'u' per move taken back, so replays undo the same.
      let n = 0;
      for (;;) {
        while (moves.length && moves[moves.length - 1].auto) moves.pop();
        const last = moves.pop();
        n++;
        if (!last || !last.chain || !moves.length) break;
      }
      for (let i = 1; i < n; i++) log.push('u');
    }
    undos++;
    log.push('u');
    note('UNDO', `${moves.length} moves left`);
    sound('undo');
    const rects = snapshotRects();
    state = engine.replay(deal, moves).state;
    selection = null; clearHint();
    save(); changed(); render(rects, { kind: 'undo' });
  }

  /** Back to the first layout. The clock keeps running and the streak isn't touched; undo brings the game back. */
  function restartDeal() {
    if (won || !moves.length) return;
    const rects = snapshotRects();
    restarts.push(moves);
    moves = [];
    log.push('r');
    sound('shuffle');
    state = engine.initial(deal);
    selection = null; clearHint();
    save(); changed(); render(rects, { kind: 'undo' });
    toast(t('table.restarted'), { label: t('table.restartUndo'), onClick: undo });
  }

  /** Play out an action log (from a replay) to start practice from that point. */
  function playLog(entries) {
    let md = getSettings().play.autoMove;
    let s = engine.initial(deal);
    for (const a of entries) {
      if (a === 'u') {
        if (moves.length) { while (moves.length && moves[moves.length - 1].auto) moves.pop(); moves.pop(); }
        else if (restarts.length) moves = restarts.pop();
        s = engine.replay(deal, moves).state;
      } else if (a === 'r') { if (moves.length) { restarts.push(moves); moves = []; s = engine.initial(deal); } }
      else if (a && a.a) md = a.a;
      else if (a && a.m) {
        const [from, index, to] = a.m;
        moves.push({ from, index, to }); s = engine.apply(s, { from, index, to });
        for (let x = engine.nextAuto(s, md); x; x = engine.nextAuto(s, md)) { moves.push(x); s = engine.apply(s, x); }
      }
    }
    restarts = [];
  }

  function clearHint() { hint = null; clearTimeout(hintTimer); }
  function showHint() {
    if (won) return;
    const list = engine.legalMoves(state);
    if (!list.length) return stuck();
    // Rotate through hints on repeated presses.
    const i = hint ? (list.findIndex((m) => m.from === hint.from && m.to === hint.to && m.index === hint.index) + 1) % list.length : 0;
    hint = list[i]; selection = null;
    sound('hint');
    render();
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => { hint = null; render(); }, 3000);
  }

  function stuck() {
    let close;
    const sheet = P.Sheet({
      title: t('table.stuckTitle'),
      children: [para(t('table.stuckBody'))],
      footer: [
        btn(t('common.undo'), () => { close(); undo(); }, 'primary'),
        o.restartInMenu ? btn(t('table.restartDeal'), () => { close(); restartDeal(); }) : null,
        btn(o.newGameLabel || t('common.newGame'), () => { close(); o.onNewGame ? o.onNewGame() : newDeal(); }),
      ],
      onClose: () => close(),
    });
    close = P.openSheet(sheet);
  }

  function finish(rects, anim = {}) {
    stopClock();
    won = true; selection = null;
    const { arrivals } = engine.replay(deal, moves);
    let code = null;
    if (!engine.noReplay) try { code = encodeReplay(engine, { rulesId: engine.rulesId, deal, daily: o.daily ?? null, timeMs: elapsed, mode0: mode0 || 'safe', log }); } catch { /* a replay is a bonus; the win still counts */ }
    const result = { deal, rulesId: engine.rulesId, time: Math.round(elapsed), moves: moves.length, undos, arrivals, code };
    save();
    render(rects, anim);
    // Let the last cards land before the win screen.
    const landing = homeTime(anim);
    setTimeout(async () => {
      sound('win');
      // The win cascade (site/js/celebrate.js), then the win screen.
      if (rects && (!reduceMotion() || inkSteps()) && getSettings().appearance.winAnimation !== false) {
        const fz = engine.zones.foundation;
        const piles = state[fz].map((p, i) => ({ pid: `${fz}.${i}`, suit: engine.foundationFace ? engine.foundationFace(p).suit : p[p.length - 1]?.suit, count: p.length,
          cards: engine.game === 'spider' ? p.slice() : p.slice().reverse() })).filter((f) => f.count);
        try { await cascade(host, piles, { steps: inkSteps(), style: tune('win.style'), arrivals, moves: moves.length }); } catch { /* the win screen still opens */ }
      }
      o.onWin && o.onWin(result);
    }, rects ? Math.max(450, reduceMotion() && !inkSteps() ? 0 : landing + 150) : 0);
  }

  function newDeal(n, rulesId) {
    if (rulesId && rulesId !== engine.rulesId) engine = createEngine(P, rulesId);
    stopClock();
    deal = n; moves = []; undos = 0; elapsed = 0; won = false; selection = null; clearHint();
    log = []; restarts = []; mode0 = mode = null;
    state = engine.initial(deal);
    sound('shuffle');
    save(); changed(); render();
  }

  /** Quick settings in the game menu (design canvas → S3): the switches people flip mid-game. */
  function quickSettings() {
    const box = document.createElement('div');
    box.className = 'pa-menu-quick';
    const h = document.createElement('h3'); h.className = 'pl-h3'; h.textContent = t('settingsNav.quickMenu');
    box.appendChild(h);
    const s = getSettings();
    for (const [id, on, apply] of [
      // Easy to read: the biggest card corners (boot.js → EASY).
      ['easy', !!s.appearance.easyRead, (v, c) => ({ ...c, appearance: { ...c.appearance, easyRead: v } })],
      ['trackpad', !!s.play.trackpad, (v, c) => ({ ...c, play: { ...c.play, trackpad: v } })],
      ['low', s.appearance.tablePosition === 'low', (v, c) => ({ ...c, appearance: { ...c.appearance, tablePosition: v ? 'low' : 'top' } })],
      ['sound', !!(s.sound && s.sound.on), (v, c) => ({ ...c, sound: { ...c.sound, on: v } })],
      ['rankColors', !!s.appearance.rankColors, (v, c) => ({ ...c, appearance: { ...c.appearance, rankColors: v } })],
      ['ink', !!s.appearance.ink, (v, c) => ({ ...c, appearance: { ...c.appearance, ink: v } })],
    ]) {
      const row = document.createElement('div'); row.className = 'pa-quick-row';
      const lab = document.createElement('span'); lab.className = 'pa-quick-label'; lab.id = 'pa-mq-' + id; lab.textContent = t('settingsNav.quickRow.' + id);
      row.append(lab, P.Toggle({ checked: on, labelledBy: lab.id, onChange: (v) => { setSettings(apply(v, getSettings())); render(); } }));
      box.appendChild(row);
    }
    return box;
  }

  function openMenu() {
    const items = o.menu ? o.menu(ctl) : [];
    const restart = o.restartInMenu && moves.length && !won ? [{ label: t('table.restartDeal'), help: t('table.restartHelp'), onClick: restartDeal }] : [];
    const lab = labState().on && !isLabPage() ? [{ label: t('lab.open'), onClick: () => { location.href = new URL('../lab/', location.href).href; } }] : [];
    menuSheet(t('table.menuTitle'), restart.concat(items, lab, [
      { label: t('common.howToPlay'), onClick: () => openRules(engine.game || 'freecell') },
      { label: t('settingsNav.allSettings'), help: t('settingsNav.allSettingsHelp'), onClick: () => openSettings(() => render()) },
      { label: t('table.reload'), help: t('table.reloadHelp'), onClick: () => { save(); reloadApp(); } },
    ]), quickSettings());
  }

  // ---------- input: pointer ----------
  function locate(target) {
    const pe = target.closest && target.closest('[data-pile]');
    if (!pe || !host.contains(pe)) return null;
    const pid = pe.dataset.pile;
    const real = engine.pile(state, pid);
    const cardEl = target.closest('.pl-card');
    if (!cardEl || !real.length) return { pid, index: -1, el: pe };
    if (pid.startsWith(engine.zones.foundation) || pe === cardEl) return { pid, index: real.length - 1, el: pe };
    const cards = [...pe.querySelectorAll(':scope > .pl-card')];
    const i = cards.indexOf(cardEl);
    return { pid, index: i < 0 ? real.length - 1 : real.length - cards.length + i, el: pe };
  }

  // ---------- hover to click (dwell.js, Lab → Controls): resting on a card opens its moves ----------
  // The popup lists every place the card (or run) can go; resting on an option, or clicking it,
  // makes that move, and its destination glows meanwhile. Buttons are dwell-clicked by dwell.js.
  let pop = null;
  const topEl = (pid) => {
    const el = host.querySelector(`[data-pile="${pid}"]`);
    if (!el) return null;
    return el.classList.contains('pl-pile') ? ([...el.querySelectorAll(':scope > .pl-card')].pop() || el) : el;
  };
  const nameAt = (pid) => (topEl(pid) && topEl(pid).getAttribute('aria-label')) || '';
  function unglow() { host.querySelectorAll('.pa-dwell-target').forEach((x) => x.classList.remove('pa-dwell-target')); }
  // Showing a card's moves tilts it up (design H1): the card and what's on it rise.
  function closePop() {
    if (!pop) return;
    pop.el.remove();
    pop.cardEl?.classList.remove('pa-move-from');
    pop.lifted.forEach((c) => c.classList.remove('pa-lifted'));
    pop = null; unglow();
  }
  function movesFor(loc) {
    const out = [], seen = new Set();
    const order = { home: 0, play: 0, pair: 1, on: 1, cell: 2, empty: 3 };
    const fromZone = loc.pid.split('.')[0];
    const wholeColumn = fromZone === engine.zones.tableau && loc.index === 0;
    for (const to of engine.allPiles(state)) {
      if (to === loc.pid) continue;
      const r = engine.check(state, loc.pid, loc.index, to);
      if (!r.ok) continue;
      const dest = r.to || to, zone = dest.split('.')[0], empty = !engine.pile(state, dest).length;
      if (zone === engine.zones.cell && fromZone === engine.zones.cell) continue; // cell to cell goes nowhere
      if (wholeColumn && zone === engine.zones.tableau && empty) continue;        // a whole column to an empty one too
      const kind = zone === engine.zones.foundation ? 'home' : engine.game === 'tripeaks' ? 'play' : engine.game === 'pyramid' ? 'pair'
        : zone === engine.zones.cell ? 'cell' : empty ? 'empty' : 'on';
      const k = kind === 'cell' || kind === 'empty' ? kind : dest; // one free cell, one empty column
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ to: dest, kind, label: kind === 'on' || kind === 'pair' ? t('dwell.' + kind, { card: nameAt(dest) }) : t('dwell.' + kind) });
    }
    return out.sort((a, b) => order[a.kind] - order[b.kind]);
  }
  /**
   * The hovered card and every card on top of it can safely go home, top first (7♦ then 8♣): the
   * moves, else null. Safe is the auto-move rule, as for right-click; a card that could still be
   * needed shows its moves like any other. Checked on a copy, so nothing moves unless all of it can.
   */
  function homeChain(loc) {
    const fz = engine.zones.foundation;
    if (!fz || engine.game === 'spider') return null;
    let s = state;
    const out = [];
    for (let i = engine.pile(s, loc.pid).length - 1; i >= loc.index; i--) {
      const r = engine.check(s, loc.pid, i, fz + '.0');
      if (!r.ok || (engine.safeHome && !engine.safeHome(s, loc.pid))) return null;
      const m = { from: loc.pid, index: i, to: r.to };
      out.push(m);
      s = engine.apply(s, m);
    }
    return out.length ? out : null;
  }
  /** Resting on a card: straight home if it (and what covers it) can go, else the popup of its moves. */
  function dwellCard(loc) {
    const chain = homeChain(loc);
    if (!chain) { openPop(loc); return; }
    selection = null; clearHint();
    let first = true;
    for (const m of chain) {
      // Auto-moves may already have taken a card home; skip what's gone.
      const p = engine.pile(state, m.from);
      if (p.length - 1 !== m.index) continue;
      const r = engine.check(state, m.from, m.index, engine.zones.foundation + '.0');
      if (r.ok) { commit({ from: m.from, index: m.index, to: r.to }, null, { why: 'hover home', chain: !first }); first = false; }
    }
  }
  /** The drawn element of the card at loc (a long pile shows only its top cards). */
  function cardAt(loc) {
    const pe = host.querySelector(`[data-pile="${loc.pid}"]`);
    if (!pe) return null;
    const drawn = pe.classList.contains('pl-pile') ? [...pe.querySelectorAll(':scope > .pl-card')] : [pe];
    return drawn[Math.max(0, loc.index - (engine.pile(state, loc.pid).length - drawn.length))] || pe;
  }
  /**
   * Arrows from a card to places it can go (design M2): a fixed layer over the page, arrows drawn in
   * SVG, best one brass and solid, the rest dashed. With pick, each destination gets a numbered
   * target button laid over it (rest on it, click it, or press its number).
   */
  function drawArrows(fromEl, dests, pick, cls) {
    const layer = document.createElement('div');
    layer.className = 'pa-moves ' + cls;
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('width', innerWidth); svg.setAttribute('height', innerHeight);
    const mk = (tag, attrs, parent) => { const n = document.createElementNS(NS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); parent.appendChild(n); return n; };
    const defs = mk('defs', {}, svg);
    for (const id of ['pa-ah-best', 'pa-ah']) {
      const m = mk('marker', { id, viewBox: '0 0 10 10', refX: 7, refY: 5, markerWidth: 4.5, markerHeight: 4.5, orient: 'auto' }, defs);
      mk('path', { d: 'M0 0L10 5L0 10z', class: id }, m);
    }
    layer.appendChild(svg);
    const a = fromEl.getBoundingClientRect();
    const sx = a.left + a.width / 2, sy = a.top + Math.min(a.height / 2, 14);
    dests.forEach((d, i) => {
      const el = topEl(d.to);
      if (!el) return;
      const b = el.getBoundingClientRect();
      const cx = b.left + b.width / 2;
      // Land on the near edge: the bottom of a pile above the card, the top of one below it.
      const ey = b.top + b.height / 2 < sy ? b.bottom - 6 : b.top + 8;
      const dx = cx - sx, dy = ey - sy, len = Math.hypot(dx, dy) || 1;
      const bend = Math.min(60, len * 0.22) * (i % 2 ? -1 : 1);
      const qx = (sx + cx) / 2 - (dy / len) * bend, qy = (sy + ey) / 2 + (dx / len) * bend;
      const path = `M${sx.toFixed(1)} ${sy.toFixed(1)} Q${qx.toFixed(1)} ${qy.toFixed(1)} ${cx.toFixed(1)} ${ey.toFixed(1)}`;
      const best = i === 0;
      mk('path', { d: path, class: 'pa-arrow-shadow' }, svg);
      mk('path', { d: path, class: 'pa-arrow' + (best ? ' is-best' : ''), 'marker-end': `url(#pa-ah${best ? '-best' : ''})` }, svg);
      if (!pick) return;
      const tb = Object.assign(document.createElement('button'), { type: 'button', className: 'pa-move-target' + (best ? ' is-best' : '') });
      tb.setAttribute('aria-label', `${i + 1}. ${d.label}`);
      Object.assign(tb.style, { left: b.left + 'px', top: b.top + 'px', width: b.width + 'px', height: b.height + 'px' });
      tb.appendChild(Object.assign(document.createElement('span'), { className: 'pa-move-num', textContent: String(i + 1) }));
      tb.addEventListener('pointerenter', () => { unglow(); el.classList.add('pa-dwell-target'); });
      tb.addEventListener('pointerleave', unglow);
      tb.addEventListener('click', () => pick(d));
      layer.appendChild(tb);
    });
    document.body.appendChild(layer);
    return layer;
  }
  function openPop(loc) {
    closePop();
    const opts = movesFor(loc);
    const cardEl = cardAt(loc);
    if (!cardEl) return;
    if (!opts.length) { toast(t('dwell.none')); return; }
    const choose = (o) => { closePop(); selection = null; clearHint(); commit({ from: loc.pid, index: loc.index, to: o.to }, null, { why: 'hover menu' }); };
    const el = drawArrows(cardEl, opts, choose, 'is-choices');
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', t('dwell.canGo', { card: cardEl.getAttribute('aria-label') || '' }));
    // Tilt the card and everything on it up.
    const lifted = [cardEl];
    // Only a fanned pile has cards on top: a free cell's neighbours on the board are the other cells.
    if (!cardEl.dataset.pile) for (let n = cardEl.nextElementSibling; n; n = n.nextElementSibling) if (n.classList.contains('pl-card')) lifted.push(n);
    lifted.forEach((c) => c.classList.add('pa-lifted'));
    cardEl.classList.add('pa-move-from');
    sound('pick'); // lifting only: setting it back down is silent
    pop = { el, loc, awayAt: 0, opts, choose, cardEl, lifted };
  }
  // Hint (design M2): one brass arrow from the hinted card to where it goes, while the hint shows.
  let hintLayer = null;
  function drawHint() {
    hintLayer?.remove(); hintLayer = null;
    if (!hint || hint.kind === 'stock' || !hint.from || !hint.to) return;
    const fromEl = cardAt({ pid: hint.from, index: hint.index });
    if (fromEl) hintLayer = drawArrows(fromEl, [{ to: hint.to }], null, 'is-hint');
  }
  // The arrows close once the pointer has been away from the card and its targets for a moment.
  const popAway = (e) => {
    if (!pop) return;
    const here = pop.el.contains(e.target) || (e.target.closest && e.target.closest(`[data-pile="${pop.loc.pid}"]`));
    if (here) { pop.awayAt = 0; return; }
    if (!pop.awayAt) pop.awayAt = performance.now();
    else if (performance.now() - pop.awayAt > 1500) closePop();
  };
  const popDown = (e) => { if (pop && !pop.el.contains(e.target)) closePop(); };
  const popKey = (e) => {
    if (!pop) return;
    if (e.key === 'Escape') { closePop(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return; // Cmd+1 and the like belong to the browser
    const n = /^[1-9]$/.test(e.key) ? +e.key : 0;
    if (n && pop.opts[n - 1]) { e.preventDefault(); e.stopPropagation(); pop.choose(pop.opts[n - 1]); }
  };
  const popGone = () => closePop();
  addEventListener('scroll', popGone, { passive: true });
  addEventListener('resize', popGone);
  addEventListener('pointermove', popAway, { passive: true });
  addEventListener('pointerdown', popDown, true);
  addEventListener('keydown', popKey, true);
  const offDwell = addDwellTarget((el) => {
    if (!host.contains(el) || !(el.closest && el.closest('.pl-board [data-pile]'))) return undefined; // not a pile: buttons etc.
    const loc = locate(el);
    if (!loc || won) return null;
    if (isStock(loc.pid)) return { key: 'stock', fire: () => useStock() };
    if (loc.index < 0) return null;
    // A card you can't pick up still counts if it can go home with everything on top of it.
    if (!engine.canPickUp(state, loc.pid, loc.index) && !homeChain(loc)) return null;
    if (pop && pop.loc.pid === loc.pid && pop.loc.index === loc.index) return null;
    return { key: `card:${loc.pid}:${loc.index}:${moves.length}`, fire: () => dwellCard(loc) };
  });

  /** Tap the stock: draw (Klondike), redeal the waste, or deal a row (Spider). */
  function useStock() {
    if (won || !engine.stockMove) return;
    const m = engine.stockMove(state);
    if (!m) return;
    if (m.blockedKey) { toast(t(m.blockedKey)); return; }
    selection = null; clearHint();
    commit(m, null, { srcPile: m.from });
  }
  const isStock = (pid) => !!engine.zones.stock && pid.split('.')[0] === engine.zones.stock;

  function tap(loc) {
    if (isStock(loc.pid)) { lastTap = { t: 0, pid: null }; useStock(); return; }
    // TriPeaks plays a card with one tap; Pyramid sends a king home with one tap.
    if (engine.tapMove && !selection && loc.index >= 0) {
      const m = engine.tapMove(state, loc.pid);
      if (m && m.from) { clearHint(); lastTap = { t: 0, pid: null }; commit(m); return; }
      if (engine.tapOnly) { refuse(m && m.reasonKey ? t(m.reasonKey) : t('table.cantMove')); return; }
    }
    const at = performance.now();
    const dbl = at - lastTap.t < tune('tap.doubleMs') && lastTap.pid === loc.pid;
    lastTap = { t: at, pid: loc.pid };
    clearHint();
    if (dbl && loc.index >= 0) {
      if (sendHome(loc.pid)) { lastTap = { t: 0, pid: null }; return; }
    }
    if (selection) {
      if (selection.pile === loc.pid) { selection = null; render(); return; }
      const r = tryMove(selection.pile, selection.index, loc.pid, selection.flex);
      if (r.ok) { lastTap = { t: 0, pid: null }; return; }
      if (loc.index >= 0 && engine.canPickUp(state, loc.pid, loc.index)) { selection = { pile: loc.pid, index: loc.index }; render(); }
      refuse(reasonText(r));
      return;
    }
    if (loc.index < 0) return;
    if (engine.canPickUp(state, loc.pid, loc.index)) { selection = { pile: loc.pid, index: loc.index }; sound('pick'); render(); }
    else refuse(loc.pid.startsWith(engine.zones.foundation) ? t('table.foundationLocked') : t('table.notARun'));
  }

  function startDrag(e) {
    const board = host.querySelector('.pl-board');
    const src = press.loc.el;
    const drawn = src.classList.contains('pl-card') ? [src] : [...src.querySelectorAll(':scope > .pl-card')];
    const cards = drawn.length === 1 ? drawn : drawn.slice(press.loc.index - (engine.pile(state, press.loc.pid).length - drawn.length));
    if (!board || !cards.length) return false;
    const br = board.getBoundingClientRect(), cr = cards[0].getBoundingClientRect();
    const ghost = document.createElement('div');
    ghost.className = 'pl-pile pa-ghost';
    ghost.style.left = cr.left - br.left + 'px';
    ghost.style.top = cr.top - br.top + 'px';
    cards.forEach((c) => { const k = c.cloneNode(true); k.classList.remove('is-selected', 'is-run', 'is-hint'); k.classList.add('is-lifted'); ghost.appendChild(k); c.style.visibility = 'hidden'; });
    sound('pick');
    // Tilt pivots around the finger.
    ghost.style.transformOrigin = `${press.x - cr.left}px ${press.y - cr.top}px`;
    board.appendChild(ghost);
    press.drag = { ghost, cards, board, dx: 0, dy: 0, tilt: 0, vx: 0, lastX: e.clientX, lastT: performance.now(), raf: 0 };
    selection = null;
    if (!reduceMotion()) press.drag.raf = requestAnimationFrame(tiltFrame);
    tellHold();
    return true;
  }

  // Momentum tilt: sideways speed (smoothed) × liftMomentum, capped, chased a little each frame.
  // When the finger rests, the speed decays and the card settles back to its resting tilt.
  function tiltFrame() {
    const d = press && press.drag;
    if (!d) return;
    if (performance.now() - d.lastT > 40) d.vx *= 0.82;
    const target = Math.max(-MOTION.maxTilt, Math.min(MOTION.maxTilt, d.vx * MOTION.liftMomentum));
    d.tilt += (target - d.tilt) * MOTION.tiltFollow;
    placeGhost(d);
    d.raf = requestAnimationFrame(tiltFrame);
  }
  function placeGhost(d) {
    d.ghost.style.transform = `translate(${d.dx}px, ${d.dy}px)` + (d.tilt ? ` rotate(${d.tilt.toFixed(2)}deg)` : '');
  }

  function moveDrag(e) {
    const d = press.drag, now = performance.now();
    d.vx = d.vx * 0.6 + ((e.clientX - d.lastX) / Math.max(1, now - d.lastT)) * 0.4;
    d.lastX = e.clientX; d.lastT = now;
    d.dx = e.clientX - press.x; d.dy = e.clientY - press.y;
    placeGhost(d);
  }

  // A dragged card lands on the pile it overlaps most (the Lab's drop.rule can make it the finger's pile).
  function dropTarget() {
    if (tune('drop.rule') === 'pointer') {
      // The pile under the finger (Lab option), measured from where the card was grabbed.
      const x = press.x + press.drag.dx, y = press.y + press.drag.dy;
      for (const el of host.querySelectorAll('.pl-board > [data-pile]')) {
        if (el.dataset.pile === press.loc.pid) continue;
        const r = el.getBoundingClientRect();
        if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return el.dataset.pile;
      }
      return null;
    }
    const g = press.drag.ghost.firstElementChild.getBoundingClientRect();
    let best = null, bestArea = 0;
    host.querySelectorAll('.pl-board > [data-pile]').forEach((el) => {
      if (el.dataset.pile === press.loc.pid) return;
      const r = el.getBoundingClientRect();
      const w = Math.min(g.right, r.right) - Math.max(g.left, r.left);
      const h = Math.min(g.bottom, r.bottom) - Math.max(g.top, r.top);
      const area = w > 0 && h > 0 ? w * h : 0;
      if (area > bestArea) { bestArea = area; best = el.dataset.pile; }
    });
    return best;
  }

  const WOBBLE = 20; // px
  /** Is the finger (or cursor) still over the pile the drag came from, or below its last card? */
  function overOwnPile() {
    const el = host.querySelector(`.pl-board > [data-pile="${press.loc.pid}"]`);
    if (!el) return false;
    const x = press.x + press.drag.dx, y = press.y + press.drag.dy, r = el.getBoundingClientRect();
    return x >= r.left && x <= r.right && y >= r.top && (y <= r.bottom || press.loc.pid.startsWith('tableau'));
  }

  function endDrag() {
    const d = press.drag;
    cancelAnimationFrame(d.raf);
    // Measure the ghost upright: the drop target and the glide both use where the card really is
    // (a tilted card's bounding box is wider and can overlap the next pile). The glide rotates it out.
    const tilt = d.tilt; d.tilt = 0; placeGhost(d);
    const to = dropTarget();
    if (overOwnPile() && (!to || Math.hypot(d.dx, d.dy) < WOBBLE)) {
      // Let go back on its own pile: a tap that wobbled (a stylus, a shaky finger), so select it.
      // A wobble can brush the next column, so a very short drag is a tap whatever it overlaps.
      d.ghost.remove();
      render();
      tapped(press);
      return;
    }
    const rects = snapshotRects();
    const dragged = new Set();
    d.ghost.querySelectorAll('.pl-card[data-cid]').forEach((el) => { const l = el.dataset.cid; dragged.add(l); rects.set(l, el.getBoundingClientRect()); });
    const from = press.loc.pid, index = press.loc.index;
    d.ghost.remove();
    const anim = { dragged, tilt };
    if (to) {
      const r = engine.check(state, from, index, to);
      if (r.ok) {
        // Hand commit() the ghost positions so cards glide from where they were dropped.
        commit({ from, index, to: r.to }, rects, anim);
        return;
      }
      refuse(reasonText(r));
    }
    render(rects, anim); // springs back to where it came from
  }

  const PEN_DRAG_MIN = 14; // px
  function onDown(e) {
    if (e.button > 0 || won || press) return;
    const loc = locate(e.target);
    if (!loc) return;
    focusPid = null;
    const input = getSettings().play.input;
    press = { id: e.pointerId, type: e.pointerType, x: e.clientX, y: e.clientY, loc, drag: null,
      canDrag: input !== 'tap' && loc.index >= 0 && engine.canPickUp(state, loc.pid, loc.index) };
    try { host.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  }
  function onMove(e) {
    if (!press || e.pointerId !== press.id) return;
    if (!press.drag) {
      // A stylus wobbles more than a finger on a tap, so it needs a longer move to start a drag.
      const need = press.type === 'pen' ? Math.max(PEN_DRAG_MIN, tune('drag.threshold')) : tune('drag.threshold');
      if (!press.canDrag || Math.hypot(e.clientX - press.x, e.clientY - press.y) < need) return;
      if (!startDrag(e)) { press.canDrag = false; return; }
    }
    e.preventDefault();
    moveDrag(e);
  }
  function onUp(e) {
    if (!press || e.pointerId !== press.id) return;
    const p = press, late = !!news;
    if (!catchUp()) return onCancel(e, true); // somebody else moved these cards meanwhile
    try {
      if (late && !p.drag) render();
      if (p.drag) endDrag();
      else tapped(p);
    } finally { press = null; tellHold(); }
  }
  /** A press that ended where it started (or a drag let go back on its own pile). */
  function tapped(p) {
    if (isStock(p.loc.pid)) useStock();
    else if (getSettings().play.input !== 'drag' || p.loc.index < 0 || selection) tap(p.loc);
    else if (performance.now() - lastTap.t < tune('tap.doubleMs') && lastTap.pid === p.loc.pid) { sendHome(p.loc.pid); lastTap = { t: 0, pid: null }; }
    else lastTap = { t: performance.now(), pid: p.loc.pid };
  }
  function onCancel(e, moved = false) {
    if (!press || e.pointerId !== press.id) return;
    if (press.drag) { cancelAnimationFrame(press.drag.raf); press.drag.ghost.remove(); }
    const redraw = moved || press.drag || news;
    press = null;
    if (news) { const g = news; news = null; take(g); }
    if (engine.isWon(state) && !won) finish(null);
    else if (redraw) render();
  }

  host.addEventListener('pointerdown', onDown);
  // Dragging a card down mustn't refresh the page in browsers that ignore touch-action (trackpad.js).
  host.addEventListener('touchmove', (e) => { if (e.cancelable && e.target.closest && e.target.closest('.pl-card')) e.preventDefault(); }, { passive: false });
  host.addEventListener('pointermove', onMove);
  host.addEventListener('pointerup', onUp);
  host.addEventListener('pointercancel', onCancel);
  // ---------- input: Mac trackpad and mouse (Parlor Lab → Flags → Trackpad & mouse) ----------
  // Hover outlines what you'd pick up; a two-finger click (right-click) or a Force Click plays that
  // card to its best spot; a two-finger swipe undoes, like Back; a pinch changes the card size.
  let lastType = 'mouse', hovered = '';
  const fine = () => lastType === 'mouse' || lastType === 'pen';
  function clearHover() { host.querySelectorAll('.pa-hover').forEach((el) => el.classList.remove('pa-hover')); hovered = ''; host.style.cursor = ''; }
  function hover(e) {
    if (press || tune('desk.hover') !== 'on' || e.pointerType !== 'mouse') return;
    const loc = locate(e.target);
    const key = loc ? loc.pid + ':' + loc.index : '';
    if (key === hovered) return;
    clearHover(); hovered = key;
    if (!loc || loc.index < 0 || selection || won) return;
    if (isStock(loc.pid)) { host.style.cursor = 'pointer'; return; }
    if (!engine.canPickUp(state, loc.pid, loc.index)) return;
    const pe = host.querySelector(`[data-pile="${loc.pid}"]`);
    const cards = pe.classList.contains('pl-card') ? [pe] : [...pe.querySelectorAll(':scope > .pl-card')];
    const off = engine.pile(state, loc.pid).length - cards.length;
    cards.slice(Math.max(0, loc.index - off)).forEach((c) => c.classList.add('pa-hover'));
    host.style.cursor = 'grab';
  }
  /**
   * Play the card under the pointer to its best spot (right-click, two-finger click, Force Click):
   * home first if that's safe (the auto-move rule), else the engine's first idea for it that isn't home.
   * An unsafe card is never sent home this way; drag or double-tap it there.
   */
  function bestMove(loc, why) {
    if (!loc || loc.index < 0 || won) return false;
    if (isStock(loc.pid)) { useStock(); return true; }
    const p = engine.pile(state, loc.pid);
    const fz = engine.zones.foundation;
    const homeOk = !engine.safeHome || engine.safeHome(state, loc.pid);
    if (loc.index === p.length - 1 && homeOk) {
      const r = engine.check(state, loc.pid, loc.index, engine.zones.foundation + '.0');
      if (r.ok) { selection = null; clearHint(); commit({ from: loc.pid, index: loc.index, to: r.to }, null, { why }); return true; }
    }
    const all = engine.legalMoves(state).filter((x) => x.from === loc.pid && x.index === loc.index && x.kind !== 'stock');
    const m = all.find((x) => homeOk || !x.to.startsWith(fz + '.'));
    if (m) { selection = null; clearHint(); commit({ from: m.from, index: m.index, to: m.to }, null, { why }); return true; }
    toast(t(all.length ? 'table.notSafeHome' : 'table.noMoveForCard'));
    return false;
  }
  let mouseX = 0, mouseY = 0;
  host.addEventListener('pointermove', (e) => { lastType = e.pointerType; if (e.pointerType === 'mouse') { mouseX = e.clientX; mouseY = e.clientY; } hover(e); });
  host.addEventListener('pointerdown', (e) => { lastType = e.pointerType; if (sdrag) endScrollDrag('click'); clearHover(); if (e.pointerType === 'mouse' && locate(e.target)) host.style.cursor = 'grabbing'; }, true);
  host.addEventListener('pointerleave', clearHover);
  host.addEventListener('contextmenu', (e) => {
    const loc = locate(e.target);
    if (!loc) return;
    e.preventDefault();
    if (!fine()) return;
    // Settings → Right-click a card; a Lab value wins while Lab applies.
    const ls = labState();
    const how = labActive(ls) && 'desk.secondary' in ls.v ? ls.v['desk.secondary'] : (getSettings().play.rightClick || 'best');
    if (how === 'best') bestMove(loc, 'two-finger click');
    else if (how === 'moves' && loc.index >= 0 && !won && !isStock(loc.pid)) { selection = null; clearHint(); openPop(loc); }
  });
  // Force Click (Safari on a Force Touch trackpad): no Look Up popover; plays the card like a two-finger click.
  host.addEventListener('webkitmouseforcewillbegin', (e) => { if (tune('desk.force') === 'best') e.preventDefault(); });
  host.addEventListener('webkitmouseforcedown', (e) => {
    if (tune('desk.force') !== 'best') return;
    const loc = locate(e.target);
    if (!loc) return;
    if (press && press.drag) return; // a hard press while dragging is just a drag
    press = null; // this press is the force click, not a tap
    bestMove(loc, 'force click');
  });
  // Two-finger drag (Lab: Two fingers → Drag): with the pointer on a card, moving two fingers on the
  // trackpad moves the card with them; it drops where it is when the fingers stop (desk.dropMs), or
  // at once on a click. Natural scrolling reports finger movement reversed, so the card goes -delta.
  let sdrag = null;
  function startScrollDrag() {
    if (press || won || selection) return false;
    const under = document.elementsFromPoint(mouseX, mouseY).find((el) => host.contains(el));
    const loc = under && locate(under);
    if (!loc || loc.index < 0 || isStock(loc.pid) || !engine.canPickUp(state, loc.pid, loc.index)) return false;
    press = { id: 'two-finger', x: mouseX, y: mouseY, loc, drag: null, canDrag: true };
    if (!startDrag({ clientX: mouseX, clientY: mouseY })) { press = null; return false; }
    clearHover();
    sdrag = { x: mouseX, y: mouseY, timer: 0 };
    note('gesture', `two-finger drag starts ${loc.pid}[${loc.index}]`);
    return true;
  }
  function endScrollDrag(why) {
    if (!sdrag) return;
    clearTimeout(sdrag.timer);
    sdrag = null;
    note('gesture', `two-finger drag drops (${why})`);
    try { if (press && press.drag) endDrag(); } finally { press = null; }
  }
  function scrollDrag(e) {
    const k = tune('desk.dragSpeed') * (e.deltaMode === 1 ? 16 : 1);
    sdrag.x = Math.max(0, Math.min(innerWidth, sdrag.x - e.deltaX * k));
    sdrag.y = Math.max(0, Math.min(innerHeight, sdrag.y - e.deltaY * k));
    moveDrag({ clientX: sdrag.x, clientY: sdrag.y });
    clearTimeout(sdrag.timer);
    sdrag.timer = setTimeout(() => endScrollDrag('fingers stopped'), tune('desk.dropMs'));
  }

  // Two-finger swipe = wheel deltaX. One undo per swipe; momentum after it is ignored.
  // Pinch = wheel with ctrlKey (Safari also sends gesture events): card size, never page zoom.
  let swipe = null, pinch = null;
  const SWIPE = 90, PINCH = 40, SIZES = ['small', 'medium', 'large', 'auto'];
  function stepSize(dir) {
    const s0 = getSettings();
    const i = Math.max(0, SIZES.indexOf(s0.appearance.cardSize || 'auto'));
    const j = Math.max(0, Math.min(SIZES.length - 1, i + dir));
    if (i === j) return;
    setSettings({ ...s0, appearance: { ...s0.appearance, cardSize: SIZES[j] } });
    note('gesture', `pinch → card size ${SIZES[j]}`);
    toast(t('table.cardSize', { size: t('table.size.' + SIZES[j]) }));
    render();
  }
  host.addEventListener('wheel', (e) => {
    if (e.ctrlKey) {
      if (tune('desk.pinch') !== 'cards') return;
      e.preventDefault();
      if (!pinch) pinch = { acc: 0, done: false };
      pinch.acc += e.deltaY;
      clearTimeout(pinch.timer);
      pinch.timer = setTimeout(() => { pinch = null; }, 220);
      if (!pinch.done && Math.abs(pinch.acc) > PINCH) { pinch.done = true; stepSize(pinch.acc < 0 ? 1 : -1); }
      return;
    }
    const two = tune('desk.twoFinger');
    if (two === 'off') return;
    if (two === 'drag' && (sdrag || (!swipe && startScrollDrag()))) { e.preventDefault(); scrollDrag(e); return; }
    const dir = tune('desk.swipe');
    if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
    e.preventDefault(); // no Back navigation from a sideways swipe on the table
    if (!swipe) swipe = { acc: 0, done: false };
    swipe.acc += e.deltaX;
    clearTimeout(swipe.timer);
    swipe.timer = setTimeout(() => { swipe = null; }, 260);
    const back = dir === 'right' ? swipe.acc < -SWIPE : swipe.acc > SWIPE;
    if (!swipe.done && back) { swipe.done = true; note('gesture', 'two-finger swipe → undo'); undo(); } // copy-ok: recorder log text
  }, { passive: false });
  let gestureSeenWheel = 0;
  host.addEventListener('wheel', (e) => { if (e.ctrlKey) gestureSeenWheel = performance.now(); }, { passive: true });
  host.addEventListener('gesturestart', (e) => { if (tune('desk.pinch') === 'cards') e.preventDefault(); });
  host.addEventListener('gesturechange', (e) => { if (tune('desk.pinch') === 'cards') e.preventDefault(); });
  host.addEventListener('gestureend', (e) => {
    if (tune('desk.pinch') !== 'cards' || performance.now() - gestureSeenWheel < 400) return; // already handled as a ctrl-wheel pinch
    e.preventDefault();
    if (Math.abs(e.scale - 1) > 0.15) stepSize(e.scale > 1 ? 1 : -1);
  });

  // ---------- input: keyboard ----------
  function piles() { return [...host.querySelectorAll('.pl-board > [data-pile]')]; }
  function onKey(e) {
    if (document.querySelector('.pl-scrim')) return; // a sheet is open
    if (e.metaKey || e.altKey) return;
    const k = e.key;
    if ((k === 'z' || k === 'Z') && e.ctrlKey) { e.preventDefault(); undo(); return; }
    if (e.ctrlKey) return;
    if (k === 'u' || k === 'U') { undo(); return; }
    if (k === 'h' || k === 'H') { showHint(); return; }
    if (k === 'Escape' && selection) { selection = null; render(); return; }
    const list = piles();
    const cur = e.target.closest && e.target.closest('[data-pile]');
    const i = cur ? list.indexOf(cur) : -1;
    const top = list.filter((el) => !el.dataset.pile.startsWith(engine.zones.tableau));
    const tab = list.filter((el) => el.dataset.pile.startsWith(engine.zones.tableau));
    const go = (el) => { if (el) { e.preventDefault(); focusPid = el.dataset.pile; el.focus(); } };
    if (k === 'ArrowRight') return go(list[(i + 1) % list.length]);
    if (k === 'ArrowLeft') return go(list[(i - 1 + list.length) % list.length]);
    if (k === 'ArrowDown' && cur) { const j = top.indexOf(cur); if (j >= 0) return go(tab[Math.min(j, tab.length - 1)]); }
    if (k === 'ArrowUp' && cur) { const j = tab.indexOf(cur); if (j >= 0) return go(top[Math.min(j, top.length - 1)]); }
    if ((k === 'Enter' || k === ' ') && cur) {
      e.preventDefault();
      activate(cur.dataset.pile);
    }
  }
  /**
   * Use a whole pile, as Enter does: pick up its movable run (it then moves as many cards as fit),
   * drop the held cards there, draw from the stock, or play a TriPeaks / Pyramid card.
   */
  function activate(pid) {
    focusPid = pid;
    if (isStock(pid)) { useStock(); return; }
    const p = engine.pile(state, pid);
    if (selection) {
      if (selection.pile === pid) { selection = null; render(); return; }
      const r = tryMove(selection.pile, selection.index, pid, selection.flex);
      if (!r.ok) refuse(reasonText(r));
      return;
    }
    if (!p.length) return;
    if (engine.tapMove) {
      const m = engine.tapMove(state, pid);
      if (m && m.from) { clearHint(); commit(m); return; }
      if (engine.tapOnly) { toast(m && m.reasonKey ? t(m.reasonKey) : t('table.cantMove')); return; }
    }
    const idx = pid.startsWith(engine.zones.tableau) ? engine.runStart(p) : p.length - 1;
    if (engine.canPickUp(state, pid, idx)) { selection = { pile: pid, index: idx, flex: true }; render(); }
  }
  host.addEventListener('keydown', onKey);
  host.addEventListener('focusin', (e) => { const el = e.target.closest && e.target.closest('[data-pile]'); if (el) focusPid = el.dataset.pile; });

  // ---------- go ----------
  load();
  render();

  const ctl = {
    newDeal, undo, hint: showHint, render, restartDeal,
    now: game, follow,
    point(list) { holds = list; markHolds(); },
    get log() { return log.slice(); },
    restart: () => newDeal(deal, engine.rulesId),
    get deal() { return deal; },
    get rulesId() { return engine.rulesId; },
    get inProgress() { return moves.length > 0 && !won; },
    get won() { return won; },
    get moves() { return moves.length; },
    clearSave: () => o.storageKey && remove(o.storageKey),
    destroy() {
      stopClock(); save();
      document.removeEventListener('visibilitychange', onVisibility);
      removeEventListener('pagehide', save);
      removeEventListener('resize', placeBoard);
      trackpad?.destroy();
      offDwell(); closePop(); hintLayer?.remove();
      removeEventListener('scroll', popGone); removeEventListener('resize', popGone);
      removeEventListener('pointermove', popAway); removeEventListener('pointerdown', popDown, true); removeEventListener('keydown', popKey, true);
      host.replaceChildren();
    },
  };
  return ctl;
}

// Pack screens show their messages with the same toast.
useToast((msg) => toast(msg));
