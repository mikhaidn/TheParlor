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
 * @param {() => { speed: number, tapClick: boolean }} opts  read on every gesture, so knobs apply live
 */
export function attachTrackpad(table, pad, opts) {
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

  const bounds = () => (table.querySelector('.pl-board') || table).getBoundingClientRect();
  function place() {
    const b = bounds();
    if (!placed) { x = b.left + b.width / 2; y = b.top + b.height / 3; placed = true; }
    x = Math.max(b.left, Math.min(b.right - 1, x));
    y = Math.max(b.top, Math.min(b.bottom - 1, y));
    cursor.style.transform = `translate(${x}px, ${y}px)`;
    cursor.classList.toggle('is-down', pressed);
  }

  function send(type) {
    // The topmost thing under the cursor that belongs to the table (a sticky header may sit over it).
    const target = document.elementsFromPoint(x, y).find((el) => table.contains(el)) || table;
    target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, composed: true,
      clientX: x, clientY: y, pointerId: PID, pointerType: 'mouse', isPrimary: true,
      button: 0, buttons: type === 'pointerup' ? 0 : 1,
    }));
  }
  const press = () => { if (pressed) return; pressed = true; send('pointerdown'); place(); };
  const release = () => { if (!pressed) return; pressed = false; send('pointerup'); place(); };
  const click = () => { press(); release(); };

  pad.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    try { pad.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now(), moved: 0 });
    if (lead == null) {
      lead = e.pointerId;
      if (pendingClick) {
        // A touch right after a tap: hold it (or move) to drag, lift it quickly to double-click.
        clearTimeout(pendingClick); pendingClick = null;
        second = { dragging: false, hold: setTimeout(() => { if (second && !second.dragging) { second.dragging = true; press(); } }, HOLD_MS) };
      }
      place();
      return;
    }
    if (second) { clearTimeout(second.hold); second = null; }
    // A second finger: the mouse button goes down (a quick lift makes it a click, holding drags).
    press();
  });
  pad.addEventListener('pointermove', (e) => {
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
    if (pressed) send('pointermove');
  });
  function lift(e) {
    const f = fingers.get(e.pointerId);
    if (!f) return;
    fingers.delete(e.pointerId);
    if (e.pointerId === lead) {
      // One finger alone, a quick tap that barely moved: a click, if the knob allows it.
      const quick = performance.now() - f.t < 220 && f.moved < 8;
      lead = fingers.size ? fingers.keys().next().value : null;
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
  pad.addEventListener('pointerup', lift);
  pad.addEventListener('pointercancel', lift);
  pad.addEventListener('contextmenu', (e) => e.preventDefault());
  addEventListener('resize', place);
  addEventListener('scroll', place, { passive: true });
  requestAnimationFrame(place);

  return {
    refresh: place,
    destroy() { clearTimeout(pendingClick); cursor.remove(); removeEventListener('resize', place); removeEventListener('scroll', place); },
  };
}
