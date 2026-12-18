// Plays PCM chunks streamed from the server. A small jitter buffer absorbs network timing;
// if it runs dry we output silence and refill before resuming, rather than crackling.
class StreamPlayer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = 1 << 16; // frames of capacity (~1.3 s at 48 kHz)
    this.l = new Float32Array(this.size);
    this.r = new Float32Array(this.size);
    this.read = 0;
    this.write = 0;
    this.buffering = true;
    this.target = Math.floor(sampleRate * 0.09);
    this.underruns = 0;
    this.port.onmessage = (e) => {
      const d = e.data;
      if (d === 'flush') { this.read = this.write; this.buffering = true; return; }
      const n = d.length >> 1;
      for (let i = 0; i < n; i++) {
        const w = (this.write + i) & (this.size - 1);
        this.l[w] = d[2 * i];
        this.r[w] = d[2 * i + 1];
      }
      this.write += n;
      // if the client fell far behind (tab was throttled), skip ahead to stay near real time
      if (this.write - this.read > sampleRate * 0.6) this.read = this.write - this.target;
    };
  }
  process(_inputs, outputs) {
    const out = outputs[0];
    const n = out[0].length;
    const avail = this.write - this.read;
    if (this.buffering && avail >= this.target) this.buffering = false;
    if (this.buffering || avail < n) {
      if (!this.buffering) { this.buffering = true; this.underruns++; this.port.postMessage({ underruns: this.underruns }); }
      return true;
    }
    for (let i = 0; i < n; i++) {
      const p = (this.read + i) & (this.size - 1);
      out[0][i] = this.l[p];
      if (out[1]) out[1][i] = this.r[p];
    }
    this.read += n;
    // keep the counters small enough for 32-bit masking over very long sessions
    if (this.read > 1 << 29) { this.read -= 1 << 29; this.write -= 1 << 29; }
    return true;
  }
}
registerProcessor('stream-player', StreamPlayer);

// Captures the microphone as float PCM and hands it to the page in ~85 ms batches.
class Recorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = 4096;
    this.bufs = [new Float32Array(this.size), new Float32Array(this.size)];
    this.fill = 0;
    this.channels = 1;
  }
  process(inputs) {
    const inp = inputs[0];
    if (!inp || !inp[0] || !inp[0].length) return true;
    this.channels = Math.min(2, inp.length);
    const n = inp[0].length;
    for (let c = 0; c < this.channels; c++) this.bufs[c].set(inp[c], this.fill);
    this.fill += n;
    if (this.fill + n > this.size) {
      this.port.postMessage(this.bufs.slice(0, this.channels).map((b) => b.slice(0, this.fill)));
      this.fill = 0;
    }
    return true;
  }
}
registerProcessor('recorder', Recorder);
