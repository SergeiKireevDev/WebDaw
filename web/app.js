// Web DAW client. The server owns the project; this file draws it and turns gestures into
// the same commands agents use (POST /api/commands).

import * as rack from './devices.js?v=5';
import * as mixer from './mixer.js?v=4';

const $ = (s) => document.querySelector(s);
const PPQ = 960;
const ROW = 56, RULER = 24;
const DRUM_ROWS = [[56, 'cowbell'], [51, 'ride'], [49, 'crash'], [48, 'tom hi'], [46, 'open hat'], [45, 'tom mid'], [42, 'hat'], [41, 'tom lo'], [39, 'clap'], [38, 'snare'], [37, 'rim'], [36, 'kick']];
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

const S = {
  token: '', project: null, canUndo: false, canRedo: false, registry: null,
  sel: { track: null, clip: null, clips: new Set() }, // `clip` is the one the editors show; `clips` holds every selected clip (see selClips)
  transport: { playing: false, tick: 0, at: 0, loop: null },
  view: { ppb: 22, scrollX: 0 },
  roll: { ppb: 90, rowH: 15, grid: 240, lastLen: 240, notes: null, drag: null, sel: new Set(), selClip: null },
  meters: {}, ws: null, audio: null, sliderBusy: false, tab: 'mixer', lastHeadKey: '', lastClipKey: '',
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
/** Every selected clip id. `S.sel.clip` is set directly all over this file: a clip that is not in
 *  the set yet becomes the whole selection, so only Shift+click builds a selection of several. */
function selClips() {
  const s = S.sel.clips;
  if (!S.sel.clip) s.clear(); else if (!s.has(S.sel.clip)) { s.clear(); s.add(S.sel.clip); }
  return s;
}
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
      for (const id of [...S.sel.clips]) if (!findClip(id)[1]) S.sel.clips.delete(id);
      if (S.sel.clip && !findClip(S.sel.clip)[1]) S.sel.clip = [...S.sel.clips][0] || null;
      if (!S.sel.track) S.sel.track = S.project.tracks[0]?.id || null;
      if (!S.roll.drag) S.roll.notes = null;
      renderAll();
    } finally { fetching = null; }
  })();
  return fetching;
}

function renderAll() {
  if (!S.project) return;
  closeMenu(); // its actions were built from the project as it was
  $('#project-name').textContent = `${S.project.name} · rev ${S.project.revision}`;
  if (document.activeElement !== $('#tempo')) $('#tempo').value = S.project.tempo;
  if (document.activeElement !== $('#bars')) $('#bars').value = Math.round(S.project.length / meter().bar);
  $('#undo').disabled = !S.canUndo; $('#redo').disabled = !S.canRedo;
  document.title = S.project.name + ' — Web DAW';
  renderHeaders(); drawTimeline(); drawRoll(true);
  if (S.tab === 'devices') renderDevices();
  if (S.tab === 'mixer') mixer.render();
  if (S.tab === 'history') renderHistory();
  if (S.tab === 'auto') renderAuto();
}

