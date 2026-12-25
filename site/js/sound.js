// Sound (Settings → Sound). Every sound is made on the spot with Web Audio, so there are no files
// to download or cache and the app stays the same size offline. Later a pack, or the Sound Studio
// (design canvas → "Sound Studio"), can swap in recordings slot by slot with setTakes().
//
//  · Slots: one per thing that happens on the table (SLOTS below).
//  · Every play varies a little in pitch and loudness, so a run of cards never sounds mechanical.
//  · Cards going home ring a note that climbs with rank, so a run home plays a rising scale.
//  · iPhone: the audio session is "ambient": the silent switch mutes it and music keeps playing.
//  · Nothing plays until the first tap or key press (browsers require one), or while the page is hidden.

export const SLOTS = ['pick', 'place', 'home', 'draw', 'deal', 'shuffle', 'nope', 'undo', 'hint', 'win'];
const VOLUMES = { 1: 0.35, 2: 0.6, 3: 1 }; // Settings → Volume: quiet, medium, loud

let cfg = { on: false, volume: 2 };
let around = null; // how loud the page around a shared table wants it (shared.js), instead of Settings
let ctx = null, master = null, noise = null;
const takes = new Map();  // slot → [AudioBuffer], recordings that replace the made-up sound
const heard = [];         // the last slots played, for tests and the Lab recorder

/** Settings → Sound. Call on start and whenever settings change. */
export function configureSound(s = {}) {
  cfg = { on: !!s.on, volume: VOLUMES[s.volume] ? s.volume : 2 };
  setLevel();
}

/** 0 (off) to 1, from the page around a shared table. It counts instead of Settings → Sound. */
export function setLoudness(to) {
  around = Math.max(0, Math.min(1, +to || 0));
  setLevel();
  wake();
}

const isOn = () => (around === null ? cfg.on : around > 0);
function setLevel() { if (master) master.gain.value = (around ?? VOLUMES[cfg.volume]) * 0.55; }

/** Recordings for a slot (several takes, one picked at random each time); [] goes back to the made-up sound. */
export function setTakes(slot, buffers) {
  if (buffers && buffers.length) takes.set(slot, buffers); else takes.delete(slot);
}

/** The audio clock, made on the first tap; Sound Studio uses it to decode recordings. */
export function audioContext() { return start(); }

export function heardSounds() { return heard.slice(); }

/** Play one buffer now, at the current volume (a pack's "Hear it"). Plays even with Sound off: the player asked. */
export function playBuffer(buf) {
  const c = start();
  if (!c) return;
  c.resume().catch(() => {});
  const src = c.createBufferSource(); src.buffer = buf; src.connect(master); src.start();
}

/** Play Parlor's own sound for a slot now, even with Sound off (Sound Studio's play buttons). */
export async function previewSlot(slot) { playBuffer(await renderSlot(slot)); }

/** Slots that play recordings now (a pack's sounds). */
export function recordedSlots() { return [...takes.keys()]; }

/**
 * Parlor's own sound for a slot, rendered to an AudioBuffer (for the pack template). Home is
 * rendered at the rank recordings are played back unchanged at, so a template file round-trips.
 */
export async function renderSlot(slot) {
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const secs = { win: 2.6, shuffle: 1.1, deal: 0.5 }[slot] || 0.7;
  const off = new OAC(1, Math.ceil(44100 * secs), 44100);
  const saved = [ctx, master, noise];
  ctx = off;
  master = off.createGain(); master.gain.value = 0.8; master.connect(off.destination);
  noise = makeNoise(off);
  try { (MADE[slot] || MADE.place)(0.01, { rank: HOME_FLAT_RANK }); } finally { [ctx, master, noise] = saved; }
  return off.startRendering();
}

function start() {
  if (ctx) return ctx;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  try {
    // iPhone: ambient follows the silent switch and mixes with the player's music.
    if (navigator.audioSession) navigator.audioSession.type = 'ambient';
    ctx = new AC({ latencyHint: 'interactive' });
  } catch { return null; }
  master = ctx.createGain();
  setLevel();
  // A gentle limiter, so a chord or a long run home never clips.
  const limit = ctx.createDynamicsCompressor();
  limit.threshold.value = -10; limit.knee.value = 6; limit.ratio.value = 8;
  master.connect(limit).connect(ctx.destination);
  noise = makeNoise(ctx);
  return ctx;
}

