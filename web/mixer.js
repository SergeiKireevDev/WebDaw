// Mixer tab: one channel strip per track, each with a send slot for every bus, its output, pan,
// fader and meter, so the whole routing is visible at once. Gestures become the same commands
// agents use (set_track, set_send, remove_send); one gesture is one undo step.

let H = null; // host: { S, cmd, esc, select, addTrack }
let lastKey = '', held = 0, box = null, hoverBus = null, shown = null, sendScroll = 0; // shown: the selection last scrolled into view

const LO = -60, HI = 6; // range of the faders and send slots, dB
const SEND_DEFAULT = -12;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const trim = (v, d) => String(+v.toFixed(d));
const dbText = (v) => (v > 0 ? '+' : '') + trim(v, 1);
const toNorm = (db) => clamp((db - LO) / (HI - LO), 0, 1);
const toDb = (n, fine) => { const s = fine ? 0.1 : 0.5; return clamp(Math.round((LO + n * (HI - LO)) / s) * s, LO, HI); };
const panText = (v) => (Math.abs(v) < 0.005 ? 'C' : (v < 0 ? 'L' : 'R') + Math.round(Math.abs(v) * 100));
function el(tag, cls, html) { const e = document.createElement(tag); if (cls) e.className = cls; if (html !== undefined) e.innerHTML = html; return e; }

export function init(host) { H = host; }

// ------------------------------------------------------------------- routing
/** Would routing `from` into `to` loop back? True when `to` already feeds `from` (as the server checks). */
function wouldCycle(tracks, from, to) {
  const stack = [to], seen = new Set();
  while (stack.length) {
    const id = stack.pop();
    if (id === from) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    const t = tracks.find((x) => x.id === id); if (!t) continue;
    if (t.output) stack.push(t.output);
    for (const s of t.sends) stack.push(s.target);
  }
  return false;
}
/** What a bus or the master receives: tracks routed into it, and tracks sending to it. */
function feeders(tracks, t) {
  const isBus = (id) => tracks.some((x) => x.id === id && x.kind === 'bus');
  const outs = tracks.filter((x) => x.kind !== 'master' && x.id !== t.id && (t.kind === 'master' ? !x.output || !isBus(x.output) : x.output === t.id));
  const sends = t.kind === 'master' ? [] : tracks.flatMap((x) => x.sends.filter((s) => s.target === t.id).map((s) => [x, s.gain_db]));
  return { outs, sends };
}
function feedText(f) {
  const n = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;
  return [f.outs.length ? n(f.outs.length, 'track') : '', f.sends.length ? n(f.sends.length, 'send') : ''].filter(Boolean).join(' · ') || 'nothing';
}
function feedTitle(t, f) {
  const lines = [...f.outs.map((x) => `${x.name} (output)`), ...f.sends.map(([x, db]) => `${x.name} (send ${dbText(db)} dB)`)];
  return lines.length ? `${t.name} receives:\n${lines.join('\n')}` : `Nothing is routed into ${t.name} yet.`;
}

// ------------------------------------------------------------------ controls
/**
 * Turn `node` into a control over 0..1. o: { axis: 'x'|'y', span(): pixels for the full range,
 * get(): current position, set(n, fine): show a new one, end(): commit (may be async), reset(): double-click }.
 * Shift slows the drag down; arrow keys nudge. While a gesture is open the mixer is not rebuilt.
 */
function control(node, o) {
  let d = null, timer = null;
  node.tabIndex = 0; node.setAttribute('role', 'slider');
  const finish = async () => { node.classList.remove('drag'); try { await o.end(); } finally { held--; render(); } };
  node.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    node.setPointerCapture(e.pointerId); node.focus();
    d = { at: o.axis === 'y' ? -e.clientY : e.clientX, n: o.get(), moved: false, fine: false };
  });
  node.addEventListener('pointermove', (e) => {
    if (!d) return;
    const pos = o.axis === 'y' ? -e.clientY : e.clientX;
    if (!d.moved) { if (Math.abs(pos - d.at) < 3) return; d.moved = true; held++; node.classList.add('drag'); }
    // Shift slows the control down from wherever it is, without a jump
    if (d.fine !== e.shiftKey) { d.fine = e.shiftKey; d.at = pos; d.n = o.get(); }
    o.set(clamp(d.n + (pos - d.at) / (Math.max(20, o.span()) * (d.fine ? 8 : 1)), 0, 1), d.fine);
  });
  const up = () => { const g = d; d = null; if (g && g.moved) finish(); };
  node.addEventListener('pointerup', up); node.addEventListener('pointercancel', up);
  node.addEventListener('dblclick', () => o.reset());
  node.addEventListener('keydown', (e) => {
    const dir = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? -1 : 0;
    if (!dir) return;
    e.preventDefault();
    if (timer === null) { held++; node.classList.add('drag'); }
    o.set(clamp(o.get() + dir * (e.shiftKey ? 0.1 : 1) / (HI - LO), 0, 1), e.shiftKey);
    clearTimeout(timer); timer = setTimeout(() => { timer = null; finish(); }, 400);
  });
}