// ---------------------------------------------------------------- websocket
function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/api/ws?token=${encodeURIComponent(S.token)}`);
  ws.binaryType = 'arraybuffer';
  S.ws = ws;
  ws.onopen = () => { $('#conn').classList.add('ok'); $('#conn').title = 'Connected'; if (S.audio) ws.send(JSON.stringify({ type: 'audio', on: true })); rack.reconnect(); fetchProject().then(fetchComments); };
  ws.onclose = () => { $('#conn').classList.remove('ok'); $('#conn').title = 'Disconnected; retrying'; setTimeout(connect, 1500); };
  ws.onmessage = (e) => {
    if (e.data instanceof ArrayBuffer) { if (S.audio) S.audio.node.port.postMessage(new Float32Array(e.data), [e.data]); return; }
    const ev = JSON.parse(e.data);
    if (ev.type === 'transport') {
      const was = S.transport.playing;
      S.transport = { playing: ev.playing, tick: ev.tick, at: performance.now(), loop: ev.loop };
      for (const [id, v] of Object.entries(ev.meters || {})) { const m = S.meters[id] || (S.meters[id] = [0, 0]); m[0] = Math.max(m[0], v[0]); m[1] = Math.max(m[1], v[1]); }
      if (was !== ev.playing) { updateTransportUi(); S.view.free = false; }
      if (was && !ev.playing && rec.on && rec.frames) stopRecord();
    } else if (ev.type === 'probe') {
      if (S.tab === 'devices') rack.probe(ev);
    } else if (ev.type === 'project' || ev.type === 'resync') {
      const h = ev.history;
      if (h && h.actor !== 'human') toast(`<b>${esc(h.actor)}</b> ${esc(h.label)}`, 'agent');
      fetchProject();
    } else if (ev.type === 'comment') {
      gotComment(ev.comment);
    } else if (ev.type === 'reaction') {
      // whoever received a comment has reacted to it
      const c = ev.comment, r = c.reaction, said = c.text.length > 80 ? c.text.slice(0, 80) + '…' : c.text;
      gotComment(c);
      toast(r.reaction === 'eyes' ? `👀 <b>${esc(r.by)}</b> is looking at the comment “${esc(said)}”` : `✓ <b>${esc(r.by)}</b> cleared the comment “${esc(said)}”`, 'agent', 7000);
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

// ------------------------------------------------------------- context menu
// Right-click on a control opens its menu. A control offers one by carrying a `ctx(event)`
// function that returns { title, value, items } (or null to leave it to an enclosing element).
// An item is { label, hint, title, disabled, run }, or null for a divider.
const menu = { el: null, swallow: false };
function closeMenu() { if (menu.el) { menu.el.remove(); menu.el = null; } }
function openMenu(x, y, m) {
  closeMenu();
  // every menu ends with a way to comment on what it was opened on
  const target = m.target || { kind: 'control', label: [m.title, m.value].filter(Boolean).join(' · ') };
  m = { ...m, items: [...m.items, ...(m.items.length ? [null] : []), { label: 'Comment…', title: 'Write a comment about this; it is sent to the webhook', run: () => openComment(target) }] };
  const d = document.createElement('div'); d.id = 'ctx'; d.setAttribute('role', 'menu'); d.setAttribute('aria-label', m.title);
  d.innerHTML = `<div class="ctx-t"><span>${esc(m.title)}</span><small>${esc(m.value || '')}</small></div>`
    + m.items.map((it, i) => (it ? `<button role="menuitem" data-i="${i}"${it.disabled ? ' disabled' : ''} title="${esc(it.title || '')}"><span>${esc(it.label)}</span><small>${esc(it.hint || '')}</small></button>` : '<hr>')).join('');
  const live = () => [...d.querySelectorAll('button:not(:disabled)')];
  d.onclick = (e) => { const b = e.target.closest('button[data-i]'); if (!b || b.disabled) return; closeMenu(); m.items[+b.dataset.i].run(); };
  d.onpointermove = (e) => { const b = e.target.closest('button[data-i]'); if (b && !b.disabled && document.activeElement !== b) b.focus(); };
  // The keyboard belongs to the menu while it is open, wherever the focus is: the press that
  // opened it may have moved the focus to the control underneath.
  d.key = (e) => {
    e.stopPropagation();
    const list = live(), i = list.indexOf(document.activeElement);
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); closeMenu(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); list[(i + 1) % list.length]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); list[(i < 0 ? 0 : i - 1 + list.length) % list.length]?.focus(); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); (list[i] || list[0])?.click(); }
    else if (!['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) e.preventDefault();
  };
  document.body.appendChild(d);
  d.style.left = Math.max(4, Math.min(x + 2, innerWidth - d.offsetWidth - 6)) + 'px';
  d.style.top = Math.max(4, Math.min(y + 2, innerHeight - d.offsetHeight - 6)) + 'px';
  menu.el = d; live()[0]?.focus();
}
function menuFor(e) {
  const el = e.target; if (!el?.tagName) return null;
  // fields you type in keep the browser's own menu (paste, spelling…)
  if (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !['range', 'checkbox', 'button'].includes(el.type))) return null;
  for (let n = el; n && n !== document; n = n.parentNode) if (typeof n.ctx === 'function') { const m = n.ctx(e); if (m) return m; }
  return null;
}
function initMenu() {
  // Opened on the press itself as well as on `contextmenu`: that event is unreliable in embedded
  // views and on trackpads (see the piano roll). Whichever comes second is swallowed.
  window.addEventListener('pointerdown', (e) => {
    menu.swallow = false;
    if (menu.el?.contains(e.target)) return;
    closeMenu();
    if (e.button !== 2) return;
    const m = menuFor(e); if (m) { openMenu(e.clientX, e.clientY, m); menu.swallow = true; }
  }, true);
  window.addEventListener('contextmenu', (e) => {
    if (menu.swallow || menu.el?.contains(e.target)) { menu.swallow = false; e.preventDefault(); return; }
    const m = menuFor(e); if (!m) return;
    e.preventDefault();
    // from the keyboard (Menu key, Shift+F10) there is no pointer position: open beside the control
    const r = e.target.getBoundingClientRect(); const keyed = e.button !== 2 && !e.ctrlKey;
    openMenu(keyed ? r.left + r.width / 2 : e.clientX, keyed ? r.bottom : e.clientY, m);
  }, true);
  window.addEventListener('keydown', (e) => { if (menu.el) menu.el.key(e); }, true);
  window.addEventListener('blur', closeMenu); window.addEventListener('resize', closeMenu);
  window.addEventListener('wheel', (e) => { if (menu.el && !menu.el.contains(e.target)) closeMenu(); }, { capture: true, passive: true });
}
/** Ask for a number with a prompt; null when cancelled or not a number. */
function askValue(label, cur, min, max, unit) {
  const raw = prompt(`${label} (${min} to ${max}${unit ? ' ' + unit : ''})`, String(cur)); if (raw === null) return null;
  const v = parseFloat(raw.replace(',', '.')); return Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : null;
}
/** Menu entries every automatable control shares: open its lane, and delete the lane if there is one. */
function autoItems(trackId, target, label = '') {
  const has = !!track(trackId)?.automation.some((l) => l.target === target);
  const items = [{ label: 'Open automation' + label, hint: has ? '●' : '', title: has ? 'This control has an automation lane' : 'Show this control in the Automation tab, ready to draw', run: () => openAutomation(trackId, target) }];
  if (has) items.push({ label: 'Delete automation' + label, run: () => cmd({ cmd: 'clear_automation', track: trackId, target }) });
  return items;
}
const noAuto = (why) => ({ label: 'Open automation', disabled: true, hint: 'n/a', title: why });

// ----------------------------------------------------------------- comments
// A comment is about a target: what a menu was opened on (its `target`), or the current
// selection. The server posts it to the configured webhook and keeps it beside the project,
// with its target and context, which is what the Comments section lists and links back to.
// Positions are in quarter-note beats from the start of the song, as in commands, with the
// bar.beat reading beside them.
const beats = (tick) => Math.round(tick / PPQ * 1000) / 1000;
const spanOf = (a, b) => ({ from: beats(a), to: beats(b), from_pos: posText(a), to_pos: posText(b) });
const T = {
  project: () => ({ kind: 'project', label: `Project “${S.project.name}”` }),
  track: (t) => ({ kind: 'track', label: `Track “${t.name}”`, track: t.id, name: t.name, type: t.kind === 'instrument' ? (t.instrument?.kind || 'instrument') : t.kind }),
  clip: (t, c) => ({ kind: 'clip', label: `Clip “${c.name}” on ${t.name}, ${posText(c.start)}–${posText(c.start + c.length)}`, clip: c.id, name: c.name, track: t.id, ...spanOf(c.start, c.start + c.length) }),
  range: (a, b) => ({ kind: 'range', label: `Bars ${posText(a)}–${posText(b)}`, ...spanOf(a, b) }),
  at: (tick, t) => ({ kind: 'position', label: `${t ? t.name + ' at ' : 'Position '}${posText(tick)}`, ...(t ? { track: t.id } : {}), at: beats(tick), pos: posText(tick) }),
  // note times are inside the clip; from/to place the group in the song
  notes: (st, notes) => {
    const a = st.clip.start + Math.min(...notes.map((n) => n.start)), b = st.clip.start + Math.max(...notes.map((n) => n.start + n.length));
    return { kind: 'notes', label: `${notes.length} note${notes.length > 1 ? 's' : ''} in “${st.clip.name}” on ${st.t.name}, ${posText(a)}–${posText(b)}`, clip: st.clip.id, track: st.t.id, ...spanOf(a, b), count: notes.length,
      notes: [...notes].sort((p, q) => p.start - q.start || p.pitch - q.pitch).slice(0, 256).map((n) => ({ pitch: n.pitch, name: pitchName(n.pitch), start: beats(n.start), length: beats(n.length), velocity: n.velocity })) };
  },
};
/** What a comment made without a menu is about: selected notes, else the selected clip, the loop, the selected track. */
function selectionTarget() {
  const st = S.tab === 'roll' ? rollState() : null, picked = st ? st.notes.filter((n) => S.roll.sel.has(nkey(n))) : [];
  if (picked.length) return T.notes(st, picked);
  const [t, c] = S.sel.clip ? findClip(S.sel.clip) : [null, null];
  if (c) return T.clip(t, c);
  if (S.transport.loop) return T.range(...S.transport.loop);
  const tr = S.sel.track && track(S.sel.track);
  return tr ? T.track(tr) : T.project();
}
const hookHost = (u) => { try { return new URL(u).host; } catch { return u; } };
function closeComment() { $('#comment')?.remove(); }
async function openComment(target) {
  closeComment();
  // what was selected when the comment was started, whatever the target is
  // (ids only: the receiver can read the project itself; the loop and playhead are not in it)
  const loop = S.transport.loop, now = nowTick();
  const context = { playhead: beats(now), tab: S.tab, selection: { track: S.sel.track, clip: S.sel.clip, loop: loop ? [beats(loop[0]), beats(loop[1])] : null } };
  const ov = document.createElement('div'); ov.id = 'comment'; ov.className = 'overlay';
  ov.innerHTML = `<div class="panel padded" role="dialog" aria-label="Comment">
    <h2>Comment</h2>
    <p class="dim" id="comment-on">${esc(target.label)}</p>
    <textarea id="comment-text" rows="4" maxlength="4000" placeholder="What do you want to say about this?"></textarea>
    <div id="comment-hook" class="dim"></div>
    <p class="err" id="comment-err"></p>
    <div class="row"><span class="dim">Ctrl+Enter sends · Esc cancels</span><span class="grow"></span><button class="btn" id="comment-cancel">Cancel</button><button class="btn primary" id="comment-send">Send</button></div>
  </div>`;
  document.body.appendChild(ov);
  const ta = ov.querySelector('#comment-text'), err = ov.querySelector('#comment-err'), go = ov.querySelector('#comment-send'), hookBox = ov.querySelector('#comment-hook');
  let hook = null;
  // the address may carry a secret, so only its host is shown until it is being edited
  const showHook = (edit) => {
    if (hook && !edit) { hookBox.innerHTML = `Goes to the webhook at <b>${esc(hookHost(hook))}</b> <button class="btn small" id="comment-change">Change…</button>`; hookBox.querySelector('#comment-change').onclick = () => showHook(true); return; }
    hookBox.innerHTML = `<label>${hook ? 'Webhook address' : 'No webhook is set yet. Address to send comments to:'}<input id="comment-url" type="url" placeholder="https://example.com/hook" autocomplete="off" spellcheck="false"></label>`;
    const inp = hookBox.querySelector('input'); inp.value = hook || ''; if (edit) inp.focus();
  };
  const send = async () => {
    const text = ta.value.trim(); if (!text) { ta.focus(); return; }
    go.disabled = true; err.textContent = '';
    try {
      const inp = ov.querySelector('#comment-url');
      if (inp) {
        const u = inp.value.trim(); if (!u) { inp.focus(); throw new Error('Enter the webhook address the comment should be sent to.'); }
        if (u !== hook) { hook = (await api('/api/webhook', { url: u })).url; showHook(false); }
      }
      await api('/api/comment', { text, target, context, source: location.origin });
      closeComment(); toast(`Comment sent to <b>${esc(hookHost(hook))}</b>.`, '', 3000);
      fetchComments();
    } catch (e) { err.textContent = e.message; go.disabled = false; }  // the text stays, to send again
  };
  go.onclick = send; ov.querySelector('#comment-cancel').onclick = closeComment;
  ov.onmousedown = (e) => { if (e.target === ov && !ta.value.trim()) closeComment(); };
  ov.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Escape') closeComment(); else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } };
  ta.focus();
  try { hook = (await api('/api/webhook')).url; } catch (e) { err.textContent = e.message; }
  showHook(false);
}
async function setWebhook() {
  try {
    const cur = (await api('/api/webhook')).url || '';
    const u = prompt('Webhook address comments are sent to (leave empty to turn comments off)', cur); if (u === null || u.trim() === cur) return;
    const set = (await api('/api/webhook', { url: u.trim() })).url;
    toast(set ? `Comments now go to <b>${esc(hookHost(set))}</b>.` : 'Comment webhook removed.');
  } catch (e) { toast(esc(e.message), 'err', 7000); }
}

// The Comments section, on the right: what was sent, newest first, with the receiver's
// reaction. Each comment links back to what it was about (showComment). The section folds down
// to a strip, and stays as it was left.
const cm = { list: [], open: localStorage.getItem('daw-comments') === 'open' };
function setComments(open) {
  cm.open = open; localStorage.setItem('daw-comments', open ? 'open' : 'closed');
  $('#side').classList.toggle('collapsed', !open); $('#side-toggle').setAttribute('aria-expanded', open); $('#side-arrow').textContent = open ? '›' : '‹';
  if (open) { renderComments(); fetchComments(); }
}
function initComments() {
  $('#side-toggle').onclick = () => setComments(!cm.open);
  $('#side-new').onclick = () => openComment(selectionTarget());
  $('#side-list').onclick = (e) => { const b = e.target.closest('[data-show]'), c = b && cm.list.find((x) => x.id === b.dataset.show); if (c) showComment(c); };
  setComments(cm.open);
}
async function fetchComments() {
  try { cm.list = (await api('/api/comments')).comments; } catch { return; }
  commentsChanged();
}
/** A comment was sent or reacted to, here or by another client. */
function gotComment(c) {
  const i = cm.list.findIndex((x) => x.id === c.id);
  if (i < 0) cm.list.push(c); else cm.list[i] = c;
  commentsChanged();
}
function commentsChanged() {
  const open = cm.list.filter((c) => c.reaction?.reaction !== 'cleared').length;
  $('#side-title').textContent = open ? `Comments (${open})` : 'Comments';
  if (cm.open) renderComments();
}
function renderComments() {
  const today = new Date().toDateString();
  const when = (s) => { const d = new Date(s * 1000), t = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); return d.toDateString() === today ? t : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${t}`; };
  const state = (r) => (!r ? '<span class="badge" title="Delivered to the webhook; nobody has reacted yet">sent</span>'
    : r.reaction === 'eyes' ? `<span class="badge agent" title="${esc(r.by)} has been looking at it since ${when(r.time)}">👀 ${esc(r.by)}</span>`
      : `<span class="badge done" title="Cleared by ${esc(r.by)}, ${when(r.time)}">✓ ${esc(r.by)}</span>`);
  const rows = [...cm.list].reverse().map((c) => `<div class="cmt${c.reaction?.reaction === 'cleared' ? ' cleared' : ''}">
    <div class="cmt-top">${state(c.reaction)}<span class="badge ${c.author === 'human' ? 'human' : 'agent'}" title="Written by ${esc(c.author)}">${esc(c.author)}</span><span class="dim"${c.revision ? ` title="Made on revision ${c.revision} of the song"` : ''}>${when(c.time)}</span></div>
    <div class="cmt-text">${esc(c.text)}</div>
    <button class="link" data-show="${esc(c.id)}" title="Go back to what this comment was about: the track and clip that were selected, the loop, the playhead and the tab">↪ ${esc(c.target?.label || 'Show where it was made')}</button></div>`).join('');
  $('#side-list').innerHTML = rows || '<span class="dim">No comments on this song yet. Right-click anything and choose “Comment…” to write one.</span>';
}
/** Put the interface back where a comment was made: the track and clip selected then, the loop,
 *  the playhead and the tab, with what the comment is about picked out. Whatever has been
 *  deleted since is named in a toast; the rest is still restored. */
