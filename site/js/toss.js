// Card Toss: how a flick becomes a throw, and how a card flies, bounces and lands in the hat.
// Pure numbers, no page (tests/toss.test.mjs runs it in Node); site/js/toss-page.js draws it.
//
// Units are metres and seconds. x is right, y is up, z is away from the player. The hat stands on
// its crown, opening up, at (0, 0, feel.distance). Cards are drawn larger than life so a phone can
// show them.

export const HAT = { r: 0.36, brim: 0.16, h: 0.5 };
export const CARD = { w: 0.23, h: 0.32 };
export const HOLD = { x: 0, y: 0.8, z: 0.1 }; // where the card in hand sits
export const WALL = 5.6;                        // the back wall
export const DT = 1 / 120;

/** What the Feel panel changes. Bests only count at these values. */
export const FEEL = { power: 100, gravity: 7.5, spin: 100, help: 50, distance: 3.2 };
export const FEEL_RANGE = {
  power: { min: 60, max: 150, step: 5 },
  gravity: { min: 4, max: 14, step: 0.5 },
  spin: { min: 0, max: 200, step: 10 },
  help: { min: 0, max: 100, step: 5 },
  distance: { min: 2.2, max: 4.6, step: 0.1 },
};
export const isShippedFeel = (f) => Object.keys(FEEL).every((k) => f[k] === FEEL[k]);
/** Saved values, kept in range; anything missing or odd goes back to the shipped one. */
export function cleanFeel(f) {
  const out = { ...FEEL };
  for (const k of Object.keys(FEEL)) {
    const v = f && f[k], r = FEEL_RANGE[k];
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = Math.min(r.max, Math.max(r.min, v));
  }
  return out;
}

const LOFT = 38 * Math.PI / 180; // every throw leaves at this angle; the flick's speed sets the distance
const AIR = 0.25;                // air drag, per second
const CURL = 1.7;                // sideways pull of a fully curved swipe, m/s²
export const GOOD_FLICK = 1.7;   // finger speed (px/ms) that reaches the hat at the shipped feel
const AIM = 0.6;                 // a swipe 10° off straight sends the card 6° off
const MIN_FLICK = 0.35;          // slower than this and the card stays in hand
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * Read a flick from the finger's path: [{ x, y, t }] in px and ms, oldest first, and when it lifted.
 * Returns { speed px/ms, angle (0 = straight up the screen, + = right), curve −1…1 }, or null when
 * it wasn't a throw (too slow, sideways or down, or the finger stopped first).
 */
export function readFlick(samples, upAt) {
  const end = samples[samples.length - 1];
  if (!end || samples.length < 2 || upAt - end.t > 90) return null;
  // The fastest stretch of 35–80 ms in the last 120 ms: steadier than the last two points, and it
  // ignores the finger slowing as it lifts.
  const recent = samples.filter((s) => end.t - s.t <= 120);
  let best = null;
  const tryPair = (a, b) => {
    const dt = b.t - a.t, dx = b.x - a.x, dy = a.y - b.y;
    if (dt <= 0) return;
    const speed = Math.hypot(dx, dy) / Math.max(dt, 16);
    if (!best || speed > best.speed) best = { speed, dx, dy };
  };
  for (let i = 0; i < recent.length; i++) for (let j = i + 1; j < recent.length; j++) {
    const dt = recent[j].t - recent[i].t;
    if (dt >= 35 && dt <= 80) tryPair(recent[i], recent[j]);
  }
  if (!best) tryPair(recent[0], end); // a very short flick
  if (!best || best.speed < MIN_FLICK || best.dy <= Math.abs(best.dx) * 0.6) return null;
  return { speed: best.speed, angle: Math.atan2(best.dx, best.dy), curve: readCurve(samples.filter((s) => end.t - s.t <= 220)) };
}

/** How much the path bends. Thumbs swing in an arc by nature, so a slight bend counts as straight. */
function readCurve(path) {
  if (path.length < 4) return 0;
  const a = path[0], b = path[path.length - 1];
  if (Math.hypot(b.x - a.x, b.y - a.y) < 50) return 0;
  const third = Math.max(1, Math.floor(path.length / 3));
  const heading = (p, q) => Math.atan2(q.x - p.x, p.y - q.y);
  let d = heading(path[path.length - 1 - third], b) - heading(a, path[third]);
  d = Math.atan2(Math.sin(d), Math.cos(d));
  const bend = Math.abs(d) - 0.2;
  return bend > 0 ? Math.sign(d) * Math.min(1, bend / 0.7) : 0;
}