/** A send slot: a bar in the bus's colour. Off at the far left; double-click turns it on or off. */
function sendSlot(t, bus) {
  const cur = t.sends.find((s) => s.target === bus.id);
  let v = cur ? cur.gain_db : null; // null = no send
  const k = el('div', 'snd', `<i></i><b>${H.esc(bus.name)}</b><span></span>`);
  k.dataset.bus = bus.id; k.dataset.c = 'send:' + bus.id;
  k.style.setProperty('--bc', bus.color || '#5fd4ff');
  k.setAttribute('aria-label', `Send to ${bus.name}`);
  k.title = `Send ${t.name} → ${bus.name} (after the fader)\nDrag sideways to set the level · all the way left turns it off · double-click turns it on or off · Shift for fine steps`;
  const fill = k.firstChild, val = k.lastChild;
  const sync = () => {
    k.classList.toggle('on', v !== null);
    fill.style.width = (v === null ? 0 : toNorm(v) * 100).toFixed(1) + '%';
    val.textContent = v === null ? 'off' : dbText(v);
    k.setAttribute('aria-valuetext', v === null ? 'off' : dbText(v) + ' dB');
  };
  control(k, {
    axis: 'x', span: () => k.clientWidth,
    get: () => (v === null ? 0 : toNorm(v)),
    set: (n, fine) => { const db = toDb(n, fine); v = db <= LO ? null : db; sync(); },
    end: () => {
      if (v === null) return cur ? H.cmd({ cmd: 'remove_send', track: t.id, target: bus.id }) : null;
      return cur && cur.gain_db === v ? null : H.cmd({ cmd: 'set_send', track: t.id, target: bus.id, gain_db: v });
    },
    reset: () => H.cmd(cur ? { cmd: 'remove_send', track: t.id, target: bus.id } : { cmd: 'set_send', track: t.id, target: bus.id, gain_db: SEND_DEFAULT }),
  });
  sync();
  return k;
}

function panSlot(t) {
  let v = t.pan || 0;
  const k = el('div', 'snd pan on', '<i></i><b>Pan</b><span></span>');
  k.dataset.c = 'pan'; k.setAttribute('aria-label', 'Pan');
  const auto = t.automation.some((l) => l.target === 'pan');
  k.title = 'Pan · drag sideways · double-click to centre · Shift for fine steps' + (auto ? '\nThis track has a pan automation lane, which takes over during playback.' : '');
  if (auto) k.classList.add('auto');
  const fill = k.firstChild, val = k.lastChild;
  const sync = () => {
    fill.style.left = (50 + Math.min(0, v) * 50).toFixed(1) + '%'; fill.style.width = (Math.abs(v) * 50).toFixed(1) + '%';
    val.textContent = panText(v); k.setAttribute('aria-valuetext', panText(v));
  };
  control(k, {
    axis: 'x', span: () => k.clientWidth,
    get: () => (v + 1) / 2,
    set: (n) => { v = Math.round((n * 2 - 1) * 100) / 100; if (Math.abs(v) < 0.03) v = 0; sync(); },
    end: () => (v === (t.pan || 0) ? null : H.cmd({ cmd: 'set_track', track: t.id, pan: v })),
    reset: () => { if (t.pan) H.cmd({ cmd: 'set_track', track: t.id, pan: 0 }); },
  });
  sync();
  return k;
}

