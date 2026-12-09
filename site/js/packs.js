// Theme packs you can add (design canvas → "Packs you can add"). A .parlor file is a zip:
//
//   pack.json        the pack, in the design system's pack format (design/system/content-model.md),
//                    plus "media": which pictures and recordings it brings
//   images/…         back, felt, jack, queen, king  (PNG, JPEG or WebP)
//   sounds/…         one or more takes per sound slot  (WAV, MP3, M4A or OGG)
//
//   "media": {
//     "images": { "back": "images/back.png", "felt": "images/felt.png", "jack": "images/jack.png", … },
//     "sounds": { "place": ["sounds/place-1.wav", "sounds/place-2.wav"], "home": ["sounds/home.wav"], … },
//     "tintCourts": true
//   }
//
// Anything left out keeps Parlor's own. A plain pack .json (no pictures or sounds) works too.
// Packs are data only: nothing in one ever runs. Pictures fill the card back, the felt and the
// court cards' art window; the app always draws the corner rank and suit itself.
// Installed packs live in IndexedDB on this device. Adding a pack with the same id replaces it,
// so edit → add again is the way to try changes.

import { P } from './boot.js';
import { SLOTS, setTakes, audioContext, renderSlot } from './sound.js';

export const LIMITS = { files: 60, total: 20e6, image: 2e6, sound: 1.5e6, seconds: 3, json: 200e3 };
const IMAGE_KEYS = ['back', 'felt', 'jack', 'queen', 'king'];
const ID = /^[a-z0-9][a-z0-9.-]{0,63}$/;

/** A problem with a pack file: key is a copy key (packs.err.*), vars fill its holes. */
export class PackError extends Error {
  constructor(key, vars = {}) { super(key); this.key = key; this.vars = vars; }
}

// ---------- zip ----------
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(b) { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

/** Read a zip: { path → Uint8Array }. Stored and deflated entries (what every zip tool writes). */
export async function readZip(buf) {
  const u8 = new Uint8Array(buf), dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 66000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new PackError('packs.err.notZip');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  if (count > LIMITS.files) throw new PackError('packs.err.tooMany', { n: LIMITS.files });
  const out = {};
  let total = 0;
  const dec = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new PackError('packs.err.notZip');
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), size = dv.getUint32(p + 24, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/') || name.startsWith('__MACOSX/') || /(^|\/)\.[^/]*$/.test(name)) continue; // folders, Mac and hidden files
    total += size;
    if (total > LIMITS.total) throw new PackError('packs.err.tooBig', { mb: LIMITS.total / 1e6 });
    const at = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true);
    const raw = u8.subarray(at, at + csize);
    let data;
    if (method === 0) data = raw.slice();
    else if (method === 8) {
      if (typeof DecompressionStream === 'undefined') throw new PackError('packs.err.unzip');
      data = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    } else throw new PackError('packs.err.unzip');
    out[name] = data;
  }
  return stripRoot(out);
}
// Zipping a folder (rather than its contents) puts everything under "Folder/": take that off.
function stripRoot(files) {
  if (files['pack.json']) return files;
  const top = Object.keys(files).filter((k) => k.endsWith('/pack.json')).sort((x, y) => x.length - y.length)[0];
  if (!top) return files;
  const pre = top.slice(0, -'pack.json'.length), out = {};
  for (const [k, v] of Object.entries(files)) if (k.startsWith(pre)) out[k.slice(pre.length)] = v;
  return out;
}

