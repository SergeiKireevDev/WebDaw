// What can be automated on a track, and how a lane's values map to a vertical position.
import type { AutoLane, AutoPoint, Track } from '../../lib/types';
import { isLog } from '../../lib/params';
import { get } from '../../state/store';

export interface Target { id: string; name: string; min: number; max: number; unit: string; log?: boolean; step?: boolean; now: number }

export function autoTargets(t: Track): Target[] {
  const list: Target[] = [{ id: 'volume', name: 'Track volume', min: -60, max: 6, unit: 'dB', now: t.volume_db }, { id: 'pan', name: 'Track pan', min: -1, max: 1, unit: '', now: t.pan }];
  const reg = get().registry;
  for (const d of [...(t.instrument ? [t.instrument] : []), ...t.effects]) {
    const spec = reg?.devices.find((s) => s.kind === d.kind); if (!spec) continue;
    for (const p of spec.params) list.push({ id: `${d.id}:${p.name}`, name: `${d.id.split('/').pop()} · ${p.name}`, min: p.min, max: p.max, unit: p.unit || '', log: isLog(p), step: !!p.options, now: d.params[p.name] ?? p.default });
  }
  return list;
}

/** A target for a lane, even when its device is not in the registry (scaled to its own values). */
export function laneTarget(t: Track, lane: AutoLane, targets = autoTargets(t)): Target {
  const found = targets.find((x) => x.id === lane.target); if (found) return found;
  const vs = lane.points.map((p) => p.value);
  return { id: lane.target, name: lane.target, min: Math.min(...vs), max: Math.max(...vs), unit: '', now: vs[0] ?? 0 };
}

export function norm(tg: Target, v: number) {
  if (!(tg.max > tg.min)) return 0.5;
  const n = tg.log ? Math.log(Math.max(v, tg.min) / tg.min) / Math.log(tg.max / tg.min) : (v - tg.min) / (tg.max - tg.min);
  return Math.max(0, Math.min(1, n));
}
export function denorm(tg: Target, n: number) {
  n = Math.max(0, Math.min(1, n));
  let v = tg.log ? tg.min * Math.pow(tg.max / tg.min, n) : tg.min + n * (tg.max - tg.min);
  if (tg.step) v = Math.round(v);
  return +v.toPrecision(4);
}

/** Value of a lane at a tick, as the engine plays it: flat outside the points, ramps between them, steps after a hold point. */
export function laneValue(pts: AutoPoint[], tick: number) {
  if (tick <= pts[0].time) return pts[0].value;
  const last = pts[pts.length - 1]; if (tick >= last.time) return last.value;
  const i = pts.findIndex((p) => p.time > tick), a = pts[i - 1], b = pts[i];
  return a.hold || b.time === a.time ? a.value : a.value + (b.value - a.value) * (tick - a.time) / (b.time - a.time);
}

/** Bar-line spacing on the shared time axis: every bar, or every 2/4/8 when bars get narrow. */
export const barEvery = (barPx: number) => (barPx < 14 ? 8 : barPx < 28 ? 4 : barPx < 56 ? 2 : 1);
