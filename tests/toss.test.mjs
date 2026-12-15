// node tests/toss.test.mjs — Card Toss: reading a flick, and where throws land.
import assert from 'node:assert/strict';
import { FEEL, FEEL_RANGE, GOOD_FLICK, HAT, cleanFeel, isShippedFeel, landing, launch, perfect, readFlick, step, throwCard } from '../site/js/toss.js';

/** A finger path: px/ms, angle from straight up, bend in radians over the stroke. */
const path = (speed, angle = 0, bend = 0, ms = 120, every = 8) => {
  const out = [{ x: 200, y: 600, t: 0 }];
  for (let t = every; t <= ms; t += every) {
    const a = angle + bend * (t / ms - 0.5), p = out[out.length - 1];
    out.push({ x: p.x + Math.sin(a) * speed * every, y: p.y - Math.cos(a) * speed * every, t });
  }
  return out;
};
const play = (flick, feel = FEEL, resting = []) => {
  const c = throwCard(launch(flick, feel)), events = [];
  for (let i = 0; i < 120 * 20 && c.state !== 'done'; i++) { const e = step(c, feel, resting); if (e) events.push(e); }
  assert.equal(c.state, 'done', 'every throw comes to rest');
  assert.ok([c.x, c.y, c.z].every(Number.isFinite));
  return { ...c, events };
};

// Reading a flick.
const f = readFlick(path(GOOD_FLICK, 0.1), 124);
assert.ok(Math.abs(f.speed - GOOD_FLICK) < 0.01 && Math.abs(f.angle - 0.1) < 0.01 && f.curve === 0);
assert.equal(readFlick(path(GOOD_FLICK), 400), null, 'a finger that stopped before lifting keeps the card');
assert.equal(readFlick(path(0.1), 124), null, 'a slow lift keeps the card');
assert.equal(readFlick(path(2, Math.PI), 124), null, 'a flick down keeps the card');
assert.equal(readFlick([{ x: 0, y: 0, t: 0 }], 10), null, 'a tap keeps the card');
assert.ok(readFlick(path(2, 0, 1.4), 124).curve > 0.3 && readFlick(path(2, 0, -1.4), 124).curve < -0.3);
assert.equal(readFlick(path(2, 0, 0.2), 124).curve, 0, 'a thumb’s natural arc is straight');

// The good flick lands in the hat; too soft, too hard and off line miss, and say why.
const at = (k, angle = 0, curve = 0) => ({ speed: GOOD_FLICK * k, angle, curve });
assert.equal(play(at(1)).result, 'in');
for (const [k, a, why] of [[0.35, 0, 'short'], [2.6, 0, 'long'], [1, -0.6, 'left'], [1, 0.6, 'right']]) {
  const r = play(at(k, a));
  assert.deepEqual([r.result, r.why], ['out', why], `${k} at ${a}`);
}
// Perfect throws hit the middle at any feel, curved or not.
for (const distance of [2.2, 3.2, 4.6]) for (const gravity of [4, 14]) for (const curve of [0, 0.8]) {
  const feel = { ...FEEL, distance, gravity }, p = perfect(feel, curve), l = landing(p.u, p.yaw, curve, feel);
  assert.ok(Math.hypot(l.x, l.z - distance) < 0.1, `perfect at ${distance} m, gravity ${gravity}, curve ${curve}: ${JSON.stringify(l)}`);
}
// Aim help widens the window, and never makes a throw worse.
const window = (help) => { let n = 0; for (let k = 0.5; k < 1.8; k += 0.02) if (play(at(k), { ...FEEL, help }).result === 'in') n++; return n; };
const [none, half, full] = [window(0), window(50), window(100)];
assert.ok(none >= 5 && half > none && full > half, `window ${none} ${half} ${full}`);
// A card on the brim is knocked in by the next one to land beside it.
{
  const lying = { state: 'done', onBrim: true, result: 'out', x: 0, y: HAT.h, z: FEEL.distance - HAT.r - 0.1, vx: 0, vy: 0, vz: 0, tilt: 0, roll: 0, turn: 0 };
  const c = throwCard({ u: 3, yaw: 0, curve: 0 });
  Object.assign(c, { x: 0, y: HAT.h + 0.01, z: FEEL.distance - HAT.r - 0.08, vx: 0, vy: -2, vz: 0 });
  assert.equal(step(c, FEEL, [lying]), 'rim');
  assert.equal(lying.result, 'in');
}
// Random throws at random feels always settle, in or out.
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
for (let i = 0; i < 1500; i++) {
  const feel = Object.fromEntries(Object.entries(FEEL_RANGE).map(([k, r]) => [k, r.min + rnd() * (r.max - r.min)]));
  assert.ok(['in', 'out'].includes(play({ speed: 0.35 + rnd() * 5, angle: (rnd() - 0.5) * 2, curve: rnd() * 2 - 1 }, feel).result));
}
// Saved feels are kept in range.
assert.deepEqual(cleanFeel({ power: 9999, gravity: 'x', spin: -5 }), { ...FEEL, power: 150, spin: 0 });
assert.ok(isShippedFeel(cleanFeel(null)) && !isShippedFeel({ ...FEEL, help: 0 }));
// How forgiving is it? A player whose flicks vary by ±s in speed and ±4° in aim.
const gauss = () => Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd());
const rate = (s) => { let n = 0; for (let i = 0; i < 600; i++) if (play(at(Math.max(0.25, 1 + gauss() * s), gauss() * 0.07)).result === 'in') n++; return Math.round(n / 6); };
console.log(`toss: ok · good-flick window (of 65): help 0 ${none}, 50 ${half}, 100 ${full} · hit rate: steady hand ${rate(0.12)}%, average ${rate(0.22)}%, shaky ${rate(0.35)}%`);
