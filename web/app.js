// Web DAW client. The server owns the project; this file draws it and turns gestures into
// the same commands agents use (POST /api/commands).

const $ = (s) => document.querySelector(s);
const PPQ = 960;
const ROW = 56, RULER = 24;
const DRUM_ROWS = [[56, 'cowbell'], [51, 'ride'], [49, 'crash'], [48, 'tom hi'], [46, 'open hat'], [45, 'tom mid'], [42, 'hat'], [41, 'tom lo'], [39, 'clap'], [38, 'snare'], [37, 'rim'], [36, 'kick']];
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

const S = {
  token: '', project: null, canUndo: false, canRedo: false, registry: null,
  sel: { track: null, clip: null },
  transport: { playing: false, tick: 0, at: 0, loop: null },
  view: { ppb: 22, scrollX: 0 },
  roll: { ppb: 90, rowH: 15, grid: 240, lastLen: 240, notes: null, drag: null },
  meters: {}, ws: null, audio: null, sliderBusy: false, tab: 'roll', lastDevKey: '', lastHeadKey: '', lastClipKey: '',
  peaks: {},
};

window.__daw = S; // handle for tests and debugging in the console

// ------------------------------------------------------------------ helpers
function toast(html, cls = '', ms = 4500) {
  const d = document.createElement('div');
  d.className = 'toast ' + cls;
  d.innerHTML = html;
  $('#toasts').appendChild(d);
  if (ms) setTimeout(() => d.remove(), ms);
  return d;
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (v) => (Math.abs(v - Math.round(v)) < 1e-9 ? String(Math.round(v)) : Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2));
const pitchName = (p) => NOTE_NAMES[p % 12] + (Math.floor(p / 12) - 1);
const meter = () => { const [n, d] = S.project.time_sig; const beat = PPQ * 4 / d; return { beat, bar: beat * n }; };
const posText = (tick) => { const m = meter(); const bar = Math.floor(tick / m.bar); const beat = Math.floor((tick - bar * m.bar) / m.beat); return `${bar + 1}.${beat + 1}`; };
const track = (id) => S.project.tracks.find((t) => t.id === id);
const findClip = (id) => { for (const t of S.project.tracks) { const c = t.clips.find((c) => c.id === id); if (c) return [t, c]; } return [null, null]; };
const songEnd = () => Math.max(S.project.length, ...S.project.tracks.flatMap((t) => t.clips.map((c) => c.start + c.length)));

async function api(path, body) {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + S.token, 'Content-Type': 'application/json', 'X-Actor': 'human' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401) { showLogin('That token was not accepted.'); throw new Error('not authorised'); }
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json() : await res.text();
  if (!res.ok) throw new Error((data && data.error) || String(data) || res.statusText);
  return data;
}

/** Apply commands as one undo step. Returns the results array, or null on error (shown as a toast). */
async function cmd(...commands) {
  try {
    const r = await api('/api/commands', { commands, actor: 'human' });
    await fetchProject();
    return r.results;
  } catch (e) { toast(esc(e.message), 'err', 7000); return null; }
}

// ------------------------------------------------------------- project sync
let fetching = null;
async function fetchProject() {
  if (fetching) return fetching;
  fetching = (async () => {
    try {
      const d = await api('/api/project');
      S.project = d.project; S.canUndo = d.can_undo; S.canRedo = d.can_redo;
      if (d.transport && !S.transport.at) { S.transport.playing = d.transport.playing; S.transport.tick = d.transport.tick; S.transport.loop = d.transport.loop_range; S.transport.at = performance.now(); }
      if (S.sel.track && !track(S.sel.track)) S.sel.track = null;
      if (S.sel.clip && !findClip(S.sel.clip)[1]) S.sel.clip = null;
      if (!S.sel.track) S.sel.track = S.project.tracks[0]?.id || null;
      if (!S.roll.drag) S.roll.notes = null;
      renderAll();
    } finally { fetching = null; }
  })();
  return fetching;
}

function renderAll() {
  if (!S.project) return;
  $('#project-name').textContent = `${S.project.name} · rev ${S.project.revision}`;
  if (document.activeElement !== $('#tempo')) $('#tempo').value = S.project.tempo;
  if (document.activeElement !== $('#bars')) $('#bars').value = Math.round(S.project.length / meter().bar);
  $('#undo').disabled = !S.canUndo; $('#redo').disabled = !S.canRedo;
  document.title = S.project.name + ' — Web DAW';
  renderHeaders(); drawTimeline(); drawRoll(true);
  if (S.tab === 'devices') renderDevices();
  if (S.tab === 'history') renderHistory();
  if (S.tab === 'auto') renderAuto();
}