const velocity = (u, yaw) => ({ vx: u * Math.cos(LOFT) * Math.sin(yaw), vy: u * Math.sin(LOFT), vz: u * Math.cos(LOFT) * Math.cos(yaw) });

/** Where a throw comes down through the height of the hat's opening. */
export function landing(u, yaw, curve, feel) {
  const c = { ...HOLD, ...velocity(u, yaw), curve };
  for (let i = 0; i < 1200; i++) { fly(c, DT, feel); if (c.vy < 0 && c.y <= HAT.h) break; }
  return { x: c.x, z: c.z };
}

function fly(c, dt, feel) {
  c.vx += (c.curve * CURL * feel.spin / 100 - c.vx * AIR) * dt;
  c.vy += (-feel.gravity - c.vy * AIR) * dt;
  c.vz += -c.vz * AIR * dt;
  c.x += c.vx * dt; c.y += c.vy * dt; c.z += c.vz * dt;
}

/** The throw that lands in the middle of the hat, for this feel and curve. */
export function perfect(feel, curve = 0) {
  let yaw = 0, u = 4;
  for (let pass = 0; pass < 4; pass++) {
    let lo = 1, hi = 14;
    for (let i = 0; i < 24; i++) { u = (lo + hi) / 2; if (landing(u, yaw, curve, feel).z < feel.distance) lo = u; else hi = u; }
    yaw -= Math.atan2(landing(u, yaw, curve, feel).x, feel.distance - HOLD.z);
  }
  return { u, yaw };
}
const BASE_U = perfect(FEEL).u;

/** Flick → launch. Aim help pulls near misses toward the perfect throw and leaves wild ones alone. */
export function launch(flick, feel) {
  const aim = perfect(feel, flick.curve);
  let u = BASE_U * (feel.power / 100) * Math.sqrt(clamp(flick.speed, 0.2, 6) / GOOD_FLICK);
  let yaw = flick.angle * AIM;
  const help = feel.help / 100;
  // One weight for both, so strength is only corrected when the aim was close too.
  const near = Math.exp(-(((u - aim.u) / (0.2 * aim.u)) ** 2) - ((yaw - aim.yaw) / 0.15) ** 2);
  u += (aim.u - u) * help * near;
  yaw += (aim.yaw - yaw) * help * near;
  return { u, yaw, curve: flick.curve };
}

/** A card leaving the hand. */
export function throwCard(l) {
  return {
    state: 'fly', ...HOLD, ...velocity(l.u, l.yaw), curve: l.curve,
    tilt: 1.15, roll: 0, turn: 0, turnV: (l.curve || (l.yaw < 0 ? -0.3 : 0.3)) * 12, rollV: 0,
    bounces: 0, result: null, why: null,
  };
}

/**
 * Move one card on by DT. Returns what just happened: null, 'in', 'rim', 'knock' (wall or side of the
 * hat) or 'floor'. card.result becomes 'in' or 'out' once decided; card.why says how it missed
 * ('short', 'long', 'left', 'right', 'rim').
 */
