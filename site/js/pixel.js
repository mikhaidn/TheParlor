// Pixel art for the very lazy (design canvas → "Pixel art for the very lazy"). A small grid in eight
// Parlor colours that's hard to get wrong:
//   mirror · a 14 × 20 card back: draw the top-left quarter, it mirrors 4 ways (or 2, or off)
//   tile   · an 8 × 8 square repeated across the back (and, faded, the felt)
//   face   · one 16 × 16 face for every court card; Parlor adds the crowns
// Tap or drag to paint; with a mouse, right-click erases. Pictures come out as crisp PNGs.

export const PALETTE = ['#1d1f1e', '#fbf7ec', '#b3261e', '#d4ad55', '#1f5b43', '#2d6a8f', '#e8b04a', '#9cbfae'];
const SIZES = { mirror: [14, 20], tile: [8, 8], face: [16, 16] };
const CREAM = '#fbf7ec';

/**
 * A pixel grid editor. opts: { mode, cell (px), onChange() }.
 * Returns { el, color, tool, mirror, undo(), clear(), fill(cells), cells, starter(name), surprise(), toPNG*() }.
 */
export function pixelEditor({ mode = 'mirror', cell = 16, onChange } = {}) {
  const [W, H] = SIZES[mode];
  const ed = { mode, W, H, cells: new Array(W * H).fill(null), color: PALETTE[3], tool: 'pencil', mirror: 4, history: [] };
  const cv = document.createElement('canvas');
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  cv.width = W * cell * dpr; cv.height = H * cell * dpr;
  cv.style.width = W * cell + 'px'; cv.style.height = H * cell + 'px';
  cv.className = 'pa-pixel-canvas';
  cv.style.touchAction = 'none';
  const g = cv.getContext('2d');
  ed.el = cv;

  function draw() {
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = mode === 'face' ? '#f1ede4' : CREAM; g.fillRect(0, 0, W * cell, H * cell);
    ed.cells.forEach((c, i) => { if (c) { g.fillStyle = c; g.fillRect((i % W) * cell, Math.floor(i / W) * cell, cell, cell); } });
    g.strokeStyle = 'rgba(29,31,30,.10)'; g.lineWidth = 1;
    for (let x = 1; x < W; x++) { g.beginPath(); g.moveTo(x * cell + 0.5, 0); g.lineTo(x * cell + 0.5, H * cell); g.stroke(); }
    for (let y = 1; y < H; y++) { g.beginPath(); g.moveTo(0, y * cell + 0.5); g.lineTo(W * cell, y * cell + 0.5); g.stroke(); }
    if (mode === 'mirror' && ed.mirror) {
      g.strokeStyle = '#1d1f1e'; g.lineWidth = 2;
      g.strokeRect(1, 1, (ed.mirror === 4 ? W / 2 : W / 2) * cell - 2, (ed.mirror === 4 ? H / 2 : H) * cell - 2);
    }
  }
  const snapshot = () => { ed.history.push(ed.cells.slice()); if (ed.history.length > 60) ed.history.shift(); };
  const changed = () => { draw(); onChange && onChange(); };
  // Every cell a paint at (x, y) touches, with mirroring.
  function targets(x, y) {
    const t = [[x, y]];
    if (mode === 'mirror' && ed.mirror) {
      t.push([W - 1 - x, y]);
      if (ed.mirror === 4) t.push([x, H - 1 - y], [W - 1 - x, H - 1 - y]);
    }
    return t;
  }
  function paint(x, y, color) {
    for (const [a, b] of targets(x, y)) ed.cells[b * W + a] = color;
  }
  function flood(x, y, color) {
    const from = ed.cells[y * W + x];
    if (from === color) return;
    const stack = [[x, y]], seen = new Set();
    while (stack.length) {
      const [a, b] = stack.pop(), k = b * W + a;
      if (a < 0 || b < 0 || a >= W || b >= H || seen.has(k) || ed.cells[k] !== from) continue;
      seen.add(k); paint(a, b, color);
      stack.push([a + 1, b], [a - 1, b], [a, b + 1], [a, b - 1]);
    }
  }
  const at = (e) => {
    const r = cv.getBoundingClientRect();
    return [Math.min(W - 1, Math.max(0, Math.floor((e.clientX - r.left) / (r.width / W)))), Math.min(H - 1, Math.max(0, Math.floor((e.clientY - r.top) / (r.height / H))))];
  };
  let down = null;
  cv.addEventListener('contextmenu', (e) => e.preventDefault());
  cv.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    cv.setPointerCapture(e.pointerId);
    const erase = e.button === 2 || ed.tool === 'eraser';
    snapshot();
    const [x, y] = at(e);
    if (ed.tool === 'fill' && !erase) { flood(x, y, ed.color); changed(); return; }
    down = { erase };
    paint(x, y, erase ? null : ed.color); changed();
  });
  cv.addEventListener('pointermove', (e) => { if (!down) return; const [x, y] = at(e); paint(x, y, down.erase ? null : ed.color); draw(); });
  const up = () => { if (down) { down = null; onChange && onChange(); } };
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);

  ed.undo = () => { if (ed.history.length) { ed.cells = ed.history.pop(); changed(); } };
  ed.clear = () => { snapshot(); ed.cells.fill(null); changed(); };
  ed.setMirror = (m) => { ed.mirror = m; draw(); };
  ed.set = (cells) => { snapshot(); ed.cells = cells.slice(0, W * H); changed(); };
  ed.surprise = () => {
    snapshot();
    const cols = shuffle(PALETTE.slice()).slice(0, 3), qw = W / 2, qh = H / 2;
    for (let y = 0; y < qh; y++) for (let x = 0; x < qw; x++) {
      const border = x === 0 || y === 0, d = (x + y) % 3;
      paint(x, y, border ? cols[0] : Math.random() < 0.35 ? cols[1 + (d % 2)] : (Math.random() < 0.5 ? cols[2] : null));
    }
    changed();
  };
  ed.starter = (name) => { ed.set(STARTERS[mode][name](ed.color)); };
  ed.starters = Object.keys(STARTERS[mode] || {});
  draw();
  return ed;
}
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

