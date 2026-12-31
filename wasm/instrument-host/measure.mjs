// SPDX-License-Identifier: MIT
// Measure synchronous stereo DSP, excluding peak inspection and warmup.
// Run outside the real-time audio thread. This does not measure device latency.
export function measureRender(render, {
  sampleRate = 48000, frames = 128, warmup = 96, blocks = 750,
  clock = () => performance.now(),
} = {}) {
  if (![sampleRate, frames, blocks].every(n => Number.isSafeInteger(n) && n > 0) ||
      !Number.isSafeInteger(warmup) || warmup < 0) throw new RangeError('Invalid render settings');
  const budget = 1000 * frames / sampleRate;
  const times = new Float64Array(blocks);
  for (let i = 0; i < warmup; i++) render(frames);
  let peak = 0, elapsed = 0, late = 0;
  for (let i = 0; i < blocks; i++) {
    const start = clock();
    const block = render(frames);
    const dt = clock() - start;
    if (!Number.isFinite(dt) || dt < 0) throw new Error('Invalid clock interval');
    if (block.length !== 2 * frames) throw new Error('Expected interleaved stereo');
    times[i] = dt;
    elapsed += dt;
    if (dt > budget) late++;
    for (const x of block) peak = Math.max(peak, Math.abs(x));
    if (!Number.isFinite(peak)) throw new Error('Non-finite audio at block ' + i);
  }
  times.sort();
  return { elapsed, late, peak, budget, p95: times[Math.ceil(blocks * 0.95) - 1] };
}
