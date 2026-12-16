// Meter ballistics. The server sends each track's peak over the last 50 ms, 20 times a second.
// Drawing those raw readings makes a bar that jumps up on every message and collapses before the
// next. Instead each meter rises at once to a louder peak and falls at a steady rate in dB per
// second (independent of the screen's refresh rate), with a peak-hold mark and a clip light.
// Readings wait until the audio they measure is heard, so the meters move with the sound.
import { live } from '../state/store';

export const BALLISTICS = {
  floor: -60,        // dB at the bottom of a meter
  top: 6,            // dB at the top
  release: 24,       // dB per second the bar falls once the signal drops
  holdMs: 1200,      // how long the peak mark stays put
  holdRelease: 14,   // dB per second the peak mark falls afterwards
  clipMs: 1500,      // how long the clip light stays on
};

export interface Level { db: [number, number]; hold: [number, number]; holdUntil: [number, number]; clipUntil: number }

/** The displayed level of every track, updated once per frame by stepMeters(). */
export const levels: Record<string, Level> = {};

const queue: { due: number; meters: Record<string, [number, number]> }[] = [];
let last: number | null = null; // time of the previous step

/** Seconds between a reading arriving and its audio being heard (as the playhead allows for). */
const lag = () => (live.audio ? 0.13 + (live.audio.ctx.outputLatency || 0) : 0.04);

/** A reading from the server: per track, the stereo peak (linear) since the last one. */
export function pushMeters(meters: Record<string, [number, number]>, now = performance.now()) {
  if (Object.keys(meters).length) queue.push({ due: now + lag() * 1000, meters });
}

export const toDb = (v: number) => (v > 0 ? 20 * Math.log10(v) : -Infinity);
/** Position of a level on a meter, 0 at the floor to 1 at the top. */
export const meterPos = (db: number) => Math.max(0, Math.min(1, (db - BALLISTICS.floor) / (BALLISTICS.top - BALLISTICS.floor)));

/** Advance every meter to `now` (ms). Run once per animation frame. */
export function stepMeters(now = performance.now()) {
  // at most 100 ms per step: after a pause (a hidden tab) the bar does not vanish in one frame
  const dt = last === null ? 0 : Math.min(0.1, Math.max(0, (now - last) / 1000));
  last = now;
  const raw: Record<string, [number, number]> = {};
  while (queue.length && queue[0].due <= now) {
    for (const [id, v] of Object.entries(queue.shift()!.meters)) {
      const r = raw[id] || (raw[id] = [0, 0]);
      r[0] = Math.max(r[0], v[0]); r[1] = Math.max(r[1], v[1]);
    }
  }
  const B = BALLISTICS, silent = B.floor - 1;
  for (const id of new Set([...Object.keys(levels), ...Object.keys(raw)])) {
    const l = levels[id] || (levels[id] = { db: [silent, silent], hold: [silent, silent], holdUntil: [0, 0], clipUntil: 0 });
    const r = raw[id];
    for (const ch of [0, 1] as const) {
      const target = r ? toDb(r[ch]) : -Infinity;
      // up at once to a louder peak; otherwise down at the release rate, never below the floor
      l.db[ch] = target >= l.db[ch] ? target : Math.max(target, l.db[ch] - B.release * dt, silent);
      if (l.db[ch] >= l.hold[ch]) { l.hold[ch] = l.db[ch]; l.holdUntil[ch] = now + B.holdMs; }
      else if (now > l.holdUntil[ch]) l.hold[ch] = Math.max(l.db[ch], l.hold[ch] - B.holdRelease * dt);
      if (r && r[ch] >= 1) l.clipUntil = now + B.clipMs;
    }
  }
}

/** Forget every reading and level (the transport was reset, or tests start afresh). */
export function resetMeters() {
  queue.length = 0; last = null;
  for (const id of Object.keys(levels)) delete levels[id];
}

// handle for debugging in the console, like __dawStore
(window as any).__dawMeters = { levels, queue };