// Starting points: one tap to something that already looks fine.
const STARTERS = {
  mirror: {},
  tile: {
    checks: (c) => grid(8, 8, (x, y) => ((x >> 2) + (y >> 2)) % 2 ? c : '#1f5b43'),
    dots: (c) => grid(8, 8, (x, y) => ((x === 2 || x === 5) && (y === 2 || y === 5) ? c : '#1f5b43')),
    diamonds: (c) => grid(8, 8, (x, y) => (Math.abs(x - 3.5) + Math.abs(y - 3.5) === 3 ? c : Math.abs(x - 3.5) + Math.abs(y - 3.5) < 1.5 ? '#e8b04a' : '#1f5b43')),
    stripes: (c) => grid(8, 8, (x, y) => ((x + y) % 4 < 2 ? c : '#1f5b43')),
  },
  face: {
    smile: () => face({ hair: '#3d2b1f', mouth: 'smile' }),
    cat: () => face({ hair: '#e8b04a', ears: true, mouth: 'cat' }),
    robot: () => face({ skin: '#9cbfae', square: true, mouth: 'line', hair: '#2d6a8f' }),
  },
};
function grid(w, h, f) { const out = []; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out.push(f(x, y)); return out; }
function face({ skin = '#f1c9a5', hair, ears, square, mouth }) {
  return grid(16, 16, (x, y) => {
    const inHead = square ? x >= 3 && x <= 12 && y >= 3 && y <= 14 : (x - 7.5) ** 2 / 36 + (y - 8.5) ** 2 / 42 <= 1;
    if (ears && ((x === 3 || x === 4) && y === 2 || (x === 11 || x === 12) && y === 2 || (x === 3 || x === 12) && y === 3)) return hair;
    if (!inHead) return null;
    if (y <= 4 && hair) return hair;
    if (y === 8 && (x === 5 || x === 10)) return '#1d1f1e';
    if (mouth === 'smile' && ((y === 12 && (x === 5 || x === 10)) || (y === 13 && x >= 6 && x <= 9))) return '#b3261e';
    if (mouth === 'cat' && ((y === 11 && x === 7) || (y === 11 && x === 8) || (y === 12 && (x === 6 || x === 9)))) return '#1d1f1e';
    if (mouth === 'line' && y === 12 && x >= 5 && x <= 10) return '#1d1f1e';
    if (!square && y === 10 && (x === 3 || x === 12)) return '#e8a38c';
    return skin;
  });
}