async function showComment(c) {
  const tg = c.target || {}, cx = c.context || {}, sel = cx.selection || {}, gone = [];
  const t = track(tg.track || '') || track(sel.track || '');
  if (tg.track && !track(tg.track)) gone.push('its track');
  const clip = tg.clip ? findClip(tg.clip)[1] : findClip(sel.clip || '')[1];
  if (tg.clip && !clip) gone.push('its clip');
  if (t) { S.sel.track = t.id; S.lastHeadKey = ''; }
  if ((clip?.id || null) !== S.sel.clip && (clip || tg.clip || cx.selection)) { S.sel.clip = clip?.id || null; S.roll.notes = null; }
  // the loop as it was (a comment on a span of bars is about that span); none then leaves today's alone
  const loop = tg.kind === 'range' ? [tg.from, tg.to] : sel.loop;
  try {
    if (loop && loop[1] > loop[0]) { await api('/api/transport', { action: 'loop', from: loop[0], to: loop[1] }); S.transport.loop = [loop[0] * PPQ, loop[1] * PPQ]; updateTransportUi(); }
    // the playhead too, unless the song is playing
    const at = tg.kind === 'position' ? tg.at : cx.playhead ?? tg.from;
    if (at != null && !S.transport.playing) await seek(at * PPQ);
  } catch (e) { toast(esc(e.message), 'err'); }
  // bring the place into view in the arrangement
  const where = (tg.from ?? tg.at ?? cx.playhead ?? null), w = $('#timeline-wrap').clientWidth;
  if (where != null && (tx(where * PPQ) < 0 || tx(where * PPQ) > w - 60)) { S.view.scrollX = Math.max(0, where * S.view.ppb - 60); if (S.transport.playing) S.view.free = true; }
  const known = (name) => typeof name === 'string' &&[...document.querySelectorAll('#tabs button')].some((b) => b.dataset.tab === name);
  const tab = tg.kind === 'notes' && clip ? 'roll' : tg.kind === 'automation' ? 'auto' : tg.device ? 'devices' : known(cx.tab) ? cx.tab : tg.kind === 'clip' && clip ? 'roll' : null;
  if (tg.kind === 'automation' && t && tg.param) { au.target = tg.param; au.view = 'edit'; }
  if (tab) setTab(tab);
  renderAll();
  if (tg.kind === 'notes' && clip) {
    const st = rollState(), want = new Set((tg.notes || []).map((n) => `${n.pitch}:${Math.round(n.start * PPQ)}:${Math.round(n.length * PPQ)}`));
    const found = st ? st.notes.filter((n) => want.has(nkey(n))) : [];
    if (found.length) {
      S.roll.sel = new Set(found.map(nkey)); drawRoll(false);
      const wrap = $('#roll-wrap'), rowH = st.t.instrument?.kind === 'drums' ? 20 : S.roll.rowH, first = found.reduce((a, n) => (n.start < a.start ? n : a));
      wrap.scrollLeft = Math.max(0, first.start / PPQ * S.roll.ppb - 80);
      wrap.scrollTop = Math.max(0, st.rows.findIndex((r) => r.pitch === first.pitch) * rowH - wrap.clientHeight / 2);
      drawRollRuler();
    }
    if (found.length < want.size) gone.push(found.length ? `${want.size - found.length} of its ${want.size} notes` : want.size > 1 ? 'its notes' : 'its note');
  }
  if (tg.device && t) {
    const card = document.querySelector(`#tab-devices [data-device="${CSS.escape(tg.device)}"]`);
    if (!card) gone.push('its device');
    else {
      const names = Object.keys(tg.params || {}), knobs = names.map((n) => card.querySelector(`[data-param="${CSS.escape(n)}"]`)).filter(Boolean);
      card.scrollIntoView({ block: 'nearest', inline: 'center' });
      for (const el of knobs.length ? knobs : [card]) { el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
    }
  }
  if (gone.length) toast(`Since this comment, ${gone.join(' and ')} ${gone.length > 1 || /notes$/.test(gone[0]) ? 'have' : 'has'} been changed or deleted.`, '', 6000);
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
        <div class="row"><span class="name" title="${esc(t.name)} · ${esc(t.id)} · ${esc(kind)} — double-click to rename">${esc(t.name)}</span>${kind.startsWith('clap:') ? '' : `<span class="kind">${esc(kind)}</span>`}
          ${t.kind !== 'master' ? `<button class="mini m ${t.mute ? 'on' : ''}" title="Mute">M</button><button class="mini s ${t.solo ? 'on' : ''}" title="Solo">S</button><button class="mini x" title="Delete track">×</button>` : ''}</div>
        <div class="row"><input type="range" min="-60" max="6" step="0.5" value="${t.volume_db}" title="Volume · double-click to reset · right-click for automation and more"><span class="db">${fmt(t.volume_db)} dB</span></div>
      </div><canvas class="meter" width="12" height="46" data-id="${esc(t.id)}"></canvas>`;
    d.onclick = () => selectTrack(t.id);
    const rename = () => { const n = prompt('Track name', t.name); if (n && n !== t.name) cmd({ cmd: 'set_track', track: t.id, name: n }); };
    const remove = () => { if (confirm(`Delete track "${t.name}" and its clips?`)) cmd({ cmd: 'remove_track', track: t.id }); };
    d.querySelector('.name').ondblclick = rename;
    d.ctx = () => ({ title: t.name, value: kind, target: T.track(t), items: [
      ...autoItems(t.id, 'volume', ': volume'), ...autoItems(t.id, 'pan', ': pan'), null,
      { label: 'Rename…', run: rename },
      ...(t.kind !== 'master' ? [{ label: t.mute ? 'Unmute' : 'Mute', run: () => cmd({ cmd: 'set_track', track: t.id, mute: !t.mute }) }, { label: t.solo ? 'Unsolo' : 'Solo', run: () => cmd({ cmd: 'set_track', track: t.id, solo: !t.solo }) }, null, { label: 'Delete track…', run: remove }] : []),
    ] });
    const m = d.querySelector('.m'), s = d.querySelector('.s'), x = d.querySelector('.x');
    if (m) m.onclick = (e) => { e.stopPropagation(); cmd({ cmd: 'set_track', track: t.id, mute: !t.mute }); };
    if (s) s.onclick = (e) => { e.stopPropagation(); cmd({ cmd: 'set_track', track: t.id, solo: !t.solo }); };
    if (x) x.onclick = (e) => { e.stopPropagation(); remove(); };
    const r = d.querySelector('input[type=range]'), db = d.querySelector('.db');
    r.onpointerdown = (e) => { if (e.button === 0) S.sliderBusy = true; };
    r.oninput = () => { db.textContent = fmt(+r.value) + ' dB'; };
    r.onchange = () => { S.sliderBusy = false; cmd({ cmd: 'set_track', track: t.id, volume_db: +r.value }); };
    r.onclick = (e) => e.stopPropagation();
    r.ondblclick = () => cmd({ cmd: 'set_track', track: t.id, volume_db: 0 });
    r.ctx = () => ({ title: `${t.name} · volume`, value: fmt(t.volume_db) + ' dB', target: { kind: 'param', label: `${t.name} · volume, ${fmt(t.volume_db)} dB`, track: t.id, params: { volume: t.volume_db } }, items: [
      ...autoItems(t.id, 'volume'), null,
      { label: 'Enter value…', run: () => { const v = askValue('Volume', t.volume_db, -60, 6, 'dB'); if (v !== null && v !== t.volume_db) cmd({ cmd: 'set_track', track: t.id, volume_db: v }); } },
      { label: 'Reset to default', hint: '0 dB', disabled: t.volume_db === 0, run: () => cmd({ cmd: 'set_track', track: t.id, volume_db: 0 }) },
    ] });
    box.appendChild(d);
  }
}
function selectTrack(id) {
  if (S.sel.track === id) return;
  S.sel.track = id; S.lastHeadKey = '';
  renderHeaders(); drawTimeline(); if (S.tab === 'devices') renderDevices(); if (S.tab === 'auto') renderAuto(); if (S.tab === 'mixer') mixer.render();
}
function drawMeters() {
  // track headers and mixer strips both show meters, each at its own height
  for (const c of document.querySelectorAll('canvas.meter')) {
    const ch_ = c.clientHeight; if (!ch_) continue;
    if (c.height !== ch_) c.height = ch_;
    const m = S.meters[c.dataset.id]; const g = c.getContext('2d');
    g.clearRect(0, 0, 12, ch_);
    if (!m) continue;
    for (let ch = 0; ch < 2; ch++) {
      const db = 20 * Math.log10(Math.max(m[ch], 1e-5));
      const h = Math.max(0, Math.min(1, (db + 54) / 60)) * ch_;
      g.fillStyle = m[ch] >= 1 ? '#ff6b6b' : db > -6 ? '#ffb347' : '#5fffb0';
      g.fillRect(ch * 6 + 1, ch_ - h, 4, h);
    }
  }
  for (const m of Object.values(S.meters)) { m[0] *= 0.86; m[1] *= 0.86; }
}

// ----------------------------------------------------------------- timeline
const tl = { canvas: null, g: null, w: 0, h: 0, drag: null, hover: null, slip: null };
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
      else if (d && d.moved && d.group?.includes(clip)) start += d.start - d.orig.start; // the rest of a selection follows the dragged clip
      // while the left edge is dragged the content stays where it is: it sits `shift` ticks before the new start
      const shift = d && d.clip === clip.id && d.moved && d.mode === 'trim' ? start - clip.start : 0;
      const x0 = tx(start), x1 = tx(start + length);
      if (x1 < 0 || x0 > w) continue;
      const cy = RULER + row * ROW + 3;
      const col = t.color || '#8888aa';
      g.globalAlpha = t.mute || clip.muted ? 0.4 : 1;
      g.fillStyle = col + '38'; g.fillRect(x0, cy, x1 - x0 - 1, ch);
      g.fillStyle = col; g.fillRect(x0, cy, x1 - x0 - 1, 3);
      if (selClips().has(clip.id)) { g.strokeStyle = clip.id === S.sel.clip ? '#fff' : '#ffffffa0'; g.lineWidth = 1.5; g.strokeRect(x0 + 0.5, cy + 0.5, x1 - x0 - 2, ch - 1); g.lineWidth = 1; }
      g.save(); g.beginPath(); g.rect(x0, cy, x1 - x0 - 1, ch); g.clip();
      g.fillStyle = '#e6e4f5'; g.font = '11px system-ui'; g.fillText(clip.name + (clip.loop_length ? ' ⟲' : '') + (clip.muted ? ' (muted)' : ''), x0 + 5, cy + 11);
      if (clip.notes.length) {
        let lo = 127, hi = 0; for (const n of clip.notes) { lo = Math.min(lo, n.pitch); hi = Math.max(hi, n.pitch); }
        const full = length + shift, span = Math.max(6, hi - lo), loopLen = clip.loop_length || full;
        g.fillStyle = col;
        for (let base = 0; base < full; base += loopLen) {
          for (const n of clip.notes) {
            if (n.start >= loopLen || base + n.start >= full) break;
            if (base + n.start < shift) continue;
            const nx = tx(start - shift + base + n.start), nw = Math.max(1.5, Math.min(n.length, full - base - n.start) / PPQ * S.view.ppb - 0.5);
            g.fillRect(nx, cy + 18 + (1 - (n.pitch - lo) / span) * (ch - 23), nw, 2);
          }
          if (clip.loop_length && base > 0) { g.fillStyle = col + '90'; g.fillRect(tx(start - shift + base), cy + 3, 1, ch - 3); g.fillStyle = col; }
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
            const s0 = (tl.slip?.clip === clip.id ? tl.slip.offset : a.offset || 0) + (px - x0 + shift / PPQ * S.view.ppb) * secPerPx;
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
  updateHScroll();
  if (S.tab === 'auto') { if (au.view === 'all') drawLanes(); else if (!au.drag) drawAuto(); } // the automation views share this view's zoom, scroll and playhead
}
/** Scroll the arrangement sideways by hand. While playing, this also stops the view from
 *  jumping back to the playhead until the playhead is on screen again. */
function scrollTimeline(px) {
  S.view.scrollX = Math.max(0, px);
  if (S.transport.playing) S.view.free = true;
  drawTimeline();
}
function hscrollMetrics() {
  // the scrollable width covers the song, whatever is in view now, and a few bars of room to grow
  const total = Math.max(songEnd() / PPQ * S.view.ppb + tl.w * 0.5, S.view.scrollX + tl.w);
  return { total, left: S.view.scrollX / total * tl.w, width: Math.max(24, tl.w / total * tl.w) };
}
function updateHScroll() {
  const thumb = $('#hthumb'); if (!thumb || !tl.w) return;
  const m = hscrollMetrics();
  thumb.style.width = m.width + 'px'; thumb.style.transform = `translateX(${Math.min(m.left, tl.w - m.width)}px)`;
  thumb.classList.toggle('full', m.width >= tl.w - 1);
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
  // the left edge trims the start; on a clip too narrow for both, the right edge and moving win
  const head = clip && !edge && x - tx(clip.start) < 7 && tx(clip.start + clip.length) - tx(clip.start) > 24;
  return { row, t, clip, edge, head };
}
function snapTick(tick, fine) {
  const m = meter();
  const grid = fine === 'free' ? 5 : fine ? PPQ / 4 : (m.beat / PPQ * S.view.ppb >= 14 ? m.beat : m.bar);
  return Math.max(0, Math.round(tick / grid) * grid);
}
// While dragging a clip: Cmd or Ctrl leaves the grid for 5-tick steps (as in the piano roll), Alt snaps to 1/16.
const dragSnap = (e) => (e.metaKey || e.ctrlKey ? 'free' : e.altKey);
/** Cmd+wheel over a selected audio clip slides the audio inside the clip (its file offset), about
 *  5 ms a wheel notch and less on a trackpad. The clip itself stays put. Sent once the wheel rests. */
function slipWheel(e, x, y) {
  const clip = y >= RULER && clipAt(x, y).clip;
  if (!clip?.audio || !selClips().has(clip.id)) return false;
  e.preventDefault();
  let s = tl.slip;
  if (!s || s.clip !== clip.id || s.sent) s = tl.slip = { clip: clip.id, offset: s?.clip === clip.id ? s.offset : clip.audio.offset || 0, timer: 0, sent: false };
  const px = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1);
  const secs = S.peaks[clip.audio.path]?.seconds;
  s.offset = Math.round(Math.max(0, Math.min(secs > 0.01 ? secs - 0.01 : 36000, s.offset + px / 100 * 0.005)) * 1e4) / 1e4;
  clearTimeout(s.timer);
  s.timer = setTimeout(async () => {
    s.sent = true;
    if (s.offset !== (clip.audio.offset || 0)) await cmd({ cmd: 'set_clip', clip: s.clip, offset: s.offset });
    if (tl.slip === s) { tl.slip = null; drawTimeline(); }
  }, 300);
  drawTimeline();
  return true;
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
  if (!d.moved) { await seek(snapTick(d.t0, held.fine ? 'free' : true)); drawTimeline(); return; } // Cmd or Ctrl+click: off the 1/16 grid, for a fine cut
  const m = meter(); const grid = fine ? PPQ / 4 : (m.beat / PPQ * S.view.ppb >= 14 ? m.beat : m.bar);
  let a = snapTick(Math.min(d.t0, d.t1), fine), b = snapTick(Math.max(d.t0, d.t1), fine);
  if (b - a < grid) b = a + grid;
  await setLoop(a, b);
}
/** Wheel over a time axis (the arrangement, or the automation overview): Ctrl+wheel zooms around
 *  the pointer, which is `x` pixels into the axis; Shift+wheel, a sideways swipe, or the plain
 *  wheel over the ruler scrolls. Anything else is left to the browser. */
function wheelTime(e, x, overRuler) {
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault();
    const tick = xt(x);
    S.view.ppb = Math.max(3, Math.min(240, S.view.ppb * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
    S.view.scrollX = Math.max(0, tick / PPQ * S.view.ppb - x);
    drawTimeline();
  } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY) || overRuler) {
    e.preventDefault();
    scrollTimeline(S.view.scrollX + (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY));
  }
}
function initTimeline() {
  const c = $('#timeline');
  c.addEventListener('mousedown', (e) => {
    const r = c.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top;
    if (y < RULER) { if (e.button !== 0) return; e.preventDefault(); tl.drag = { ruler: true, t0: Math.max(0, xt(x)), t1: Math.max(0, xt(x)), x0: x, moved: false }; return; }
    const hit = clipAt(x, y);
    if (hit.t) selectTrack(hit.t.id);
    if (!hit.clip) { if (S.sel.clip && !e.shiftKey) { S.sel.clip = null; drawTimeline(); drawRoll(true); } return; }
    const picked = selClips(), id = hit.clip.id;
    if (e.shiftKey && e.button === 0) {
      // Shift+click adds a clip to the selection, or takes it out again
      if (picked.has(id)) { picked.delete(id); if (S.sel.clip === id) S.sel.clip = [...picked].pop() || null; } else { picked.add(id); S.sel.clip = id; }
      S.roll.notes = null; drawTimeline(); drawRoll(true); return;
    }
    if (S.sel.clip !== id) { S.sel.clip = id; S.roll.notes = null; drawRoll(true); }
    const mode = hit.edge ? 'resize' : hit.head ? 'trim' : 'move';
    // moving one of several selected clips moves them all; the edges still work on one clip
    const group = mode === 'move' ? [...selClips()].filter((q) => q !== id).map((q) => findClip(q)[1]).filter(Boolean) : [];
    tl.drag = { clip: id, mode, x0: x, y0: y, orig: hit.clip, start: hit.clip.start, length: hit.clip.length, row: hit.row, row0: hit.row, moved: false, audio: !!hit.clip.audio, group };
    drawTimeline();
  });
  window.addEventListener('mousemove', (e) => {
    const r = c.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top;
    const d = tl.drag;
    if (!d) { if (e.target === c) { const hit = clipAt(x, y); c.style.cursor = y < RULER ? 'col-resize' : hit.clip ? (hit.edge || hit.head ? 'ew-resize' : 'grab') : 'default'; } return; }
    if (d.ruler) { d.t1 = Math.max(0, xt(x)); if (Math.abs(x - d.x0) > 4) d.moved = true; drawTimeline(); return; }
    const dt = (x - d.x0) / S.view.ppb * PPQ;
    if (Math.abs(x - d.x0) > 3 || Math.abs(y - d.y0) > 12) d.moved = true;
    if (d.mode === 'move') {
      // the grabbed clip snaps; the rest of the selection keeps its distance from it and stays on its tracks
      d.start = Math.max(snapTick(d.orig.start + dt, dragSnap(e)), d.orig.start - Math.min(d.orig.start, ...d.group.map((q) => q.start)));
      const row = Math.max(0, Math.min(S.project.tracks.length - 1, Math.floor((y - RULER) / ROW)));
      const want = d.audio ? 'audio' : 'instrument';
      d.row = !d.group.length && S.project.tracks[row].kind === want ? row : d.row0;
    } else if (d.mode === 'trim') {
      // the left edge moves, the content and the end stay; an audio clip cannot start before its file
      const a = d.orig.audio, end = d.orig.start + d.orig.length;
      const room = a ? Math.floor((a.offset || 0) * S.project.tempo / 60 * PPQ * (a.stretch || 1) / Math.pow(2, (a.transpose || 0) / 12)) : Infinity;
      d.start = Math.max(d.orig.start - room, Math.min(end - PPQ / 4, snapTick(d.orig.start + dt, dragSnap(e))));
      d.length = end - d.start;
    } else {
      d.length = Math.max(PPQ / 4, snapTick(d.orig.start + d.orig.length + dt, dragSnap(e)) - d.orig.start);
    }
    drawTimeline();
  });
  window.addEventListener('mouseup', (e) => {
    const d = tl.drag; tl.drag = null;
    if (d?.ruler) { rulerRelease(d, e.metaKey || e.altKey); return; }
    if (!d) return;
    // a plain click on one of several selected clips leaves that one selected
    if (!d.moved) { if (d.group?.length) { S.sel.clips.clear(); selClips(); drawTimeline(); } return; }
    if (d.mode === 'move' && d.group.length) {
      const dt = d.start - d.orig.start;
      if (dt) cmd(...[d.orig, ...d.group].map((q) => ({ cmd: 'set_clip', clip: q.id, start: (q.start + dt) / PPQ }))); else drawTimeline();
      return;
    }
    if (d.mode === 'trim') { if (d.start !== d.orig.start) cmd({ cmd: 'trim_clip', clip: d.clip, start: d.start / PPQ }).then(() => { S.roll.notes = null; drawRoll(true); }); else drawTimeline(); return; }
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
    if (res) { S.sel.clip = res[0].clip; S.roll.notes = null; renderAll(); setTab('roll'); }
  });
  c.ctx = (e) => {
    const r = c.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top;
    if (y < RULER) {
      // on the ruler: the loop when the press is inside it, else that point in time
      const tick = Math.max(0, xt(x)), lp = S.transport.loop, here = snapTick(tick, true);
      if (lp && tick >= lp[0] && tick < lp[1]) return { title: 'Loop', value: `${posText(lp[0])}–${posText(lp[1])}`, target: T.range(lp[0], lp[1]), items: [{ label: 'Clear loop', hint: 'double-click', run: clearLoop }] };
      return { title: 'Position', value: posText(here), target: T.at(here), items: [{ label: 'Move the playhead here', run: () => seek(here).then(drawTimeline) }] };
    }
    const hit = clipAt(x, y); if (!hit.t) return null;
    const at = snapTick(xt(x)), cl = hit.clip, cb = S.clipboard;
    const paste = { label: 'Paste here', hint: cb ? cb.clip.name : 'Ctrl+V', disabled: !cb || hit.t.kind !== pasteKind(),
      title: !cb ? 'Copy or cut a clip first' : hit.t.kind !== pasteKind() ? `The copied clip needs ${pasteKind() === 'audio' ? 'an audio' : 'an instrument'} track` : 'Paste the copied clip on this track, at this position', run: () => pasteClip(at, hit.t.id) };
    if (!cl) return { title: hit.t.name, value: 'lane', target: T.at(at, hit.t), items: [paste] };
    if (S.sel.clip !== cl.id) { S.sel.clip = cl.id; S.roll.notes = null; drawTimeline(); drawRoll(true); }
    return { title: cl.name, value: cl.audio ? 'audio clip' : 'clip', target: T.clip(hit.t, cl), items: [
      { label: 'Cut', hint: 'Ctrl+X', run: () => copyClip(true) },
      { label: 'Copy', hint: 'Ctrl+C', run: () => copyClip() },
      paste,
      { label: 'Duplicate', hint: 'Ctrl+D', run: duplicateClip }, null,
      { label: 'Split at playhead', hint: 'S', run: () => splitClip() },
      { label: cl.muted ? 'Unmute' : 'Mute', hint: '0', run: toggleClipMute },
      { label: 'Delete', hint: 'Del', run: () => cmd({ cmd: 'remove_clip', clip: cl.id }) },
    ] };
  };
  c.addEventListener('wheel', (e) => {
    const r = c.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top;
    if (e.metaKey && !e.ctrlKey && slipWheel(e, x, y)) return;
    wheelTime(e, x, y < RULER);
  }, { passive: false });
  // scrollbar under the arrangement: drag the thumb, or click beside it to move a screen at a time
  const bar = $('#hscroll'), thumb = $('#hthumb'); let grab = null;
  bar.addEventListener('pointerdown', (e) => {
    const m = hscrollMetrics(); const r = bar.getBoundingClientRect(); const x = e.clientX - r.left;
    if (e.target !== thumb) { scrollTimeline(S.view.scrollX + (x < m.left ? -1 : 1) * tl.w * 0.85); return; }
    grab = { x: e.clientX, scroll: S.view.scrollX, total: m.total, track: r.width }; try { thumb.setPointerCapture(e.pointerId); } catch {} thumb.classList.add('drag');
  });
  thumb.addEventListener('pointermove', (e) => { if (grab) scrollTimeline(grab.scroll + (e.clientX - grab.x) / grab.track * grab.total); });
  const release = () => { grab = null; thumb.classList.remove('drag'); };
  thumb.addEventListener('pointerup', release); thumb.addEventListener('pointercancel', release);
  new ResizeObserver(() => { drawTimeline(); drawRoll(false); if (S.tab === 'auto') renderAuto(); }).observe($('#main'));
}

// --------------------------------------------------------------- piano roll
const KEYS_W = 54;
function rollRows(t) {
  if (t.instrument?.kind === 'drums') return DRUM_ROWS.map(([p, name]) => ({ pitch: p, name }));
  const rows = []; for (let p = 108; p >= 12; p--) rows.push({ pitch: p, name: pitchName(p) }); return rows;
}
// The note selection is kept as keys, not objects: the local note copies are rebuilt from the
// server's after every edit, and a key still finds the same note afterwards.
const nkey = (n) => `${n.pitch}:${n.start}:${n.length}`;
function rollState() {
  const [t, clip] = S.sel.clip ? findClip(S.sel.clip) : [null, null];
  if (!clip || clip.audio) return null;
  if (S.roll.selClip !== clip.id) { S.roll.sel = new Set(); S.roll.selClip = clip.id; }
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
    r.onpointerdown = (e) => { if (e.button === 0) S.sliderBusy = true; };
    r.oninput = () => { val.textContent = fmt(+r.value) + ' ' + unit; };
    r.onchange = () => { S.sliderBusy = false; cmd({ cmd: 'set_clip', clip: c.id, [name]: +r.value }); };
    r.ondblclick = () => cmd({ cmd: 'set_clip', clip: c.id, [name]: def });
    r.ctx = () => ({ title: `${c.name} · ${label.toLowerCase()}`, value: fmt(v) + ' ' + unit, items: [
      noAuto('Clip settings belong to the clip and are not automated; automate the track volume or a device instead'), null,
      { label: 'Enter value…', run: () => { const n = askValue(label, v, min, max, unit); if (n !== null && n !== v) cmd({ cmd: 'set_clip', clip: c.id, [name]: n }); } },
      { label: 'Reset to default', hint: fmt(def) + ' ' + unit, disabled: v === def, run: () => cmd({ cmd: 'set_clip', clip: c.id, [name]: def }) },
    ] });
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
/** Cut the selected clip at the playhead: on the nearest 1/16, or with Cmd or Ctrl held, in 5-tick steps. */
function splitClip(fine = held.fine) {
  const [, c] = findClip(S.sel.clip || ''); if (!c) return;
  const grid = fine === true ? 5 : PPQ / 4, at = Math.round(nowTick() / grid) * grid;
  if (at <= c.start || at >= c.start + c.length) { toast('Move the playhead inside the selected clip to split it there (click the ruler).'); return; }
  cmd({ cmd: 'split_clip', clip: c.id, at: at / PPQ });
}
function toggleClipMute() { const [, c] = findClip(S.sel.clip || ''); if (c) cmd(...[...selClips()].map((id) => ({ cmd: 'set_clip', clip: id, muted: !c.muted }))); }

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
  $('#roll-title').innerHTML = `<b>${esc(clip.id)}</b> · ${notes.length} notes${R.sel.size ? ` · ${notes.filter((n) => R.sel.has(nkey(n))).length} selected` : ''}${clip.loop_length ? ' · looped' : ''}`;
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
    const picked = R.sel.has(nkey(n)) || (R.drag?.picked && R.drag.group.some((q) => q.n === n));
    g.globalAlpha = 1;
    if (picked) { g.fillStyle = 'rgba(255,255,255,.28)'; g.fillRect(nx, i * rowH + 1, nw, rowH - 3); }
    g.strokeStyle = picked || n === R.drag?.note ? '#fff' : '#0008'; g.strokeRect(nx + 0.5, i * rowH + 1.5, nw - 1, rowH - 4);
  }
  if (R.drag?.mode === 'marquee' && R.drag.moved) {
    const d = R.drag; const mx = Math.min(d.x0, d.x1), my = Math.min(d.y0, d.y1), mw = Math.abs(d.x1 - d.x0), mh = Math.abs(d.y1 - d.y0);
    g.fillStyle = 'rgba(255,255,255,.08)'; g.fillRect(mx, my, mw, mh);
    g.strokeStyle = '#fff'; g.setLineDash([4, 3]); g.strokeRect(mx + 0.5, my + 0.5, mw, mh); g.setLineDash([]);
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
// Shift as seen by the keyboard. Some embedded views deliver mouse events without their modifier
// flags, so the piano roll trusts either source.
const held = { shift: false, fine: false }; // fine: Cmd or Ctrl is down
for (const type of ['keydown', 'keyup']) window.addEventListener(type, (e) => { held.shift = e.key === 'Shift' ? type === 'keydown' : e.shiftKey; held.fine = e.metaKey || e.ctrlKey; }, true);
window.addEventListener('blur', () => { held.shift = false; held.fine = false; });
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
  const chosen = (st) => st.notes.filter((n) => S.roll.sel.has(nkey(n)));
  // the note under the pointer is part of a selection of two or more
  const inGroup = (h) => !!h.note && S.roll.sel.has(nkey(h.note)) && chosen(h.st).length > 1;
  // removing a selected note removes the whole selection
  const removeNote = (h) => {
    const gone = S.roll.sel.has(nkey(h.note)) ? chosen(h.st) : [h.note];
    S.roll.notes = h.st.notes.filter((n) => !gone.includes(n)); S.roll.sel.clear(); S.roll.hover = null; commitNotes(); drawRoll(false);
  };
  c.addEventListener('mousedown', (e) => {
    const h = locate(e); if (!h || !h.row) return;
    // delete on the press itself: right button, or Ctrl+click (the Mac trackpad "right click").
    // Waiting for the contextmenu event is unreliable in embedded views and on trackpads.
    // A right press on one of several selected notes, or beside the notes, opens the menu instead (see c.ctx).
    if (e.button === 2 && (!h.note || inGroup(h))) { e.preventDefault(); return; }
    if (e.button === 2 || (e.button === 0 && e.ctrlKey && !e.metaKey)) { e.preventDefault(); if (h.note) removeNote(h); return; }
    if (e.button !== 0) return;
    if (h.x < KEYS_W) { audition(h.st.t.id, h.row.pitch); return; }
    const R = S.roll;
    const member = (n) => ({ n, start: n.start, length: n.length, row: h.st.rows.findIndex((r) => r.pitch === n.pitch) });
    if (e.shiftKey || held.shift) {
      // Shift: click a note to add it to (or take it out of) the selection, drag from empty space for a rectangle
      e.preventDefault();
      if (h.note) { const k = nkey(h.note); if (!R.sel.delete(k)) R.sel.add(k); }
      else R.drag = { mode: 'marquee', x0: h.x, y0: h.y, x1: h.x, y1: h.y, base: new Set(R.sel), moved: false };
      drawRoll(false); return;
    }
    if (h.note) {
      // a selected note carries the whole selection with it; any other note is edited alone
      const picked = R.sel.has(nkey(h.note));
      if (!picked) R.sel.clear();
      R.drag = { note: h.note, group: (picked ? chosen(h.st) : [h.note]).map(member), picked, mode: h.edge ? 'resize' : 'move', tick0: h.tick, row0: h.st.rows.indexOf(h.row), dt: 0, dr: 0, dl: 0, changed: false };
    } else {
      if (R.sel.size) { R.sel.clear(); drawRoll(false); return; }  // a click on empty space first lets go of the selection
      if (h.tick >= h.st.content) return;
      const note = { pitch: h.row.pitch, start: Math.floor(h.tick / R.grid) * R.grid, length: R.lastLen, velocity: 100 };
      h.st.notes.push(note); R.drag = { note, group: [member(note)], mode: 'resize', tick0: note.start + note.length, dt: 0, dr: 0, dl: 0, changed: true };
      audition(h.st.t.id, note.pitch);
    }
    drawRoll(false);
  });
  window.addEventListener('mousemove', (e) => {
    const R = S.roll; const d = R.drag;
    if (!d) { if (e.target === c) { const h = locate(e); R.hover = h?.note || null; c.style.cursor = h?.note ? (h.edge ? 'ew-resize' : 'grab') : h && h.x < KEYS_W ? 'pointer' : 'crosshair'; } return; }
    const h = locate(e); if (!h) return;
    if (d.mode === 'marquee') {
      d.x1 = Math.max(KEYS_W, h.x); d.y1 = h.y; if (Math.abs(d.x1 - d.x0) + Math.abs(d.y1 - d.y0) > 3) d.moved = true;
      const rowH = h.st.t.instrument?.kind === 'drums' ? 20 : R.rowH;
      const x0 = Math.min(d.x0, d.x1), x1 = Math.max(d.x0, d.x1), y0 = Math.min(d.y0, d.y1), y1 = Math.max(d.y0, d.y1);
      R.sel = new Set(d.base);
      for (const n of h.st.notes) {
        const i = h.st.rows.findIndex((r) => r.pitch === n.pitch); if (i < 0) continue;
        const nx = KEYS_W + n.start / PPQ * R.ppb, nw = Math.max(3, n.length / PPQ * R.ppb - 1);
        if (nx < x1 && nx + nw > x0 && i * rowH < y1 && (i + 1) * rowH > y0) R.sel.add(nkey(n));
      }
      drawRoll(false); return;
    }
    // Cmd (or Alt) while dragging: free of the grid, in 5-tick steps (about 1/200 of a beat)
    const fine = e.metaKey || e.altKey;
    const snap = (t) => (fine ? Math.round(t / 5) * 5 : Math.round(t / R.grid) * R.grid);
    const lead = d.group.find((q) => q.n === d.note);
    if (d.mode === 'move') {
      // the grabbed note snaps; the rest of the selection keeps its distance from it
      const dt = Math.max(snap(lead.start + h.tick - d.tick0) - lead.start, -Math.min(...d.group.map((q) => q.start)));
      const placed = d.group.filter((q) => q.row >= 0).map((q) => q.row);
      const dr = h.row ? Math.max(-Math.min(...placed), Math.min(h.st.rows.length - 1 - Math.max(...placed), h.st.rows.indexOf(h.row) - d.row0)) : d.dr;
      if (dt !== d.dt || dr !== d.dr) {
        const repitched = dr !== d.dr; d.dt = dt; d.dr = dr; d.changed = true;
        for (const q of d.group) { q.n.start = q.start + dt; if (q.row >= 0) q.n.pitch = h.st.rows[q.row + dr].pitch; }
        if (repitched) audition(h.st.t.id, d.note.pitch, d.note.velocity, 120);
      }
    } else {
      const min = fine ? 10 : R.grid;
      const dl = Math.max(min, snap(lead.length + h.tick - d.tick0)) - lead.length;
      if (dl !== d.dl) { d.dl = dl; d.changed = true; for (const q of d.group) q.n.length = Math.max(min, q.length + dl); }
    }
    drawRoll(false);
  });
  window.addEventListener('mouseup', () => {
    const d = S.roll.drag; if (!d) return;
    S.roll.drag = null;
    if (d.mode === 'marquee') { drawRoll(false); return; }
    S.roll.lastLen = d.note.length;
    if (d.picked) S.roll.sel = new Set(d.group.map((q) => nkey(q.n)));
    if (d.changed) commitNotes(); else drawRoll(false);
  });
  // The menu is for the selected notes (pressed on one of several, or beside the notes) or, with
  // nothing selected, for the clip. A right press on any other note deletes it, as it does on a
  // note that is selected alone.
  c.ctx = (e) => {
    const h = locate(e); if (!h || h.x < KEYS_W) return null;
    const picked = chosen(h.st);
    if (h.note && !inGroup(h)) return null;
    if (!picked.length) return { title: h.st.clip.name, value: 'clip', target: T.clip(h.st.t, h.st.clip), items: [] };
    return { title: `${picked.length} selected note${picked.length > 1 ? 's' : ''}`, value: h.st.clip.name, target: T.notes(h.st, picked), items: [
      { label: 'Delete', hint: 'Del', run: () => { S.roll.notes = h.st.notes.filter((n) => !picked.includes(n)); S.roll.sel.clear(); S.roll.hover = null; commitNotes(); drawRoll(false); } },
      { label: 'Deselect', hint: 'Esc', run: () => { S.roll.sel.clear(); drawRoll(false); } },
    ] };
  };
  c.addEventListener('contextmenu', (e) => e.preventDefault());
  c.addEventListener('mouseleave', () => { S.roll.hover = null; });
  let velTimer = null;
  c.addEventListener('wheel', (e) => {
    const h = locate(e); if (!h?.note || e.ctrlKey) return;
    e.preventDefault();
    for (const n of S.roll.sel.has(nkey(h.note)) ? chosen(h.st) : [h.note]) n.velocity = Math.max(1, Math.min(127, n.velocity + (e.deltaY < 0 ? 6 : -6)));
    drawRoll(false); clearTimeout(velTimer); velTimer = setTimeout(commitNotes, 500);
  }, { passive: false });
  $('#grid').onchange = (e) => { S.roll.grid = +e.target.value; S.roll.lastLen = S.roll.grid; drawRoll(false); };
}

// ------------------------------------------------------------------ devices
// The panels themselves live in devices.js; this file hands them the project and the socket.
function wsSend(obj) { if (!S.ws || S.ws.readyState !== 1) return false; S.ws.send(JSON.stringify(obj)); return true; }
function renderDevices() { rack.render($('#tab-devices'), S.sel.track && track(S.sel.track)); }

// --------------------------------------------------------------- automation
// The Automation tab has two views: 'all', every lane of the song on one timeline (what the tab
// opens on), and 'edit', one lane of the selected track, large enough to draw in.
const au = { view: 'all', key: '', target: 'volume', points: [], drag: null, w: 0, h: 0 };
function setAutoView(view) {
  au.view = view; au.key = ''; au.drag = null;
  $('#auto-all').classList.toggle('hidden', view !== 'all'); $('#auto-edit').classList.toggle('hidden', view !== 'edit');
  renderAuto();
}
function autoTargets(t) {
  const list = [{ id: 'volume', name: 'Track volume', min: -60, max: 6, unit: 'dB', now: t.volume_db }, { id: 'pan', name: 'Track pan', min: -1, max: 1, unit: '', now: t.pan }];
  for (const d of [...(t.instrument ? [t.instrument] : []), ...t.effects]) {
    const spec = S.registry?.devices.find((s) => s.kind === d.kind); if (!spec) continue;
    for (const p of spec.params) list.push({ id: `${d.id}:${p.name}`, name: `${d.id.split('/').pop()} · ${p.name}`, min: p.min, max: p.max, unit: p.unit || '', log: rack.isLog(p), step: !!p.options, now: d.params[p.name] ?? p.default });
  }
  return list;
}
function autoCtx() {
  const t = S.sel.track && S.project && track(S.sel.track); if (!t) return null;
  const targets = autoTargets(t);
  const tg = targets.find((x) => x.id === au.target) || targets[0];
  const end = songEnd();
  // the editor is on the arrangement's time axis: same zoom, same scroll, same left edge as the overview
  const x = (tick) => LANE_GUT + tx(tick), tickAt = (px) => Math.max(0, xt(px - LANE_GUT));
  const norm = (v) => (tg.log ? Math.log(Math.max(v, tg.min) / tg.min) / Math.log(tg.max / tg.min) : (v - tg.min) / (tg.max - tg.min));
  const y = (v) => 10 + (1 - norm(v)) * (au.h - 20);
  const valAt = (py) => { const n = Math.max(0, Math.min(1, 1 - (py - 10) / (au.h - 20))); let v = tg.log ? tg.min * Math.pow(tg.max / tg.min, n) : tg.min + n * (tg.max - tg.min); if (tg.step) v = Math.round(v); return +v.toPrecision(4); };
  return { t, targets, tg, end, x, tickAt, y, valAt };
}
function renderAuto() {
  if (au.view === 'all') { drawLanes(); return; }
  const c = autoCtx(); const sel = $('#auto-target');
  $('#auto-track').textContent = c ? c.t.name : '';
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
  const m = meter(); const G = LANE_GUT;
  const barPx = m.bar / PPQ * S.view.ppb, every = barPx < 14 ? 8 : barPx < 28 ? 4 : barPx < 56 ? 2 : 1;
  const firstBar = Math.max(0, Math.floor(xt(0) / m.bar)), lastBar = Math.ceil(xt(au.w - G) / m.bar);
  g.font = '10px ui-monospace, monospace'; g.textBaseline = 'middle';
  g.fillStyle = '#0d0b19'; g.fillRect(0, 0, G, au.h); g.strokeStyle = '#232044'; g.beginPath(); g.moveTo(G - 0.5, 0); g.lineTo(G - 0.5, au.h); g.stroke();
  g.save(); g.beginPath(); g.rect(G, 0, au.w - G, au.h); g.clip();
  if (c.x(c.end) < au.w) { g.fillStyle = 'rgba(0,0,0,.22)'; g.fillRect(Math.max(G, c.x(c.end)), 0, au.w, au.h); } // past the end of the song
  for (let b = firstBar - (firstBar % every); b <= lastBar; b += every) { const px = Math.round(c.x(b * m.bar)) + 0.5; g.strokeStyle = '#232044'; g.beginPath(); g.moveTo(px, 0); g.lineTo(px, au.h); g.stroke(); g.fillStyle = '#6f6b95'; g.fillText(String(b + 1), px + 3, au.h - 6); }
  const pts = au.points; const col = c.t.color || '#5fd4ff';
  if (!pts.length) {
    const py = Math.round(c.y(c.tg.now)) + 0.5; g.setLineDash([5, 5]); g.strokeStyle = '#6f6b95'; g.beginPath(); g.moveTo(G, py); g.lineTo(au.w, py); g.stroke(); g.setLineDash([]);
    g.fillStyle = '#6f6b95'; g.font = '12px system-ui'; g.fillText(`No automation: ${c.tg.name} stays at ${fmt(c.tg.now)} ${c.tg.unit}. Click to add a point.`, G + 16, Math.max(16, py - 12));
  } else {
    g.strokeStyle = col; g.lineWidth = 1.5; g.beginPath();
    g.moveTo(G, c.y(pts[0].value));
    pts.forEach((p, i) => { g.lineTo(c.x(p.time), c.y(p.value)); if (p.hold && pts[i + 1]) g.lineTo(c.x(pts[i + 1].time), c.y(p.value)); });
    g.lineTo(Math.max(au.w, c.x(pts[pts.length - 1].time)), c.y(pts[pts.length - 1].value)); g.stroke(); g.lineWidth = 1;
    for (const p of pts) { g.fillStyle = p === au.drag?.point ? '#fff' : col; g.beginPath(); g.arc(c.x(p.time), c.y(p.value), 4.5, 0, 7); g.fill(); if (p.hold) { g.strokeStyle = '#fff'; g.strokeRect(c.x(p.time) - 6.5, c.y(p.value) - 6.5, 13, 13); } }
  }
  const px = Math.round(c.x(nowTick())) + 0.5; g.strokeStyle = '#ff5fa2'; g.beginPath(); g.moveTo(px, 0); g.lineTo(px, au.h); g.stroke();
  g.restore();
  // gutter: the control and the ends of its range
  g.font = '10px ui-monospace, monospace'; g.textAlign = 'right'; g.fillStyle = '#8f8bb5';
  g.fillText(`${fmt(c.tg.max)} ${c.tg.unit}`, G - 8, 10); g.fillText(`${fmt(c.tg.min)} ${c.tg.unit}`, G - 8, au.h - 10);
  g.textAlign = 'left'; g.font = '12px system-ui'; g.fillStyle = '#e6e4f5'; g.save(); g.beginPath(); g.rect(0, 0, G - 8, au.h); g.clip(); g.fillText(c.tg.name, 10, au.h / 2); g.restore();
  const d = au.drag?.point; $('#auto-read').textContent = d ? `${posText(d.time)} → ${fmt(d.value)} ${c.tg.unit}` : pts.length ? `${pts.length} point${pts.length > 1 ? 's' : ''}` : '';
}
function commitAuto() {
  const c = autoCtx(); if (!c) return;
  au.points.sort((a, b) => a.time - b.time);
  if (!au.points.length) { if (c.t.automation.some((l) => l.target === au.target)) cmd({ cmd: 'clear_automation', track: c.t.id, target: au.target }); else drawAuto(); return; }
  cmd({ cmd: 'set_automation', track: c.t.id, target: au.target, points: au.points.map((p) => ({ time: p.time / PPQ, value: p.value, hold: !!p.hold })) });
}
/** Show the Automation tab's editor on the lane of one control ("volume", "pan" or "<device id>:<param>"). */
function openAutomation(trackId, target) {
  if (!track(trackId)) return;
  selectTrack(trackId);
  au.target = target; au.view = 'edit';
  setTab('auto');
}
function initAuto() {
  const cv = $('#auto');
  const hit = (e) => { const c = autoCtx(); if (!c) return null; const r = cv.getBoundingClientRect(); const px = e.clientX - r.left, py = e.clientY - r.top; const point = au.points.find((p) => Math.hypot(c.x(p.time) - px, c.y(p.value) - py) < 8); return { c, px, py, point }; };
  const snap = (tick, fine) => { const g = fine ? PPQ / 4 : meter().beat; return Math.round(tick / g) * g; };
  cv.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return; const h = hit(e); if (!h || (!h.point && h.px < LANE_GUT)) return;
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
  // the editor has nothing to scroll up or down, so the plain wheel moves through the song as well
  cv.addEventListener('wheel', (e) => { const r = cv.getBoundingClientRect(); wheelTime(e, e.clientX - r.left - LANE_GUT, true); }, { passive: false });
  $('#auto-target').onchange = (e) => { au.target = e.target.value; renderAuto(); };
  $('#auto-clear').onclick = () => { au.points = []; commitAuto(); };
  $('#auto-back').onclick = () => setAutoView('all');
}

// ------------------------------------------------------ automation overview
// Every automation lane of the song, one row each, on the time axis of the arrangement above:
// same zoom, same scroll, same left edge, so a curve sits right under the clips it shapes.
// This is what the Automation tab opens on; a double-click on a lane opens it in the editor.
const LANE_H = 48, LANE_GUT = 250; // the gutter is as wide as the track headers
const lv = { rows: [], drag: null };
function laneRows() {
  const rows = [];
  for (const t of S.project.tracks) {
    if (!t.automation.length) continue;
    const targets = autoTargets(t);
    for (const lane of t.automation) {
      if (!lane.points.length) continue;
      // a lane whose device is not in the registry still shows, scaled to its own values
      const vs = lane.points.map((p) => p.value);
      rows.push({ t, lane, tg: targets.find((x) => x.id === lane.target) || { id: lane.target, name: lane.target, min: Math.min(...vs), max: Math.max(...vs), unit: '' } });
    }
  }
  return rows;
}
const laneNorm = (tg, v) => {
  if (!(tg.max > tg.min)) return 0.5;
  const n = tg.log ? Math.log(Math.max(v, tg.min) / tg.min) / Math.log(tg.max / tg.min) : (v - tg.min) / (tg.max - tg.min);
  return Math.max(0, Math.min(1, n));
};
/** Value of a lane at a tick, as the engine plays it: flat outside the points, ramps between them, steps after a hold point. */
function laneValue(pts, tick) {
  if (tick <= pts[0].time) return pts[0].value;
  const last = pts[pts.length - 1]; if (tick >= last.time) return last.value;
  const i = pts.findIndex((p) => p.time > tick), a = pts[i - 1], b = pts[i];
  return a.hold || b.time === a.time ? a.value : a.value + (b.value - a.value) * (tick - a.time) / (b.time - a.time);
}
function drawLanes() {
  const wrap = $('#lanes-wrap'); if (!S.project || !wrap.clientWidth) return;
  const rows = lv.rows = laneRows();
  const w = wrap.clientWidth, view = wrap.clientHeight, top = wrap.scrollTop;
  const h = Math.max(view - 2, RULER + rows.length * LANE_H);
  const g = sizeCanvas($('#lanes'), w, h); const m = meter(); const X = (tick) => LANE_GUT + tx(tick);
  const now = nowTick();
  g.fillStyle = '#100e1e'; g.fillRect(0, 0, w, h);
  g.textBaseline = 'middle';
  const nTracks = new Set(rows.map((r) => r.t.id)).size;
  $('#lanes-count').textContent = rows.length ? `${rows.length} lane${rows.length > 1 ? 's' : ''} on ${nTracks} track${nTracks > 1 ? 's' : ''}` : 'No automation yet';
  const cur = S.sel.track && track(S.sel.track), add = $('#lanes-new'), addText = cur ? `+ New lane on ${cur.name}` : '+ New lane';
  if (add.textContent !== addText) add.textContent = addText;
  add.disabled = !cur;
  if (!rows.length) {
    g.fillStyle = '#6f6b95'; g.font = '12px system-ui';
    g.fillText('Nothing is automated in this song. Use “+ New lane”, or right-click a knob or a fader and choose “Open automation”.', LANE_GUT + 16, RULER + 28);
  }
  const barPx = m.bar / PPQ * S.view.ppb, every = barPx < 14 ? 8 : barPx < 28 ? 4 : barPx < 56 ? 2 : 1;
  const firstBar = Math.max(0, Math.floor(xt(0) / m.bar)), lastBar = Math.ceil(xt(w - LANE_GUT) / m.bar);
  rows.forEach((r, i) => {
    const y = RULER + i * LANE_H; if (y + LANE_H < top || y > top + view) return;
    const col = r.t.color || '#5fd4ff', pts = r.lane.points, sel = r.t.id === S.sel.track;
    const Y = (v) => y + 7 + (1 - laneNorm(r.tg, v)) * (LANE_H - 15);
    g.fillStyle = sel ? '#1b1836' : i % 2 ? '#131126' : '#151329'; g.fillRect(LANE_GUT, y, w, LANE_H - 1);
    g.save(); g.beginPath(); g.rect(LANE_GUT, y, w - LANE_GUT, LANE_H - 1); g.clip();
    for (let b = firstBar; b <= lastBar; b++) { const px = Math.round(X(b * m.bar)) + 0.5; g.strokeStyle = b % every === 0 ? '#34305f' : '#232044'; g.beginPath(); g.moveTo(px, y); g.lineTo(px, y + LANE_H); g.stroke(); }
    g.globalAlpha = r.t.mute ? 0.45 : 1;
    // the curve, flat before the first point and after the last
    g.beginPath(); g.moveTo(LANE_GUT, Y(pts[0].value));
    pts.forEach((p, k) => { g.lineTo(X(p.time), Y(p.value)); if (p.hold && pts[k + 1]) g.lineTo(X(pts[k + 1].time), Y(p.value)); });
    g.lineTo(w, Y(pts[pts.length - 1].value));
    g.strokeStyle = col; g.lineWidth = 1.5; g.stroke(); g.lineWidth = 1;
    g.lineTo(w, y + LANE_H); g.lineTo(LANE_GUT, y + LANE_H); g.fillStyle = col + '1c'; g.fill();
    g.fillStyle = col;
    for (const p of pts) { const px = X(p.time); if (px < LANE_GUT - 4 || px > w + 4) continue; if (p.hold) g.fillRect(px - 2.5, Y(p.value) - 2.5, 5, 5); else { g.beginPath(); g.arc(px, Y(p.value), 2.5, 0, 7); g.fill(); } }
    g.globalAlpha = 1; g.restore();
    // gutter: track, control, range, and the value under the playhead
    g.fillStyle = sel ? '#221e42' : '#181530'; g.fillRect(0, y, LANE_GUT - 1, LANE_H - 1);
    g.fillStyle = col; g.fillRect(0, y, 5, LANE_H - 1);
    g.save(); g.beginPath(); g.rect(0, y, LANE_GUT - 6, LANE_H); g.clip();
    const val = `${fmt(laneValue(pts, now))}${r.tg.unit ? ' ' + r.tg.unit : ''}`;
    g.font = '11px ui-monospace, monospace'; const vw = g.measureText(val).width;
    g.fillStyle = '#e6e4f5'; g.fillText(val, LANE_GUT - 10 - vw, y + 15);
    g.fillStyle = '#6f6b95'; const range = `${fmt(r.tg.min)} … ${fmt(r.tg.max)}`; const rw = g.measureText(range).width; g.fillText(range, LANE_GUT - 10 - rw, y + 32);
    g.beginPath(); g.rect(0, y, LANE_GUT - 22 - Math.max(vw, rw), LANE_H); g.clip();
    g.font = '600 13px system-ui'; g.fillStyle = '#e6e4f5'; g.fillText(r.t.name, 13, y + 15);
    g.font = '11px system-ui'; g.fillStyle = '#8f8bb5'; g.fillText(`${r.tg.name} · ${pts.length} point${pts.length > 1 ? 's' : ''}`, 13, y + 32);
    g.restore();
    g.fillStyle = '#2e2a55'; g.fillRect(0, y + LANE_H - 1, LANE_GUT, 1);
  });
  // song end and loop, as on the arrangement
  const endX = X(S.project.length); if (endX < w) { g.fillStyle = 'rgba(8,7,16,.45)'; g.fillRect(Math.max(LANE_GUT, endX), RULER, w, h); }
  const span = (a, b, ruler, body) => { const xa = Math.max(LANE_GUT, X(a)), xb = Math.min(w, X(b)); if (xb <= xa) return; g.fillStyle = body; g.fillRect(xa, 0, xb - xa, h); g.fillStyle = ruler; g.fillRect(xa, top, xb - xa, RULER); };
  g.fillStyle = '#2e2a55'; g.fillRect(LANE_GUT - 1, 0, 1, h);
  // the ruler stays at the top of the view while the lanes scroll under it
  g.fillStyle = '#181530'; g.fillRect(0, top, w, RULER);
  if (S.transport.loop) span(S.transport.loop[0], S.transport.loop[1], 'rgba(95,212,255,.18)', 'rgba(95,212,255,.05)');
  if (lv.drag?.moved) span(Math.min(lv.drag.t0, lv.drag.t1), Math.max(lv.drag.t0, lv.drag.t1), 'rgba(255,95,162,.35)', 'rgba(255,95,162,.07)');
  g.font = '11px ui-monospace, monospace';
  for (let b = firstBar; b <= lastBar; b++) {
    const px = Math.round(X(b * m.bar)) + 0.5; if (px < LANE_GUT || b % every) continue;
    g.strokeStyle = '#34305f'; g.beginPath(); g.moveTo(px, top); g.lineTo(px, top + RULER); g.stroke();
    g.fillStyle = '#8f8bb5'; g.fillText(String(b + 1), px + 4, top + RULER / 2);
  }
  g.fillStyle = '#2e2a55'; g.fillRect(0, top + RULER - 1, w, 1);
  const px = Math.round(X(now)) + 0.5;
  if (px >= LANE_GUT) {
    g.strokeStyle = '#ff5fa2'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(px, top); g.lineTo(px, h); g.stroke(); g.lineWidth = 1;
    g.fillStyle = '#ff5fa2'; g.beginPath(); g.moveTo(px - 5, top); g.lineTo(px + 5, top); g.lineTo(px, top + 7); g.fill();
  }
}
function initLanes() {
  const cv = $('#lanes'), wrap = $('#lanes-wrap'), read = $('#lanes-read');
  const at = (e) => {
    const r = cv.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top;
    const ruler = y - wrap.scrollTop < RULER;
    return { x, tick: Math.max(0, xt(x - LANE_GUT)), ruler, row: (!ruler && lv.rows[Math.floor((y - RULER) / LANE_H)]) || null };
  };
  cv.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return; const h = at(e);
    if (h.ruler) { if (h.x >= LANE_GUT) { e.preventDefault(); lv.drag = { t0: h.tick, t1: h.tick, x0: h.x, moved: false }; } return; }
    if (h.row) selectTrack(h.row.t.id);
  });
  window.addEventListener('mousemove', (e) => {
    const d = lv.drag;
    if (d) { const h = at(e); d.t1 = h.tick; if (Math.abs(h.x - d.x0) > 4) d.moved = true; drawLanes(); return; }
    if (e.target !== cv) return;
    const h = at(e);
    cv.style.cursor = h.ruler ? (h.x >= LANE_GUT ? 'col-resize' : 'default') : h.row ? 'pointer' : 'default';
    read.textContent = h.row && h.x >= LANE_GUT ? `${h.row.t.name} · ${h.row.tg.name} at ${posText(h.tick)}: ${fmt(laneValue(h.row.lane.points, h.tick))} ${h.row.tg.unit}` : '';
  });
  window.addEventListener('mouseup', (e) => { const d = lv.drag; if (!d) return; lv.drag = null; rulerRelease(d, e.metaKey || e.altKey); });
  cv.addEventListener('mouseleave', () => { read.textContent = ''; });
  cv.addEventListener('dblclick', (e) => { const h = at(e); if (h.ruler) { if (h.x >= LANE_GUT) clearLoop(); } else if (h.row) openAutomation(h.row.t.id, h.row.lane.target); });
  cv.ctx = (e) => {
    const r = at(e).row; if (!r) return null;
    return { title: `${r.t.name} · ${r.tg.name}`, value: `${r.lane.points.length} point${r.lane.points.length > 1 ? 's' : ''}`, target: { kind: 'automation', label: `Automation of ${r.tg.name} on ${r.t.name}`, track: r.t.id, param: r.lane.target, points: r.lane.points.length }, items: [
      { label: 'Edit this lane', title: 'Open it in the editor (double-click does the same)', run: () => openAutomation(r.t.id, r.lane.target) },
      { label: 'Delete automation', run: () => cmd({ cmd: 'clear_automation', track: r.t.id, target: r.lane.target }) },
    ] };
  };
  // when every lane fits in the view there is nothing to scroll up or down, and the plain wheel moves through the song
  cv.addEventListener('wheel', (e) => { const h = at(e); wheelTime(e, h.x - LANE_GUT, h.ruler || wrap.scrollHeight <= wrap.clientHeight + 1); }, { passive: false });
  wrap.addEventListener('scroll', drawLanes);
  // a lane that does not exist yet: the editor opens on the selected track, where the Lane list picks the control
  $('#lanes-new').onclick = () => { if (S.sel.track) openAutomation(S.sel.track, au.target); };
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
  if (name === 'devices') { renderDevices(); rack.subscribe(); } else rack.hide();
  if (name === 'mixer') mixer.render($('#tab-mixer'));
  if (name === 'history') renderHistory();  if (name === 'agents') renderAgents();
  if (name === 'roll') drawRoll(true);
  if (name === 'auto') setAutoView(au.view);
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
    { name: 'Comment on the selection (sent to the webhook)', run: () => openComment(selectionTarget()) },
    { name: 'Set the webhook address comments are sent to', run: setWebhook },
    { name: cm.open ? 'Hide comments' : 'Show comments (what was said about the song, with links back)', run: () => setComments(!cm.open) },
    { name: 'Show mixer (faders, sends and routing for every track)', run: () => setTab('mixer') },
    { name: 'Show all automation (every lane of the song on one timeline)', run: () => { au.view = 'all'; setTab('auto'); } },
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
  if (S.clipboard) a.push({ name: `Paste clip “${S.clipboard.clip.name}” at the playhead`, hint: 'Ctrl+V', run: () => pasteClip() });
  if (S.sel.clip) {
    a.push({ name: 'Copy selected clip', hint: 'Ctrl+C', run: () => copyClip() }, { name: 'Cut selected clip', hint: 'Ctrl+X', run: () => copyClip(true) });
    a.push({ name: 'Duplicate selected clip', hint: 'Ctrl+D', run: duplicateClip }, { name: 'Delete selected clip', hint: 'Del', run: () => cmd({ cmd: 'remove_clip', clip: S.sel.clip }) });
    const [, c] = findClip(S.sel.clip);
    if (c) a.push({ name: 'Split selected clip at playhead', hint: 'S', run: () => splitClip() }, { name: c.muted ? 'Unmute selected clip' : 'Mute selected clip', hint: '0', run: toggleClipMute });
    if (c && !c.audio) a.push({ name: c.loop_length ? 'Stop looping selected clip' : 'Loop selected clip content (first bar)', run: () => cmd({ cmd: 'set_clip', clip: c.id, loop: c.loop_length ? null : '1b' }) },
      { name: 'Transpose selected clip +12', run: () => cmd({ cmd: 'edit_notes', clip: c.id, transpose: 12 }) }, { name: 'Transpose selected clip -12', run: () => cmd({ cmd: 'edit_notes', clip: c.id, transpose: -12 }) },
      { name: 'Quantize selected clip to 1/16', run: () => cmd({ cmd: 'edit_notes', clip: c.id, quantize: '1/16' }) });
  }
  return a;
}
// The clipboard holds a snapshot of the clip, so a cut clip can be pasted (any number of times)
// and later edits to the source do not follow the copy.
function copyClip(cut = false) {
  const [t, c] = findClip(S.sel.clip || ''); if (!c) return;
  S.clipboard = { clip: JSON.parse(JSON.stringify(c)), track: t.id };
  if (cut) cmd({ cmd: 'remove_clip', clip: c.id });
  else toast(`Copied <b>${esc(c.name)}</b>. Ctrl+V pastes it at the playhead, on the selected track.`, '', 2500);
}
const pasteKind = () => S.clipboard && (S.clipboard.clip.audio ? 'audio' : 'instrument');
// Without arguments: at the playhead, on the selected track if it can hold the clip, else on the track it came from.
async function pasteClip(at = null, trackId = null) {
  const cb = S.clipboard;
  if (!cb) { toast('Nothing to paste: copy or cut a clip first (Ctrl+C, Ctrl+X).'); return; }
  const kind = pasteKind();
  const t = (trackId ? [trackId] : [S.sel.track, cb.track]).map((id) => id && track(id)).find((t) => t && t.kind === kind);
  if (!t) { toast(`This is ${kind === 'audio' ? 'an audio' : 'a note'} clip: select ${kind === 'audio' ? 'an audio' : 'an instrument'} track to paste it on.`); return; }
  const start = at ?? (S.transport.playing ? snapTick(nowTick()) : Math.max(0, Math.round(nowTick())));
  const r = await cmd({ cmd: 'paste_clip', track: t.id, start: start / PPQ, data: cb.clip });
  if (!r) return;
  S.sel.clip = r[0].clip; S.sel.track = t.id; S.lastHeadKey = ''; S.roll.notes = null;
  // the playhead moves to the end of the pasted clip, so pasting again continues from there
  if (at === null && !S.transport.playing) await seek(start + cb.clip.length);
  renderAll();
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
      const x = tx(nowTick()); const off = x > tl.w - 40 || x < 0;
      // after a manual scroll the view stays put; following resumes once the playhead is in view again
      if (!off) S.view.free = false; else if (!S.view.free) S.view.scrollX = Math.max(0, nowTick() / PPQ * S.view.ppb - 60);
      drawTimeline(); if (S.tab === 'roll' && S.sel.clip && !S.roll.drag) drawRoll(false);
    }
    drawMeters();
    if (S.tab === 'devices') rack.frame();
  }
  requestAnimationFrame(frame);
}
async function boot() {
  const url = new URL(location.href); const qt = url.searchParams.get('token');
  if (qt) { localStorage.setItem('daw-token', qt); url.searchParams.delete('token'); history.replaceState(null, '', url.pathname + url.search); }
  S.token = localStorage.getItem('daw-token') || '';
  rack.init({ S, cmd, api, esc, sizeCanvas, audition, toast, send: wsSend, autoItems, noAuto });
  mixer.init({ S, cmd, esc, select: selectTrack, addTrack });
  if (!S.token) { showLogin(''); return; }
  try { S.registry = await api('/api/devices'); await fetchProject(); } catch (e) { if (e.message !== 'not authorised') toast(esc(e.message), 'err', 0); return; }
  S.view.ppb = Math.max(6, Math.min(40, ($('#timeline-wrap').clientWidth - 30) / (songEnd() / PPQ)));
  initTimeline(); initRoll(); initRollRuler(); initComments(); connect(); updateTransportUi(); setTab(S.tab); renderAll(); requestAnimationFrame(frame);

  $('#play').onclick = () => (S.transport.playing ? stop() : play());
  $('#stop').onclick = stop; $('#loop').onclick = () => toggleLoop().catch((e) => toast(esc(e.message), 'err'));
  $('#undo').onclick = () => undo(false); $('#redo').onclick = redo; $('#render').onclick = doRender;
  $('#audio').onclick = () => (S.audio ? audioOff() : audioOn()); $('#palette-btn').onclick = openPalette;
  $('#rec').onclick = toggleRecord; initAuto(); initLanes(); initMenu();
  $('#tempo').onchange = (e) => cmd({ cmd: 'set_project', tempo: +e.target.value });
  $('#bars').onchange = (e) => cmd({ cmd: 'set_project', length: `${Math.max(1, Math.round(+e.target.value))}b` });
  // the Automation tab always opens on the overview of every lane
  document.querySelectorAll('#tabs button').forEach((b) => (b.onclick = () => { if (b.dataset.tab === 'auto') au.view = 'all'; setTab(b.dataset.tab); }));
  document.querySelectorAll('[data-add]').forEach((b) => (b.onclick = () => addTrack(b.dataset.add)));
  window.addEventListener('keydown', (e) => {
    const typing = ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName) && document.activeElement.type !== 'range';
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); return; }
    if (typing || !$('#palette').classList.contains('hidden')) return;
    if (e.code === 'Space') { e.preventDefault(); S.transport.playing ? stop() : play(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(false); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicateClip(); }
    // clips: copy, cut, paste. Text selected on the page keeps the browser's own copy.
    else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && ['c', 'x'].includes(e.key.toLowerCase()) && S.sel.clip && !String(getSelection())) { e.preventDefault(); copyClip(e.key.toLowerCase() === 'x'); }
    else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'v' && S.clipboard) { e.preventDefault(); pasteClip(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && $('#tab-roll').classList.contains('active') && rollState()) { e.preventDefault(); S.roll.sel = new Set(rollState().notes.map(nkey)); drawRoll(false); }
    else if (e.key === 'Escape' && S.tab === 'auto' && au.view === 'edit') setAutoView('all');
    else if (e.key === 'Escape' && S.roll.sel.size) { S.roll.sel.clear(); drawRoll(false); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && S.roll.sel.size && S.roll.notes?.some((n) => S.roll.sel.has(nkey(n)))) { e.preventDefault(); S.roll.notes = S.roll.notes.filter((n) => !S.roll.sel.has(nkey(n))); S.roll.sel.clear(); S.roll.hover = null; commitNotes(); drawRoll(false); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && S.roll.hover && S.roll.notes?.includes(S.roll.hover)) { e.preventDefault(); S.roll.notes.splice(S.roll.notes.indexOf(S.roll.hover), 1); S.roll.hover = null; commitNotes(); drawRoll(false); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && S.sel.clip) { e.preventDefault(); cmd(...[...selClips()].map((id) => ({ cmd: 'remove_clip', clip: id }))); }
    else if (e.key === 'Home') { seek(0); S.view.scrollX = 0; S.view.free = false; drawTimeline(); }
    else if (e.key.toLowerCase() === 's' && S.sel.clip) { e.preventDefault(); splitClip(e.metaKey || e.ctrlKey); }
    else if (e.key === '0' && S.sel.clip) toggleClipMute();
    else if (e.key.toLowerCase() === 'r' && !e.ctrlKey && !e.metaKey) toggleRecord();
  });
}
boot();