/** Write a zip (stored, no compression: pictures and sounds barely shrink anyway). */
export function writeZip(entries) {
  const enc = new TextEncoder(), parts = [], central = [];
  let off = 0;
  for (const { path, data } of entries) {
    const name = enc.encode(path), crc = crc32(data);
    const head = new DataView(new ArrayBuffer(30));
    head.setUint32(0, 0x04034b50, true); head.setUint16(4, 20, true); head.setUint16(6, 0x0800, true);
    head.setUint32(14, crc, true); head.setUint32(18, data.length, true); head.setUint32(22, data.length, true);
    head.setUint16(26, name.length, true);
    parts.push(head, name, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
    c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true);
    c.setUint16(28, name.length, true); c.setUint32(42, off, true);
    central.push(c, name);
    off += 30 + name.length + data.length;
  }
  const size = central.reduce((n, x) => n + x.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
  end.setUint32(12, size, true); end.setUint32(16, off, true);
  return new Blob([...parts, ...central, end], { type: 'application/zip' });
}

// ---------- reading a pack ----------
const ascii = (b, i, n) => String.fromCharCode(...b.subarray(i, i + n));
/** What a file really is, from its first bytes (never its name). */
export function sniff(b) {
  if (b.length < 12) return null;
  if (b[0] === 0x89 && ascii(b, 1, 3) === 'PNG') return { kind: 'image', type: 'image/png' };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { kind: 'image', type: 'image/jpeg' };
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return { kind: 'image', type: 'image/webp' };
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WAVE') return { kind: 'sound', type: 'audio/wav' };
  if (ascii(b, 0, 4) === 'OggS') return { kind: 'sound', type: 'audio/ogg' };
  if (ascii(b, 4, 4) === 'ftyp') return { kind: 'sound', type: 'audio/mp4' };
  if (ascii(b, 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return { kind: 'sound', type: 'audio/mpeg' };
  return null;
}

/**
 * Read a pack file (.parlor zip or pack .json) without installing it.
 * → { pack, files: { path → Blob }, warnings: [{ key, vars }] }. Throws PackError.
 */
export async function readPack(input) {
  const buf = input instanceof ArrayBuffer ? input : await input.arrayBuffer();
  const head = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
  let entries;
  if (head[0] === 0x50 && head[1] === 0x4b) entries = await readZip(buf);
  else entries = { 'pack.json': new Uint8Array(buf) };
  return readEntries(entries);
}

/** A folder picked with showDirectoryPicker (Make a pack → Watch a folder): read like a zip. */
export async function readFolder(dir) {
  const entries = {};
  let n = 0;
  const walk = async (d, pre) => {
    for await (const [name, h] of d.entries()) {
      if (name.startsWith('.') || ++n > LIMITS.files * 2) continue;
      if (h.kind === 'directory') { if (!pre && ['images', 'sounds'].includes(name)) await walk(h, name + '/'); }
      else entries[pre + name] = new Uint8Array(await (await h.getFile()).arrayBuffer());
    }
  };
  await walk(dir, '');
  return readEntries(entries);
}

/** A fingerprint of the folder's files (names, sizes, times), to notice a save. */
export async function folderStamp(dir) {
  const parts = [];
  const walk = async (d, pre) => {
    for await (const [name, h] of d.entries()) {
      if (name.startsWith('.')) continue;
      if (h.kind === 'directory') { if (!pre) await walk(h, name + '/'); }
      else { const f = await h.getFile(); parts.push(`${pre}${name}:${f.size}:${f.lastModified}`); }
    }
  };
  await walk(dir, '');
  return parts.sort().join('|');
}

async function readEntries(entries) {
  const jsonBytes = entries['pack.json'];
  if (!jsonBytes) throw new PackError('packs.err.noJson');
  if (jsonBytes.length > LIMITS.json) throw new PackError('packs.err.tooBig', { mb: LIMITS.json / 1e6 });
  let pack;
  try { pack = JSON.parse(new TextDecoder().decode(jsonBytes)); } catch { throw new PackError('packs.err.badJson'); }
  if (!pack || pack.kind !== 'pack') throw new PackError('packs.err.notPack');
  if (typeof pack.id !== 'string' || !ID.test(pack.id)) throw new PackError('packs.err.badId');
  // First-party ids are Parlor's: a file can't replace Classic or Midnight.
  const defs = Array.isArray(pack.definitions) ? pack.definitions : [];
  if ([pack.id, ...defs.map((d) => d && d.id)].some((id) => typeof id === 'string' && id.startsWith('parlor.'))) throw new PackError('packs.err.parlorId');
  if (defs.some((d) => !d || typeof d.id !== 'string' || !ID.test(d.id))) throw new PackError('packs.err.badId');
  if (pack.id.length > 58) throw new PackError('packs.err.badId');
  // A pack's deck and felt are named after the pack, so two packs made from the same template
  // never share a deck (and only the pack's id needs changing).
  const rename = {};
  for (const d of defs) if (d.kind === 'deck' || d.kind === 'table') { rename[d.id] = `${pack.id}.${d.kind}`; d.id = rename[d.id]; }
  if (Array.isArray(pack.contents)) pack.contents = pack.contents.map((id) => rename[id] || id);
  if (pack.preview) for (const k of ['deck', 'table']) if (rename[pack.preview[k]]) pack.preview[k] = rename[pack.preview[k]];
  const v = P.defs.validate(pack);
  if (!v.def) throw new PackError('packs.err.notPack');
  pack = { ...v.def, media: pack.media };
  const warnings = [];
  if (v.contrast && v.contrast.length) warnings.push({ key: 'packs.warn.contrast', vars: { n: v.contrast.length } });

  // Media: only what pack.json names, only real pictures and sounds, within the limits.
  const media = pack.media && typeof pack.media === 'object' ? pack.media : {};
  const files = {}, clean = { images: {}, sounds: {}, tintCourts: media.tintCourts !== false };
  const take = (path, kind) => {
    if (typeof path !== 'string') return false;
    const b = entries[path];
    if (!b) { warnings.push({ key: 'packs.warn.missing', vars: { file: path } }); return false; }
    const s = sniff(b);
    if (!s || s.kind !== kind) { warnings.push({ key: 'packs.warn.wrongType', vars: { file: path } }); return false; }
    if (b.length > LIMITS[kind]) { warnings.push({ key: 'packs.warn.fileTooBig', vars: { file: path, mb: LIMITS[kind] / 1e6 } }); return false; }
    files[path] = new Blob([b], { type: s.type });
    return true;
  };
  for (const k of IMAGE_KEYS) if (media.images && media.images[k] != null && take(media.images[k], 'image')) clean.images[k] = media.images[k];
  for (const [slot, list] of Object.entries(media.sounds || {})) {
    if (!SLOTS.includes(slot)) { warnings.push({ key: 'packs.warn.unknownSlot', vars: { slot } }); continue; }
    const ok = (Array.isArray(list) ? list : [list]).slice(0, 5).filter((f) => take(f, 'sound'));
    if (ok.length) clean.sounds[slot] = ok;
  }
  pack.media = clean;
  return { pack, files, warnings };
}

// ---------- storage (IndexedDB) ----------
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    if (!('indexedDB' in window)) { rej(new PackError('packs.err.storage')); return; }
    const r = indexedDB.open('parlor-packs', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('packs', { keyPath: 'id' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(new PackError('packs.err.storage'));
  });
  return dbp;
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction('packs', mode), store = t.objectStore('packs');
    const r = fn(store);
    t.oncomplete = () => res(r && 'result' in r ? r.result : undefined);
    t.onerror = () => rej(new PackError('packs.err.storage'));
  });
}

const installed = new Map(); // id → { pack, files, urls, at }
const listeners = new Set();
/** Called whenever packs are added or removed (Settings refreshes its picker). */
export function onPacksChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

/** Packs installed on this device: [{ id, name, deck, table, pack }]. */
export function userPacks() {
  return [...installed.values()].map(({ pack, at }) => ({ id: pack.id, name: pack.name, at, ...themeOf(pack), pack }));
}
export function themeOf(pack) {
  const defs = pack.definitions || [];
  return {
    deck: (defs.find((d) => d.kind === 'deck') || {}).id || 'parlor.deck.classic',
    table: (defs.find((d) => d.kind === 'table') || {}).id || 'parlor.table.baize',
  };
}

/** Install (or replace) a pack read by readPack(). */
export async function installPack({ pack, files }) {
  const at = Date.now();
  await tx('readwrite', (s) => s.put({ id: pack.id, pack, files, at }));
  mount(pack, files, at);
  decoded.delete(pack.id);
  listeners.forEach((f) => f());
  return pack;
}

export async function removePack(id) {
  await tx('readwrite', (s) => s.delete(id));
  unmount(id);
  listeners.forEach((f) => f());
}

/** On start: register every installed pack so its deck and felt can be picked. */
export async function loadPacks() {
  try {
    const all = await tx('readonly', (s) => s.getAll());
    for (const { pack, files, at } of all || []) mount(pack, files, at);
  } catch { /* no storage (private browsing): only built-in packs */ }
}

/** Read a pack from a link (?pack=…), like a file. Nothing is installed until the player says so. */
export async function readPackUrl(url) {
  let res;
  try { res = await fetch(url, { mode: 'cors' }); } catch { throw new PackError('packs.err.fetch'); }
  if (!res.ok) throw new PackError('packs.err.fetch');
  const buf = await res.arrayBuffer();
  if (buf.byteLength > LIMITS.total) throw new PackError('packs.err.tooBig', { mb: LIMITS.total / 1e6 });
  return { ...(await readPack(buf)), bytes: buf.byteLength };
}

// ---------- showing a pack: pictures as scoped CSS, sounds as takes ----------
function mount(pack, files, at) {
  unmount(pack.id);
  P.defs.register(pack);
  const urls = {};
  for (const [k, path] of Object.entries(pack.media.images)) urls[k] = URL.createObjectURL(files[path]);
  installed.set(pack.id, { pack, files, urls, at });
  const { deck, table } = themeOf(pack);
  const css = [];
  const q = (s) => s.replace(/["\\]/g, '');
  const d = `[data-deck="${q(deck)}"]`, tb = `[data-table="${q(table)}"]`;
  if (urls.back) css.push(`${d} .pl-back { background-image: url("${urls.back}"); background-size: cover; background-position: center; }`);
  if (urls.felt) css.push(`${tb} body.on-felt, body.on-felt${tb} { background-image: url("${urls.felt}"); background-size: cover; background-position: center; background-attachment: fixed; }`);
  // Court cards: data-rank (table.js markRanks) in games; the design system's label elsewhere (previews).
  const courts = { jack: ['J', 'Jack'], queen: ['Q', 'Queen'], king: ['K', 'King'] }; // copy-ok: the design system's own aria-label words
  const tint = (c) => (pack.media.tintCourts ? `linear-gradient(${c}, ${c}), ` : '');
  for (const [k, [r, word]] of Object.entries(courts)) {
    if (!urls[k]) continue;
    const card = (color) => `${d} .pl-card.pl-${color}[data-rank="${r}"] .pl-court, ${d} .pl-card.pl-${color}[aria-label^="${word} "] .pl-court`;
    css.push(`${card('red')} { background: ${tint('rgba(214,96,74,.28)')}url("${urls[k]}") center / cover no-repeat; background-blend-mode: multiply; }`);
    css.push(`${card('black')} { background: ${tint('rgba(74,120,160,.24)')}url("${urls[k]}") center / cover no-repeat; background-blend-mode: multiply; }`);
    css.push(`${d} .pl-card[data-rank="${r}"] .pl-court-letter, ${d} .pl-card[aria-label^="${word} "] .pl-court-letter { opacity: 0; }`);
  }
  const style = document.createElement('style');
  style.id = 'pa-pack-' + pack.id.replace(/[^a-z0-9-]/g, '-');
  style.textContent = css.join('\n');
  document.head.appendChild(style);
}
function unmount(id) {
  const had = installed.get(id);
  if (!had) return;
  Object.values(had.urls).forEach((u) => URL.revokeObjectURL(u));
  document.getElementById('pa-pack-' + id.replace(/[^a-z0-9-]/g, '-'))?.remove();
  installed.delete(id);
}

// Sounds follow the deck in use: a pack's recordings replace those slots while its deck is on.
const decoded = new Map(); // pack id → { slot: [AudioBuffer] }
let soundFor = null;
/** Called on start and whenever settings change (boot.js applyAll). */
export async function applyPackSounds(settings) {
  const deck = settings.appearance && settings.appearance.deck;
  const entry = [...installed.values()].find(({ pack }) => themeOf(pack).deck === deck);
  const id = entry && settings.sound && settings.sound.on ? entry.pack.id : null;
  if (id === soundFor) return;
  soundFor = id;
  for (const slot of SLOTS) setTakes(slot, []);
  if (!id) return;
  if (!decoded.has(id)) {
    const ctx = audioContext();
    if (!ctx) return;
    const out = {};
    for (const [slot, list] of Object.entries(entry.pack.media.sounds)) {
      out[slot] = [];
      for (const path of list) {
        try { out[slot].push(clip(ctx, await ctx.decodeAudioData(await entry.files[path].arrayBuffer()))); } catch { /* a take that won't decode is skipped */ }
      }
    }
    decoded.set(id, out);
  }
  if (soundFor !== id) return; // changed while decoding
  for (const [slot, bufs] of Object.entries(decoded.get(id))) setTakes(slot, bufs);
}
/** Recordings play for at most LIMITS.seconds. */
function clip(ctx, b) {
  const max = Math.floor(LIMITS.seconds * b.sampleRate);
  if (b.length <= max) return b;
  const c = ctx.createBuffer(b.numberOfChannels, max, b.sampleRate);
  for (let ch = 0; ch < b.numberOfChannels; ch++) c.copyToChannel(b.getChannelData(ch).subarray(0, max), ch);
  return c;
}

// ---------- the template ----------
/** WAV, 16-bit mono. */
export function wav(buffer) {
  const d = buffer.getChannelData(0), n = d.length;
  const v = new DataView(new ArrayBuffer(44 + n * 2));
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, buffer.sampleRate, true); v.setUint32(28, buffer.sampleRate * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, d[i])) * 0x7fff, true);
  return new Uint8Array(v.buffer);
}