export function step(c, feel, resting = []) {
  if (c.state === 'done') return null;
  const hz = feel.distance;
  if (c.state === 'sink') {
    // Inside the hat: drop to the pile of cards already there, kept off the sides.
    c.vy -= 9 * DT; c.y = Math.max(c.sinkTo, c.y + c.vy * DT);
    const k = 1 - Math.exp(-10 * DT);
    c.x += (c.sinkX - c.x) * k; c.z += (c.sinkZ - c.z) * k;
    c.tilt += (1.25 - c.tilt) * k; c.roll += (c.sinkRoll - c.roll) * k; c.turn += (Math.round(c.turn / Math.PI) * Math.PI - c.turn) * k;
    if (c.y <= c.sinkTo && Math.hypot(c.sinkX - c.x, c.sinkZ - c.z) < 0.004) c.state = 'done';
    return null;
  }
  if (c.state === 'slide') {
    const k = Math.exp(-5 * DT);
    c.vx *= k; c.vz *= k; c.turnV *= k;
    c.x += c.vx * DT; c.z = Math.min(WALL - 0.2, c.z + c.vz * DT); c.turn += c.turnV * DT;
    pushOff(c, hz);
    const e = 1 - Math.exp(-14 * DT);
    c.tilt += (0 - c.tilt) * e; c.roll += (Math.round(c.roll / Math.PI) * Math.PI - c.roll) * e;
    if (Math.hypot(c.vx, c.vz) < 0.02 && Math.abs(c.tilt) < 0.01) c.state = 'done';
    return null;
  }

  const was = { y: c.y, r: Math.hypot(c.x, c.z - hz) };
  fly(c, DT, feel);
  c.turn += c.turnV * DT; c.roll += c.rollV * DT;
  c.tilt += (0.42 - c.tilt) * (1 - Math.exp(-4 * DT));
  const r = Math.hypot(c.x, c.z - hz);
  let event = null;

  if (was.y >= HAT.h && c.y < HAT.h) {
    if (!c.why) c.why = missed(c, hz);
    if (r < HAT.r - 0.04) { sink(c, hz); return 'in'; }
    if (r < HAT.r + HAT.brim) {
      // The brim. Cards already lying there get knocked in by a near hit.
      for (const o of resting) if (o !== c && o.onBrim && Math.hypot(o.x - c.x, o.z - c.z) < 0.4) sink(o, hz);
      c.y = HAT.h; c.bounces++; c.why = 'rim';
      if (c.bounces >= 3 || Math.abs(c.vy) < 0.9) {
        if (r < HAT.r + 0.05) { sink(c, hz); return 'in'; } // tips over the edge
        Object.assign(c, { state: 'done', onBrim: true, result: 'out', tilt: 0, roll: 0, y: HAT.h + 0.005 });
        return 'rim';
      }
      c.vy = -c.vy * 0.36; c.vx *= 0.45; c.vz *= 0.45; c.curve = 0; c.turnV *= -0.5;
      return 'rim';
    }
  }
  if (c.y < HAT.h && r < HAT.r && was.r >= HAT.r) {
    // The side of the hat.
    const nx = c.x / r, nz = (c.z - hz) / r, into = c.vx * nx + c.vz * nz;
    if (into < 0) { c.vx -= 1.3 * into * nx; c.vz -= 1.3 * into * nz; c.vx *= 0.5; c.vz *= 0.5; }
    pushOff(c, hz); c.curve = 0; c.rollV = 5;
    event = 'knock';
  }
  if (c.z > WALL && c.vz > 0) { c.z = WALL; c.vz *= -0.22; c.vx *= 0.5; c.curve = 0; c.rollV = 6; event = 'knock'; }
  if (c.y <= 0.004) {
    Object.assign(c, { y: 0.004, vy: 0, state: 'slide', result: 'out', rollV: 0, why: c.why || missed(c, hz) });
    c.vx *= 0.55; c.vz *= 0.55;
    return 'floor';
  }
  return event;
}

function missed(c, hz) {
  const dx = c.x, dz = c.z - hz;
  if (Math.abs(dx) > Math.abs(dz)) return dx < 0 ? 'left' : 'right';
  return dz < 0 ? 'short' : 'long';
}
function pushOff(c, hz) {
  const r = Math.hypot(c.x, c.z - hz) || 1e-6;
  if (c.y < HAT.h && r < HAT.r) { c.x = c.x / r * HAT.r; c.z = hz + (c.z - hz) / r * HAT.r; }
}
function sink(c, hz) {
  // Cards stand in the hat with their tops showing, spread a little by where they fell in.
  const spread = clamp(c.x / HAT.r, -1, 1), wob = Math.sin(c.turn * 7); // no two stand quite alike
  Object.assign(c, {
    state: 'sink', result: 'in', onBrim: false, why: null, vy: Math.min(c.vy * 0.4, -0.6),
    sinkX: spread * 0.14 + wob * 0.06, sinkZ: hz + clamp((c.z - hz) * 0.4, -0.12, 0.12), sinkRoll: spread * 0.3 + wob * 0.22, sinkTo: HAT.h - 0.05 + wob * 0.02,
  });
}
