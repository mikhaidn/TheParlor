// Trackpad mode (a Parlor Lab experiment): a pad under the table that works like a laptop
// trackpad on a touchscreen.
//
//  · One finger on the pad moves a brass cursor over the table, relative motion × speed, so a
//    small thumb movement covers the whole board.
//  · Click: tap a second finger while the first rests on the pad (or, if the knob allows, a quick
//    tap with one finger). Click a card to pick it up, click a pile to drop it there.
//  · Drag: hold a second finger down and move the first; lift the second finger to drop.
//    Or, like a laptop trackpad: tap, then touch again and hold (or move) to pick up and drag;
//    lift to drop. A quick tap-tap is a double-click (sends a card home). So a lone tap waits
//    TAP_WAIT ms before clicking, to see whether a second touch follows.
//
// It plays through the table's own input: each click or drag is sent to the table as the pointer
// events a mouse would make at the cursor, so taps, drags, double-taps, undo and auto-moves all
// behave exactly as they do with a real mouse.

const PID = 9137; // the pointer id the cursor's events carry
const TAP_WAIT = 200; // ms a tap waits for a second touch (tap-and-hold drags, tap-tap double-clicks)
const HOLD_MS = 160;  // the second touch held this long (or moved) becomes a drag

/**
 * @param {HTMLElement} table  the element mountGame() drew into
 * @param {HTMLElement} pad    the element to turn into a trackpad
 * @param {() => { speed: number, tapClick: boolean, onFinger?: (what: 'down'|'up'|'cancel') => void }} opts
 *   read on every gesture, so knobs apply live. onFinger hears the steering finger land and lift when it
 *   isn't pressing (Card Toss: with a card held, that stroke is the throw).
 */