async function png(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}
const pick = (v) => (v && typeof v === 'object' ? v.light : v);

/**
 * The starter pack: Parlor Classic as a .parlor file, with every sound as a WAV, the back and felt
 * as pictures, a guide to the court art window, and a README. readme: lines of text; names:
 * { pack, deck, felt } (both from copy).
 */
export async function buildTemplate(readme, names) {
  const deck = JSON.parse(JSON.stringify(P.defs.get('parlor.deck.classic')));
  const table = JSON.parse(JSON.stringify(P.defs.get('parlor.table.baize')));
  deck.id = 'my.deck.mine'; deck.name = names.deck;
  table.id = 'my.table.mine'; table.name = names.felt;
  const files = [];
  const back = await png(500, 700, (g, w, h) => {
    g.fillStyle = pick(deck.back.color); g.fillRect(0, 0, w, h);
    g.strokeStyle = pick(deck.back.line); g.lineWidth = 3;
    for (let x = -h; x < w + h; x += 28) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x + h, h); g.stroke(); g.beginPath(); g.moveTo(x + h, 0); g.lineTo(x, h); g.stroke(); }
  });
  const felt = await png(1200, 1200, (g, w, h) => {
    g.fillStyle = pick(table.felt); g.fillRect(0, 0, w, h);
    for (let i = 0; i < 9000; i++) { g.fillStyle = `rgba(0,0,0,${Math.random() * 0.06})`; g.fillRect(Math.random() * w, Math.random() * h, 2, 2); }
  });
  // The court art window: a card-shaped guide; the clear middle is what shows.
  const guide = await png(500, 700, (g, w, h) => {
    g.fillStyle = 'rgba(29,31,30,.55)'; g.fillRect(0, 0, w, h);
    g.clearRect(w * 0.16, h * 0.18, w * 0.68, h * 0.64);
    g.strokeStyle = '#d4ad55'; g.lineWidth = 4; g.setLineDash([16, 10]);
    g.strokeRect(w * 0.16, h * 0.18, w * 0.68, h * 0.64);
  });
  files.push({ path: 'images/back.png', data: back }, { path: 'images/felt.png', data: felt }, { path: 'images/court-guide.png', data: guide });
  const sounds = {};
  for (const slot of SLOTS) {
    const path = `sounds/${slot}.wav`;
    files.push({ path, data: wav(await renderSlot(slot)) });
    sounds[slot] = [path];
  }
  const pack = {
    kind: 'pack', id: 'my.pack.mine', format: 1, version: '1.0.0', name: names.pack,
    author: { name: '' }, description: '', price: { type: 'free' },
    preview: { deck: deck.id, table: table.id }, contents: [deck.id, table.id], definitions: [deck, table],
    media: { images: { back: 'images/back.png', felt: 'images/felt.png' }, sounds, tintCourts: true },
  };
  const enc = new TextEncoder();
  return writeZip([
    { path: 'pack.json', data: enc.encode(JSON.stringify(pack, null, 2)) },
    { path: 'README.txt', data: enc.encode(readme.join('\n')) },
    ...files,
  ]);
}