function makeNoise(c) {
  const b = c.createBuffer(1, c.sampleRate, c.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return b;
}

// Browsers only start audio from a tap, click or key press. Wake it then, and sleep while hidden.
function wake() {
  if (!isOn()) return;
  const c = start();
  if (c && c.state !== 'running') c.resume().catch(() => {});
}
for (const ev of ['pointerdown', 'touchend', 'keydown', 'click']) addEventListener(ev, wake, { capture: true, passive: true });
document.addEventListener('visibilitychange', () => {
  if (!ctx) return;
  if (document.hidden) ctx.suspend().catch(() => {}); else if (isOn()) ctx.resume().catch(() => {});
});

const jitter = (amount) => 1 + (Math.random() - 0.5) * 2 * amount;

/**
 * Play a slot. opts: { rank: 1–13 (home: the note), delay: ms from now (to land with an animation) }.
 * Quietly does nothing when sound is off or audio can't start.
 */
export function sound(slot, opts = {}) {
  if (!isOn()) return;
  // Hovering can ask for sounds before the first tap, click or key. The browser would hold them all
  // and play them at once on that first press, so they're dropped instead.
  // On a shared table the press may have been on the page around it, which only the clock knows.
  if (around === null ? navigator.userActivation && !navigator.userActivation.hasBeenActive : ctx?.state !== 'running') return;
  heard.push(slot); if (heard.length > 50) heard.shift();
  const c = start();
  if (!c || c.state === 'closed') return;
  if (c.state !== 'running') c.resume().catch(() => {});
  const t = c.currentTime + 0.005 + Math.max(0, opts.delay || 0) / 1000;
  const recorded = takes.get(slot);
  try {
    // A recorded home sound climbs too, half as steeply, unchanged at HOME_FLAT_RANK.
    if (recorded) playTake(recorded, t, slot === 'home' ? (rankSemis(opts.rank) - rankSemis(HOME_FLAT_RANK)) / 2 : 0);
    else (MADE[slot] || MADE.place)(t, opts);
  } catch { /* a sound is never worth an error */ }
}

// ---------- recordings ----------
function playTake(list, t, semis) {
  const src = ctx.createBufferSource();
  src.buffer = list[Math.floor(Math.random() * list.length)];
  src.playbackRate.value = Math.pow(2, semis / 12) * jitter(0.03);
  const g = ctx.createGain(); g.gain.value = jitter(0.12);
  src.connect(g).connect(master);
  src.start(t);
}

// ---------- made-up sounds ----------
// A note for each rank on a major pentatonic scale from middle C: ace is C4, king is E6.
const PENTA = [0, 2, 4, 7, 9];
const HOME_FLAT_RANK = 6;
function rankSemis(rank) {
  const i = Math.min(12, Math.max(0, (rank || 1) - 1));
  return PENTA[i % 5] + 12 * Math.floor(i / 5);
}
const hz = (semis) => 261.63 * Math.pow(2, semis / 12);

/** A burst of filtered noise: the paper-and-felt part of a card. */
function burst(t, { dur = 0.05, freq = 1800, q = 0.8, type = 'bandpass', gain = 0.4, to = null, attack = 0.002 }) {
  const src = ctx.createBufferSource();
  src.buffer = noise;
  src.playbackRate.value = jitter(0.1);
  const f = ctx.createBiquadFilter();
  f.type = type; f.Q.value = q;
  f.frequency.setValueAtTime(freq * jitter(0.06), t);
  if (to) f.frequency.exponentialRampToValueAtTime(to, t + dur);
  const g = ctx.createGain();
  const peak = gain * jitter(0.15);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f).connect(g).connect(master);
  src.start(t, Math.random() * 0.5, dur + 0.02);
}

/** A short tone: thumps and bells. */
function tone(t, { freq, dur = 0.2, type = 'sine', gain = 0.3, to = null, attack = 0.004 }) {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(master);
  o.start(t); o.stop(t + dur + 0.02);
}

/** A soft mallet note (a sine plus its bright overtone, which dies first). */
function bell(t, freq, gain = 0.22, dur = 0.5) {
  const f = freq * jitter(0.004);
  tone(t, { freq: f, dur, gain });
  tone(t, { freq: f * 2.76, dur: dur * 0.35, gain: gain * 0.25 });
}

const MADE = {
  pick: (t) => burst(t, { dur: 0.035, freq: 3800, type: 'highpass', gain: 0.12 }),
  place: (t) => {
    burst(t, { dur: 0.06, freq: 1900, q: 0.7, gain: 0.42 });
    tone(t, { freq: 150 * jitter(0.05), to: 85, dur: 0.07, gain: 0.25 });
  },
  home: (t, o) => {
    MADE.place(t);
    bell(t + 0.01, hz(rankSemis(o.rank)), 0.16, 0.45);
  },
  draw: (t) => burst(t, { dur: 0.1, freq: 1100, to: 4200, q: 1.2, gain: 0.26, attack: 0.02 }),
  deal: (t) => { for (let i = 0; i < 10; i++) burst(t + i * 0.032, { dur: 0.04, freq: 2100, q: 0.9, gain: 0.22 }); },
  shuffle: (t) => {
    // A riffle: ticks that speed up, then the deck squared with a thump.
    let at = t;
    for (let i = 0; i < 22; i++) { burst(at, { dur: 0.025, freq: 2600 + i * 40, q: 1.5, gain: 0.13 }); at += 0.03 - i * 0.0008; }
    MADE.place(at + 0.05);
  },
  nope: (t) => {
    tone(t, { freq: 170, to: 140, dur: 0.08, type: 'triangle', gain: 0.32 });
    tone(t + 0.1, { freq: 150, to: 120, dur: 0.09, type: 'triangle', gain: 0.28 });
  },
  undo: (t) => burst(t, { dur: 0.11, freq: 4200, to: 1000, q: 1.2, gain: 0.24, attack: 0.02 }),
  hint: (t) => { bell(t, hz(19), 0.13, 0.4); bell(t + 0.12, hz(24), 0.11, 0.55); },
  win: (t) => {
    [0, 4, 7, 12, 16].forEach((s, i) => bell(t + i * 0.09, hz(12 + s), 0.15, 0.7));
    [0, 4, 7].forEach((s) => bell(t + 0.55, hz(12 + s), 0.1, 1.4));
  },
};