// ---------------------------------------------------------------- websocket
function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/api/ws?token=${encodeURIComponent(S.token)}`);
  ws.binaryType = 'arraybuffer';
  S.ws = ws;
  ws.onopen = () => { $('#conn').classList.add('ok'); $('#conn').title = 'Connected'; if (S.audio) ws.send(JSON.stringify({ type: 'audio', on: true })); fetchProject(); };
  ws.onclose = () => { $('#conn').classList.remove('ok'); $('#conn').title = 'Disconnected; retrying'; setTimeout(connect, 1500); };
  ws.onmessage = (e) => {
    if (e.data instanceof ArrayBuffer) { if (S.audio) S.audio.node.port.postMessage(new Float32Array(e.data), [e.data]); return; }
    const ev = JSON.parse(e.data);
    if (ev.type === 'transport') {
      const was = S.transport.playing;
      S.transport = { playing: ev.playing, tick: ev.tick, at: performance.now(), loop: ev.loop };
      for (const [id, v] of Object.entries(ev.meters || {})) { const m = S.meters[id] || (S.meters[id] = [0, 0]); m[0] = Math.max(m[0], v[0]); m[1] = Math.max(m[1], v[1]); }
      if (was !== ev.playing) updateTransportUi();
      if (was && !ev.playing && rec.on && rec.frames) stopRecord();
    } else if (ev.type === 'project' || ev.type === 'resync') {
      const h = ev.history;
      if (h && h.actor !== 'human') toast(`<b>${esc(h.actor)}</b> ${esc(h.label)}`, 'agent');
      fetchProject();
    } else if (ev.type === 'render') {
      const url = `${ev.url}?token=${encodeURIComponent(S.token)}&t=${Date.now()}`;
      toast(`Rendered <a href="${url}" download="${esc(ev.file)}">${esc(ev.file)}</a>${ev.actor !== 'human' ? ' by <b>' + esc(ev.actor) + '</b>' : ''}<audio controls src="${url}"></audio>`, '', 60000);
    }
  };
}

// -------------------------------------------------------------------- audio
async function audioOn() {
  if (S.audio) return;
  try {
    const ctx = new AudioContext({ sampleRate: S.project.sample_rate, latencyHint: 'interactive' });
    await ctx.audioWorklet.addModule('worklet.js');
    const node = new AudioWorkletNode(ctx, 'stream-player', { numberOfInputs: 0, outputChannelCount: [2] });
    node.connect(ctx.destination);
    S.audio = { ctx, node };
    if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify({ type: 'audio', on: true }));
    $('#audio').textContent = '🔊 Audio on'; $('#audio').classList.add('on');
  } catch (e) { toast('Could not start audio: ' + esc(e.message), 'err'); }
}
function audioOff() {
  if (!S.audio) return;
  if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify({ type: 'audio', on: false }));
  S.audio.ctx.close(); S.audio = null;
  $('#audio').textContent = '🔈 Audio off'; $('#audio').classList.remove('on');
}
function audition(trackId, pitch, velocity = 100, ms = 280) {
  if (!S.ws || S.ws.readyState !== 1) return;
  audioOn();
  S.ws.send(JSON.stringify({ type: 'note', track: trackId, pitch, velocity, on: true }));
  setTimeout(() => S.ws.readyState === 1 && S.ws.send(JSON.stringify({ type: 'note', track: trackId, pitch, on: false })), ms);
}

// ---------------------------------------------------------------- transport
function nowTick() {
  const t = S.transport;
  if (!t.playing || !S.project) return t.tick;
  // the server renders ~40 ms ahead and the browser buffers ~90 ms more
  const lag = S.audio ? 0.13 + (S.audio.ctx.outputLatency || 0) : 0.04;
  let tick = t.tick + ((performance.now() - t.at) / 1000 - lag) * S.project.tempo / 60 * PPQ;
  if (t.loop && tick >= t.loop[1]) tick = t.loop[0] + ((tick - t.loop[0]) % (t.loop[1] - t.loop[0]));
  return Math.max(0, tick);
}
function updateTransportUi() {
  $('#play').textContent = S.transport.playing ? '❚❚' : '▶';
  $('#loop').classList.toggle('on', !!S.transport.loop);
}
async function play() { await audioOn(); await api('/api/transport', { action: 'play' }).catch((e) => toast(esc(e.message), 'err')); }
async function stop() { await api('/api/transport', { action: 'stop' }).catch((e) => toast(esc(e.message), 'err')); }
async function seek(tick) {
  S.transport.tick = tick; S.transport.at = performance.now();
  if (S.audio) S.audio.node.port.postMessage('flush');
  await api('/api/transport', { action: 'seek', position: tick / PPQ }).catch(() => {});
}
async function toggleLoop() {
  if (S.transport.loop) return api('/api/transport', { action: 'loop' });
  const [, c] = S.sel.clip ? findClip(S.sel.clip) : [null, null];
  const from = c ? c.start : 0, to = c ? c.start + c.length : songEnd();
  await api('/api/transport', { action: 'loop', from: from / PPQ, to: to / PPQ });
}

// ----------------------------------------------------------- track headers
function renderHeaders() {
  const key = JSON.stringify(S.project.tracks.map((t) => [t.id, t.name, t.kind, t.color, t.volume_db, t.pan, t.mute, t.solo, t.instrument?.kind])) + S.sel.track;
  if (key === S.lastHeadKey || S.sliderBusy) return;
  S.lastHeadKey = key;
  const box = $('#headers');
  box.innerHTML = '';
  for (const t of S.project.tracks) {
    const d = document.createElement('div');
    d.className = 'th' + (t.id === S.sel.track ? ' sel' : '');
    const kind = t.kind === 'instrument' ? (t.instrument?.kind || 'instrument') : t.kind;
    d.innerHTML = `<div class="stripe" style="background:${esc(t.color || '#777')}"></div>
      <div class="body">
        <div class="row"><span class="name" title="${esc(t.id)} — double-click to rename">${esc(t.name)}</span><span class="kind">${esc(kind)}</span>
          ${t.kind !== 'master' ? `<button class="mini m ${t.mute ? 'on' : ''}" title="Mute">M</button><button class="mini s ${t.solo ? 'on' : ''}" title="Solo">S</button><button class="mini x" title="Delete track">×</button>` : ''}</div>
        <div class="row"><input type="range" min="-60" max="6" step="0.5" value="${t.volume_db}" title="Volume"><span class="db">${fmt(t.volume_db)} dB</span></div>
      </div><canvas class="meter" width="12" height="46" data-id="${esc(t.id)}"></canvas>`;
    d.onclick = () => selectTrack(t.id);
    d.querySelector('.name').ondblclick = () => { const n = prompt('Track name', t.name); if (n && n !== t.name) cmd({ cmd: 'set_track', track: t.id, name: n }); };
    const m = d.querySelector('.m'), s = d.querySelector('.s'), x = d.querySelector('.x');
    if (m) m.onclick = (e) => { e.stopPropagation(); cmd({ cmd: 'set_track', track: t.id, mute: !t.mute }); };
    if (s) s.onclick = (e) => { e.stopPropagation(); cmd({ cmd: 'set_track', track: t.id, solo: !t.solo }); };
    if (x) x.onclick = (e) => { e.stopPropagation(); if (confirm(`Delete track "${t.name}" and its clips?`)) cmd({ cmd: 'remove_track', track: t.id }); };
    const r = d.querySelector('input[type=range]'), db = d.querySelector('.db');
    r.onpointerdown = () => { S.sliderBusy = true; };
    r.oninput = () => { db.textContent = fmt(+r.value) + ' dB'; };
    r.onchange = () => { S.sliderBusy = false; cmd({ cmd: 'set_track', track: t.id, volume_db: +r.value }); };
    r.onclick = (e) => e.stopPropagation();
    r.ondblclick = () => cmd({ cmd: 'set_track', track: t.id, volume_db: 0 });
    box.appendChild(d);
  }
}
function selectTrack(id) {
  if (S.sel.track === id) return;
  S.sel.track = id; S.lastHeadKey = ''; S.lastDevKey = '';
  renderHeaders(); drawTimeline(); if (S.tab === 'devices') renderDevices(); if (S.tab === 'auto') renderAuto();
}
function drawMeters() {
  for (const c of document.querySelectorAll('canvas.meter')) {
    const m = S.meters[c.dataset.id]; const g = c.getContext('2d');
    g.clearRect(0, 0, 12, 46);
    if (!m) continue;
    for (let ch = 0; ch < 2; ch++) {
      const db = 20 * Math.log10(Math.max(m[ch], 1e-5));
      const h = Math.max(0, Math.min(1, (db + 54) / 60)) * 46;
      g.fillStyle = m[ch] >= 1 ? '#ff6b6b' : db > -6 ? '#ffb347' : '#5fffb0';
      g.fillRect(ch * 6 + 1, 46 - h, 4, h);
      m[ch] *= 0.86;
    }
  }
}

// ----------------------------------------------------------------- timeline
const tl = { canvas: null, g: null, w: 0, h: 0, drag: null, hover: null };
const tx = (tick) => tick / PPQ * S.view.ppb - S.view.scrollX;
const xt = (x) => (x + S.view.scrollX) / S.view.ppb * PPQ;

function sizeCanvas(c, w, h) {
  const dpr = window.devicePixelRatio || 1;
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); c.style.width = w + 'px'; c.style.height = h + 'px'; }
  const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); return g;
}

function drawTimeline() {
  if (!S.project) return;
  const c = $('#timeline'), wrap = $('#timeline-wrap');
  const w = wrap.clientWidth, h = RULER + S.project.tracks.length * ROW;
  const g = sizeCanvas(c, w, h); tl.w = w; tl.h = h;
  const m = meter();
  g.fillStyle = '#100e1e'; g.fillRect(0, 0, w, h);
  // lanes
  S.project.tracks.forEach((t, i) => {
    g.fillStyle = t.id === S.sel.track ? '#1b1836' : i % 2 ? '#131126' : '#151329';
    g.fillRect(0, RULER + i * ROW, w, ROW - 1);
  });
  // grid
  const firstBar = Math.max(0, Math.floor(xt(0) / m.bar)), lastBar = Math.ceil(xt(w) / m.bar);
  const barPx = m.bar / PPQ * S.view.ppb;
  const every = barPx < 14 ? 8 : barPx < 28 ? 4 : barPx < 56 ? 2 : 1;
  g.font = '11px ui-monospace, monospace'; g.textBaseline = 'middle';
  g.fillStyle = '#181530'; g.fillRect(0, 0, w, RULER);
  for (let b = firstBar; b <= lastBar; b++) {
    const x = Math.round(tx(b * m.bar)) + 0.5;
    if (barPx / S.project.time_sig[0] > 9) {
      g.strokeStyle = '#1e1b3a';
      for (let k = 1; k < S.project.time_sig[0]; k++) { const bx = Math.round(tx(b * m.bar + k * m.beat)) + 0.5; g.beginPath(); g.moveTo(bx, RULER); g.lineTo(bx, h); g.stroke(); }
    }
    g.strokeStyle = b % every === 0 ? '#34305f' : '#232044';
    g.beginPath(); g.moveTo(x, b % every === 0 ? 0 : RULER); g.lineTo(x, h); g.stroke();
    if (b % every === 0) { g.fillStyle = '#8f8bb5'; g.fillText(String(b + 1), x + 4, RULER / 2); }
  }
  // song end and loop
  const endX = tx(S.project.length);
  g.fillStyle = 'rgba(8,7,16,.45)'; if (endX < w) g.fillRect(Math.max(0, endX), RULER, w, h);
  if (S.transport.loop) { const [a, b] = S.transport.loop; g.fillStyle = 'rgba(95,212,255,.18)'; g.fillRect(tx(a), 0, tx(b) - tx(a), RULER); g.fillStyle = 'rgba(95,212,255,.05)'; g.fillRect(tx(a), RULER, tx(b) - tx(a), h); }
  if (tl.drag?.ruler && tl.drag.moved) { const a = tx(Math.min(tl.drag.t0, tl.drag.t1)), b = tx(Math.max(tl.drag.t0, tl.drag.t1)); g.fillStyle = 'rgba(255,95,162,.35)'; g.fillRect(a, 0, b - a, RULER); g.fillStyle = 'rgba(255,95,162,.07)'; g.fillRect(a, RULER, b - a, h); }
  // clips
  S.project.tracks.forEach((t, i) => {
    const y = RULER + i * ROW + 3, ch = ROW - 7;
    for (const clip of t.clips) {
      let start = clip.start, length = clip.length, row = i;
      const d = tl.drag;
      if (d && d.clip === clip.id && d.moved) { start = d.start; length = d.length; row = d.row; }
      const x0 = tx(start), x1 = tx(start + length);
      if (x1 < 0 || x0 > w) continue;
      const cy = RULER + row * ROW + 3;
      const col = t.color || '#8888aa';
      g.globalAlpha = t.mute || clip.muted ? 0.4 : 1;
      g.fillStyle = col + '38'; g.fillRect(x0, cy, x1 - x0 - 1, ch);
      g.fillStyle = col; g.fillRect(x0, cy, x1 - x0 - 1, 3);
      if (clip.id === S.sel.clip) { g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.strokeRect(x0 + 0.5, cy + 0.5, x1 - x0 - 2, ch - 1); g.lineWidth = 1; }
      g.save(); g.beginPath(); g.rect(x0, cy, x1 - x0 - 1, ch); g.clip();
      g.fillStyle = '#e6e4f5'; g.font = '11px system-ui'; g.fillText(clip.name + (clip.loop_length ? ' ⟲' : '') + (clip.muted ? ' (muted)' : ''), x0 + 5, cy + 11);
      if (clip.notes.length) {
        let lo = 127, hi = 0; for (const n of clip.notes) { lo = Math.min(lo, n.pitch); hi = Math.max(hi, n.pitch); }
        const span = Math.max(6, hi - lo), loopLen = clip.loop_length || length;
        g.fillStyle = col;
        for (let base = 0; base < length; base += loopLen) {
          for (const n of clip.notes) {
            if (n.start >= loopLen || base + n.start >= length) break;
            const nx = tx(start + base + n.start), nw = Math.max(1.5, Math.min(n.length, length - base - n.start) / PPQ * S.view.ppb - 0.5);
            g.fillRect(nx, cy + 18 + (1 - (n.pitch - lo) / span) * (ch - 23), nw, 2);
          }
          if (clip.loop_length && base > 0) { g.fillStyle = col + '90'; g.fillRect(tx(start + base), cy + 3, 1, ch - 3); g.fillStyle = col; }
        }
      } else if (clip.audio) {
        const a = clip.audio, pk = peaksFor(a.path);
        g.fillStyle = col;
        if (pk && pk.seconds > 0) {
          // seconds of source audio per pixel, following transpose (speed) and stretch
          const secPerPx = 60 / S.project.tempo / S.view.ppb * Math.pow(2, (a.transpose || 0) / 12) / (a.stretch || 1);
          const half = (ch - 20) / 2, mid = cy + 16 + half, gain = Math.pow(10, (a.gain_db || 0) / 20);
          const per = pk.peaks.length / pk.seconds;
          for (let px = Math.max(0, Math.floor(x0)); px < Math.min(w, x1 - 1); px++) {
            const s0 = (a.offset || 0) + (px - x0) * secPerPx;
            if (s0 >= pk.seconds) break;
            const b0 = Math.max(0, Math.floor(s0 * per)), b1 = Math.max(b0 + 1, Math.ceil((s0 + secPerPx) * per));
            let v = 0; for (let b = b0; b < b1 && b < pk.peaks.length; b++) v = Math.max(v, pk.peaks[b]);
            const hgt = Math.max(0.5, Math.min(1, v * gain) * half);
            g.fillRect(px, mid - hgt, 1, hgt * 2);
          }
        } else g.fillText('♪ ' + a.path, x0 + 5, cy + 28);
      }
      g.restore(); g.globalAlpha = 1;
    }
  });
  drawPlayhead(g, h);
}
function peaksFor(path) {
  const p = S.peaks[path];
  if (p) return p === 'loading' ? null : p;
  S.peaks[path] = 'loading';
  api('/api/peaks?path=' + encodeURIComponent(path)).then((d) => { S.peaks[path] = d; drawTimeline(); }).catch(() => { S.peaks[path] = { seconds: 0, peaks: [] }; });
  return null;
}
function drawPlayhead(g, h) {
  const x = Math.round(tx(nowTick())) + 0.5;
  g.strokeStyle = '#ff5fa2'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); g.lineWidth = 1;
  g.fillStyle = '#ff5fa2'; g.beginPath(); g.moveTo(x - 5, 0); g.lineTo(x + 5, 0); g.lineTo(x, 7); g.fill();
}
function clipAt(x, y) {
  const row = Math.floor((y - RULER) / ROW);
  const t = S.project.tracks[row];
  if (!t || y < RULER) return { row, t: null, clip: null };
  const tick = xt(x);
  const clip = [...t.clips].reverse().find((c) => tick >= c.start && tick < c.start + c.length) || null;
  const edge = clip && tx(clip.start + clip.length) - x < 7;
  return { row, t, clip, edge };
}
function snapTick(tick, fine) {
  const m = meter();
  const grid = fine ? PPQ / 4 : (m.beat / PPQ * S.view.ppb >= 14 ? m.beat : m.bar);
  return Math.max(0, Math.round(tick / grid) * grid);
}
// Shared by the timeline ruler and the piano-roll ruler.
async function setLoop(a, b) {
  try {
    await api('/api/transport', { action: 'loop', from: a / PPQ, to: b / PPQ });
    S.transport.loop = [a, b]; updateTransportUi();
    const now = nowTick(); if (now < a || now >= b) await seek(a);
  } catch (err) { toast(esc(err.message), 'err'); }
  drawTimeline(); drawRoll(false);
}
async function clearLoop() {
  if (!S.transport.loop) return;
  try { await api('/api/transport', { action: 'loop' }); S.transport.loop = null; updateTransportUi(); } catch (err) { toast(esc(err.message), 'err'); }
  drawTimeline(); drawRoll(false);
}
async function rulerRelease(d, fine) {
  if (!d.moved) { await seek(snapTick(d.t0, true)); drawTimeline(); return; }
  const m = meter(); const grid = fine ? PPQ / 4 : (m.beat / PPQ * S.view.ppb >= 14 ? m.beat : m.bar);
  let a = snapTick(Math.min(d.t0, d.t1), fine), b = snapTick(Math.max(d.t0, d.t1), fine);
  if (b - a < grid) b = a + grid;
  await setLoop(a, b);
}
function initTimeline() {
  const c = $('#timeline');
  c.addEventListener('mousedown', (e) => {
    const r = c.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top;
    if (y < RULER) { e.preventDefault(); tl.drag = { ruler: true, t0: Math.max(0, xt(x)), t1: Math.max(0, xt(x)), x0: x, moved: false }; return; }
    const hit = clipAt(x, y);
    if (hit.t) selectTrack(hit.t.id);
    if (!hit.clip) { if (S.sel.clip) { S.sel.clip = null; drawTimeline(); drawRoll(true); } return; }
    if (S.sel.clip !== hit.clip.id) { S.sel.clip = hit.clip.id; S.roll.notes = null; drawRoll(true); }
    tl.drag = { clip: hit.clip.id, mode: hit.edge ? 'resize' : 'move', x0: x, y0: y, orig: hit.clip, start: hit.clip.start, length: hit.clip.length, row: hit.row, row0: hit.row, moved: false, audio: !!hit.clip.audio };
    drawTimeline();
  });
  window.addEventListener('mousemove', (e) => {
    const r = c.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top;
    const d = tl.drag;
    if (!d) { if (e.target === c) { const hit = clipAt(x, y); c.style.cursor = y < RULER ? 'col-resize' : hit.clip ? (hit.edge ? 'ew-resize' : 'grab') : 'default'; } return; }
    if (d.ruler) { d.t1 = Math.max(0, xt(x)); if (Math.abs(x - d.x0) > 4) d.moved = true; drawTimeline(); return; }
    const dt = (x - d.x0) / S.view.ppb * PPQ;
    if (Math.abs(x - d.x0) > 3 || Math.abs(y - d.y0) > 12) d.moved = true;
    if (d.mode === 'move') {
      d.start = snapTick(d.orig.start + dt, e.altKey);
      const row = Math.max(0, Math.min(S.project.tracks.length - 1, Math.floor((y - RULER) / ROW)));
      const want = d.audio ? 'audio' : 'instrument';
      d.row = S.project.tracks[row].kind === want ? row : d.row0;
    } else {
      d.length = Math.max(PPQ / 4, snapTick(d.orig.start + d.orig.length + dt, e.altKey) - d.orig.start);
    }
    drawTimeline();
  });
  window.addEventListener('mouseup', (e) => {
    const d = tl.drag; tl.drag = null;
    if (d?.ruler) { rulerRelease(d, e.metaKey || e.altKey); return; }
    if (!d || !d.moved) return;
    const c2 = { cmd: 'set_clip', clip: d.clip };
    if (d.mode === 'move') { if (d.start !== d.orig.start) c2.start = d.start / PPQ; if (d.row !== d.row0) c2.track = S.project.tracks[d.row].id; }
    else if (d.length !== d.orig.length) c2.length = d.length / PPQ;
    if (Object.keys(c2).length > 2) cmd(c2).then((res) => { if (c2.track) { S.sel.track = c2.track; fetchProject(); } });
    else drawTimeline();
  });
  c.addEventListener('dblclick', async (e) => {
    const r = c.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top;
    if (y < RULER) { clearLoop(); return; }
    const hit = clipAt(x, y);
    if (hit.clip) { setTab('roll'); return; }
    if (!hit.t) return;
    if (hit.t.kind !== 'instrument') { toast(hit.t.kind === 'audio' ? 'Audio clips are added from a WAV file: use the command palette (Ctrl+K) → “Import audio”.' : 'Clips go on instrument or audio tracks.'); return; }
    const m = meter(); const start = Math.floor(xt(x) / m.bar) * m.bar;
    const res = await cmd({ cmd: 'add_clip', track: hit.t.id, start: start / PPQ, length: (m.bar * 4) / PPQ });
    if (res) { S.sel.clip = res[0].clip; S.roll.notes = null; renderAll(); }
  });
  c.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const r = c.getBoundingClientRect(); const x = e.clientX - r.left; const tick = xt(x);
      S.view.ppb = Math.max(3, Math.min(240, S.view.ppb * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
      S.view.scrollX = Math.max(0, tick / PPQ * S.view.ppb - x);
      drawTimeline();
    } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      e.preventDefault();
      S.view.scrollX = Math.max(0, S.view.scrollX + (e.shiftKey ? e.deltaY : e.deltaX));
      drawTimeline();
    }
  }, { passive: false });
  new ResizeObserver(() => { drawTimeline(); drawRoll(false); if (S.tab === 'auto') renderAuto(); }).observe($('#main'));
}

// --------------------------------------------------------------- piano roll
const KEYS_W = 54;
function rollRows(t) {
  if (t.instrument?.kind === 'drums') return DRUM_ROWS.map(([p, name]) => ({ pitch: p, name }));
  const rows = []; for (let p = 108; p >= 12; p--) rows.push({ pitch: p, name: pitchName(p) }); return rows;
}
function rollState() {
  const [t, clip] = S.sel.clip ? findClip(S.sel.clip) : [null, null];
  if (!clip || clip.audio) return null;
  if (!S.roll.notes) S.roll.notes = clip.notes.map((n) => ({ ...n }));
  const rows = rollRows(t);
  return { t, clip, rows, content: clip.loop_length || clip.length, notes: S.roll.notes };
}
function renderClipPanel() {
  const [, c] = S.sel.clip && S.project ? findClip(S.sel.clip) : [null, null];
  const panel = $('#clip-panel'); const audio = !!(c && c.audio);
  panel.classList.toggle('hidden', !audio); $('#roll-wrap').classList.toggle('hidden', audio);
  if (!audio) { S.lastClipKey = ''; return false; }
  $('#roll-title').innerHTML = `<b>${esc(c.id)}</b> · audio clip`;
  const key = JSON.stringify(c) + S.project.tempo;
  if (key === S.lastClipKey || S.sliderBusy) return true;
  S.lastClipKey = key;
  const a = c.audio; const pk = peaksFor(a.path);
  const rows = [['gain_db', 'Gain', -36, 12, 0.5, 'dB', 0], ['transpose', 'Transpose', -24, 24, 1, 'st', 0], ['stretch', 'Stretch', 0.5, 2, 0.01, '×', 1], ['fade_in', 'Fade in', 0, 4, 0.01, 's', 0], ['fade_out', 'Fade out', 0, 4, 0.01, 's', 0], ['offset', 'File offset', 0, Math.max(1, Math.ceil(pk?.seconds || 60)), 0.01, 's', 0]];
  panel.innerHTML = `<div class="dev"><h3>${esc(c.name)} <span class="id">${esc(a.path)}${pk?.seconds ? ' · ' + fmt(pk.seconds) + ' s' : ''}</span></h3><div class="params"></div>
    <div class="actions"><button class="btn small ${c.muted ? 'on' : ''}" data-a="mute" title="A muted clip stays in place but is silent (0)">${c.muted ? 'Muted' : 'Mute'}</button>
    <button class="btn small" data-a="split" title="Cut the clip in two at the playhead (S)">Split at playhead</button>
    <button class="btn small" data-a="fit" title="Set the clip length to the audio that remains after offset, stretch and transpose">Fit length to audio</button></div>
    <p class="dim" style="margin:10px 0 0">Transpose resamples (pitch and speed change together). Stretch changes length and keeps pitch; it works best on vocals and sustained sounds, and can double sharp transients at large ratios.</p></div>`;
  const params = panel.querySelector('.params');
  for (const [name, label, min, max, step, unit, def] of rows) {
    const v = a[name] ?? def;
    const lab = document.createElement('label'); lab.textContent = label; params.appendChild(lab);
    const r = document.createElement('input'); r.type = 'range'; r.min = min; r.max = max; r.step = step; r.value = v;
    const val = document.createElement('span'); val.className = 'val'; val.textContent = fmt(v) + ' ' + unit;
    r.onpointerdown = () => { S.sliderBusy = true; };
    r.oninput = () => { val.textContent = fmt(+r.value) + ' ' + unit; };
    r.onchange = () => { S.sliderBusy = false; cmd({ cmd: 'set_clip', clip: c.id, [name]: +r.value }); };
    r.ondblclick = () => cmd({ cmd: 'set_clip', clip: c.id, [name]: def });
    params.appendChild(r); params.appendChild(val);
  }
  panel.querySelector('.actions').onclick = (e) => {
    const act = e.target.dataset?.a;
    if (act === 'mute') toggleClipMute();
    if (act === 'split') splitClip();
    if (act === 'fit' && pk?.seconds) {
      const secs = Math.max(0.05, pk.seconds - (a.offset || 0)) * (a.stretch || 1) / Math.pow(2, (a.transpose || 0) / 12);
      cmd({ cmd: 'set_clip', clip: c.id, length: secs * S.project.tempo / 60 });
    }
  };
  return true;
}
function splitClip() {
  const [, c] = findClip(S.sel.clip || ''); if (!c) return;
  const at = Math.round(nowTick() / (PPQ / 4)) * (PPQ / 4);
  if (at <= c.start || at >= c.start + c.length) { toast('Move the playhead inside the selected clip to split it there (click the ruler).'); return; }
  cmd({ cmd: 'split_clip', clip: c.id, at: at / PPQ });
}
function toggleClipMute() { const [, c] = findClip(S.sel.clip || ''); if (c) cmd({ cmd: 'set_clip', clip: c.id, muted: !c.muted }); }

function drawRoll(recenter) {
  const c = $('#roll'), wrap = $('#roll-wrap');
  drawRollRuler();
  if (renderClipPanel()) return;
  const st = S.project && rollState();
  if (!st) {
    const g = sizeCanvas(c, wrap.clientWidth, Math.max(60, wrap.clientHeight - 4)); g.fillStyle = '#100e1e'; g.fillRect(0, 0, c.width, c.height);
    $('#roll-title').textContent = 'Select a clip to edit its notes (double-click a lane to create one)'; return;
  }
  const { t, clip, rows, content, notes } = st; const R = S.roll;
  $('#roll-title').innerHTML = `<b>${esc(clip.id)}</b> · ${notes.length} notes${clip.loop_length ? ' · looped' : ''}`;
  const rowH = t.instrument?.kind === 'drums' ? 20 : R.rowH;
  const w = Math.max(wrap.clientWidth, KEYS_W + content / PPQ * R.ppb + 40), h = rows.length * rowH;
  const g = sizeCanvas(c, w, h);
  const m = meter(); const x = (tick) => KEYS_W + tick / PPQ * R.ppb;
  g.fillStyle = '#100e1e'; g.fillRect(0, 0, w, h);
  rows.forEach((r, i) => {
    const black = [1, 3, 6, 8, 10].includes(r.pitch % 12) && rows.length > 20;
    g.fillStyle = black ? '#141228' : '#1a1734'; g.fillRect(KEYS_W, i * rowH, w, rowH - 1);
    g.fillStyle = black ? '#0b0a16' : '#262248'; g.fillRect(0, i * rowH, KEYS_W - 1, rowH - 1);
    if (rows.length <= 20 || r.pitch % 12 === 0 || rowH >= 15) { g.fillStyle = r.pitch % 12 === 0 || rows.length <= 20 ? '#e6e4f5' : '#6f6b95'; g.font = '10px system-ui'; g.textBaseline = 'middle'; g.fillText(r.name, 5, i * rowH + rowH / 2); }
  });
  for (let tk = 0; tk <= content; tk += R.grid) {
    const bar = tk % m.bar === 0, beat = tk % m.beat === 0;
    if (!beat && R.grid / PPQ * R.ppb < 7) continue;
    g.strokeStyle = bar ? '#4a4580' : beat ? '#2c2852' : '#201d3e';
    const px = Math.round(x(tk)) + 0.5; g.beginPath(); g.moveTo(px, 0); g.lineTo(px, h); g.stroke();
  }
  g.fillStyle = 'rgba(8,7,16,.55)'; g.fillRect(x(content), 0, w, h);
  const col = t.color || '#5fd4ff';
  for (const n of notes) {
    const i = rows.findIndex((r) => r.pitch === n.pitch); if (i < 0) continue;
    const nx = x(n.start), nw = Math.max(3, n.length / PPQ * R.ppb - 1);
    g.globalAlpha = 0.35 + 0.65 * n.velocity / 127; g.fillStyle = col; g.fillRect(nx, i * rowH + 1, nw, rowH - 3);
    g.globalAlpha = 1; g.strokeStyle = n === R.drag?.note ? '#fff' : '#0008'; g.strokeRect(nx + 0.5, i * rowH + 1.5, nw - 1, rowH - 4);
  }
  // playhead inside the clip
  const tick = nowTick() - clip.start;
  if (tick >= 0 && tick < clip.length) { const px = x(tick % content); g.strokeStyle = '#ff5fa2'; g.beginPath(); g.moveTo(px, 0); g.lineTo(px, h); g.stroke(); }
  if (recenter && notes.length && rows.length > 20 && R.centered !== clip.id) {
    const mid = notes.reduce((a, n) => a + n.pitch, 0) / notes.length; const i = rows.findIndex((r) => r.pitch <= mid);
    wrap.scrollTop = Math.max(0, i * rowH - wrap.clientHeight / 2); R.centered = clip.id;
  } else if (recenter && !notes.length && rows.length > 20 && R.centered !== clip.id) { wrap.scrollTop = rows.findIndex((r) => r.pitch === 64) * rowH - wrap.clientHeight / 2; R.centered = clip.id; }
}
// Ruler above the piano roll: click to place the playhead, drag to loop a span.
const rr = { drag: null };
function drawRollRuler() {
  const cv = $('#roll-ruler'); const st = S.project && rollState();
  cv.classList.toggle('hidden', !st); if (!st) return;
  const wrap = $('#roll-wrap'); const w = wrap.clientWidth, H = 20; if (!w) return;
  const g = sizeCanvas(cv, w, H); const m = meter(); const R = S.roll; const { clip, content } = st;
  const x = (tick) => KEYS_W + tick / PPQ * R.ppb - wrap.scrollLeft;
  g.fillStyle = '#181530'; g.fillRect(0, 0, w, H);
  g.font = '10px ui-monospace, monospace'; g.textBaseline = 'middle';
  // bars are numbered as on the timeline
  const first = Math.ceil(clip.start / m.beat) * m.beat - clip.start;
  for (let tk = first; tk <= content; tk += m.beat) {
    const px = Math.round(x(tk)) + 0.5; if (px < KEYS_W - 1 || px > w) continue;
    const abs = clip.start + tk, bar = abs % m.bar === 0;
    g.strokeStyle = bar ? '#4a4580' : '#2c2852'; g.beginPath(); g.moveTo(px, bar ? 0 : H - 6); g.lineTo(px, H); g.stroke();
    if (bar) { g.fillStyle = '#8f8bb5'; g.fillText(String(abs / m.bar + 1), px + 4, H / 2 - 1); }
  }
  const span = (a, b, fill) => { const xa = Math.max(KEYS_W, x(a)), xb = Math.min(w, x(b)); if (xb > xa) { g.fillStyle = fill; g.fillRect(xa, 0, xb - xa, H); } };
  if (S.transport.loop) span(Math.max(0, S.transport.loop[0] - clip.start), Math.min(content, S.transport.loop[1] - clip.start), 'rgba(95,212,255,.30)');
  if (rr.drag?.moved) span(Math.min(rr.drag.t0, rr.drag.t1), Math.max(rr.drag.t0, rr.drag.t1), 'rgba(255,95,162,.35)');
  const tick = nowTick() - clip.start;
  if (tick >= 0 && tick < clip.length) { const px = x(tick % content); if (px >= KEYS_W) { g.fillStyle = '#ff5fa2'; g.beginPath(); g.moveTo(px - 5, 0); g.lineTo(px + 5, 0); g.lineTo(px, 8); g.fill(); g.fillRect(px - 0.75, 0, 1.5, H); } }
  g.fillStyle = '#181530'; g.fillRect(0, 0, KEYS_W - 1, H);
}
function initRollRuler() {
  const cv = $('#roll-ruler'), wrap = $('#roll-wrap');
  const tickAt = (e) => { const st = rollState(); if (!st) return null; const r = cv.getBoundingClientRect(); const px = e.clientX - r.left; return { st, px, tick: Math.max(0, Math.min(st.content, (px - KEYS_W + wrap.scrollLeft) / S.roll.ppb * PPQ)) }; };
  const snap = (t, fine) => { const g = fine ? 5 : S.roll.grid; return Math.round(t / g) * g; };
  cv.addEventListener('mousedown', (e) => { if (e.button !== 0) return; const h = tickAt(e); if (!h) return; e.preventDefault(); rr.drag = { t0: h.tick, t1: h.tick, x0: h.px, moved: false }; });
  window.addEventListener('mousemove', (e) => { const d = rr.drag; if (!d) return; const h = tickAt(e); if (!h) return; d.t1 = h.tick; if (Math.abs(h.px - d.x0) > 4) d.moved = true; drawRollRuler(); });
  window.addEventListener('mouseup', async (e) => {
    const d = rr.drag; if (!d) return; rr.drag = null;
    const st = rollState(); if (!st) return;
    const fine = e.metaKey || e.altKey; const base = st.clip.start;
    if (!d.moved) { await seek(base + Math.min(st.content, snap(d.t0, fine))); drawRoll(false); return; }
    let a = snap(Math.min(d.t0, d.t1), fine), b = snap(Math.max(d.t0, d.t1), fine);
    if (b - a < (fine ? 10 : S.roll.grid)) b = a + S.roll.grid;
    await setLoop(base + a, base + b);
  });
  cv.addEventListener('dblclick', clearLoop);
  wrap.addEventListener('scroll', drawRollRuler);
}
function commitNotes() {
  const st = rollState(); if (!st) return;
  const notes = st.notes.map((n) => ({ pitch: n.pitch, start: n.start / PPQ, length: n.length / PPQ, velocity: n.velocity }));
  cmd({ cmd: 'set_notes', clip: st.clip.id, notes });
}
function initRoll() {
  const c = $('#roll');
  const locate = (e) => {
    const st = rollState(); if (!st) return null;
    const r = c.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top;
    const rowH = st.t.instrument?.kind === 'drums' ? 20 : S.roll.rowH;
    const row = st.rows[Math.floor(y / rowH)]; const tick = (x - KEYS_W) / S.roll.ppb * PPQ;
    const note = row && [...st.notes].reverse().find((n) => n.pitch === row.pitch && tick >= n.start && tick < n.start + Math.max(n.length, 3 / S.roll.ppb * PPQ));
    const edge = note && (note.start + note.length - tick) / PPQ * S.roll.ppb < Math.min(6, note.length / PPQ * S.roll.ppb / 2);
    return { st, x, y, row, tick, note, edge };
  };
  const removeNote = (h) => { h.st.notes.splice(h.st.notes.indexOf(h.note), 1); S.roll.hover = null; commitNotes(); drawRoll(false); };
  c.addEventListener('mousedown', (e) => {
    const h = locate(e); if (!h || !h.row) return;
    // delete on the press itself: right button, or Ctrl+click (the Mac trackpad "right click").
    // Waiting for the contextmenu event is unreliable in embedded views and on trackpads.
    if (e.button === 2 || (e.button === 0 && e.ctrlKey && !e.metaKey)) { e.preventDefault(); if (h.note) removeNote(h); return; }
    if (e.button !== 0) return;
    if (h.x < KEYS_W) { audition(h.st.t.id, h.row.pitch); return; }
    const R = S.roll; const snap = (t) => Math.max(0, Math.round(t / R.grid) * R.grid);
    if (h.note) { R.drag = { note: h.note, mode: h.edge ? 'resize' : 'move', tick0: h.tick, start0: h.note.start, len0: h.note.length, changed: false }; }
    else {
      if (h.tick >= h.st.content) return;
      const note = { pitch: h.row.pitch, start: Math.floor(h.tick / R.grid) * R.grid, length: R.lastLen, velocity: 100 };
      h.st.notes.push(note); R.drag = { note, mode: 'resize', tick0: note.start + note.length, start0: note.start, len0: note.length, changed: true, snap };
      audition(h.st.t.id, note.pitch);
    }
    drawRoll(false);
  });
  window.addEventListener('mousemove', (e) => {
    const R = S.roll; const d = R.drag;
    if (!d) { if (e.target === c) { const h = locate(e); R.hover = h?.note || null; c.style.cursor = h?.note ? (h.edge ? 'ew-resize' : 'grab') : h && h.x < KEYS_W ? 'pointer' : 'crosshair'; } return; }
    const h = locate(e); if (!h) return;
    // Cmd (or Alt) while dragging: free of the grid, in 5-tick steps (about 1/200 of a beat)
    const fine = e.metaKey || e.altKey;
    const snap = (t) => (fine ? Math.round(t / 5) * 5 : Math.round(t / R.grid) * R.grid);
    if (d.mode === 'move') {
      const ns = Math.max(0, snap(d.start0 + h.tick - d.tick0));
      if (ns !== d.note.start) { d.note.start = ns; d.changed = true; }
      if (h.row && h.row.pitch !== d.note.pitch) { d.note.pitch = h.row.pitch; d.changed = true; audition(h.st.t.id, d.note.pitch, d.note.velocity, 120); }
    } else {
      const nl = Math.max(fine ? 10 : R.grid, snap(d.len0 + h.tick - d.tick0));
      if (nl !== d.note.length) { d.note.length = nl; d.changed = true; }
    }
    drawRoll(false);
  });
  window.addEventListener('mouseup', () => {
    const d = S.roll.drag; if (!d) return;
    S.roll.drag = null; S.roll.lastLen = d.note.length;
    if (d.changed) commitNotes(); else drawRoll(false);
  });
  c.addEventListener('contextmenu', (e) => e.preventDefault());
  c.addEventListener('mouseleave', () => { S.roll.hover = null; });
  let velTimer = null;
  c.addEventListener('wheel', (e) => {
    const h = locate(e); if (!h?.note || e.ctrlKey) return;
    e.preventDefault();
    h.note.velocity = Math.max(1, Math.min(127, h.note.velocity + (e.deltaY < 0 ? 6 : -6)));
    drawRoll(false); clearTimeout(velTimer); velTimer = setTimeout(commitNotes, 500);
  }, { passive: false });
  $('#grid').onchange = (e) => { S.roll.grid = +e.target.value; S.roll.lastLen = S.roll.grid; drawRoll(false); };
}

// ------------------------------------------------------------------ devices
function isLog(p) { return !p.options && p.min > 0 && p.max / p.min >= 100; }
function toSlider(p, v) { return isLog(p) ? Math.round(1000 * Math.log(v / p.min) / Math.log(p.max / p.min)) : v; }
function fromSlider(p, s) { return isLog(p) ? p.min * Math.pow(p.max / p.min, s / 1000) : s; }
function renderDevices() {
  const box = $('#tab-devices'); const t = S.sel.track && track(S.sel.track);
  if (!t || !S.registry) { box.innerHTML = '<p class="dim">Select a track.</p>'; return; }
  const key = JSON.stringify([t.id, t.instrument, t.effects, S.project.tracks.map((x) => x.id)]);
  if (key === S.lastDevKey || S.sliderBusy) return;
  S.lastDevKey = key; box.innerHTML = '';
  const devs = [...(t.instrument ? [t.instrument] : []), ...t.effects];
  devs.forEach((d, idx) => {
    const spec = S.registry.devices.find((s) => s.kind === d.kind); if (!spec) return;
    const isInst = spec.instrument; const fxIndex = isInst ? -1 : t.effects.indexOf(d);
    const card = document.createElement('div'); card.className = 'dev' + (d.bypass ? ' bypassed' : '');
    const others = S.project.tracks.filter((x) => x.id !== t.id && x.kind !== 'master');
    card.innerHTML = `<h3>${esc(d.kind)} <span class="id">${esc(d.id)}</span>
        ${isInst ? '' : `<button class="btn small" data-a="left" title="Move earlier in the chain" ${fxIndex === 0 ? 'disabled' : ''}>◀</button><button class="btn small" data-a="right" title="Move later" ${fxIndex === t.effects.length - 1 ? 'disabled' : ''}>▶</button><button class="btn small ${d.bypass ? '' : 'on'}" data-a="bypass" title="Bypass">${d.bypass ? 'Off' : 'On'}</button><button class="btn small danger" data-a="remove" title="Remove">×</button>`}</h3>
      <div class="opts">
        ${spec.presets.length ? `<select data-a="preset"><option value="">Preset…</option>${spec.presets.map((p) => `<option>${esc(p[0])}</option>`).join('')}</select>` : ''}
        ${d.kind === 'compressor' ? `<select data-a="sidechain" title="Sidechain key"><option value="">Sidechain: none</option>${others.map((x) => `<option value="${esc(x.id)}" ${d.sidechain === x.id ? 'selected' : ''}>Key: ${esc(x.name)}</option>`).join('')}</select>` : ''}
        ${d.kind === 'sampler' ? `<span class="dim">${d.zones?.length ? d.zones.length + ' zones' : esc(d.sample || 'no sample')}</span><button class="btn small" data-a="mapfolder" title="Build a key and velocity map from the WAV files in a project folder">Map folder…</button>${d.zones?.length ? '<button class="btn small" data-a="clearzones">Clear map</button>' : ''}` : ''}
      </div>${d.zones?.length ? '<canvas class="zonemap" title="Sample map: keys left to right (C0 to C8), velocity bottom to top"></canvas>' : ''}<div class="params"></div>`;
    if (d.zones?.length) drawZoneMap(card.querySelector('.zonemap'), d.zones);
    const params = card.querySelector('.params');
    for (const p of spec.params) {
      const v = d.params[p.name] ?? p.default;
      const lab = document.createElement('label'); lab.textContent = p.name; lab.title = p.desc; params.appendChild(lab);
      if (p.options) {
        const sel = document.createElement('select'); sel.innerHTML = p.options.map((o, i) => `<option value="${i}" ${Math.round(v) === i ? 'selected' : ''}>${esc(o)}</option>`).join('');
        sel.onchange = () => cmd({ cmd: 'set_device', device: d.id, params: { [p.name]: +sel.value } }); params.appendChild(sel);
      } else {
        const r = document.createElement('input'); r.type = 'range';
        if (isLog(p)) { r.min = 0; r.max = 1000; r.step = 1; } else { r.min = p.min; r.max = p.max; r.step = (p.max - p.min) > 20 && Number.isInteger(p.min) && Number.isInteger(p.max) && ['st', 'oct', 'voices', 'note'].includes(p.unit) ? 1 : (p.max - p.min) / 500; }
        r.value = toSlider(p, v); r.title = p.desc;
        const val = document.createElement('span'); val.className = 'val'; val.textContent = fmt(v) + (p.unit ? ' ' + p.unit : '');
        const read = () => { let x = fromSlider(p, +r.value); if (r.step === '1' && !isLog(p)) x = Math.round(x); return Math.min(p.max, Math.max(p.min, +x.toPrecision(5))); };
        r.onpointerdown = () => { S.sliderBusy = true; };
        r.oninput = () => { val.textContent = fmt(read()) + (p.unit ? ' ' + p.unit : ''); };
        r.onchange = () => { S.sliderBusy = false; cmd({ cmd: 'set_device', device: d.id, params: { [p.name]: read() } }); };
        r.ondblclick = () => cmd({ cmd: 'set_device', device: d.id, params: { [p.name]: p.default } });
        params.appendChild(r); params.appendChild(val);
      }
    }
    card.addEventListener('click', (e) => {
      const a = e.target.dataset?.a; if (!a || e.target.tagName === 'SELECT') return;
      if (a === 'bypass') cmd({ cmd: 'set_device', device: d.id, bypass: !d.bypass });
      if (a === 'remove') cmd({ cmd: 'remove_device', device: d.id });
      if (a === 'clearzones') cmd({ cmd: 'set_device', device: d.id, zones: null });
      if (a === 'mapfolder') {
        const folder = prompt('Folder inside the project that holds the WAV files (for example samples/fm-piano).\nNote names and velocity layers are read from the file names (C3, F#2, vl2, pp…ff).', 'samples/fm-piano');
        if (!folder) return;
        const match = prompt('Only use files whose name contains (leave empty for all):', '');
        if (match === null) return;
        cmd({ cmd: 'set_device', device: d.id, zones: match ? { folder, match } : { folder } });
      }
      if (a === 'left') cmd({ cmd: 'set_device', device: d.id, index: fxIndex - 1 });
      if (a === 'right') cmd({ cmd: 'set_device', device: d.id, index: fxIndex + 1 });
    });
    card.addEventListener('change', (e) => {
      const a = e.target.dataset?.a;
      if (a === 'preset' && e.target.value) cmd({ cmd: 'set_device', device: d.id, preset: e.target.value });
      if (a === 'sidechain') cmd({ cmd: 'set_device', device: d.id, sidechain: e.target.value || null });
    });
    box.appendChild(card);
  });
  const add = document.createElement('div'); add.className = 'dev add';
  add.innerHTML = `<h3>Add effect</h3>${S.registry.devices.filter((s) => !s.instrument).map((s) => `<button class="btn small" data-kind="${s.kind}" title="${esc(s.desc)}">+ ${s.kind}</button>`).join('')}
    ${t.sends.length || S.project.tracks.some((x) => x.kind === 'bus' && x.id !== t.id) ? `<h3 style="margin-top:8px">Sends</h3>${S.project.tracks.filter((x) => x.kind === 'bus' && x.id !== t.id).map((b) => { const s = t.sends.find((s) => s.target === b.id); return `<label class="field">${esc(b.name)} <input type="range" data-send="${esc(b.id)}" min="-60" max="6" step="1" value="${s ? s.gain_db : -60}"> <span class="val">${s ? fmt(s.gain_db) + ' dB' : 'off'}</span></label>`; }).join('')}` : ''}`;
  add.addEventListener('click', (e) => { const k = e.target.dataset?.kind; if (k) cmd({ cmd: 'add_device', track: t.id, kind: k }); });
  add.querySelectorAll('input[data-send]').forEach((r) => {
    r.onpointerdown = () => { S.sliderBusy = true; };
    r.oninput = () => { r.nextElementSibling.textContent = +r.value <= -60 ? 'off' : r.value + ' dB'; };
    r.onchange = () => { S.sliderBusy = false; if (+r.value <= -60) { if (t.sends.some((s) => s.target === r.dataset.send)) cmd({ cmd: 'remove_send', track: t.id, target: r.dataset.send }); } else cmd({ cmd: 'set_send', track: t.id, target: r.dataset.send, gain_db: +r.value }); };
  });
  box.appendChild(add);
}

function drawZoneMap(cv, zones) {
  const w = 318, h = 74; const g = sizeCanvas(cv, w, h);
  const kx = (k) => (Math.max(12, Math.min(109, k)) - 12) / 97 * w, vy = (v) => h - 12 - (v / 127) * (h - 14);
  g.fillStyle = '#0b0a16'; g.fillRect(0, 0, w, h);
  zones.forEach((z, i) => {
    const x0 = kx(z.lo), x1 = kx(z.hi + 1), y0 = vy(z.vel_hi), y1 = vy(z.vel_lo - 1);
    g.fillStyle = `hsla(${(z.root * 29 + (z.vel_lo > 1 ? 40 : 0)) % 360}, 70%, 60%, .45)`; g.fillRect(x0 + 0.5, y0 + 0.5, Math.max(1, x1 - x0 - 1), Math.max(1, y1 - y0 - 1));
    const rx = (kx(z.root) + kx(z.root + 1)) / 2; g.fillStyle = '#fff'; g.fillRect(rx - 0.5, y0 + 1, 1, y1 - y0 - 2);
  });
  g.fillStyle = '#6f6b95'; g.font = '9px ui-monospace, monospace'; g.textBaseline = 'alphabetic';
  for (let c = 12; c <= 108; c += 12) { g.fillRect(kx(c), h - 11, 1, 3); g.fillText('C' + (c / 12 - 1), kx(c) + 2, h - 2); }
}

// --------------------------------------------------------------- automation
const au = { key: '', target: 'volume', points: [], drag: null, w: 0, h: 0 };
function autoTargets(t) {
  const list = [{ id: 'volume', name: 'Track volume', min: -60, max: 6, unit: 'dB', now: t.volume_db }, { id: 'pan', name: 'Track pan', min: -1, max: 1, unit: '', now: t.pan }];
  for (const d of [...(t.instrument ? [t.instrument] : []), ...t.effects]) {
    const spec = S.registry?.devices.find((s) => s.kind === d.kind); if (!spec) continue;
    for (const p of spec.params) list.push({ id: `${d.id}:${p.name}`, name: `${d.id.split('/').pop()} · ${p.name}`, min: p.min, max: p.max, unit: p.unit || '', log: isLog(p), step: !!p.options, now: d.params[p.name] ?? p.default });
  }
  return list;
}
function autoCtx() {
  const t = S.sel.track && S.project && track(S.sel.track); if (!t) return null;
  const targets = autoTargets(t);
  const tg = targets.find((x) => x.id === au.target) || targets[0];
  const end = songEnd();
  const x = (tick) => 44 + tick / end * (au.w - 56), tickAt = (px) => Math.max(0, Math.min(end, (px - 44) / (au.w - 56) * end));
  const norm = (v) => (tg.log ? Math.log(Math.max(v, tg.min) / tg.min) / Math.log(tg.max / tg.min) : (v - tg.min) / (tg.max - tg.min));
  const y = (v) => 10 + (1 - norm(v)) * (au.h - 20);
  const valAt = (py) => { const n = Math.max(0, Math.min(1, 1 - (py - 10) / (au.h - 20))); let v = tg.log ? tg.min * Math.pow(tg.max / tg.min, n) : tg.min + n * (tg.max - tg.min); if (tg.step) v = Math.round(v); return +v.toPrecision(4); };
  return { t, targets, tg, end, x, tickAt, y, valAt };
}
function renderAuto() {
  const c = autoCtx(); const sel = $('#auto-target');
  if (!c) { sel.innerHTML = ''; return; }
  const lanes = new Set(c.t.automation.map((l) => l.target));
  const key = JSON.stringify([c.t.id, c.targets.map((x) => x.id), [...lanes]]);
  if (key !== au.key) {
    au.key = key;
    if (!c.targets.some((x) => x.id === au.target)) au.target = 'volume';
    sel.innerHTML = c.targets.map((x) => `<option value="${esc(x.id)}" ${x.id === au.target ? 'selected' : ''}>${lanes.has(x.id) ? '● ' : ''}${esc(x.name)}</option>`).join('');
  }
  if (!au.drag) { const lane = c.t.automation.find((l) => l.target === au.target); au.points = lane ? lane.points.map((p) => ({ ...p })) : []; }
  drawAuto();
}
function drawAuto() {
  const wrap = $('#auto-wrap'); if (!wrap.clientWidth) return;
  au.w = wrap.clientWidth; au.h = Math.max(80, wrap.clientHeight - 2);
  const g = sizeCanvas($('#auto'), au.w, au.h); const c = autoCtx();
  g.fillStyle = '#100e1e'; g.fillRect(0, 0, au.w, au.h);
  if (!c) return;
  const m = meter(); const bars = Math.ceil(c.end / m.bar); const every = Math.max(1, Math.ceil(bars / ((au.w - 56) / 34)));
  g.font = '10px ui-monospace, monospace'; g.textBaseline = 'middle';
  for (let b = 0; b <= bars; b += every) { const px = Math.round(c.x(b * m.bar)) + 0.5; g.strokeStyle = '#232044'; g.beginPath(); g.moveTo(px, 0); g.lineTo(px, au.h); g.stroke(); g.fillStyle = '#6f6b95'; g.fillText(String(b + 1), px + 3, au.h - 6); }
  g.fillStyle = '#8f8bb5'; g.fillText(fmt(c.tg.max), 4, 10); g.fillText(fmt(c.tg.min), 4, au.h - 18);
  const pts = au.points; const col = c.t.color || '#5fd4ff';
  if (!pts.length) {
    const py = Math.round(c.y(c.tg.now)) + 0.5; g.setLineDash([5, 5]); g.strokeStyle = '#6f6b95'; g.beginPath(); g.moveTo(44, py); g.lineTo(au.w - 12, py); g.stroke(); g.setLineDash([]);
    g.fillStyle = '#6f6b95'; g.font = '12px system-ui'; g.fillText(`No automation: ${c.tg.name} stays at ${fmt(c.tg.now)} ${c.tg.unit}. Click to add a point.`, 60, Math.max(16, py - 12));
  } else {
    g.strokeStyle = col; g.lineWidth = 1.5; g.beginPath();
    g.moveTo(44, c.y(pts[0].value));
    pts.forEach((p, i) => { g.lineTo(c.x(p.time), c.y(p.value)); if (p.hold && pts[i + 1]) g.lineTo(c.x(pts[i + 1].time), c.y(p.value)); });
    g.lineTo(au.w - 12, c.y(pts[pts.length - 1].value)); g.stroke(); g.lineWidth = 1;
    for (const p of pts) { g.fillStyle = p === au.drag?.point ? '#fff' : col; g.beginPath(); g.arc(c.x(p.time), c.y(p.value), 4.5, 0, 7); g.fill(); if (p.hold) { g.strokeStyle = '#fff'; g.strokeRect(c.x(p.time) - 6.5, c.y(p.value) - 6.5, 13, 13); } }
  }
  const px = Math.round(c.x(Math.min(c.end, nowTick()))) + 0.5; g.strokeStyle = '#ff5fa2'; g.beginPath(); g.moveTo(px, 0); g.lineTo(px, au.h); g.stroke();
  const d = au.drag?.point; $('#auto-read').textContent = d ? `${posText(d.time)} → ${fmt(d.value)} ${c.tg.unit}` : pts.length ? `${pts.length} point${pts.length > 1 ? 's' : ''}` : '';
}
function commitAuto() {
  const c = autoCtx(); if (!c) return;
  au.points.sort((a, b) => a.time - b.time);
  if (!au.points.length) { if (c.t.automation.some((l) => l.target === au.target)) cmd({ cmd: 'clear_automation', track: c.t.id, target: au.target }); else drawAuto(); return; }
  cmd({ cmd: 'set_automation', track: c.t.id, target: au.target, points: au.points.map((p) => ({ time: p.time / PPQ, value: p.value, hold: !!p.hold })) });
}
function initAuto() {
  const cv = $('#auto');
  const hit = (e) => { const c = autoCtx(); if (!c) return null; const r = cv.getBoundingClientRect(); const px = e.clientX - r.left, py = e.clientY - r.top; const point = au.points.find((p) => Math.hypot(c.x(p.time) - px, c.y(p.value) - py) < 8); return { c, px, py, point }; };
  const snap = (tick, fine) => { const g = fine ? PPQ / 4 : meter().beat; return Math.round(tick / g) * g; };
  cv.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return; const h = hit(e); if (!h) return;
    let point = h.point;
    if (!point) {
      // one point per position: clicking above or below an existing point moves that point
      const time = snap(h.c.tickAt(h.px), e.altKey);
      point = au.points.find((q) => q.time === time);
      if (point) point.value = h.c.valAt(h.py); else { point = { time, value: h.c.valAt(h.py), hold: e.shiftKey }; au.points.push(point); }
    }
    au.drag = { point, changed: !h.point }; drawAuto();
  });
  window.addEventListener('mousemove', (e) => {
    if (!au.drag) return; const h = hit(e); if (!h) return;
    au.drag.point.time = snap(h.c.tickAt(h.px), e.altKey); au.drag.point.value = h.c.valAt(h.py); au.drag.changed = true;
    au.points.sort((a, b) => a.time - b.time); drawAuto();
  });
  window.addEventListener('mouseup', () => { const d = au.drag; if (!d) return; au.drag = null; if (d.changed) commitAuto(); else drawAuto(); });
  cv.addEventListener('contextmenu', (e) => { e.preventDefault(); const h = hit(e); if (h?.point) { au.points.splice(au.points.indexOf(h.point), 1); commitAuto(); } });
  $('#auto-target').onchange = (e) => { au.target = e.target.value; renderAuto(); };
  $('#auto-clear').onclick = () => { au.points = []; commitAuto(); };
}

// ---------------------------------------------------- recording and MIDI in
const rec = { on: false, chunks: [], frames: 0, stream: null, src: null, node: null, startTick: null, track: null };
function toggleRecord() { return rec.on ? stopRecord() : startRecord(); }
async function startRecord() {
  const t = S.sel.track && track(S.sel.track);
  if (!t || t.kind !== 'audio') { toast('Select an audio track to record onto (add one with “+ Audio”).'); return; }
  if (!navigator.mediaDevices?.getUserMedia) { toast('The microphone is not available here: browsers only allow it over HTTPS or on localhost.', 'err', 8000); return; }
  try {
    await audioOn();
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    const ctx = S.audio.ctx; const src = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, 'recorder', { numberOfInputs: 1, numberOfOutputs: 0 });
    Object.assign(rec, { on: true, chunks: [], frames: 0, stream, src, node, startTick: null, track: t.id });
    node.port.onmessage = (e) => {
      if (!rec.on || !S.transport.playing) return; // capture starts with the transport
      const n = e.data[0].length;
      // the first sample of this batch was heard n frames (plus input latency) ago
      if (rec.startTick === null) rec.startTick = Math.max(0, nowTick() - (n / ctx.sampleRate + (ctx.baseLatency || 0)) * S.project.tempo / 60 * PPQ);
      rec.chunks.push(e.data); rec.frames += n;
    };
    src.connect(node);
    $('#rec').classList.add('on');
    if (!S.transport.playing) await play();
  } catch (e) { toast('Could not record: ' + esc(e.message), 'err', 8000); }
}
function encodeWav(chunks, frames, sampleRate) {
  const ch = chunks[0].length; const buf = new ArrayBuffer(44 + frames * ch * 4); const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + frames * ch * 4, true); str(8, 'WAVE'); str(12, 'fmt '); v.setUint32(16, 16, true);
  v.setUint16(20, 3, true); v.setUint16(22, ch, true); v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * ch * 4, true); v.setUint16(32, ch * 4, true); v.setUint16(34, 32, true);
  str(36, 'data'); v.setUint32(40, frames * ch * 4, true);
  let o = 44;
  for (const c of chunks) for (let i = 0; i < c[0].length; i++) for (let k = 0; k < ch; k++) { v.setFloat32(o, c[k][i], true); o += 4; }
  return buf;
}
async function stopRecord() {
  if (!rec.on) return;
  rec.on = false; $('#rec').classList.remove('on');
  try { rec.src.disconnect(); rec.stream.getTracks().forEach((t) => t.stop()); } catch {}
  if (S.transport.playing) await stop();
  if (!rec.frames) { toast('Nothing was recorded.'); return; }
  try {
    const name = `take-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}.wav`;
    const res = await fetch('/api/upload?name=' + encodeURIComponent(name), { method: 'POST', headers: { Authorization: 'Bearer ' + S.token }, body: encodeWav(rec.chunks, rec.frames, S.audio.ctx.sampleRate) });
    const d = await res.json(); if (!res.ok) throw new Error(d.error);
    const r = await cmd({ cmd: 'add_audio_clip', track: rec.track, path: d.path, start: rec.startTick / PPQ });
    if (r) { S.sel.clip = r[0].clip; setTab('roll'); renderAll(); toast(`Recorded ${fmt(rec.frames / S.audio.ctx.sampleRate)} s to <b>${esc(d.path)}</b>. Alt-drag the clip to nudge its timing if needed.`); }
  } catch (e) { toast('Saving the recording failed: ' + esc(e.message), 'err', 8000); }
  rec.chunks = [];
}
async function enableMidi() {
  if (!navigator.requestMIDIAccess) { toast('This browser has no Web MIDI support.', 'err'); return; }
  try {
    const access = await navigator.requestMIDIAccess();
    const hook = () => { let n = 0; for (const inp of access.inputs.values()) { inp.onmidimessage = onMidi; n++; } return n; };
    access.onstatechange = hook; const n = hook();
    toast(n ? `MIDI input on (${n} device${n > 1 ? 's' : ''}). Keys play the selected instrument track.` : 'MIDI is enabled, but no input device is connected yet.');
  } catch (e) { toast('MIDI access was refused: ' + esc(e.message), 'err'); }
}
function onMidi(e) {
  const [status, pitch, vel] = e.data; const type = status & 0xf0;
  const t = S.sel.track && track(S.sel.track);
  if (!t || t.kind !== 'instrument' || !S.ws || S.ws.readyState !== 1 || (type !== 0x90 && type !== 0x80)) return;
  const on = type === 0x90 && vel > 0;
  if (on) audioOn();
  S.ws.send(JSON.stringify({ type: 'note', track: t.id, pitch, velocity: vel, on }));
}

// ------------------------------------------------------- history and agents
async function renderHistory() {
  const box = $('#tab-history');
  try {
    const d = await api('/api/history');
    const rows = [...d.history].reverse().slice(0, 150).map((h) => `<span class="rev">#${h.revision}</span><span class="badge ${h.actor === 'human' ? 'human' : 'agent'}" title="${esc(h.actor)}">${esc(h.actor)}</span><span>${esc(h.label)}</span><span class="dim">${new Date(h.time * 1000).toLocaleTimeString()}</span>`).join('');
    box.innerHTML = `<p><button class="btn small" id="h-undo" ${d.can_undo ? '' : 'disabled'}>Undo my last change</button> <button class="btn small" id="h-undo-any" ${d.can_undo ? '' : 'disabled'}>Undo latest change by anyone</button> <button class="btn small" id="h-redo" ${d.can_redo ? '' : 'disabled'}>Redo</button></p><div class="hist">${rows || '<span class="dim" style="grid-column:span 4">No changes yet in this session.</span>'}</div>`;
    $('#h-undo').onclick = () => undo(false); $('#h-undo-any').onclick = () => undo(true); $('#h-redo').onclick = redo;
  } catch (e) { box.textContent = e.message; }
}
function renderAgents() {
  const o = location.origin;
  $('#tab-agents').innerHTML = `
    <p>Agents drive this project with the same commands the interface uses. Their edits appear here live, labelled with their name, and can be undone from the History tab.</p>
    <h3>Claude Code (MCP over HTTP)</h3><pre class="snip">claude mcp add --transport http web-daw "${esc(o)}/mcp?actor=claude" --header "Authorization: Bearer ${esc(S.token)}"</pre>
    <h3>Any MCP client (stdio bridge)</h3><pre class="snip">daw mcp --url ${esc(o)} --token ${esc(S.token)} --actor my-agent</pre>
    <h3>Plain HTTP</h3><pre class="snip">curl -s ${esc(o)}/api/tool/get_project -X POST -H "Authorization: Bearer ${esc(S.token)}" -d '{}'
curl -s ${esc(o)}/api/tool/apply -X POST -H "Authorization: Bearer ${esc(S.token)}" \\
  -d '{"actor":"my-agent","commands":[{"cmd":"add_track","name":"Lead","preset":"supersaw_lead"}]}'</pre>
    <p>Reference for agents: <a href="/llms.txt" target="_blank" style="color:var(--cyan)">/llms.txt</a> · <a href="/openapi.json" target="_blank" style="color:var(--cyan)">/openapi.json</a>. Tools: get_project, read, describe, apply, undo, redo, transport, render, analyze, screenshot.</p>`;
}
async function undo(all) {
  try { await api('/api/undo', { actor: 'human', all }); await fetchProject(); }
  catch (e) {
    if (!all && /Use all=true|is no longer the latest|nothing to undo; the latest/.test(e.message)) { if (confirm(e.message.replace(/Undo with all=true.*|Use all=true.*/, '') + '\n\nUndo the latest change anyway?')) return undo(true); }
    else toast(esc(e.message), 'err');
  }
}
async function redo() { try { await api('/api/redo', { actor: 'human' }); await fetchProject(); } catch (e) { toast(esc(e.message), 'err'); } }

