// Fit a photo into a card-shaped frame (Card Creator → CC1, CC2, felt). Drag to move; pinch, scroll or
// the +/− buttons to zoom. The picture always covers the frame. A dashed line marks the safe edge.

/**
 * opts: { aspect: w/h, width: px on screen, safe: inset fraction or 0 }.
 * Returns { el, load(file) → Promise, ready, render(w, h, { border, blur, darken, type }) → Promise<Blob>, zoom(f) }.
 */
export function cropper({ aspect = 5 / 7, width = 220, safe = 0.07 } = {}) {
  const h = Math.round(width / aspect);
  const el = document.createElement('div');
  el.className = 'pa-crop';
  Object.assign(el.style, { width: width + 'px', height: h + 'px' });
  const img = new Image();
  img.alt = '';
  img.draggable = false;
  el.appendChild(img);
  if (safe) { const s = document.createElement('span'); s.className = 'pa-crop-safe'; s.style.inset = Math.round(width * safe) + 'px'; el.appendChild(s); }
  const st = { s: 1, x: 0, y: 0, min: 1, url: null };
  const c = { el, ready: false };

  function clamp() {
    st.s = Math.max(st.min, Math.min(st.min * 6, st.s));
    const w = img.naturalWidth * st.s, hh = img.naturalHeight * st.s;
    st.x = Math.min(0, Math.max(width - w, st.x));
    st.y = Math.min(0, Math.max(h - hh, st.y));
    img.style.transform = `translate(${st.x}px, ${st.y}px) scale(${st.s})`;
  }
  c.zoom = (f, cx = width / 2, cy = h / 2) => {
    const before = st.s; st.s *= f; clamp();
    const k = st.s / before; st.x = cx - (cx - st.x) * k; st.y = cy - (cy - st.y) * k; clamp();
  };
  c.load = (file) => new Promise((res, rej) => {
    if (st.url) URL.revokeObjectURL(st.url);
    st.url = URL.createObjectURL(file);
    img.onload = () => {
      st.min = Math.max(width / img.naturalWidth, h / img.naturalHeight);
      st.s = st.min; st.x = (width - img.naturalWidth * st.s) / 2; st.y = (h - img.naturalHeight * st.s) / 2;
      clamp(); c.ready = true; el.classList.add('has-photo'); res();
    };
    img.onerror = () => rej(new Error('image'));
    img.src = st.url;
  });

  // Drag and pinch (pointer events: touch, pen and mouse alike), and the scroll wheel.
  const pts = new Map();
  let last = null;
  el.style.touchAction = 'none';
  el.addEventListener('pointerdown', (e) => { if (!c.ready) return; el.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); last = null; });
  el.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    const prev = pts.get(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size === 1) { st.x += e.clientX - prev[0]; st.y += e.clientY - prev[1]; clamp(); return; }
    const [a, b] = [...pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
    if (last) { const r = el.getBoundingClientRect(); c.zoom(d / last, (a[0] + b[0]) / 2 - r.left, (a[1] + b[1]) / 2 - r.top); }
    last = d;
  });
  const lift = (e) => { pts.delete(e.pointerId); last = null; };
  el.addEventListener('pointerup', lift); el.addEventListener('pointercancel', lift);
  el.addEventListener('wheel', (e) => { if (!c.ready) return; e.preventDefault(); const r = el.getBoundingClientRect(); c.zoom(e.deltaY < 0 ? 1.08 : 1 / 1.08, e.clientX - r.left, e.clientY - r.top); }, { passive: false });

  /** The framed part as a picture. border: 'brass' | 'thin' | 'none'; blur px and darken 0–1 for felt. */
  c.render = (W, H, { border = 'none', blur = 0, darken = 0, type = 'image/jpeg' } = {}) => {
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const g = cv.getContext('2d'), k = W / width;
    if (blur) g.filter = `blur(${blur}px)`;
    g.drawImage(img, st.x * k, st.y * k, img.naturalWidth * st.s * k, img.naturalHeight * st.s * k);
    g.filter = 'none';
    if (darken) { g.fillStyle = `rgba(10,20,15,${darken})`; g.fillRect(0, 0, W, H); }
    if (border === 'brass') { g.strokeStyle = '#d4ad55'; g.lineWidth = W * 0.035; g.strokeRect(W * 0.04, W * 0.04, W * 0.92, H - W * 0.08); }
    if (border === 'thin') { g.strokeStyle = 'rgba(251,247,236,.9)'; g.lineWidth = W * 0.012; g.strokeRect(W * 0.05, W * 0.05, W * 0.9, H - W * 0.1); }
    return new Promise((r) => cv.toBlob(r, type, 0.86));
  };
  return c;
}