function fader(t, readout) {
  let v = t.volume_db;
  const k = el('div', 'fd', `<div class="rail"><div class="zero" style="bottom:${(toNorm(0) * 100).toFixed(1)}%"></div><div class="cap"></div></div>`);
  k.dataset.c = 'fader'; k.setAttribute('aria-label', 'Volume');
  const auto = t.automation.some((l) => l.target === 'volume');
  k.title = 'Volume · drag up or down · double-click for 0 dB · Shift for fine steps' + (auto ? '\nThis track has a volume automation lane, which takes over during playback.' : '');
  const rail = k.firstChild, cap = rail.lastChild;
  const sync = () => {
    cap.style.bottom = (toNorm(v) * 100).toFixed(1) + '%';
    readout.textContent = dbText(v) + ' dB' + (auto ? ' ●' : ''); k.setAttribute('aria-valuetext', dbText(v) + ' dB');
  };
  control(k, {
    axis: 'y', span: () => rail.clientHeight,
    get: () => toNorm(v),
    set: (n, fine) => { v = toDb(n, fine); sync(); },
    end: () => (v === t.volume_db ? null : H.cmd({ cmd: 'set_track', track: t.id, volume_db: v })),
    reset: () => { if (t.volume_db !== 0) H.cmd({ cmd: 'set_track', track: t.id, volume_db: 0 }); },
  });
  sync();
  return k;
}

// -------------------------------------------------------------------- strips
function strip(t, tracks, buses) {
  const esc = H.esc, master = t.kind === 'master';
  const s = el('div', `strip k-${t.kind}`);
  s.dataset.track = t.id; s.style.setProperty('--tc', t.color || '#777');
  const kind = t.kind === 'instrument' ? (t.instrument?.kind || 'instrument') : t.kind;
  s.appendChild(el('div', 's-head', `<div class="s-name" title="${esc(t.id)}">${esc(t.name)}</div><div class="s-kind">${esc(kind)}</div>`));

  // one row per bus, in the same order on every strip, so a bus reads across the mixer as a row
  const sends = el('div', 's-sends');
  if (master) {
    const f = feeders(tracks, t);
    const k = el('div', 'snd self', `<b>◂ ${esc(feedText(f))}</b>`); k.title = feedTitle(t, f);
    sends.appendChild(k);
  } else {
    for (const b of buses) {
      if (b.id === t.id) {
        const f = feeders(tracks, t);
        const k = el('div', 'snd self', `<b>◂ ${esc(feedText(f))}</b>`);
        k.dataset.bus = b.id; k.style.setProperty('--bc', b.color || '#5fd4ff'); k.title = feedTitle(t, f);
        sends.appendChild(k);
      } else if (wouldCycle(tracks, t.id, b.id)) {
        const k = el('div', 'snd na', `<b>${esc(b.name)}</b><span>–</span>`);
        k.dataset.bus = b.id; k.title = `${b.name} already feeds ${t.name}; sending back would create a feedback loop.`;
        sends.appendChild(k);
      } else sends.appendChild(sendSlot(t, b));
    }
  }
  // the rows scroll together, so a bus stays on one line across the mixer
  sends.onscroll = () => {
    if (sends.scrollTop === sendScroll) return;
    sendScroll = sends.scrollTop;
    for (const o of box.querySelectorAll('.s-sends')) if (o !== sends) o.scrollTop = sendScroll;
  };
  s.appendChild(sends);

  if (master) s.appendChild(el('div', 's-out fixed', 'Main out'));
  else {
    const targets = buses.filter((b) => b.id !== t.id && !wouldCycle(tracks, t.id, b.id));
    const cur = targets.some((b) => b.id === t.output) ? t.output : '';
    const sel = el('select', 's-out', `<option value="">→ Master</option>${targets.map((b) => `<option value="${esc(b.id)}" ${b.id === cur ? 'selected' : ''}>→ ${esc(b.name)}</option>`).join('')}`);
    sel.title = 'Output: where this track goes after its fader'; sel.dataset.out = cur;
    sel.onclick = (e) => e.stopPropagation();
    sel.onchange = () => H.cmd({ cmd: 'set_track', track: t.id, output: sel.value || null });
    s.appendChild(sel);
  }
  s.appendChild(panSlot(t));

  const readout = el('span', 's-db');
  const fz = el('div', 's-fader');
  fz.appendChild(fader(t, readout));
  fz.appendChild(el('div', 'mwrap', `<canvas class="meter" width="12" height="46" data-id="${esc(t.id)}"></canvas>`));
  s.appendChild(fz);

  const foot = el('div', 's-foot');
  foot.appendChild(readout);
  if (!master) {
    const m = el('button', 'mini m' + (t.mute ? ' on' : ''), 'M'), so = el('button', 'mini s' + (t.solo ? ' on' : ''), 'S');
    m.title = 'Mute'; so.title = 'Solo';
    m.onclick = (e) => { e.stopPropagation(); H.cmd({ cmd: 'set_track', track: t.id, mute: !t.mute }); };
    so.onclick = (e) => { e.stopPropagation(); H.cmd({ cmd: 'set_track', track: t.id, solo: !t.solo }); };
    foot.append(m, so);
  }
  s.appendChild(foot);

  s.onclick = () => H.select(t.id);
  if (t.kind === 'bus') { s.onmouseenter = () => { hoverBus = t.id; highlight(); }; s.onmouseleave = () => { if (hoverBus === t.id) hoverBus = null; highlight(); }; }
  return s;
}

