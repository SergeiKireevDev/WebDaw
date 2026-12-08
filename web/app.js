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
  meters: {}, ws: null, audio: null, sliderBusy: false, tab: 'roll', lastDevKey: '', lastHeadKey: '',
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
  renderHeaders(); drawTimeline(); if (S.tab === 'devices') renderDevices();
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
      g.globalAlpha = t.mute ? 0.4 : 1;
      g.fillStyle = col + '38'; g.fillRect(x0, cy, x1 - x0 - 1, ch);
      g.fillStyle = col; g.fillRect(x0, cy, x1 - x0 - 1, 3);
      if (clip.id === S.sel.clip) { g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.strokeRect(x0 + 0.5, cy + 0.5, x1 - x0 - 2, ch - 1); g.lineWidth = 1; }
      g.save(); g.beginPath(); g.rect(x0, cy, x1 - x0 - 1, ch); g.clip();
      g.fillStyle = '#e6e4f5'; g.font = '11px system-ui'; g.fillText(clip.name + (clip.loop_length ? ' ⟲' : ''), x0 + 5, cy + 11);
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
      } else if (clip.audio) { g.fillStyle = col; g.fillText('♪ ' + clip.audio.path, x0 + 5, cy + 28); }
      g.restore(); g.globalAlpha = 1;
    }
  });
  drawPlayhead(g, h);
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
function initTimeline() {
  const c = $('#timeline');
  c.addEventListener('mousedown', (e) => {
    const r = c.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top;
    if (y < RULER) { tl.drag = { seek: true }; seek(snapTick(xt(x), true)); return; }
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
    if (d.seek) { seek(snapTick(xt(x), true)); return; }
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
  window.addEventListener('mouseup', () => {
    const d = tl.drag; tl.drag = null;
    if (!d || d.seek || !d.moved) return;
    const c2 = { cmd: 'set_clip', clip: d.clip };
    if (d.mode === 'move') { if (d.start !== d.orig.start) c2.start = d.start / PPQ; if (d.row !== d.row0) c2.track = S.project.tracks[d.row].id; }
    else if (d.length !== d.orig.length) c2.length = d.length / PPQ;
    if (Object.keys(c2).length > 2) cmd(c2).then((res) => { if (c2.track) { S.sel.track = c2.track; fetchProject(); } });
    else drawTimeline();
  });
  c.addEventListener('dblclick', async (e) => {
    const r = c.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top;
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
  new ResizeObserver(() => { drawTimeline(); drawRoll(false); }).observe($('#main'));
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
function drawRoll(recenter) {
  const c = $('#roll'), wrap = $('#roll-wrap');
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
    const edge = note && (note.start + note.length - tick) / PPQ * S.roll.ppb < 6 && note.length / PPQ * S.roll.ppb > 10;
    return { st, x, y, row, tick, note, edge };
  };
  c.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const h = locate(e); if (!h || !h.row) return;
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
    if (!d) { if (e.target === c) { const h = locate(e); c.style.cursor = h?.note ? (h.edge ? 'ew-resize' : 'grab') : h && h.x < KEYS_W ? 'pointer' : 'crosshair'; } return; }
    const h = locate(e); if (!h) return;
    const snap = (t) => Math.round(t / R.grid) * R.grid;
    if (d.mode === 'move') {
      const ns = Math.max(0, snap(d.start0 + h.tick - d.tick0));
      if (ns !== d.note.start) { d.note.start = ns; d.changed = true; }
      if (h.row && h.row.pitch !== d.note.pitch) { d.note.pitch = h.row.pitch; d.changed = true; audition(h.st.t.id, d.note.pitch, d.note.velocity, 120); }
    } else {
      const nl = Math.max(R.grid, snap(d.len0 + h.tick - d.tick0));
      if (nl !== d.note.length) { d.note.length = nl; d.changed = true; }
    }
    drawRoll(false);
  });
  window.addEventListener('mouseup', () => {
    const d = S.roll.drag; if (!d) return;
    S.roll.drag = null; S.roll.lastLen = d.note.length;
    if (d.changed) commitNotes(); else drawRoll(false);
  });
  c.addEventListener('contextmenu', (e) => {
    e.preventDefault(); const h = locate(e);
    if (h?.note) { h.st.notes.splice(h.st.notes.indexOf(h.note), 1); commitNotes(); drawRoll(false); }
  });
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
        ${d.kind === 'sampler' ? `<span class="dim">${esc(d.sample || 'no sample')}</span>` : ''}
      </div><div class="params"></div>`;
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
  initTimeline(); initRoll(); connect(); updateTransportUi(); renderAll(); requestAnimationFrame(frame);

  $('#play').onclick = () => (S.transport.playing ? stop() : play());
  $('#stop').onclick = stop; $('#loop').onclick = () => toggleLoop().catch((e) => toast(esc(e.message), 'err'));
  $('#undo').onclick = () => undo(false); $('#redo').onclick = redo; $('#render').onclick = doRender;
  $('#audio').onclick = () => (S.audio ? audioOff() : audioOn()); $('#palette-btn').onclick = openPalette;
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
    else if ((e.key === 'Delete' || e.key === 'Backspace') && S.sel.clip) { e.preventDefault(); cmd({ cmd: 'remove_clip', clip: S.sel.clip }); }
    else if (e.key === 'Home') seek(0);
  });
}
boot();
