import { useEffect, useRef } from 'react';
import { onFrame } from '../state/store';
import { BALLISTICS, levels, meterPos } from '../lib/meters';

// Colour by height, not by level: green to -12 dB, yellow to -3 dB, red above. The bar is lit up
// to its level, so it never changes colour as a whole while it moves.
const ZONES: [number, string][] = [[-12, '#3ecf8e'], [-3, '#f5b14c'], [BALLISTICS.top, '#ff5c5c']];
const zoneColor = (db: number) => ZONES.find(([top]) => db <= top)?.[1] ?? '#ff5c5c';

/** Stereo peak meter for a track, with a peak-hold mark and a clip light. */
export function Meter({ id, width = 12, className, style }: { id: string; width?: number; className?: string; style?: React.CSSProperties }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let grad: CanvasGradient | null = null, gradH = 0;
    return onFrame((now) => {
      const c = ref.current; if (!c) return;
      const h = c.clientHeight; if (!h) return;
      const dpr = window.devicePixelRatio || 1;
      if (c.height !== Math.round(h * dpr) || c.width !== Math.round(width * dpr)) { c.height = Math.round(h * dpr); c.width = Math.round(width * dpr); grad = null; }
      const g = c.getContext('2d')!; g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, width, h);
      const clipH = 3, top = clipH + 1, H = h - top;
      if (!grad || gradH !== H) {
        grad = g.createLinearGradient(0, h, 0, top); gradH = H;
        let from = 0;
        for (const [dbTop, col] of ZONES) { const to = meterPos(dbTop); grad.addColorStop(from, col); grad.addColorStop(to, col); from = to; }
      }
      const l = levels[id];
      const gap = 1, bw = Math.max(2, (width - gap * 3) / 2);
      for (let ch = 0; ch < 2; ch++) {
        const x = gap + ch * (bw + gap);
        g.fillStyle = '#16181d'; g.fillRect(x, top, bw, H); // the unlit bar
        if (!l) continue;
        const lit = meterPos(l.db[ch]) * H;
        if (lit > 0) { g.fillStyle = grad; g.fillRect(x, h - lit, bw, lit); }
        if (l.hold[ch] > BALLISTICS.floor) {
          const y = h - meterPos(l.hold[ch]) * H;
          g.fillStyle = zoneColor(l.hold[ch]); g.fillRect(x, Math.max(top, y - 1), bw, 1.5);
        }
      }
      g.fillStyle = l && now < l.clipUntil ? '#ff5c5c' : '#1d2026';
      g.fillRect(gap, 0, width - gap * 2, clipH);
    });
  }, [id, width]);
  return <canvas ref={ref} className={className} title="Peak level · the line holds the recent peak · the top lights on clipping" style={{ width, display: 'block', background: '#0a0b0d', borderRadius: 2, ...style }} />;
}