/** pad: the pad element, or several (a phone on its side has one each side of the cards); they all steer one cursor. */
export function attachTrackpad(table, pad, opts) {
  const pads = [].concat(pad);
  const cursor = document.createElement('div');
  cursor.className = 'pa-cursor';
  cursor.setAttribute('aria-hidden', 'true');
  document.body.appendChild(cursor);

  let x = 0, y = 0, placed = false;
  const fingers = new Map(); // pointerId → { x, y, t, moved }
  let lead = null;           // the finger that steers the cursor
  let pressed = false;       // a mouse button is "down" at the cursor
  let pendingClick = null;   // a tap's click, waiting TAP_WAIT for a second touch
  let second = null;         // the touch after a tap: { hold timer, dragging }

  // The cursor reaches the whole table, bar included (Undo, Hint, Menu), and stays on screen.
  const bounds = () => {
    const r = table.getBoundingClientRect();
    return { left: Math.max(0, r.left), top: Math.max(0, r.top), right: Math.min(innerWidth, r.right), bottom: Math.min(innerHeight, r.bottom), width: r.width, height: r.height };
  };
  function place() {
    const b = bounds();
    if (!placed) { const bd = (table.querySelector('.pl-board') || table).getBoundingClientRect(); x = bd.left + bd.width / 2; y = bd.top + bd.height / 3; placed = true; }
    x = Math.max(b.left, Math.min(b.right - 1, x));
    y = Math.max(b.top, Math.min(b.bottom - 1, y));
    cursor.style.transform = `translate(${x}px, ${y}px)`;
    cursor.classList.toggle('is-down', pressed);
  }

  // What's under the cursor: the topmost thing that isn't the cursor, a dwell ring or the pad itself.
  // Only the table and what floats over it (move popups, sheets) count: a sticky page header over the
  // table is skipped.
  const under = () => document.elementsFromPoint(x, y).find((el) => !el.closest('.pa-cursor, .pa-dwell, .pa-trackpad')
    && (table.contains(el) || el.closest('.pa-moves, .pl-scrim'))) || table;
  function send(type) {
    const target = under();
    target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, composed: true,
      clientX: x, clientY: y, pointerId: PID, pointerType: 'mouse', isPrimary: true,
      button: 0, buttons: type === 'pointerup' || !pressed ? 0 : 1,
    }));
  }
  const press = () => { if (pressed) return; pressed = true; send('pointerdown'); place(); };
  const release = () => { if (!pressed) return; pressed = false; send('pointerup'); place(); };
  // A click also presses buttons (Undo, menu items, popup choices): they listen for clicks, not pointers.
  const click = () => {
    press(); release();
    const b = under().closest('button:not([disabled]), a[href], [role="button"]:not([data-pile]), [role="menuitem"], [role="radio"], [role="switch"], [role="tab"]');
    if (b) b.click();
  };

  const down = (e) => {
    if (e.target.closest && e.target.closest('.pa-pad-btns')) return; // the pad's thumb buttons are plain buttons
    e.preventDefault();
    // The first finger on the screen (isPrimary) means every earlier finger has lifted, even if its
    // lift never reached the pad. Forget them, or the pad would treat this finger as a second one
    // and stop steering for good (seen on iPhone after a win or a new game).
    if (e.isPrimary && fingers.size) forget();
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now(), moved: 0 });
    if (lead == null) {
      lead = e.pointerId;
      if (pendingClick) {
        // A touch right after a tap: hold it (or move) to drag, lift it quickly to double-click.
        clearTimeout(pendingClick); pendingClick = null;
        second = { dragging: false, hold: setTimeout(() => { if (second && !second.dragging) { second.dragging = true; press(); } }, HOLD_MS) };
      }
      place();
      if (!second) opts().onFinger?.('down');
      return;
    }
    if (second) { clearTimeout(second.hold); second = null; }
    // A second finger: the mouse button goes down (a quick lift makes it a click, holding drags).
    press();
  };
  // Moves and lifts are heard on the whole window, not just the pad: a game re-renders the table on
  // every move, which takes the pad out of the page for a moment and can lose its pointer capture,
  // and a sheet (win screen, menu) can open over the pad while a finger is still down.
  function forget() {
    fingers.clear(); lead = null;
    opts().onFinger?.('cancel');
    if (second) { clearTimeout(second.hold); second = null; }
    release();
  }
  function onMove(e) {
    const f = fingers.get(e.pointerId);
    if (!f) return;
    e.preventDefault();
    const dx = e.clientX - f.x, dy = e.clientY - f.y;
    f.x = e.clientX; f.y = e.clientY; f.moved += Math.abs(dx) + Math.abs(dy);
    if (e.pointerId !== lead) return;
    if (second && !second.dragging && f.moved > 6) { clearTimeout(second.hold); second.dragging = true; press(); }
    const k = opts().speed;
    x += dx * k; y += dy * k;
    place();
    send('pointermove'); // while pressed it drags; otherwise it hovers (hover outlines, hover to click)
  }
  function lift(e) {
    const f = fingers.get(e.pointerId);
    if (!f) return;
    fingers.delete(e.pointerId);
    if (e.pointerId === lead) {
      // One finger alone, a quick tap that barely moved: a click, if the knob allows it.
      const quick = performance.now() - f.t < 220 && f.moved < 8;
      lead = fingers.size ? fingers.keys().next().value : null;
      if (!second && !pressed) opts().onFinger?.(e.type === 'pointerup' ? 'up' : 'cancel');
      if (second) {
        clearTimeout(second.hold);
        const dragging = second.dragging; second = null;
        if (dragging) release(); else { click(); click(); } // tap-tap: a double-click
        return;
      }
      if (pressed && !fingers.size) release();
      else if (quick && !pressed && opts().tapClick) pendingClick = setTimeout(() => { pendingClick = null; click(); }, TAP_WAIT);
      return;
    }
    release();
  }
  addEventListener('pointermove', onMove, { capture: true, passive: false });
  addEventListener('pointerup', lift, true);
  addEventListener('pointercancel', lift, true);
  const noMenu = (e) => e.preventDefault();
  // Some browsers (e-ink readers' especially) ignore touch-action and take a finger sliding down the
  // pad as pull-to-refresh. Cancelling the touch itself is the older, stronger way to keep it; the
  // pad still hears pointer events. The thumb buttons keep their own touches so they still click.
  const hold = (e) => { if (e.cancelable && !(e.target.closest && e.target.closest('.pa-pad-btns'))) e.preventDefault(); };
  for (const p of pads) {
    p.addEventListener('pointerdown', down);
    p.addEventListener('contextmenu', noMenu);
    p.addEventListener('touchstart', hold, { passive: false });
    p.addEventListener('touchmove', hold, { passive: false });
  }
  addEventListener('resize', place);
  addEventListener('scroll', place, { passive: true });
  requestAnimationFrame(place);

  return {
    refresh: place,
    /** Put the cursor somewhere (Card Toss: back on the next card after a throw). */
    moveTo(nx, ny) { x = nx; y = ny; placed = true; place(); },
    destroy() {
      clearTimeout(pendingClick); cursor.remove();
      removeEventListener('resize', place); removeEventListener('scroll', place);
      removeEventListener('pointermove', onMove, { capture: true }); removeEventListener('pointerup', lift, true); removeEventListener('pointercancel', lift, true);
      // The pads outlive the trackpad (the game keeps them while Trackpad is off), so turning it back on mustn't double their listeners.
      for (const p of pads) { p.removeEventListener('pointerdown', down); p.removeEventListener('contextmenu', noMenu); p.removeEventListener('touchstart', hold); p.removeEventListener('touchmove', hold); }
    },
  };
}