// ---------- pictures ----------
const canvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'); g.imageSmoothingEnabled = false; return [c, g]; };
const png = (c) => new Promise((r) => c.toBlob(r, 'image/png'));

/** A card back from a mirror doodle (14 × 20 → 504 × 720). */
export function mirrorBack(cells) {
  const [c, g] = canvas(504, 720);
  g.fillStyle = CREAM; g.fillRect(0, 0, 504, 720);
  cells.forEach((col, i) => { if (col) { g.fillStyle = col; g.fillRect((i % 14) * 36, Math.floor(i / 14) * 36, 36, 36); } });
  return png(c);
}
/** A card back from a tile, repeated (8 × 8 at 8 px a cell). */
export function tileBack(cells) {
  const [c, g] = canvas(512, 704);
  g.fillStyle = CREAM; g.fillRect(0, 0, 512, 704);
  for (let ty = 0; ty < 704; ty += 64) for (let tx = 0; tx < 512; tx += 64) cells.forEach((col, i) => { if (col) { g.fillStyle = col; g.fillRect(tx + (i % 8) * 8, ty + Math.floor(i / 8) * 8, 8, 8); } });
  return png(c);
}
/** The felt with a tile faded over it. strength: how much of the tile shows (0.16 by default). */
export function tileFelt(cells, felt, strength = 0.16) {
  const [c, g] = canvas(1024, 1024);
  g.fillStyle = felt; g.fillRect(0, 0, 1024, 1024);
  g.globalAlpha = strength;
  for (let ty = 0; ty < 1024; ty += 96) for (let tx = 0; tx < 1024; tx += 96) cells.forEach((col, i) => { if (col) { g.fillStyle = col; g.fillRect(tx + (i % 8) * 12, ty + Math.floor(i / 8) * 12, 12, 12); } });
  return png(c);
}
export const CROWNS = { jack: 0, queen: 1, king: 2 };
/** One court picture from a face, with its crown: 0 none (Jack), 1 small (Queen), 2 big (King). */
export function courtFace(cells, crown) {
  const [c, g] = canvas(340, 448), px = 17, ox = (340 - 16 * px) / 2, oy = 448 - 16 * px - 20;
  cells.forEach((col, i) => { if (col) { g.fillStyle = col; g.fillRect(ox + (i % 16) * px, oy + Math.floor(i / 16) * px, px, px); } });
  if (crown) {
    const w = crown === 1 ? 6 : 10, rows = crown === 1 ? 2 : 3, x0 = 170 - (w * px) / 2, base = oy + px;
    g.fillStyle = '#d4ad55';
    for (let j = 0; j < rows; j++) for (let i = 0; i < w; i++) if (j === 0 || i % 3 === 0 || i === w - 1) g.fillRect(x0 + i * px, base - j * px, px, px);
  }
  return png(c);
}
/** Court pictures from one face: { jack, queen, king }, each with its crown. */
export async function courtFaces(cells) {
  const out = {};
  for (const [key, crown] of Object.entries(CROWNS)) out[key] = await courtFace(cells, crown);
  return out;
}