function setTab(name) {
  S.tab = name;
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + name));
  if (name === 'devices') { S.lastDevKey = ''; renderDevices(); }
  if (name === 'history') renderHistory();
  if (name === 'agents') renderAgents();
  if (name === 'roll') drawRoll(true);
  if (name === 'auto') { au.key = ''; renderAuto(); }
}

// ------------------------------------------------------------------ actions
async function addTrack(kind, preset) {
  const names = { synth: preset ? preset.replace(/_/g, ' ') : 'Synth', drums: 'Drums', audio: 'Audio', bus: 'Bus' };
  const c = { cmd: 'add_track', name: names[kind].replace(/\b\w/g, (ch) => ch.toUpperCase()) };
  if (kind === 'audio' || kind === 'bus') c.kind = kind; else { c.instrument = kind; if (preset) c.preset = preset; }
  const res = await cmd(c); if (res) { selectTrack(res[0].track); }
}
async function doRender() {
  const t = toast('Rendering…', '', 0);
  try { await api('/api/render', { actor: 'human' }); } catch (e) { toast(esc(e.message), 'err'); }
  t.remove();
}
function importAudio() {
  const t = S.sel.track && track(S.sel.track);
  if (!t || t.kind !== 'audio') { toast('Select an audio track first (add one with “+ Audio”).'); return; }
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.wav,audio/wav';
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    try {
      const res = await fetch('/api/upload?name=' + encodeURIComponent(f.name), { method: 'POST', headers: { Authorization: 'Bearer ' + S.token }, body: f });
      const d = await res.json(); if (!res.ok) throw new Error(d.error);
      await cmd({ cmd: 'add_audio_clip', track: t.id, path: d.path, start: Math.round(nowTick() / meter().bar) * meter().bar / PPQ });
    } catch (e) { toast(esc(e.message), 'err', 8000); }
  };
  inp.click();
}
function actions() {
  const a = [
    { name: 'Play / stop', hint: 'Space', run: () => (S.transport.playing ? stop() : play()) },
    { name: 'Render song to WAV', run: doRender },
    { name: 'Undo', hint: 'Ctrl+Z', run: () => undo(false) }, { name: 'Redo', hint: 'Ctrl+Shift+Z', run: redo },
    { name: 'Toggle loop', run: toggleLoop },
    { name: 'Add drum track', run: () => addTrack('drums') }, { name: 'Add audio track', run: () => addTrack('audio') }, { name: 'Add bus track', run: () => addTrack('bus') },
    { name: 'Import audio (WAV) to selected audio track', run: importAudio },
    { name: rec.on ? 'Stop recording' : 'Record microphone to selected audio track', hint: 'R', run: toggleRecord },
    { name: 'Enable MIDI keyboard input (plays the selected instrument track)', run: enableMidi },
    { name: 'Stop all sound (panic)', run: () => api('/api/transport', { action: 'panic' }) },
    { name: 'Zoom to fit song', run: () => { S.view.ppb = Math.max(3, ($('#timeline-wrap').clientWidth - 30) / (songEnd() / PPQ)); S.view.scrollX = 0; drawTimeline(); } },
  ];
  const synth = S.registry?.devices.find((d) => d.kind === 'synth');
  for (const p of synth?.presets || []) a.push({ name: `Add synth track: ${p[0].replace(/_/g, ' ')}`, run: () => addTrack('synth', p[0]) });
  const t = S.sel.track && track(S.sel.track);
  if (t) for (const d of S.registry?.devices.filter((d) => !d.instrument) || []) a.push({ name: `Add ${d.kind} to ${t.name}`, hint: 'effect', run: () => { cmd({ cmd: 'add_device', track: t.id, kind: d.kind }); setTab('devices'); } });
  if (S.sel.clip) {
    a.push({ name: 'Duplicate selected clip', hint: 'Ctrl+D', run: duplicateClip }, { name: 'Delete selected clip', hint: 'Del', run: () => cmd({ cmd: 'remove_clip', clip: S.sel.clip }) });
    const [, c] = findClip(S.sel.clip);
    if (c) a.push({ name: 'Split selected clip at playhead', hint: 'S', run: splitClip }, { name: c.muted ? 'Unmute selected clip' : 'Mute selected clip', hint: '0', run: toggleClipMute });
    if (c && !c.audio) a.push({ name: c.loop_length ? 'Stop looping selected clip' : 'Loop selected clip content (first bar)', run: () => cmd({ cmd: 'set_clip', clip: c.id, loop: c.loop_length ? null : '1b' }) },
      { name: 'Transpose selected clip +12', run: () => cmd({ cmd: 'edit_notes', clip: c.id, transpose: 12 }) }, { name: 'Transpose selected clip -12', run: () => cmd({ cmd: 'edit_notes', clip: c.id, transpose: -12 }) },
      { name: 'Quantize selected clip to 1/16', run: () => cmd({ cmd: 'edit_notes', clip: c.id, quantize: '1/16' }) });
  }
  return a;
}
function duplicateClip() { const [, c] = findClip(S.sel.clip || ''); if (c) cmd({ cmd: 'duplicate_clip', clip: c.id, start: (c.start + c.length) / PPQ }).then((r) => { if (r) { S.sel.clip = r[0].clip; S.roll.notes = null; renderAll(); } }); }

