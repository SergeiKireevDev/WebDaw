// Cover art for a project, drawn from its id: one of a few gradients and a waveform of its own.
// The same project gets the same cover everywhere (its card on the home page, the editor's bar).
import { useId, useMemo } from 'react';

const GRADIENTS: [string, string][] = [
  ['#5b3ff0', '#f0569e'], ['#3b5bdb', '#22b8cf'], ['#0b7285', '#69db7c'], ['#e8590c', '#f03e3e'],
  ['#7048e8', '#15aabf'], ['#d6336c', '#fab005'], ['#1c7ed6', '#9c36b5'], ['#2b8a3e', '#1098ad'],
];

function hash(s: string) { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0; return h; }

/** The gradient and waveform of a project (also used to tint small marks). */
export function coverOf(id: string) {
  const h = hash(id);
  const [a, b] = GRADIENTS[h % GRADIENTS.length];
  // a smooth, song-like envelope: a few overlapping waves, louder in the middle
  const bars = Array.from({ length: 36 }, (_, i) => {
    const x = i / 35;
    const env = 0.35 + 0.65 * Math.sin(Math.PI * x);
    const w = 0.5 + 0.25 * Math.sin(x * (6 + (h % 5)) + (h % 7)) + 0.25 * Math.sin(x * (17 + (h % 11)) + (h >> 3) % 5);
    return Math.max(0.12, Math.min(1, env * w));
  });
  return { a, b, bars };
}

/** A cover filling its box; `mini` drops the waveform for small sizes. */
export function ProjectCover({ id, mini = false, className, style }: { id: string; mini?: boolean; className?: string; style?: React.CSSProperties }) {
  const uid = useId().replace(/:/g, '');
  const { a, b, bars } = useMemo(() => coverOf(id), [id]);
  return (
    <svg className={className} style={{ display: 'block', ...style }} viewBox="0 0 360 160" preserveAspectRatio="none" aria-hidden>
      <defs>
        <linearGradient id={`${uid}g`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor={a} /><stop offset="1" stopColor={b} /></linearGradient>
        <radialGradient id={`${uid}l`} cx=".25" cy="0" r=".9"><stop offset="0" stopColor="#fff" stopOpacity=".28" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></radialGradient>
      </defs>
      <rect width="360" height="160" fill={`url(#${uid}g)`} />
      <rect width="360" height="160" fill={`url(#${uid}l)`} />
      {!mini && <g fill="#fff" fillOpacity=".82">
        {bars.map((v, i) => { const h = v * 92; return <rect key={i} x={24 + i * 8.9} y={80 - h / 2} width={4.6} height={h} rx={2.3} />; })}
      </g>}
    </svg>
  );
}
