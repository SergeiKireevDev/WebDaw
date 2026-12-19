// Native-rate monitor. The overview, short A/B loops and live transport are
// separate: a waveform is never a playable copy of the song.
import { client, ok, type Schemas } from '../api/client';

export type Preview = Schemas['MixPreview'];
export interface Wave { peaks: Float32Array; max: number; updated?: Uint8Array }
export interface Audio extends Wave { buffer: AudioBuffer }
export type Sources = Record<string, number[]>;
const stride = 128;
export const waveform = (frames: number): Wave => ({ peaks: new Float32Array(Math.ceil(frames / stride)), max: 0 });

export function writePeaks(wave: Wave, peaks: Float32Array, frame: number, background = false) {
  const first = Math.round(frame / stride);
  // An overview from before the latest edit must not cover up a newer live audition.
  for (let i = 0; i < peaks.length && first + i < wave.peaks.length; i++) {
    if (background && wave.updated?.[first + i]) continue;
    if (wave.updated && !background) wave.updated[first + i] = 1;
    wave.peaks[first + i] = peaks[i];
    wave.max = Math.max(wave.max, peaks[i]);
  }
}

export function audio(samples: Float32Array, rate: number): Audio {
  const length = samples.length / 2;
  const buffer = new AudioBuffer({ numberOfChannels: 2, length, sampleRate: rate });
  const l = buffer.getChannelData(0), r = buffer.getChannelData(1);
  const wave = waveform(length);
  for (let i = 0; i < length; i++) {
    l[i] = samples[2 * i]; r[i] = samples[2 * i + 1];
    const v = Math.max(Math.abs(l[i]), Math.abs(r[i]));
    wave.peaks[i >> 7] = Math.max(wave.peaks[i >> 7], v);
    wave.max = Math.max(wave.max, v);
  }
  return { buffer, ...wave };
}

async function open(pid: string, body: Preview, signal: AbortSignal) {
  const result = await client.POST('/api/projects/{pid}/mix-preview', { params: { path: { pid } }, body, signal, parseAs: 'stream' });
  await ok(Promise.resolve(result));
  const res = result.response;
  if (!res.body || res.headers.get('x-mix-mode') !== body.mode) {
    await res.body?.cancel();
    throw new Error('Live preview unavailable.');
  }
  return res;
}
export async function sources(pid: string, body: Preview, signal: AbortSignal): Promise<Sources> {
  return (await open(pid, body, signal)).json();
}

// HTTP chunks can split a float or a stereo pair. Send the player aligned,
// bounded blocks instead of waiting for the end of a long response.
export async function read(pid: string, body: Preview, signal: AbortSignal,
  receive: (samples: Float32Array, pos: number, frames: number, rate: number) => void) {
  const res = await open(pid, body, signal);
  const frames = Number(res.headers.get('x-mix-frames')), rate = Number(res.headers.get('x-sample-rate'));
  const peaks = body.mode === 'peaks';
  const size = peaks ? Math.ceil(frames / stride) * 4 : frames * 8;
  const bytes = new Uint8Array(peaks ? 4096 : 32768);
  const reader = res.body!.getReader();
  let pos = 0, used = 0;
  try {
    while (pos < size) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) throw new Error('The preview was interrupted. Try again.');
      for (let i = 0; i < value.length && pos < size;) {
        const n = Math.min(value.length - i, bytes.length - used, size - pos - used);
        bytes.set(value.subarray(i, i + n), used); i += n; used += n;
        if (used === bytes.length || pos + used === size) {
          const block = new Float32Array(bytes.buffer, 0, used / 4);
          receive(block, peaks ? pos / 4 * stride : pos / 8, frames, rate);
          pos += used; used = 0;
        }
      }
    }
  } finally { reader.cancel().catch(() => {}); }
}

// Play a cold phrase from its first packet. A listener can join a background
// fetch in progress. Once complete one contiguous buffer handles all loops.
export function phrase(pid: string, body: Preview, signal: AbortSignal) {
  let blocks: [AudioBuffer, number, boolean][] | null = [], listener: Player | undefined, clip: Audio;
  const send = (packet: AudioBuffer, pos: number, final: boolean) => {
    if (!listener || listener.signal.aborted) return;
    const offset = listener.offset - pos / packet.sampleRate;
    if (offset >= packet.duration) return;
    listener.add(packet, Math.max(0, offset), false, final);
  };
  const promise = read(pid, body, signal, (samples, pos, frames, rate) => {
    const block = audio(samples, rate), packet = block.buffer;
    if (!clip) clip = { ...waveform(frames), buffer: new AudioBuffer({ numberOfChannels: 2, length: frames, sampleRate: rate }) };
    for (let ch = 0; ch < 2; ch++) clip.buffer.copyToChannel(packet.getChannelData(ch), ch, pos);
    writePeaks(clip, block.peaks, pos);
    const final = pos + packet.length === frames;
    blocks!.push([packet, pos, final]);
    send(packet, pos, final);
  }).then(() => {
    signal.throwIfAborted();
    blocks = null;
    if (listener && !listener.signal.aborted && listener.loop) listener.add(clip.buffer, 0, true);
    listener = undefined;
    return clip;
  });
  return { promise, listen(p: Player) {
    if (!blocks) p.add(clip.buffer, p.offset, true);
    else { listener = p; for (const args of blocks) send(...args); }
  } };
}

export function different(a: Audio, b: Audio) {
  for (let ch = 0; ch < 2; ch++) {
    const before = a.buffer.getChannelData(ch), after = b.buffer.getChannelData(ch);
    for (let i = 0; i < after.length; i++) if (Math.abs(after[i] - before[i]) > 1e-6) return true;
  }
  return false;
}

// Schedule consecutive buffers against the audio clock, not the arrival
// times of network packets. A single gain node fades the whole queue on seek.
export class Player {
  private controller = new AbortController();
  readonly signal = this.controller.signal;
  private last?: AudioBufferSourceNode;
  private out: GainNode;
  private start: number | null = null;
  private until = 0;
  constructor(private ctx: AudioContext, dest: GainNode, readonly loop: boolean, readonly offset: number, private ended: () => void) {
    this.out = ctx.createGain();
    this.out.connect(dest);
  }
  elapsed() {
    return this.start === null ? 0 : Math.max(0, Math.min(this.until, this.ctx.currentTime) - this.start);
  }
  add(buffer: AudioBuffer, offset = 0, cached = false, final = false) {
    const source = this.ctx.createBufferSource();
    source.buffer = buffer; source.connect(this.out); source.loop = cached && this.loop;
    const now = this.ctx.currentTime;
    if (this.start === null) {
      this.start = this.until = now + (cached ? 0 : 0.045);
      this.out.gain.setValueAtTime(0, this.start);
      this.out.gain.linearRampToValueAtTime(1, this.start + 0.005);
    } else if (this.until < now) {
      this.start += now - this.until; this.until = now;
    }
    source.start(this.until, offset);
    this.until = source.loop ? Infinity : this.until + buffer.duration - offset;
    if (!this.loop && (cached || final)) source.onended = () => { if (!this.signal.aborted) this.ended(); };
    this.last = source;
  }
  stop() {
    this.controller.abort();
    const now = this.ctx.currentTime;
    this.out.gain.cancelScheduledValues(now);
    this.out.gain.setTargetAtTime(0, now, 0.002);
    this.last?.stop(now + 0.014);
    setTimeout(() => this.out.disconnect(), 30);
  }
}