function openPalette() {
  const ov = $('#palette'), inp = $('#palette-input'), list = $('#palette-list');
  let items = [], active = 0;
  const draw = () => {
    const q = inp.value.trim().toLowerCase();
    if (q.startsWith('{') || q.startsWith('[')) { list.innerHTML = '<div class="active"><span>Apply as command(s)</span><small>Enter</small></div>'; items = null; return; }
    items = actions().filter((a) => q.split(/\s+/).every((w) => a.name.toLowerCase().includes(w))); active = Math.min(active, Math.max(0, items.length - 1));
    list.innerHTML = items.map((a, i) => `<div class="${i === active ? 'active' : ''}" data-i="${i}"><span>${esc(a.name)}</span><small>${esc(a.hint || '')}</small></div>`).join('') || '<div><span class="dim">No matching action</span></div>';
    list.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  };
  const close = () => { ov.classList.add('hidden'); inp.onkeydown = inp.oninput = list.onclick = ov.onclick = null; };
  const run = (i) => {
    if (items === null) { try { const v = JSON.parse(inp.value); close(); cmd(...(Array.isArray(v) ? v : [v])); } catch (e) { toast('Not valid JSON: ' + esc(e.message), 'err'); } return; }
    const a = items[i]; close(); if (a) a.run();
  };
  inp.value = ''; ov.classList.remove('hidden'); inp.focus(); draw();
  inp.oninput = () => { active = 0; draw(); };
  inp.onkeydown = (e) => { if (e.key === 'Escape') close(); else if (e.key === 'ArrowDown') { active++; draw(); e.preventDefault(); } else if (e.key === 'ArrowUp') { active = Math.max(0, active - 1); draw(); e.preventDefault(); } else if (e.key === 'Enter') run(active); e.stopPropagation(); };
  list.onclick = (e) => { const d = e.target.closest('div[data-i]'); if (d) run(+d.dataset.i); else if (items === null) run(0); };
  ov.onclick = (e) => { if (e.target === ov) close(); };
}

