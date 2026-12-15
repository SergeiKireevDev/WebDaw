// Drawing and filter maths shared by the device displays.
import { clamp } from '../../lib/util';
import { DC, MONO10, type CardModel } from './model';

export type G = CanvasRenderingContext2D;

export function dot(g: G, x: number, y: number, col: string, on: boolean, r = 5) {
  g.beginPath(); g.arc(x, y, on ? r + 2 : r, 0, 7); g.fillStyle = on ? '#fff' : col; g.fill();
  g.lineWidth = 1.5; g.strokeStyle = on ? col : DC.bg; g.stroke(); g.lineWidth = 1;
}

// ------------------------------------------------------- frequency displays
export const F0 = 20, F1 = 22000;
export const fx = (f: number, w: number) => Math.log(Math.max(f, F0) / F0) / Math.log(F1 / F0) * w;
export const xf = (x: number, w: number) => F0 * Math.pow(F1 / F0, clamp(x / w, 0, 1));
export function freqGrid(g: G, w: number, h: number) {
  g.font = MONO10; g.textBaseline = 'alphabetic';
  for (const dec of [10, 100, 1000, 10000]) for (let k = 1; k < 10; k++) {
    const f = dec * k; if (f < F0 || f > F1) continue;
    const x = Math.round(fx(f, w)) + 0.5; g.strokeStyle = k === 1 ? DC.grid2 : DC.grid; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke();
  }
  g.fillStyle = DC.faint;
  for (const [f, s] of [[50, '50'], [100, '100'], [200, '200'], [500, '500'], [1000, '1k'], [2000, '2k'], [5000, '5k'], [10000, '10k']] as [number, string][]) g.fillText(s, fx(f, w) + 3, h - 3);
  g.textBaseline = 'middle';
}
/** Smoothed spectrum from the server's taps, drawn behind a curve. */
export function spectrum(g: G, w: number, h: number, card: CardModel, which: 'pre' | 'post', fill: boolean) {
  const tg = card.tg?.[which]; if (!tg) return;
  const sm = card.sm[which] || (card.sm[which] = new Float32Array(tg.length).fill(-120));
  let any = false;
  g.beginPath();
  for (let i = 0; i < tg.length; i++) {
    sm[i] += (tg[i] - sm[i]) * (tg[i] > sm[i] ? 0.45 : 0.1);
    if (sm[i] > -110) any = true;
    const f = 20 * Math.pow(1000, i / (tg.length - 1));
    // tilted 3 dB per octave around 1 kHz, as analysers usually are, so a full mix reads level
    const db = sm[i] + 3 * Math.log2(f / 1000);
    const y = h * (1 - clamp((db + 84) / 90, 0, 1));
    if (i) g.lineTo(fx(f, w), y); else g.moveTo(fx(f, w), y);
  }
  if (!any) return;
  if (fill) {
    g.lineTo(w, h); g.lineTo(0, h); g.closePath();
    const gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, 'rgba(76,195,255,.42)'); gr.addColorStop(1, 'rgba(76,195,255,.04)');
    g.fillStyle = gr; g.fill();
  } else { g.strokeStyle = 'rgba(230,232,235,.28)'; g.stroke(); }
}
export type Coef = [number, number, number, number, number];
export function biquad(type: string, f: number, q: number, gdb: number, sr: number): Coef {
  const w = 2 * Math.PI * clamp(f, type === 'hp' ? 1 : 10, sr * 0.49) / sr, s = Math.sin(w), c = Math.cos(w);
  let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
  if (type === 'lp' || type === 'hp') {
    const al = s / (2 * q); a0 = 1 + al; a1 = -2 * c; a2 = 1 - al;
    if (type === 'lp') { b0 = (1 - c) / 2; b1 = 1 - c; b2 = b0; } else { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = b0; }
  } else if (type === 'pk') {
    const a = Math.pow(10, gdb / 40), al = s / (2 * q);
    b0 = 1 + al * a; b1 = -2 * c; b2 = 1 - al * a; a0 = 1 + al / a; a1 = -2 * c; a2 = 1 - al / a;
  } else {
    const a = Math.pow(10, gdb / 40), al = s / 2 * Math.SQRT2, sq = 2 * Math.sqrt(a) * al;
    if (type === 'ls') { b0 = a * ((a + 1) - (a - 1) * c + sq); b1 = 2 * a * ((a - 1) - (a + 1) * c); b2 = a * ((a + 1) - (a - 1) * c - sq); a0 = (a + 1) + (a - 1) * c + sq; a1 = -2 * ((a - 1) + (a + 1) * c); a2 = (a + 1) + (a - 1) * c - sq; }
    else { b0 = a * ((a + 1) + (a - 1) * c + sq); b1 = -2 * a * ((a - 1) + (a + 1) * c); b2 = a * ((a + 1) + (a - 1) * c - sq); a0 = (a + 1) - (a - 1) * c + sq; a1 = 2 * ((a - 1) - (a + 1) * c); a2 = (a + 1) - (a - 1) * c - sq; }
  }
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
}
export function biquadDb(co: Coef, f: number, sr: number) {
  const w = 2 * Math.PI * Math.min(f, sr * 0.499) / sr, c1 = Math.cos(w), c2 = Math.cos(2 * w), [b0, b1, b2, a1, a2] = co;
  const num = b0 * b0 + b1 * b1 + b2 * b2 + 2 * (b0 * b1 + b1 * b2) * c1 + 2 * b0 * b2 * c2;
  const den = 1 + a1 * a1 + a2 * a2 + 2 * (a1 + a1 * a2) * c1 + 2 * a2 * c2;
  return 10 * Math.log10(Math.max(num / den, 1e-12));
}
export function svfDb(type: number, f: number, fc: number, q: number, sr: number, stages: number) {
  if (type === 3) return 0;
  const x = Math.tan(Math.PI * Math.min(f, sr * 0.49) / sr) / Math.tan(Math.PI * clamp(fc, 10, sr * 0.49) / sr);
  const den = Math.sqrt((1 - x * x) ** 2 + (x / q) ** 2);
  const m = type === 1 ? x * x / den : type === 2 ? x / den : 1 / den;
  return stages * 20 * Math.log10(Math.max(m, 1e-9));
}

