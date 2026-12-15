import type { Project } from './types';

export const PPQ = 960;
export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const DRUM_ROWS: [number, string][] = [[56, 'cowbell'], [51, 'ride'], [49, 'crash'], [48, 'tom hi'], [46, 'open hat'], [45, 'tom mid'], [42, 'hat'], [41, 'tom lo'], [39, 'clap'], [38, 'snare'], [37, 'rim'], [36, 'kick']];

/** The palette the canvases draw with; the Mantine theme is built from the same colours. */
export const C = {
  bg: '#0e1013', bg2: '#15171b', bg3: '#1d2026', deep: '#0a0b0d', line: '#2a2e36',
  grid: '#1a1d22', grid2: '#2a2e36', text: '#e6e8eb', dim: '#8e95a1', faint: '#636a75',
  pink: '#8c7bff', cyan: '#4cc3ff', ok: '#3ecf8e', warn: '#f5b14c', err: '#ff5c5c',
};
export const MONO = 'ui-monospace, Menlo, monospace';

export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
export const trim = (v: number, d: number) => String(+v.toFixed(d));
export const fmt = (v: number) => (Math.abs(v - Math.round(v)) < 1e-9 ? String(Math.round(v)) : Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2));
export const pitchName = (p: number) => NOTE_NAMES[((p % 12) + 12) % 12] + (Math.floor(p / 12) - 1);

export function meter(p: Project) { const [n, d] = p.time_sig; const beat = PPQ * 4 / d; return { beat, bar: beat * n }; }
export function posText(p: Project, tick: number) {
  const m = meter(p); const bar = Math.floor(tick / m.bar); const beat = Math.floor((tick - bar * m.bar) / m.beat);
  return `${bar + 1}.${beat + 1}`;
}
/** Ticks to the quarter-note beats commands take, rounded to a thousandth. */
export const beats = (tick: number) => Math.round(tick / PPQ * 1000) / 1000;
export const songEnd = (p: Project) => Math.max(p.length, ...p.tracks.flatMap((t) => t.clips.map((c) => c.start + c.length)));
export const trackKind = (t: { kind: string; instrument?: { kind: string } | null }) => (t.kind === 'instrument' ? (t.instrument?.kind || 'instrument') : t.kind);

/** Size a canvas for the device pixel ratio and return a context drawing in CSS pixels. */
export function sizeCanvas(c: HTMLCanvasElement, w: number, h: number) {
  const dpr = window.devicePixelRatio || 1;
  const W = Math.round(w * dpr), H = Math.round(h * dpr);
  if (c.width !== W || c.height !== H) { c.width = W; c.height = H; c.style.width = w + 'px'; c.style.height = h + 'px'; }
  const g = c.getContext('2d')!; g.setTransform(dpr, 0, 0, dpr, 0, 0); return g;
}

export const isTouchDevice = () => window.matchMedia('(pointer: coarse)').matches;