// --------------------------------------------------------------------- boot
function showLogin(msg) {
  $('#login').classList.remove('hidden'); $('#login-err').textContent = msg || '';
  $('#login-go').onclick = () => { const t = $('#login-input').value.trim(); if (t) { localStorage.setItem('daw-token', t); location.reload(); } };
  $('#login-input').onkeydown = (e) => { if (e.key === 'Enter') $('#login-go').click(); };
}
function frame() {
  if (S.project) {
    $('#pos').textContent = posText(nowTick());
    if (S.transport.playing) {
      // follow the playhead
      const x = tx(nowTick()); if (x > tl.w - 40 || x < 0) { S.view.scrollX = Math.max(0, nowTick() / PPQ * S.view.ppb - 60); }
      drawTimeline(); if (S.tab === 'roll' && S.sel.clip && !S.roll.drag) drawRoll(false);
      if (S.tab === 'auto' && !au.drag) drawAuto();
    }
    drawMeters();
  }
  requestAnimationFrame(frame);
}
async function boot() {
  const url = new URL(location.href); const qt = url.searchParams.get('token');
  if (qt) { localStorage.setItem('daw-token', qt); url.searchParams.delete('token'); history.replaceState(null, '', url.pathname + url.search); }
  S.token = localStorage.getItem('daw-token') || '';
  if (!S.token) { showLogin(''); return; }
  try { S.registry = await api('/api/devices'); await fetchProject(); } catch (e) { if (e.message !== 'not authorised') toast(esc(e.message), 'err', 0); return; }
  S.view.ppb = Math.max(6, Math.min(40, ($('#timeline-wrap').clientWidth - 30) / (songEnd() / PPQ)));
  initTimeline(); initRoll(); initRollRuler(); connect(); updateTransportUi(); renderAll(); requestAnimationFrame(frame);

  $('#play').onclick = () => (S.transport.playing ? stop() : play());
  $('#stop').onclick = stop; $('#loop').onclick = () => toggleLoop().catch((e) => toast(esc(e.message), 'err'));
  $('#undo').onclick = () => undo(false); $('#redo').onclick = redo; $('#render').onclick = doRender;
  $('#audio').onclick = () => (S.audio ? audioOff() : audioOn()); $('#palette-btn').onclick = openPalette;
  $('#rec').onclick = toggleRecord; initAuto();
  $('#tempo').onchange = (e) => cmd({ cmd: 'set_project', tempo: +e.target.value });
  $('#bars').onchange = (e) => cmd({ cmd: 'set_project', length: `${Math.max(1, Math.round(+e.target.value))}b` });
  document.querySelectorAll('#tabs button').forEach((b) => (b.onclick = () => setTab(b.dataset.tab)));
  document.querySelectorAll('[data-add]').forEach((b) => (b.onclick = () => addTrack(b.dataset.add)));
  window.addEventListener('keydown', (e) => {
    const typing = ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName) && document.activeElement.type !== 'range';
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); return; }
    if (typing || !$('#palette').classList.contains('hidden')) return;
    if (e.code === 'Space') { e.preventDefault(); S.transport.playing ? stop() : play(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(false); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicateClip(); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && S.roll.hover && S.roll.notes?.includes(S.roll.hover)) { e.preventDefault(); S.roll.notes.splice(S.roll.notes.indexOf(S.roll.hover), 1); S.roll.hover = null; commitNotes(); drawRoll(false); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && S.sel.clip) { e.preventDefault(); cmd({ cmd: 'remove_clip', clip: S.sel.clip }); }
    else if (e.key === 'Home') seek(0);
    else if (e.key.toLowerCase() === 's' && !e.ctrlKey && !e.metaKey && S.sel.clip) splitClip();
    else if (e.key === '0' && S.sel.clip) toggleClipMute();
    else if (e.key.toLowerCase() === 'r' && !e.ctrlKey && !e.metaKey) toggleRecord();
  });
}
boot();
