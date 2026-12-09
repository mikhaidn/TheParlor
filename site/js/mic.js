// Recording a sound for a slot (Sound Studio → SS2). One short take from the mic, then tidied:
// silence trimmed off both ends, the loudest point brought to the same level, and soft ends so
// nothing clicks. Takes are mono WAV, ready for a pack.

import { audioContext } from './sound.js';

export const TAKE_MS = 1500;

/** Record one take. onLevel(0–1) is called while recording, for a meter. Resolves to an AudioBuffer. */
export async function recordTake(onLevel, ms = TAKE_MS) {
  const ctx = audioContext();
  if (!ctx || !navigator.mediaDevices || !window.MediaRecorder) throw new Error('mic');
  if (ctx.state !== 'running') await ctx.resume().catch(() => {});
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  try {
    const rec = new MediaRecorder(stream);
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    // A level meter while it records.
    let raf = 0;
    if (onLevel) {
      const an = ctx.createAnalyser(); an.fftSize = 512;
      const src = ctx.createMediaStreamSource(stream); src.connect(an);
      const d = new Float32Array(an.fftSize);
      const tick = () => { an.getFloatTimeDomainData(d); let p = 0; for (const v of d) p = Math.max(p, Math.abs(v)); onLevel(Math.min(1, p * 1.4)); raf = requestAnimationFrame(tick); };
      tick();
    }
    const done = new Promise((res) => { rec.onstop = res; });
    rec.start();
    await new Promise((r) => setTimeout(r, ms));
    rec.stop();
    await done;
    cancelAnimationFrame(raf);
    if (onLevel) onLevel(0);
    const blob = new Blob(chunks, { type: rec.mimeType || chunks[0]?.type || 'audio/webm' });
    return await ctx.decodeAudioData(await blob.arrayBuffer());
  } finally {
    stream.getTracks().forEach((t) => t.stop()); // the mic light goes off between takes
  }
}

/**
 * Tidy a take: { trim, even, soft } (all on by default). Returns a new mono AudioBuffer,
 * or null when there's nothing louder than room noise in it.
 */
export function tidy(buf, { trim = true, even = true, soft = true } = {}) {
  const ctx = audioContext();
  const rate = buf.sampleRate, src = new Float32Array(buf.length);
  for (let ch = 0; ch < buf.numberOfChannels; ch++) { const d = buf.getChannelData(ch); for (let i = 0; i < d.length; i++) src[i] += d[i] / buf.numberOfChannels; }
  let peak = 0;
  for (const v of src) peak = Math.max(peak, Math.abs(v));
  if (peak < 0.01) return null;
  let a = 0, b = src.length;
  if (trim) {
    const thr = Math.max(peak * 0.08, 0.004);
    while (a < src.length && Math.abs(src[a]) < thr) a++;
    while (b > a && Math.abs(src[b - 1]) < thr) b--;
    a = Math.max(0, a - Math.round(rate * 0.01));
    b = Math.min(src.length, b + Math.round(rate * 0.08));
  }
  const out = ctx.createBuffer(1, Math.max(1, b - a), rate), d = out.getChannelData(0);
  const gain = even ? 0.89 / peak : 1;
  for (let i = 0; i < d.length; i++) d[i] = src[a + i] * gain;
  if (soft) {
    const fi = Math.min(d.length, Math.round(rate * 0.004)), fo = Math.min(d.length, Math.round(rate * 0.04));
    for (let i = 0; i < fi; i++) d[i] *= i / fi;
    for (let i = 0; i < fo; i++) d[d.length - 1 - i] *= i / fo;
  }
  return out;
}

/** Bars for a waveform picture: n heights 0–1. */
export function bars(buf, n = 40) {
  const d = buf.getChannelData(0), step = Math.max(1, Math.floor(d.length / n)), out = [];
  for (let i = 0; i < n; i++) { let p = 0; for (let j = i * step; j < Math.min(d.length, (i + 1) * step); j++) p = Math.max(p, Math.abs(d[j])); out.push(p); }
  return out;
}