/** An installed pack, back out as a .parlor file (to edit, or to send to a friend). */
export async function exportPack(id) {
  const e = installed.get(id);
  if (!e) return null;
  const enc = new TextEncoder();
  const entries = [{ path: 'pack.json', data: enc.encode(JSON.stringify(e.pack, null, 2)) }];
  for (const [path, blob] of Object.entries(e.files)) entries.push({ path, data: new Uint8Array(await blob.arrayBuffer()) });
  return writeZip(entries);
}

// ---------- making packs on the device (pack maker: site/js/create-page.js) ----------
/** An installed pack and its files, or null. */
export function getPack(id) {
  const e = installed.get(id);
  return e ? { pack: e.pack, files: { ...e.files } } : null;
}

/** A fresh pack id from a name: my.pack.<slug>-<4 random>. */
export function newPackId(name) {
  const slug = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'mine';
  return `my.pack.${slug}-${Math.random().toString(36).slice(2, 6)}`;
}

const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'audio/wav': 'wav', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg' };

/**
 * Save changes to a pack made on this device, and install it (the same id replaces).
 * changes: { name, images: { back|felt|jack|queen|king: Blob | null }, sounds: { slot: [Blob] | null }, tintCourts }
 * A Blob replaces that picture or slot; null puts Parlor's back; anything not named is kept.
 */
