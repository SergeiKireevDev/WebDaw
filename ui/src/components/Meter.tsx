import { useEffect, useRef } from 'react';
import { live, onFrame } from '../state/store';

/** Stereo peak meter for a track, drawn every frame from the levels the server streams. */
export function Meter({ id, width = 12, className, style }: { id: string; width?: number; className?: string; style?: React.CSSProperties }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => onFrame(() => {
    const c = ref.current; if (!c) return;
    const h = c.clientHeight; if (!h) return;
    if (c.height !== h) c.height = h;
    if (c.width !== width) c.width = width;
    const g = c.getContext('2d')!; g.clearRect(0, 0, width, h);
    const m = live.meters[id]; if (!m) return;
    const bw = Math.max(2, Math.floor(width / 2) - 2);
    for (let ch = 0; ch < 2; ch++) {
      const db = 20 * Math.log10(Math.max(m[ch], 1e-5));
      const hh = Math.max(0, Math.min(1, (db + 54) / 60)) * h;
      g.fillStyle = m[ch] >= 1 ? '#ff5c5c' : db > -6 ? '#f5b14c' : '#3ecf8e';
      g.fillRect(ch * (width / 2) + 1, h - hh, bw, hh);
    }
  }), [id, width]);
  return <canvas ref={ref} className={className} style={{ width, display: 'block', background: '#0a0b0d', borderRadius: 2, ...style }} />;
}
