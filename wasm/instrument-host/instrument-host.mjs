// SPDX-License-Identifier: MIT
/**
 * Supply trusted adapters indexed by the instrument type used by the mixer.
 * Each adapter creates independent devices and exposes its current Float32
 * sample heap through pcm(). The host never evaluates project-supplied code.
 *
 * Pass host.imports under the mixer's WASM import namespace. Attach the
 * mixer instance before invoking its exports. Supply a UTF-8 decoder in
 * AudioWorklet environments that lack TextDecoder.
 */
export function createInstrumentHost(adapters, decode) {
  const registry = new Map(adapters);
  const devices = new Map();
  if (!decode) {
    const decoder = new TextDecoder();
    decode = bytes => decoder.decode(bytes);
  }
  let memory, bytes, mix;
  let next = 1;

  function lookup(id) {
    const entry = devices.get(id);
    if (!entry) throw new RangeError('Unknown instrument handle ' + id);
    return entry;
  }

  function refresh() {
    if (!memory) throw new Error('Attach the mixer first');
    if (bytes?.buffer === memory.buffer) return;
    bytes = new Uint8Array(memory.buffer);
    mix = new Float64Array(memory.buffer);
  }

  // State and parameter names are borrowed until the adapter returns.
  function read(ptr, size) {
    refresh();
    ptr >>>= 0;
    size >>>= 0;
    if (ptr + size > bytes.length) throw new RangeError('Invalid data span');
    return bytes.subarray(ptr, ptr + size);
  }

  const imports = {
    create(rate, type) {
      const adapter = registry.get(type);
      if (!adapter) throw new RangeError('Unknown instrument type ' + type);
      if (next > 0x7fffffff) throw new RangeError('Instrument handles exhausted');
      const device = adapter.create(rate);
      const id = next++;
      devices.set(id, { adapter, device });
      return id;
    },
    release(id) {
      const { device } = lookup(id);
      devices.delete(id);
      device.dispose();
    },
    note(id, pitch, velocity) { lookup(id).device.note(pitch, velocity); },
    tempo(id, bpm) { lookup(id).device.tempo(bpm); },
    silence(id, immediate) { lookup(id).device.silence(immediate); },
    state(id, ptr, size) { lookup(id).device.load(read(ptr, size)); },
    param(id, ptr, size, value) { lookup(id).device.param(decode(read(ptr, size)), value); },

    // out is a byte address. process() returns a float index into interleaved
    // stereo PCM. Both heaps can grow during rendering, invalidating old views.
    process(id, out, frames, beat) {
      const { adapter, device } = lookup(id);
      refresh();
      const offset = out >>> 3;
      const count = frames * 2;
      if ((out & 7) || frames < 0 || !Number.isInteger(frames) || offset + count > mix.length)
        throw new RangeError('Invalid stereo output span');
      const start = device.process(frames, beat);
      const pcm = adapter.pcm();
      refresh();
      if (!Number.isInteger(start) || start < 0 || start + count > pcm.length)
        throw new RangeError('Invalid stereo input span');
      for (let i = 0; i < count; i++) mix[offset + i] += pcm[start + i];
    },
  };
  return {
    imports,
    attach(instance) {
      if (memory) throw new Error('Mixer already attached');
      memory = instance.exports.memory;
      refresh();
    },
  };
}