export async function savePack(id, changes = {}, names = {}) {
  const old = getPack(id);
  let pack, files;
  if (old) { pack = JSON.parse(JSON.stringify(old.pack)); files = old.files; }
  else {
    const deck = JSON.parse(JSON.stringify(P.defs.get('parlor.deck.classic')));
    const table = JSON.parse(JSON.stringify(P.defs.get('parlor.table.baize')));
    deck.id = id + '.deck'; deck.name = names.deck || deck.name;
    table.id = id + '.table'; table.name = names.felt || table.name;
    pack = { kind: 'pack', id, format: 1, version: '1.0.0', name: changes.name || names.pack || id, author: { name: '' }, price: { type: 'free' },
      preview: { deck: deck.id, table: table.id }, contents: [deck.id, table.id], definitions: [deck, table],
      media: { images: {}, sounds: {}, tintCourts: true } };
    files = {};
  }
  if (changes.name) pack.name = String(changes.name).slice(0, 60);
  if (changes.tintCourts != null) pack.media.tintCourts = !!changes.tintCourts;
  const drop = (path) => { if (path && !Object.values(pack.media.images).includes(path) && !Object.values(pack.media.sounds).flat().includes(path)) delete files[path]; };
  for (const [key, blob] of Object.entries(changes.images || {})) {
    const was = pack.media.images[key];
    if (blob) {
      const path = `images/${key}-${Date.now().toString(36)}.${EXT[blob.type] || 'png'}`;
      files[path] = blob; pack.media.images[key] = path;
    } else delete pack.media.images[key];
    drop(was);
  }
  for (const [slot, list] of Object.entries(changes.sounds || {})) {
    const was = pack.media.sounds[slot] || [];
    if (list && list.length) {
      const stamp = Date.now().toString(36);
      pack.media.sounds[slot] = list.slice(0, 5).map((b, i) => { const path = `sounds/${slot}-${stamp}-${i + 1}.${EXT[b.type] || 'wav'}`; files[path] = b; return path; });
    } else delete pack.media.sounds[slot];
    was.forEach(drop);
  }
  pack.version = bump(pack.version);
  await installPack({ pack, files });
  return pack;
}
function bump(v) { const p = String(v || '1.0.0').split('.').map((n) => parseInt(n, 10) || 0); p[2]++; return p.join('.'); }