/** Mark the selected strip, and light up everything that feeds the bus under the pointer (or the selected bus). */
function highlight() {
  if (!box) return;
  const S = H.S, selT = S.project.tracks.find((t) => t.id === S.sel.track);
  const bus = hoverBus || (selT && selT.kind === 'bus' ? selT.id : null);
  for (const s of box.querySelectorAll('.strip[data-track]')) {
    s.classList.toggle('sel', s.dataset.track === S.sel.track);
    // a track picked in the arrangement comes into view here too
    if (s.dataset.track === S.sel.track && shown !== S.sel.track) {
      shown = S.sel.track;
      const r = s.getBoundingClientRect(), b = box.getBoundingClientRect();
      if (r.left < b.left) box.scrollLeft -= b.left - r.left + 10; else if (r.right > b.right) box.scrollLeft += r.right - b.right + 10;
    }
    for (const k of s.querySelectorAll('.snd[data-bus]')) k.classList.toggle('hl', !!bus && k.dataset.bus === bus && (k.classList.contains('on') || k.classList.contains('self')));
    const out = s.querySelector('select.s-out'); if (out) out.classList.toggle('hl', !!bus && out.dataset.out === bus);
  }
}

/** Draw the mixer into `target` (remembered for later calls). Cheap when nothing changed. */
export function render(target) {
  if (target) box = target;
  const S = H.S;
  if (!box || !S.project || S.tab !== 'mixer') return;
  const tracks = S.project.tracks;
  const key = JSON.stringify(tracks.map((t) => [t.id, t.name, t.kind, t.color, t.volume_db, t.pan, t.mute, t.solo, t.output, t.sends, t.instrument?.kind, t.automation.filter((l) => l.target === 'volume' || l.target === 'pan').map((l) => l.target)]));
  if (key !== lastKey || !box.firstChild) {
    if (held) return; // mid-gesture: the commit brings us back here
    lastKey = key;
    const scroll = [box.scrollLeft, box.scrollTop];
    const focus = box.contains(document.activeElement) ? [document.activeElement.closest('.strip')?.dataset.track, document.activeElement.dataset.c] : null;
    const buses = tracks.filter((t) => t.kind === 'bus');
    box.innerHTML = '';
    box.style.setProperty('--rows', Math.max(1, buses.length)); // every strip keeps the same height of send rows
    for (const t of tracks) box.appendChild(strip(t, tracks, buses));
    const add = el('div', 'strip add', `<button class="btn small">+ Bus</button><p>${buses.length ? '' : 'Add a bus (a reverb or delay return, a drum group) and every track gets a send to it. '}Each strip has one send slot per bus: drag it sideways to set the level, double-click to turn it on or off. A bus shows what it receives in its own row; point at a bus to light up everything feeding it.</p>`);
    add.firstChild.onclick = () => H.addTrack('bus');
    box.appendChild(add);
    [box.scrollLeft, box.scrollTop] = scroll;
    for (const o of box.querySelectorAll('.s-sends')) o.scrollTop = sendScroll;
    if (focus && focus[0] && focus[1]) [...box.querySelectorAll('.strip[data-track]')].find((s) => s.dataset.track === focus[0])?.querySelector(`[data-c="${CSS.escape(focus[1])}"]`)?.focus();
  }
  highlight();
}