// ------------------------------------------------------------------ dynamics
export function compGr(p: Record<string, number>, db: number) {
  const over = db - p.threshold, knee = Math.max(0, p.knee), slope = 1 - 1 / Math.max(1, p.ratio);
  if (knee > 0 && Math.abs(over) * 2 <= knee) return slope * (over + knee / 2) ** 2 / (2 * knee);
  return over > 0 ? slope * over : 0;
}
/** Scrolling level history: input (filled), output (line), gain reduction (hanging from the top). */
export function history(g: G, w: number, h: number, card: CardModel, o: { top: number; bot: number; offset?: number }) {
  const top = o.top, bot = o.bot, y = (db: number) => (top - clamp(db, bot, top)) / (top - bot) * h;
  for (let db = Math.ceil(bot / 12) * 12; db <= top; db += 12) { const yy = Math.round(y(db)) + 0.5; g.strokeStyle = db === 0 ? DC.grid2 : DC.grid; g.beginPath(); g.moveTo(0, yy); g.lineTo(w, yy); g.stroke(); g.fillStyle = DC.faint; g.fillText(String(db), 3, yy - 6); }
  const hs = card.hist, N = 220, step = w / (N - 1), x = (i: number) => w - (hs.length - 1 - i) * step;
  const from = Math.max(0, hs.length - N);
  if (hs.length - from > 1) {
    g.beginPath(); g.moveTo(x(from), h); for (let i = from; i < hs.length; i++) g.lineTo(x(i), y(hs[i].in + (o.offset || 0))); g.lineTo(w, h); g.closePath(); g.fillStyle = 'rgba(142,149,161,.30)'; g.fill();
    g.beginPath(); for (let i = from; i < hs.length; i++) { const yy = y(hs[i].out); if (i === from) g.moveTo(x(i), yy); else g.lineTo(x(i), yy); } g.strokeStyle = DC.cyan; g.lineWidth = 1.4; g.stroke(); g.lineWidth = 1;
    const gy = (gr: number) => Math.min(h * 0.6, gr / 24 * h * 0.6);
    g.beginPath(); g.moveTo(x(from), 0); for (let i = from; i < hs.length; i++) g.lineTo(x(i), gy(hs[i].gr)); g.lineTo(w, 0); g.closePath(); g.fillStyle = 'rgba(140,123,255,.55)'; g.fill();
  }
  return y;
}
export function grText(g: G, w: number, card: CardModel) {
  const gr = card.meter ? card.meter.gr : 0;
  g.textAlign = 'right'; g.fillStyle = gr > 0.05 ? DC.pink : DC.faint; g.font = '11px system-ui'; g.fillText(gr > 0.05 ? `−${gr.toFixed(1)} dB` : 'no reduction', w - 6, 11); g.textAlign = 'left'; g.font = MONO10;
}
