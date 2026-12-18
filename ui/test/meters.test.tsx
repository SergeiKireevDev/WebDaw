import { beforeEach, describe, expect, test } from 'vitest';
import { Meter } from '../src/components/Meter';
import { BALLISTICS, levels, meterPos, pushMeters, resetMeters, stepMeters, toDb } from '../src/lib/meters';
import { live, runFrame } from '../src/state/store';
import { renderUI } from './render';

const B = BALLISTICS;
/** Feed one reading and run the meters at a steady frame rate for `ms`, starting at t0. */
function run(fps: number, t0: number, ms: number) {
  let t = t0; const step = 1000 / fps;
  for (; t <= t0 + ms; t += step) stepMeters(t);
  return t;
}

beforeEach(() => resetMeters());

describe('ballistics', () => {
  test('a louder peak shows at once; a quieter one does not pull the bar down at once', () => {
    pushMeters({ a: [0.5, 1] }, -1000);
    stepMeters(0);
    expect(levels.a.db[0]).toBeCloseTo(toDb(0.5));
    expect(levels.a.db[1]).toBeCloseTo(0);
    pushMeters({ a: [0.01, 0.01] }, -1000); stepMeters(16);
    // 16 ms at 24 dB/s: about 0.4 dB lower, not down to -40 dB
    expect(levels.a.db[0]).toBeCloseTo(toDb(0.5) - B.release * 0.016, 3);
    pushMeters({ a: [0.9, 0.01] }, -1000); stepMeters(32);
    expect(levels.a.db[0]).toBeCloseTo(toDb(0.9), 3);
  });

  test('the fall is the same whatever the frame rate (the old meters fell twice as fast at 120 Hz)', () => {
    pushMeters({ a: [1, 1] }, -1000); stepMeters(0);
    pushMeters({ b: [1, 1] }, -1000);
    run(60, 1, 500);
    const at60 = levels.a.db[0];
    resetMeters(); pushMeters({ a: [1, 1] }, -1000); stepMeters(0);
    run(120, 1, 500);
    expect(levels.a.db[0]).toBeCloseTo(at60, 0);
    expect(at60).toBeCloseTo(-B.release * 0.5, 0);
  });

  test('between readings 50 ms apart the bar eases about 1 dB instead of collapsing', () => {
    let t = 0, low = 0;
    for (let i = 0; i < 20; i++) {
      pushMeters({ a: [0.5, 0.5] }, t - 1000);
      for (let k = 0; k < 6; k++, t += 50 / 6) { stepMeters(t); low = Math.min(low, levels.a.db[0]); }
    }
    expect(toDb(0.5) - low).toBeLessThan(1.5);
  });

  test('never falls below the floor, so silence draws nothing', () => {
    pushMeters({ a: [0.5, 0.5] }, -1000); stepMeters(0);
    run(60, 1, 6000);
    expect(levels.a.db[0]).toBe(B.floor - 1);
    expect(meterPos(levels.a.db[0])).toBe(0);
    pushMeters({ a: [0, 0] }, -1000); stepMeters(6100);
    expect(levels.a.db[0]).toBe(B.floor - 1);
  });

  test('the peak mark holds, then falls slowly', () => {
    pushMeters({ a: [1, 1] }, -1000); stepMeters(0);
    run(60, 1, B.holdMs - 50);
    expect(levels.a.hold[0]).toBeCloseTo(0);
    expect(levels.a.db[0]).toBeLessThan(-20);
    run(60, B.holdMs + 1, 1000);
    expect(levels.a.hold[0]).toBeLessThan(-B.holdRelease * 0.9);
    expect(levels.a.hold[0]).toBeGreaterThan(levels.a.db[0]);
  });

  test('a clipped reading lights the clip light for a while', () => {
    pushMeters({ a: [1.2, 0.3] }, -1000); stepMeters(0);
    expect(levels.a.clipUntil).toBe(B.clipMs);
  });

  test('readings wait until their audio is heard: longer with live audio on', () => {
    pushMeters({ a: [1, 1] }, 0); stepMeters(10);
    expect(levels.a).toBeUndefined();
    stepMeters(45); expect(levels.a.db[0]).toBeCloseTo(0);
    resetMeters();
    live.audio = { ctx: { outputLatency: 0.02 } as AudioContext, node: {} as AudioWorkletNode };
    pushMeters({ a: [1, 1] }, 0); stepMeters(100);
    expect(levels.a).toBeUndefined();
    stepMeters(151); expect(levels.a.db[0]).toBeCloseTo(0);
    pushMeters({}, 200); stepMeters(1000);
  });

  test('a long pause (hidden tab) does not drop the bar further than 100 ms worth', () => {
    pushMeters({ a: [1, 1] }, -1000); stepMeters(0); stepMeters(10_000);
    expect(levels.a.db[0]).toBeCloseTo(-B.release * 0.1);
  });
});

describe('drawing', () => {
  const pixel = (c: HTMLCanvasElement, x: number, y: number) => { const d = c.getContext('2d')!.getImageData(x, y, 1, 1).data; return [d[0], d[1], d[2]]; };
  test('lit by height in fixed colours, with the peak mark and the clip light', async () => {
    await renderUI(<Meter id="m" width={12} style={{ height: 130 }} />);
    const c = document.querySelector('canvas')!;
    pushMeters({ m: [1.5, Math.pow(10, -30 / 20)] }, -1000); stepMeters(0); runFrame(0);
    const dpr = window.devicePixelRatio || 1, H = c.height, y = (db: number) => Math.round(H - meterPos(db) * (H - 4 * dpr)) + 2;
    // left channel at +3.5 dB: green low, yellow middle, red near the top
    expect(pixel(c, Math.round(3 * dpr), y(-30))).toEqual([62, 207, 142]);
    expect(pixel(c, Math.round(3 * dpr), y(-6))).toEqual([245, 177, 76]);
    expect(pixel(c, Math.round(3 * dpr), y(0))).toEqual([255, 92, 92]);
    // right channel at -30 dB: lit below, unlit above
    expect(pixel(c, Math.round(9 * dpr), y(-40))).toEqual([62, 207, 142]);
    expect(pixel(c, Math.round(9 * dpr), y(-20))).toEqual([22, 24, 29]);
    // the clip light at the top
    expect(pixel(c, Math.round(6 * dpr), 1)).toEqual([255, 92, 92]);
    // later: the bar has fallen, the peak mark is still up, the clip light is off
    run(60, 1, 800); runFrame(2000); // frame by frame, as the browser runs it
    const holdRow = Math.floor(H - meterPos(-30) * (H - 4 * dpr) - 0.5 * dpr);
    expect(pixel(c, Math.round(9 * dpr), holdRow)).toEqual([62, 207, 142]); // the peak mark, still at -30 dB
    expect(pixel(c, Math.round(9 * dpr), y(-40))).toEqual([22, 24, 29]); // the bar itself has fallen below -40
    expect(pixel(c, Math.round(6 * dpr), 1)).toEqual([29, 32, 38]);
  });
  test('a meter with no readings draws the empty bars; a hidden one waits', async () => {
    await renderUI(<><Meter id="none" style={{ height: 60 }} /><div style={{ display: 'none' }}><Meter id="hidden" /></div></>);
    runFrame(0);
    const c = document.querySelector('canvas')!;
    expect(pixel(c, Math.round(3 * (window.devicePixelRatio || 1)), Math.round(c.height / 2))).toEqual([22, 24, 29]);
  });
});
