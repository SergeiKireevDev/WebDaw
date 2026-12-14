// Device panels. Every built-in device gets an interface made for it: a display you can grab
// (EQ curve over a live spectrum, compressor transfer curve, envelopes, echo taps…) plus knobs
// for the rest. Unknown devices (CLAP plugins) get a knob for every parameter.
//
// While a control moves, the value goes to the server as a live preview (heard, not saved);
// on release it is committed as one `set_device` command, so one gesture is one undo step.

let H = null; // host: { S, cmd, send, api, esc, sizeCanvas, audition, toast, autoItems, noAuto }
const cards = new Map();
const queue = []; // probe frames waiting until the audio they describe is heard
let structKey = '', probeKey = '', sendBusy = false;

const C = { bg: '#0b0a16', grid: '#1a1733', grid2: '#2c2852', dim: '#8f8bb5', faint: '#6f6b95', text: '#e6e4f5', cyan: '#5fd4ff', pink: '#ff5fa2', ok: '#5fffb0', warn: '#ffb347', err: '#ff6b6b' };
const MONO = '10px ui-monospace, Menlo, monospace';
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const pitchName = (p) => NOTE_NAMES[((p % 12) + 12) % 12] + (Math.floor(p / 12) - 1);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const trim = (v, d) => String(+v.toFixed(d));
const FFT_KINDS = ['eq', 'filter', 'synth'];
const TITLES = { eq: 'EQ', compressor: 'Compressor', reverb: 'Reverb', delay: 'Delay', chorus: 'Chorus', saturator: 'Saturator', limiter: 'Limiter', filter: 'Filter', width: 'Stereo width', gain: 'Gain', synth: 'Synth', drums: 'Drum machine', sampler: 'Sampler' };

export function init(host) { H = host; }

// ------------------------------------------------------------ value mapping
export const isLog = (p) => !p.options && p.min > 0 && p.max / p.min >= 100;
const isInt = (p) => ['oct', 'voices', 'note'].includes(p.unit) || (p.unit === 'st' && p.max - p.min > 20);
const curveOf = (p) => (isLog(p) ? 'log' : p.unit === 's' && p.min === 0 ? 'pow' : 'lin');
function toNorm(p, v) {
  v = clamp(v, p.min, p.max);
  const c = curveOf(p);
  return c === 'log' ? Math.log(v / p.min) / Math.log(p.max / p.min) : c === 'pow' ? Math.cbrt(v / p.max) : (v - p.min) / (p.max - p.min);
}
function fromNorm(p, n) {
  n = clamp(n, 0, 1);
  const c = curveOf(p);
  const v = c === 'log' ? p.min * Math.pow(p.max / p.min, n) : c === 'pow' ? p.max * n * n * n : p.min + n * (p.max - p.min);
  return tidy(p, v);
}
function tidy(p, v) { return clamp(isInt(p) ? Math.round(v) : +v.toPrecision(4), p.min, p.max); }
const fmtHz = (v) => (v >= 1000 ? trim(v / 1000, v >= 10000 ? 1 : 2) + ' kHz' : trim(v, v < 100 ? 1 : 0) + ' Hz');
function fmtVal(p, v) {
  if (p.options) return p.options[Math.round(v)] ?? '?';
  const u = p.unit;
  if (u === 'Hz') return fmtHz(v);
  if (u === 's') return v < 1 ? trim(v * 1000, v < 0.01 ? 1 : 0) + ' ms' : trim(v, 2) + ' s';
  if (u === 'ms') return v >= 1000 ? trim(v / 1000, 2) + ' s' : trim(v, v < 10 ? 1 : 0) + ' ms';
  if (u === 'dB') return (v > 0 ? '+' : '') + trim(v, 1) + ' dB';
  if (u === 'note') return pitchName(Math.round(v));
  if (u === '' && p.min === 0 && p.max === 1) return Math.round(v * 100) + '%';
  if (u === ':1') return trim(v, 1) + ':1';
  if (u === 'cents') return trim(v, 1) + ' ct';
  if (u === 'oct') return (v > 0 ? '+' : '') + v + ' oct';
  if (u === 'x') return '×' + trim(v, 2);
  if (u === 'voices') return String(v);
  return trim(v, 2) + (u ? ' ' + u : '');
}

// -------------------------------------------------------------------- dom
function el(tag, cls, html) { const e = document.createElement(tag); if (cls) e.className = cls; if (html !== undefined) e.innerHTML = html; return e; }
function section(parent, title, cls = '') { const s = el('div', 'sec ' + cls); if (title) s.appendChild(el('div', 'sec-t', H.esc(title))); parent.appendChild(s); return s; }
function row(parent, cls = '') { const r = el('div', 'krow ' + cls); parent.appendChild(r); return r; }
const param = (card, name) => card.spec.params.find((p) => p.name === name);

function arc(a0, a1) {
  const pt = (a) => [22 + 16 * Math.cos(a * Math.PI / 180), 22 + 16 * Math.sin(a * Math.PI / 180)];
  if (Math.abs(a1 - a0) < 0.5) return '';
  const [lo, hi] = a0 < a1 ? [a0, a1] : [a1, a0];
  const [x0, y0] = pt(lo), [x1, y1] = pt(hi);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A16 16 0 ${hi - lo > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

/** The right-click menu for one or more parameters of a device (app.js shows it): each one's
 *  automation lane, then the usual value actions. `o.edit` types a value into the control. */
function paramMenu(card, names, o = {}) {
  const ps = [...new Set(names)].map((n) => param(card, n)).filter(Boolean); if (!ps.length) return null;
  const label = (p) => p.name.replace(/_/g, ' ');
  const items = ps.flatMap((p) => H.autoItems(card.t.id, `${card.id}:${p.name}`, ps.length > 1 ? ': ' + label(p) : ''));
  items.push(null);
  if (o.edit) items.push({ label: 'Enter value…', run: o.edit });
  items.push({ label: 'Reset to default', hint: ps.length === 1 ? fmtVal(ps[0], ps[0].default) : '', disabled: ps.every((p) => card.p[p.name] === p.default), run: () => card.commit(Object.fromEntries(ps.map((p) => [p.name, p.default]))) });
  const title = `${TITLES[card.d.kind] || card.d.kind} · ${ps.map(label).join(', ')}`, value = ps.length === 1 ? fmtVal(ps[0], card.p[ps[0].name]) : '';
  // what a comment made from this menu is about
  const target = { kind: 'param', label: `${card.t.name} · ${title}${value ? ', ' + value : ''}`, track: card.t.id, device: card.id, params: Object.fromEntries(ps.map((p) => [p.name, card.p[p.name]])) };
  return { title, value, target, items };
}

/** A knob (or, with `mini`, a compact number you drag) bound to one parameter. */
function knob(card, parent, name, opt = {}) {
  const p = param(card, name); if (!p) return null;
  const k = el('div', 'knob' + (opt.mini ? ' mini' : '') + (opt.big ? ' big' : ''));
  k.tabIndex = 0; k.setAttribute('role', 'slider'); k.dataset.param = name;
  k.setAttribute('aria-label', name); k.setAttribute('aria-valuemin', p.min); k.setAttribute('aria-valuemax', p.max);
  k.title = `${p.desc} (${name})\nDrag up or down · Shift for fine steps · double-click to reset · click the value to type one · right-click for automation and more`;
  k.innerHTML = (opt.mini ? '' : `<svg viewBox="0 0 44 44"><path class="kt" d="${arc(135, 405)}"/><path class="ka"/><line class="kp" x1="22" y1="22"/></svg>`) + `<div class="kv"></div><div class="kl">${H.esc(opt.label ?? name.replace(/_/g, ' '))}</div>`;
  if (opt.color) k.style.setProperty('--kc', opt.color);
  const kv = k.querySelector('.kv'), ka = k.querySelector('.ka'), kp = k.querySelector('.kp');
  const bipolar = p.min < 0 && p.max > 0;
  const text = (v) => (opt.fmt ? opt.fmt(v) : fmtVal(p, v));
  const sync = () => {
    const v = card.p[name], n = toNorm(p, v);
    if (!kv.querySelector('input')) kv.textContent = text(v);
    k.setAttribute('aria-valuenow', v); k.setAttribute('aria-valuetext', text(v));
    if (opt.mini) return;
    const a = 135 + 270 * n;
    ka.setAttribute('d', arc(bipolar ? 135 + 270 * toNorm(p, 0) : 135, a));
    kp.setAttribute('x2', (22 + 11 * Math.cos(a * Math.PI / 180)).toFixed(2)); kp.setAttribute('y2', (22 + 11 * Math.sin(a * Math.PI / 180)).toFixed(2));
  };
  card.widgets.push({ names: [name], sync });
  if (H.S.project && card.t.automation.some((l) => l.target === `${card.id}:${name}`)) { k.classList.add('auto'); k.title += '\nThis parameter has an automation lane, which takes over during playback.'; }

  let drag = null, timer = null;
  const nudge = (dn) => {
    const cur = card.p[name];
    let v = fromNorm(p, toNorm(p, cur) + dn);
    if (isInt(p) && v === cur) v = clamp(cur + Math.sign(dn), p.min, p.max);
    card.begin([name]); card.set({ [name]: v });
    clearTimeout(timer); timer = setTimeout(() => card.end([name]), 350);
  };
  const edit = () => {
    const inp = el('input'); inp.value = trim(card.p[name], 4); inp.title = `${p.min} to ${p.max}${p.unit ? ' ' + p.unit : ''}`;
    kv.textContent = ''; kv.appendChild(inp); inp.focus(); inp.select();
    let done = false;
    const finish = (ok) => {
      if (done) return; done = true;
      const raw = inp.value.trim().toLowerCase(); let v = parseFloat(raw);
      if (/k$/.test(raw)) v *= 1000;
      inp.remove();
      if (ok && Number.isFinite(v)) card.commit({ [name]: tidy(p, v) }); else sync();
    };
    inp.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); };
    inp.onblur = () => finish(true);
    inp.onpointerdown = (e) => e.stopPropagation();
  };
  k.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.tagName === 'INPUT') return;
    k.setPointerCapture(e.pointerId); k.focus();
    drag = { y: e.clientY, n: toNorm(p, card.p[name]), moved: false, onValue: e.target === kv };
  });
  k.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dy = drag.y - e.clientY;
    if (!drag.moved) { if (Math.abs(dy) < 3) return; drag.moved = true; card.begin([name]); k.classList.add('drag'); }
    // Shift slows the knob down from wherever it is, without a jump
    const scale = e.shiftKey ? 1400 : 170;
    if (drag.scale !== scale) { drag.n = toNorm(p, card.p[name]); drag.y = e.clientY; drag.scale = scale; return; }
    card.set({ [name]: fromNorm(p, drag.n + dy / scale) });
  });
  const up = () => {
    const d = drag; drag = null; if (!d) return;
    k.classList.remove('drag');
    if (d.moved) card.end([name]); else if (d.onValue) edit();
  };
  k.addEventListener('pointerup', up); k.addEventListener('pointercancel', up);
  k.addEventListener('dblclick', (e) => { if (e.target.tagName !== 'INPUT') card.commit({ [name]: p.default }); });
  k.ctx = () => paramMenu(card, [name], { edit });
  k.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT') return;
    const dir = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? -1 : 0;
    if (!dir) return;
    e.preventDefault(); nudge(dir * (e.shiftKey ? 0.002 : 0.02));
  });
  // the wheel only turns a knob that has been clicked, so scrolling past never changes a value
  k.addEventListener('wheel', (e) => { if (document.activeElement !== k) return; e.preventDefault(); nudge((e.deltaY < 0 ? 1 : -1) * (e.shiftKey ? 0.002 : 0.02)); }, { passive: false });
  parent.appendChild(k); sync();
  return k;
}

const ICONS = {
  saw: 'M1 10L10 2V10L19 2V10', square: 'M1 10V2H10V10H19V2', triangle: 'M1 6L5.5 2L14.5 10L19 6', sine: 'M1 6C4 -2 7 -2 10 6S16 14 19 6',
  lp: 'M1 4H10C14 4 15 6 18 11', hp: 'M2 11C5 6 6 4 10 4H19', bp: 'M1 11C6 11 7 2 10 2S14 11 19 11', off: 'M1 6H19',
};
/** One button per option of an enumerated parameter. */
function seg(card, parent, name, opt = {}) {
  const p = param(card, name); if (!p) return null;
  const s = el('div', 'seg'); s.title = `${p.desc} (${name})`; s.dataset.param = name;
  p.options.forEach((o, i) => {
    const b = el('button', '', opt.icons && ICONS[o] ? `<svg viewBox="0 0 20 12"><path d="${ICONS[o]}"/></svg>` : H.esc(opt.labels?.[i] ?? o));
    b.title = `${name}: ${o}`; b.dataset.i = i;
    b.onclick = () => card.commit({ [name]: i });
    s.appendChild(b);
  });
  s.ctx = () => paramMenu(card, [name]);
  card.widgets.push({ names: [name], sync: () => s.querySelectorAll('button').forEach((b) => b.classList.toggle('on', +b.dataset.i === Math.round(card.p[name]))) });
  parent.appendChild(s); card.widgets[card.widgets.length - 1].sync();
  return s;
}
/** An on/off parameter as a single lit button. */
function toggle(card, parent, name, label) {
  const p = param(card, name); if (!p) return null;
  const b = el('button', 'tog', H.esc(label)); b.title = `${p.desc} (${name})`; b.dataset.param = name;
  b.onclick = () => card.commit({ [name]: card.p[name] >= 0.5 ? 0 : 1 });
  b.ctx = () => paramMenu(card, [name]);
  card.widgets.push({ names: [name], sync: () => b.classList.toggle('on', card.p[name] >= 0.5) });
  parent.appendChild(b); card.widgets[card.widgets.length - 1].sync();
  return b;
}

/** A canvas the card redraws when its values change (and every frame while `live` data flows). */
function display(card, parent, w, h, draw, opt = {}) {
  const cv = el('canvas', 'disp'); cv.style.width = w + 'px'; cv.style.height = h + 'px';
  parent.appendChild(cv);
  const hero = { cv, w, h, live: !!opt.live, anim: !!opt.anim, draw: () => { const g = H.sizeCanvas(cv, w, h); g.fillStyle = C.bg; g.fillRect(0, 0, w, h); g.font = MONO; g.textBaseline = 'middle'; g.textAlign = 'left'; g.lineWidth = 1; draw(g, w, h); } };
  card.heroes.push(hero);
  return cv;
}

/** Draggable points on a display. `o.handles()` lists them from the current values;
 *  `o.move(handle, x, y, event, drag)` turns a position into parameter values. */
function interact(card, cv, o) {
  const st = { hover: null, active: null };
  let drag = null, timer = null;
  const pos = (e) => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const find = (x, y) => {
    let best = null, bd = 1e9;
    for (const hd of o.handles()) { const d = Math.hypot(hd.x - x, hd.y - y); if (d < (hd.r || 13) && d < bd) { best = hd; bd = d; } }
    return best || (o.grab ? o.grab(x, y) : null);
  };
  cv.style.touchAction = 'none';
  cv.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const [x, y] = pos(e); const hd = find(x, y); if (!hd) return;
    e.preventDefault(); cv.setPointerCapture(e.pointerId);
    drag = { hd, x0: x, y0: y, dx: hd.x - x, dy: hd.y - y, start: { ...card.p }, moved: false };
    st.active = hd.key; card.begin(hd.names); card.dirty = true;
  });
  cv.addEventListener('pointermove', (e) => {
    const [x, y] = pos(e);
    if (!drag) { const hd = find(x, y); const k = hd ? hd.key : null; if (k !== st.hover) { st.hover = k; card.dirty = true; } cv.style.cursor = hd ? hd.cursor || 'grab' : 'default'; return; }
    if (!drag.moved && Math.hypot(x - drag.x0, y - drag.y0) < 2) return;
    drag.moved = true;
    const vals = o.move(drag.hd, x + drag.dx, y + drag.dy, e, drag);
    if (vals) card.set(vals);
  });
  const up = () => { const d = drag; drag = null; if (!d) return; st.active = null; card.dirty = true; card.end(d.hd.names); };
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
  cv.addEventListener('pointerleave', () => { if (!drag && st.hover) { st.hover = null; card.dirty = true; } });
  cv.ctx = (e) => { const [x, y] = pos(e); const hd = find(x, y); return hd ? paramMenu(card, hd.names) : null; };
  cv.addEventListener('dblclick', (e) => { const [x, y] = pos(e); const hd = find(x, y); if (hd && o.dbl) { const vals = o.dbl(hd); if (vals) card.commit(vals); } });
  if (o.wheel) cv.addEventListener('wheel', (e) => {
    const [x, y] = pos(e); const hd = find(x, y); if (!hd) return;
    const vals = o.wheel(hd, e); if (!vals) return;
    e.preventDefault(); const names = Object.keys(vals); if (!names.length) return;
    card.begin(names); card.set(vals); clearTimeout(timer); timer = setTimeout(() => card.end(names), 350);
  }, { passive: false });
  return st;
}
function dot(g, x, y, col, on, r = 5) {
  g.beginPath(); g.arc(x, y, on ? r + 2 : r, 0, 7); g.fillStyle = on ? '#fff' : col; g.fill();
  g.lineWidth = 1.5; g.strokeStyle = on ? col : C.bg; g.stroke(); g.lineWidth = 1;
}

// ------------------------------------------------------- frequency displays
const F0 = 20, F1 = 22000;
const fx = (f, w) => Math.log(Math.max(f, F0) / F0) / Math.log(F1 / F0) * w;
const xf = (x, w) => F0 * Math.pow(F1 / F0, clamp(x / w, 0, 1));
function freqGrid(g, w, h) {
  g.font = MONO; g.textBaseline = 'alphabetic';
  for (const dec of [10, 100, 1000, 10000]) for (let k = 1; k < 10; k++) {
    const f = dec * k; if (f < F0 || f > F1) continue;
    const x = Math.round(fx(f, w)) + 0.5; g.strokeStyle = k === 1 ? C.grid2 : C.grid; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke();
  }
  g.fillStyle = C.faint;
  for (const [f, s] of [[50, '50'], [100, '100'], [200, '200'], [500, '500'], [1000, '1k'], [2000, '2k'], [5000, '5k'], [10000, '10k']]) g.fillText(s, fx(f, w) + 3, h - 3);
  g.textBaseline = 'middle';
}
/** Smoothed spectrum from the server's taps, drawn behind a curve. */
function spectrum(g, w, h, card, which, fill) {
  const tg = card.tg?.[which]; if (!tg) return;
  const sm = card.sm[which] || (card.sm[which] = new Float32Array(tg.length).fill(-120));
  let any = false;
  g.beginPath();
  for (let i = 0; i < tg.length; i++) {
    sm[i] += (tg[i] - sm[i]) * (tg[i] > sm[i] ? 0.45 : 0.1);
    if (sm[i] > -110) any = true;
    const f = 20 * Math.pow(1000, i / (tg.length - 1));
    // tilted 3 dB per octave around 1 kHz, as analysers usually are, so a full mix reads level
    const db = sm[i] + 3 * Math.log2(f / 1000);
    const y = h * (1 - clamp((db + 84) / 90, 0, 1));
    if (i) g.lineTo(fx(f, w), y); else g.moveTo(fx(f, w), y);
  }
  if (!any) return;
  if (fill) {
    g.lineTo(w, h); g.lineTo(0, h); g.closePath();
    const gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, 'rgba(95,212,255,.42)'); gr.addColorStop(1, 'rgba(95,212,255,.04)');
    g.fillStyle = gr; g.fill();
  } else { g.strokeStyle = 'rgba(230,228,245,.28)'; g.stroke(); }
}
function biquad(type, f, q, gdb, sr) {
  const w = 2 * Math.PI * clamp(f, type === 'hp' ? 1 : 10, sr * 0.49) / sr, s = Math.sin(w), c = Math.cos(w);
  let b0, b1, b2, a0, a1, a2;
  if (type === 'lp' || type === 'hp') {
    const al = s / (2 * q); a0 = 1 + al; a1 = -2 * c; a2 = 1 - al;
    if (type === 'lp') { b0 = (1 - c) / 2; b1 = 1 - c; b2 = b0; } else { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = b0; }
  } else if (type === 'pk') {
    const a = Math.pow(10, gdb / 40), al = s / (2 * q);
    b0 = 1 + al * a; b1 = -2 * c; b2 = 1 - al * a; a0 = 1 + al / a; a1 = -2 * c; a2 = 1 - al / a;
  } else {
    const a = Math.pow(10, gdb / 40), al = s / 2 * Math.SQRT2, sq = 2 * Math.sqrt(a) * al;
    if (type === 'ls') { b0 = a * ((a + 1) - (a - 1) * c + sq); b1 = 2 * a * ((a - 1) - (a + 1) * c); b2 = a * ((a + 1) - (a - 1) * c - sq); a0 = (a + 1) + (a - 1) * c + sq; a1 = -2 * ((a - 1) + (a + 1) * c); a2 = (a + 1) + (a - 1) * c - sq; }
    else { b0 = a * ((a + 1) + (a - 1) * c + sq); b1 = -2 * a * ((a - 1) + (a + 1) * c); b2 = a * ((a + 1) + (a - 1) * c - sq); a0 = (a + 1) - (a - 1) * c + sq; a1 = 2 * ((a - 1) - (a + 1) * c); a2 = (a + 1) - (a - 1) * c - sq; }
  }
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
}
function biquadDb(co, f, sr) {
  const w = 2 * Math.PI * Math.min(f, sr * 0.499) / sr, c1 = Math.cos(w), c2 = Math.cos(2 * w), [b0, b1, b2, a1, a2] = co;
  const num = b0 * b0 + b1 * b1 + b2 * b2 + 2 * (b0 * b1 + b1 * b2) * c1 + 2 * b0 * b2 * c2;
  const den = 1 + a1 * a1 + a2 * a2 + 2 * (a1 + a1 * a2) * c1 + 2 * a2 * c2;
  return 10 * Math.log10(Math.max(num / den, 1e-12));
}

// ------------------------------------------------------------------------ eq
const EQ_BANDS = [
  { key: 'hp', name: 'High-pass', short: 'HP', col: '#ff6b6b', f: 'hp_freq', s: 'hp_slope', type: 'hp' },
  { key: 'low', name: 'Low shelf', short: 'Low', col: '#ffb347', f: 'low_freq', g: 'low_gain', type: 'ls' },
  { key: 'mid1', name: 'Peak 1', short: 'Peak 1', col: '#f2e55c', f: 'mid1_freq', g: 'mid1_gain', q: 'mid1_q', type: 'pk' },
  { key: 'mid2', name: 'Peak 2', short: 'Peak 2', col: '#5fffb0', f: 'mid2_freq', g: 'mid2_gain', q: 'mid2_q', type: 'pk' },
  { key: 'high', name: 'High shelf', short: 'High', col: '#5fd4ff', f: 'high_freq', g: 'high_gain', type: 'hs' },
  { key: 'lp', name: 'Low-pass', short: 'LP', col: '#b48cff', f: 'lp_freq', s: 'lp_slope', type: 'lp' },
];
// Q of each section of the high-pass and low-pass for 12, 24, 36 and 48 dB/octave (as in effects.rs)
const EQ_SLOPE_Q = [[0.7071], [0.5412, 1.3066], [0.5176, 0.7071, 1.9319], [0.5098, 0.6013, 0.9, 2.5629]];
const slopeQ = (b, p) => EQ_SLOPE_Q[clamp(Math.round(p[b.s] ?? 0), 0, 3)];
/** The biquad sections one band adds (none when it is off or flat). */
function eqCoef(b, p, sr) {
  const f = p[b.f];
  if (b.type === 'hp') return f > 10 ? slopeQ(b, p).map((q) => biquad('hp', f, q, 0, sr)) : [];
  if (b.type === 'lp') return f < 21000 && f < sr * 0.45 ? slopeQ(b, p).map((q) => biquad('lp', f, q, 0, sr)) : [];
  if (Math.abs(p[b.g]) < 1e-6) return [];
  return [biquad(b.type, f, b.q ? p[b.q] : 1, p[b.g], sr)];
}
function buildEq(card, body) {
  const W = 548, Hh = 214, PH = Hh - 14, RANGE = 30;
  const sr = () => H.S.project.sample_rate;
  const dy = (db) => PH / 2 - db / RANGE * (PH / 2), yd = (y) => (PH / 2 - y) / (PH / 2) * RANGE;
  const off = (b) => (b.type === 'hp' ? card.p[b.f] <= 10 : b.type === 'lp' ? card.p[b.f] >= 21000 : false);
  const nodeX = (b) => (b.type === 'hp' && off(b) ? 9 : b.type === 'lp' && off(b) ? W - 9 : clamp(fx(card.p[b.f], W), 9, W - 9));
  const nodeY = (b) => (b.g ? dy(card.p[b.g]) : dy(0));
  const describe = (b) => {
    if (off(b)) return `${b.name} · off`;
    return `${b.name} · ${fmtHz(card.p[b.f])}` + (b.g ? ` · ${fmtVal({ unit: 'dB' }, card.p[b.g])}` : ` · ${12 * (Math.round(card.p[b.s] ?? 0) + 1)} dB/oct`) + (b.q ? ` · Q ${trim(card.p[b.q], 2)}` : '');
  };
  let st = null;
  const cv = display(card, body, W, Hh, (g, w) => {
    freqGrid(g, w, Hh);
    for (const db of [-24, -12, 0, 12, 24]) {
      const y = Math.round(dy(db)) + 0.5; g.strokeStyle = db === 0 ? C.grid2 : C.grid; g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke();
      g.fillStyle = C.faint; g.textAlign = 'right'; g.fillText((db > 0 ? '+' : '') + db, w - 4, y - 6); g.textAlign = 'left';
    }
    g.save(); g.beginPath(); g.rect(0, 0, w, PH); g.clip();
    spectrum(g, w, PH, card, 'pre', false); spectrum(g, w, PH, card, 'post', true);
    const S = sr(), cos = EQ_BANDS.map((b) => eqCoef(b, card.p, S));
    const sel = st.active || st.hover || card.focusBand;
    const xs = []; for (let x = 0; x <= w; x += 2) xs.push(x);
    const curve = (list) => xs.map((x) => { const f = xf(x, w); let d = 0; for (const co of list) d += biquadDb(co, f, S); return dy(d); });
    // the band under the pointer, on its own
    const sb = EQ_BANDS.findIndex((b) => b.key === sel);
    if (sb >= 0 && cos[sb].length) {
      const ys = curve(cos[sb]); g.beginPath(); g.moveTo(0, dy(0)); xs.forEach((x, i) => g.lineTo(x, ys[i])); g.lineTo(w, dy(0)); g.closePath();
      g.fillStyle = EQ_BANDS[sb].col + '30'; g.fill(); g.strokeStyle = EQ_BANDS[sb].col + 'aa'; g.stroke();
    }
    const ys = curve(cos.flat());
    g.beginPath(); g.moveTo(0, dy(0)); xs.forEach((x, i) => g.lineTo(x, ys[i])); g.lineTo(w, dy(0)); g.closePath(); g.fillStyle = 'rgba(255,255,255,.07)'; g.fill();
    g.beginPath(); xs.forEach((x, i) => (i ? g.lineTo(x, ys[i]) : g.moveTo(x, ys[i]))); g.strokeStyle = card.d.bypass ? C.faint : '#fff'; g.lineWidth = 1.8; g.stroke(); g.lineWidth = 1;
    g.restore();
    for (const b of EQ_BANDS) {
      const x = nodeX(b), y = nodeY(b), on = sel === b.key;
      if (off(b)) { g.beginPath(); g.arc(x, y, 5, 0, 7); g.strokeStyle = b.col; g.lineWidth = 1.5; g.stroke(); g.lineWidth = 1; if (on) { g.beginPath(); g.arc(x, y, 8, 0, 7); g.strokeStyle = '#fff'; g.stroke(); } } else dot(g, x, y, b.col, on);
    }
    const b = EQ_BANDS.find((x) => x.key === sel);
    g.fillStyle = b ? b.col : C.faint; g.font = '11px system-ui'; g.fillText(b ? describe(b) : 'Drag a point · wheel: width of a peak, steepness of a cut · double-click resets a band', 8, 11);
  }, { live: true });
  st = interact(card, cv, {
    handles: () => EQ_BANDS.map((b) => ({ key: b.key, band: b, x: nodeX(b), y: nodeY(b), names: [b.f, b.g, b.q, b.s].filter((n) => n && param(card, n)) })),
    move: (hd, x, y, e) => {
      const b = hd.band, pf = param(card, b.f), f = xf(x, W), v = {};
      if (b.type === 'hp') v[b.f] = f < 23 ? 0 : tidy(pf, Math.min(f, pf.max));
      else if (b.type === 'lp') v[b.f] = f > 20000 ? 22000 : tidy(pf, Math.max(f, pf.min));
      else if (!e.shiftKey) v[b.f] = tidy(pf, f);
      if (b.g) { let gdb = clamp(yd(y), -24, 24); if (Math.abs(gdb) < 0.35) gdb = 0; v[b.g] = +gdb.toFixed(1); }
      return v;
    },
    wheel: (hd, e) => {
      const b = hd.band;
      if (b.q) return { [b.q]: +clamp(card.p[b.q] * Math.exp(-e.deltaY * 0.0025), 0.2, 10).toFixed(2) };
      if (!b.s || !param(card, b.s)) return null;
      // one notch of the wheel is one step of steepness; a trackpad's stream of small deltas is summed first
      card.wheelAcc = (card.wheelAcc || 0) + e.deltaY;
      if (Math.abs(card.wheelAcc) < 40) return {};
      const v = clamp(Math.round(card.p[b.s]) + (card.wheelAcc < 0 ? 1 : -1), 0, 3); card.wheelAcc = 0;
      return { [b.s]: v };
    },
    dbl: (hd) => { const b = hd.band; return b.type === 'hp' ? { [b.f]: 0, ...(param(card, b.s) ? { [b.s]: 0 } : {}) } : b.type === 'lp' ? { [b.f]: 22000, ...(param(card, b.s) ? { [b.s]: 0 } : {}) } : { [b.g]: 0, ...(b.q ? { [b.q]: 1 } : {}) }; },
  });
  cv.title = 'Bright curve: what the EQ does. Filled spectrum: the sound after the EQ; thin line: before it.\nHold Shift while dragging to change gain only.';
  const strip = el('div', 'bands'); body.appendChild(strip);
  for (const b of EQ_BANDS) {
    const chip = el('div', 'band'); chip.style.setProperty('--kc', b.col);
    chip.appendChild(el('div', 'band-t', `<i></i>${b.short}`));
    knob(card, chip, b.f, { mini: true, label: 'freq', fmt: (v) => (b.type === 'hp' && v <= 10) || (b.type === 'lp' && v >= 21000) ? 'off' : fmtHz(v) });
    if (b.g) knob(card, chip, b.g, { mini: true, label: 'gain' });
    if (b.q) knob(card, chip, b.q, { mini: true, label: 'Q', fmt: (v) => 'Q ' + trim(v, 2) });
    if (b.s && param(card, b.s)) seg(card, chip, b.s).title = 'Steepness in dB per octave';
    chip.onpointerenter = () => { card.focusBand = b.key; card.dirty = true; };
    chip.onpointerleave = () => { card.focusBand = null; card.dirty = true; };
    strip.appendChild(chip);
  }
}

// -------------------------------------------------------------------- filter
function svfDb(type, f, fc, q, sr, stages) {
  if (type === 3) return 0;
  const x = Math.tan(Math.PI * Math.min(f, sr * 0.49) / sr) / Math.tan(Math.PI * clamp(fc, 10, sr * 0.49) / sr);
  const den = Math.sqrt((1 - x * x) ** 2 + (x / q) ** 2);
  const m = type === 1 ? x * x / den : type === 2 ? x / den : 1 / den;
  return stages * 20 * Math.log10(Math.max(m, 1e-9));
}
/** Filter curve with one point: across = cutoff, up = resonance. Used by the filter and the synth. */
function filterView(card, parent, W, Hh, n) {
  const PH = Hh - 14, TOP = 30, BOT = -54;
  const sr = () => H.S.project.sample_rate;
  const dy = (db) => (TOP - db) / (TOP - BOT) * PH, yd = (y) => TOP - y / PH * (TOP - BOT);
  const stages = () => (n.slope && card.p[n.slope] >= 0.5 ? 2 : 1);
  const qc = () => (n.slope ? (stages() === 2 ? 4.5 : 14) : 12);
  const q = () => 0.5 + card.p[n.res] ** 2 * qc();
  const type = () => Math.round(card.p[n.type]);
  const nx = () => fx(card.p[n.cutoff], W), ny = () => (type() === 3 ? dy(0) : clamp(dy(stages() * 20 * Math.log10(q())), 6, PH - 6));
  let st = null;
  const cv = display(card, parent, W, Hh, (g, w) => {
    freqGrid(g, w, Hh);
    for (const db of [-48, -24, 0, 24]) { const y = Math.round(dy(db)) + 0.5; g.strokeStyle = db === 0 ? C.grid2 : C.grid; g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); }
    g.save(); g.beginPath(); g.rect(0, 0, w, PH); g.clip();
    spectrum(g, w, PH, card, 'pre', false); spectrum(g, w, PH, card, 'post', true);
    const S = sr(), fc = card.p[n.cutoff], ty = type(), Q = q(), sg = stages();
    const path = (c) => { g.beginPath(); for (let x = 0; x <= w; x += 2) { const y = dy(svfDb(ty, xf(x, w), c, Q, S, sg)); if (x) g.lineTo(x, y); else g.moveTo(x, y); } };
    // how far the envelope and the LFO push the cutoff
    const sweeps = [];
    if (n.env && Math.abs(card.p[n.env]) > 0.01) sweeps.push([fc * Math.pow(2, card.p[n.env] / 12), C.warn, 'env']);
    if (n.lfo && card.p[n.lfo] > 0.01) sweeps.push([fc * Math.pow(2, card.p[n.lfo] / 12), C.ok, 'lfo'], [fc * Math.pow(2, -card.p[n.lfo] / 12), C.ok, '']);
    for (const [c, col, lab] of sweeps) {
      const cc = clamp(c, 20, 20000); g.setLineDash([3, 4]); path(cc); g.strokeStyle = col + '99'; g.stroke(); g.setLineDash([]);
      if (lab) { g.fillStyle = col; g.fillText(lab, clamp(fx(cc, w) - 9, 2, w - 22), PH - 8); }
    }
    path(fc); g.lineTo(w, PH); g.lineTo(0, PH); g.closePath(); g.fillStyle = 'rgba(255,255,255,.06)'; g.fill();
    path(fc); g.strokeStyle = card.d.bypass || ty === 3 ? C.faint : '#fff'; g.lineWidth = 1.8; g.stroke(); g.lineWidth = 1;
    g.restore();
    const on = st.active || st.hover;
    dot(g, nx(), ny(), C.pink, !!on);
    g.fillStyle = on ? C.pink : C.faint; g.font = '11px system-ui';
    g.fillText(ty === 3 ? 'Filter off' : on ? `${fmtHz(fc)} · resonance ${Math.round(card.p[n.res] * 100)}%` : 'Drag the point: across = cutoff, up = resonance', 8, 11);
  }, { live: true });
  st = interact(card, cv, {
    handles: () => [{ key: 'fc', x: nx(), y: ny(), names: [n.cutoff, n.res] }],
    move: (hd, x, y) => {
      const Q = Math.pow(10, yd(y) / 20 / stages());
      return { [n.cutoff]: tidy(param(card, n.cutoff), xf(x, W)), [n.res]: +clamp(Math.sqrt(Math.max(0, Q - 0.5) / qc()), 0, 1).toFixed(3) };
    },
    dbl: () => ({ [n.cutoff]: param(card, n.cutoff).default, [n.res]: param(card, n.res).default }),
  });
  return cv;
}
function buildFilter(card, body) {
  filterView(card, body, 400, 176, { type: 'type', cutoff: 'cutoff', res: 'resonance', lfo: 'lfo_depth' });
  const r = row(body);
  seg(card, r, 'type', { icons: true });
  knob(card, r, 'cutoff'); knob(card, r, 'resonance'); knob(card, r, 'lfo_rate', { label: 'lfo rate' }); knob(card, r, 'lfo_depth', { label: 'lfo depth' });
}

// ------------------------------------------------------------------ dynamics
function compGr(p, db) {
  const over = db - p.threshold, knee = Math.max(0, p.knee), slope = 1 - 1 / Math.max(1, p.ratio);
  if (knee > 0 && Math.abs(over) * 2 <= knee) return slope * (over + knee / 2) ** 2 / (2 * knee);
  return over > 0 ? slope * over : 0;
}
/** Scrolling level history: input (filled), output (line), gain reduction (hanging from the top). */
function history(g, w, h, card, o) {
  const top = o.top, bot = o.bot, y = (db) => (top - clamp(db, bot, top)) / (top - bot) * h;
  for (let db = Math.ceil(bot / 12) * 12; db <= top; db += 12) { const yy = Math.round(y(db)) + 0.5; g.strokeStyle = db === 0 ? C.grid2 : C.grid; g.beginPath(); g.moveTo(0, yy); g.lineTo(w, yy); g.stroke(); g.fillStyle = C.faint; g.fillText(String(db), 3, yy - 6); }
  const hs = card.hist, N = 220, step = w / (N - 1), x = (i) => w - (hs.length - 1 - i) * step;
  const from = Math.max(0, hs.length - N);
  if (hs.length - from > 1) {
    g.beginPath(); g.moveTo(x(from), h); for (let i = from; i < hs.length; i++) g.lineTo(x(i), y(hs[i].in + (o.offset || 0))); g.lineTo(w, h); g.closePath(); g.fillStyle = 'rgba(143,139,181,.30)'; g.fill();
    g.beginPath(); for (let i = from; i < hs.length; i++) { const yy = y(hs[i].out); if (i === from) g.moveTo(x(i), yy); else g.lineTo(x(i), yy); } g.strokeStyle = C.cyan; g.lineWidth = 1.4; g.stroke(); g.lineWidth = 1;
    const gy = (gr) => Math.min(h * 0.6, gr / 24 * h * 0.6);
    g.beginPath(); g.moveTo(x(from), 0); for (let i = from; i < hs.length; i++) g.lineTo(x(i), gy(hs[i].gr)); g.lineTo(w, 0); g.closePath(); g.fillStyle = 'rgba(255,95,162,.55)'; g.fill();
  }
  return y;
}
function grText(g, w, card) {
  const gr = card.meter ? card.meter.gr : 0;
  g.textAlign = 'right'; g.fillStyle = gr > 0.05 ? C.pink : C.faint; g.font = '11px system-ui'; g.fillText(gr > 0.05 ? `−${gr.toFixed(1)} dB` : 'no reduction', w - 6, 11); g.textAlign = 'left'; g.font = MONO;
}
function buildCompressor(card, body) {
  const wrap = el('div', 'hrow'); body.appendChild(wrap);
  const N = 196, LO = -60, pad = 6, span = N - 2 * pad;
  const X = (db) => pad + (db - LO) / -LO * span, Y = (db) => N - pad - (clamp(db, LO, 0) - LO) / -LO * span;
  const xd = (x) => clamp(LO + (x - pad) / span * -LO, LO, 0), ydb = (y) => LO + (N - pad - y) / span * -LO;
  const out = (db) => db - compGr(card.p, db) + card.p.makeup;
  let st = null;
  const cv = display(card, wrap, N, N, (g) => {
    for (let db = LO; db <= 0; db += 12) { g.strokeStyle = C.grid; g.beginPath(); g.moveTo(X(db) + 0.5, pad); g.lineTo(X(db) + 0.5, N - pad); g.moveTo(pad, Y(db) + 0.5); g.lineTo(N - pad, Y(db) + 0.5); g.stroke(); }
    g.strokeStyle = C.grid2; g.setLineDash([3, 4]); g.beginPath(); g.moveTo(X(LO), Y(LO)); g.lineTo(X(0), Y(0)); g.stroke(); g.setLineDash([]);
    const tx = X(card.p.threshold); g.strokeStyle = C.warn + '88'; g.beginPath(); g.moveTo(tx + 0.5, pad); g.lineTo(tx + 0.5, N - pad); g.stroke();
    g.save(); g.beginPath(); g.rect(pad, pad, span, span); g.clip();
    g.beginPath(); for (let db = LO; db <= 0; db += 0.5) { if (db === LO) g.moveTo(X(db), Y(out(db))); else g.lineTo(X(db), Y(out(db))); }
    g.strokeStyle = card.d.bypass ? C.faint : '#fff'; g.lineWidth = 1.8; g.stroke(); g.lineWidth = 1;
    const m = card.meter, keyed = card.d.sidechain && H.S.project.tracks.find((x) => x.id === card.d.sidechain);
    if (keyed) { g.fillStyle = C.cyan; g.font = '11px system-ui'; g.fillText(`keyed by ${keyed.name}`, pad + 3, N - pad - 8); g.font = MONO; }
    // (with a sidechain the detector listens to the other track, whose level is not shown here)
    if (m && m.in > LO && !keyed) {
      // the level the detector sees right now, and where it comes out
      const o = m.in - m.gr + card.p.makeup;
      g.strokeStyle = C.cyan + '66'; g.beginPath(); g.moveTo(X(m.in), N - pad); g.lineTo(X(m.in), Y(o)); g.lineTo(pad, Y(o)); g.stroke();
      g.beginPath(); g.arc(X(m.in), Y(o), 4, 0, 7); g.fillStyle = C.cyan; g.fill();
    }
    g.restore();
    const on = st.active || st.hover;
    dot(g, tx, Y(out(card.p.threshold)), C.warn, on === 'thr'); dot(g, X(0), clamp(Y(out(0)), pad, N - pad), C.pink, on === 'ratio');
    g.fillStyle = on === 'ratio' ? C.pink : on ? C.warn : C.faint; g.font = '11px system-ui';
    g.fillText(on === 'ratio' ? `ratio ${trim(card.p.ratio, 1)}:1` : on ? `threshold ${trim(card.p.threshold, 1)} dB` : 'in → out', pad + 3, pad + 8);
  }, { live: true });
  cv.title = 'Transfer curve: level in (across) against level out (up).\nDrag the orange point for the threshold and the pink point for the ratio. The blue dot is the signal right now.';
  st = interact(card, cv, {
    handles: () => [{ key: 'ratio', x: X(0), y: clamp(Y(out(0)), pad, N - pad), names: ['ratio'], cursor: 'ns-resize' }, { key: 'thr', x: X(card.p.threshold), y: Y(out(card.p.threshold)), names: ['threshold'], cursor: 'ew-resize' }],
    move: (hd, x, y) => {
      if (hd.key === 'thr') return { threshold: +xd(x).toFixed(1) };
      const thr = Math.min(card.p.threshold, -1), slope = clamp((card.p.makeup - ydb(y)) / -thr, 0, 0.95);
      return { ratio: +clamp(1 / (1 - slope), 1, 20).toFixed(2) };
    },
    dbl: (hd) => (hd.key === 'thr' ? { threshold: param(card, 'threshold').default } : { ratio: param(card, 'ratio').default }),
  });
  const hv = display(card, wrap, 292, N, (g, w, h) => {
    const y = history(g, w, h, card, { top: 6, bot: -60 });
    const ty = Math.round(y(card.p.threshold)) + 0.5; g.strokeStyle = C.warn; g.setLineDash([4, 4]); g.beginPath(); g.moveTo(0, ty); g.lineTo(w, ty); g.stroke(); g.setLineDash([]);
    grText(g, w, card);
    if (!card.hist.length) { g.fillStyle = C.faint; g.font = '11px system-ui'; g.fillText('Play to see level in (grey), out (blue) and gain reduction (pink)', 30, h / 2); }
  }, { live: true });
  hv.title = 'The last few seconds: level going in (grey), level coming out (blue line), gain reduction (pink, from the top). Dashed line: threshold.';
  const r = row(body);
  for (const n of ['threshold', 'ratio', 'attack', 'release', 'knee', 'makeup', 'mix']) knob(card, r, n);
}
function buildLimiter(card, body) {
  const W = 340, Hh = 170, TOP = 12, BOT = -36;
  const Y = (db) => (TOP - clamp(db, BOT, TOP)) / (TOP - BOT) * Hh, yd = (y) => TOP - y / Hh * (TOP - BOT);
  let st = null;
  const cv = display(card, body, W, Hh, (g, w, h) => {
    history(g, w, h, card, { top: TOP, bot: BOT, offset: card.p.gain });
    const on = st.active || st.hover, cy = Math.round(Y(card.p.ceiling)) + 0.5;
    g.strokeStyle = C.err; g.lineWidth = on ? 2 : 1.2; g.beginPath(); g.moveTo(0, cy); g.lineTo(w, cy); g.stroke(); g.lineWidth = 1;
    dot(g, w - 12, cy, C.err, !!on);
    g.fillStyle = C.err; g.font = '11px system-ui'; g.fillText(`ceiling ${trim(card.p.ceiling, 1)} dB`, 34, cy - 9);
    grText(g, w - 20, card);
    if (!card.hist.length) { g.fillStyle = C.faint; g.fillText('Play to see the level pushed into the limiter and what it shaves off', 34, h - 14); }
  }, { live: true });
  cv.title = 'Grey: the level pushed into the limiter (input plus gain). Blue line: the output. Pink from the top: how much is taken off.\nDrag the red line to set the ceiling.';
  st = interact(card, cv, {
    handles: () => [{ key: 'ceil', x: W - 12, y: Y(card.p.ceiling), names: ['ceiling'], cursor: 'ns-resize' }],
    grab: (x, y) => (Math.abs(y - Y(card.p.ceiling)) < 7 ? { key: 'ceil', x, y: Y(card.p.ceiling), names: ['ceiling'], cursor: 'ns-resize' } : null),
    move: (hd, x, y) => ({ ceiling: +clamp(yd(y), -12, 0).toFixed(1) }),
    dbl: () => ({ ceiling: param(card, 'ceiling').default }),
  });
  const r = row(body);
  knob(card, r, 'gain'); knob(card, r, 'ceiling'); knob(card, r, 'release');
}
function buildSaturator(card, body) {
  const N = 170, shape = (mode, x) => (mode === 1 ? ((x = clamp(x, -1.5, 1.5)), x - x * x * x * (4 / 27)) : mode === 2 ? clamp(x, -1, 1) : mode === 3 ? (Math.tanh(x + 0.2) - Math.tanh(0.2)) * 1.05 : Math.tanh(x));
  const f = (x) => { const pre = Math.pow(10, card.p.drive / 20), post = Math.pow(10, card.p.output / 20) / Math.pow(Math.max(1, pre), 0.6); const wet = shape(Math.round(card.p.mode), x * pre) * post; return x * (1 - card.p.mix) + wet * card.p.mix; };
  const wrap = el('div', 'hrow'); body.appendChild(wrap);
  const P = (v) => N / 2 + v * (N / 2 - 8), Q = (v) => N / 2 - clamp(v, -1.15, 1.15) * (N / 2 - 8);
  const cv = display(card, wrap, N, N, (g) => {
    g.strokeStyle = C.grid; g.beginPath(); g.moveTo(N / 2 + 0.5, 0); g.lineTo(N / 2 + 0.5, N); g.moveTo(0, N / 2 + 0.5); g.lineTo(N, N / 2 + 0.5); g.stroke();
    g.strokeStyle = C.grid2; g.setLineDash([3, 4]); g.beginPath(); g.moveTo(P(-1), Q(-1)); g.lineTo(P(1), Q(1)); g.stroke(); g.setLineDash([]);
    const line = (a, b) => { g.beginPath(); for (let i = 0; i <= 80; i++) { const x = a + (b - a) * i / 80; if (i) g.lineTo(P(x), Q(f(x))); else g.moveTo(P(x), Q(f(x))); } };
    line(-1, 1); g.strokeStyle = card.d.bypass ? C.faint : '#fff'; g.lineWidth = 1.6; g.stroke();
    // the part of the curve the signal is reaching right now
    const lvl = card.meter ? Math.min(1, Math.pow(10, card.meter.in / 20)) : 0;
    if (lvl > 0.003) { line(-lvl, lvl); g.strokeStyle = C.pink; g.lineWidth = 3; g.stroke(); }
    g.lineWidth = 1; g.fillStyle = C.faint; g.font = '11px system-ui'; g.fillText('in → out', 6, 11);
  }, { live: true });
  cv.title = 'What goes in (across) against what comes out (up). The pink part is where the signal is right now.\nDrag up or down to change the drive.';
  interact(card, cv, { handles: () => [], grab: (x, y) => ({ key: 'drive', x, y, names: ['drive'], cursor: 'ns-resize' }), move: (hd, x, y, e, d) => ({ drive: +clamp(d.start.drive + (d.y0 - y) / 4, 0, 36).toFixed(1) }) });
  display(card, wrap, 190, N, (g, w, h) => {
    g.strokeStyle = C.grid; g.beginPath(); g.moveTo(0, h / 2 + 0.5); g.lineTo(w, h / 2 + 0.5); g.stroke();
    const amp = h / 2 - 14, wave = (fn, col, lw) => { g.beginPath(); for (let x = 0; x <= w; x++) { const y = h / 2 - clamp(fn(Math.sin(x / w * 4 * Math.PI) * 0.9), -1.15, 1.15) * amp; if (x) g.lineTo(x, y); else g.moveTo(x, y); } g.strokeStyle = col; g.lineWidth = lw; g.stroke(); g.lineWidth = 1; };
    wave((x) => x, C.grid2, 1); wave(f, card.d.bypass ? C.faint : C.cyan, 1.6);
    g.fillStyle = C.faint; g.font = '11px system-ui'; g.fillText('a loud sine, before and after', 6, 11);
  });
  const r = row(body);
  seg(card, r, 'mode'); knob(card, r, 'drive'); knob(card, r, 'mix'); knob(card, r, 'output');
}

// ------------------------------------------------------------ time effects
function buildReverb(card, body) {
  const W = 440, Hh = 160, L = 10, B = Hh - 16, T = 14;
  let scale = 0; // seconds across the display; frozen while dragging so the point follows the pointer
  const total = () => card.p.predelay / 1000 + card.p.decay;
  const span = () => scale || Math.max(1, total() * 1.3);
  const X = (t) => L + t / span() * (W - L - 10);
  let st = null;
  const cv = display(card, body, W, Hh, (g, w) => {
    if (!st.active) scale = 0;
    const sp = span(), pd = card.p.predelay / 1000, dec = card.p.decay;
    const tick = sp > 12 ? 4 : sp > 6 ? 2 : sp > 2.5 ? 1 : 0.5;
    for (let t = 0; t <= sp; t += tick) { const x = Math.round(X(t)) + 0.5; g.strokeStyle = C.grid; g.beginPath(); g.moveTo(x, T); g.lineTo(x, B); g.stroke(); g.fillStyle = C.faint; g.fillText(trim(t, 1) + ' s', x + 3, Hh - 6); }
    g.strokeStyle = C.grid2; g.beginPath(); g.moveTo(L, B + 0.5); g.lineTo(w, B + 0.5); g.stroke();
    // the dry hit, then the tail: low frequencies (outline) outlast highs (fill) as damping rises
    g.fillStyle = C.text; g.fillRect(X(0) - 1, T, 2, B - T);
    const env = (t, d) => Math.pow(10, -3 * t / d), hf = dec * (1 - 0.75 * card.p.damping);
    const shape = (d) => { g.beginPath(); g.moveTo(X(pd), B); for (let x = X(pd); x <= w; x += 2) { const t = (x - X(pd)) / (W - L - 10) * sp; g.lineTo(x, B - env(t, d) * (B - T) * 0.92); } g.lineTo(w, B); g.closePath(); };
    const col = card.d.bypass ? C.faint : C.cyan;
    shape(hf); g.globalAlpha = 0.15 + 0.5 * card.p.mix; g.fillStyle = col; g.fill(); g.globalAlpha = 1;
    // reflections: denser in a small room, sparser and later in a large one
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const n = Math.round(90 - 50 * card.p.size); g.strokeStyle = col; g.globalAlpha = 0.5; g.beginPath();
    for (let i = 0; i < n; i++) { const t = Math.pow(rnd(), 1.2 + card.p.size) * dec * 0.9; const a = env(t, hf) * (0.35 + 0.65 * rnd()); const x = Math.round(X(pd + t)) + 0.5; if (x < w) { g.moveTo(x, B); g.lineTo(x, B - a * (B - T) * 0.92); } }
    g.stroke(); g.globalAlpha = 1;
    shape(dec); g.strokeStyle = col; g.lineWidth = 1.5; g.stroke(); g.lineWidth = 1;
    const on = st.active || st.hover;
    dot(g, X(pd), B, C.warn, on === 'pre'); dot(g, Math.min(w - 8, X(pd + dec)), B, C.pink, on === 'dec');
    g.fillStyle = on === 'pre' ? C.warn : on ? C.pink : C.faint; g.font = '11px system-ui';
    g.fillText(on === 'pre' ? `pre-delay ${trim(card.p.predelay, 0)} ms` : on ? `decay ${trim(dec, 2)} s` : 'Drag the orange point for pre-delay, the pink one for decay time', L + 8, 9);
  });
  st = interact(card, cv, {
    handles: () => [{ key: 'dec', x: Math.min(W - 8, X(total())), y: B, names: ['decay'], cursor: 'ew-resize' }, { key: 'pre', x: X(card.p.predelay / 1000), y: B, names: ['predelay'], cursor: 'ew-resize' }],
    move: (hd, x) => {
      if (!scale) scale = span();
      const t = (x - L) / (W - L - 10) * scale;
      return hd.key === 'pre' ? { predelay: +clamp(t * 1000, 0, 200).toFixed(0) } : { decay: +clamp(t - card.p.predelay / 1000, 0.1, 20).toFixed(2) };
    },
    dbl: (hd) => (hd.key === 'pre' ? { predelay: param(card, 'predelay').default } : { decay: param(card, 'decay').default }),
  });
  const r = row(body);
  for (const [n, l] of [['size'], ['decay'], ['predelay', 'pre-delay'], ['damping'], ['low_cut', 'low cut'], ['width'], ['modulation', 'mod'], ['mix']]) knob(card, r, n, { label: l });
}
const SYNC_BEATS = { off: 0, '1/16': 0.25, '1/8t': 1 / 3, '1/8': 0.5, '1/8.': 0.75, '1/4': 1, '1/4.': 1.5, '1/2': 2, '3/16': 0.75 };
function buildDelay(card, body) {
  const W = 430, Hh = 168, L = 8, PW = W - 16, BAND = 18, MID = (Hh - BAND - 12) / 2 + 2, AMP = MID - 12, BEATS = 8;
  const opts = param(card, 'sync').options;
  const synced = () => Math.round(card.p.sync) !== 0;
  const beats = () => (synced() ? SYNC_BEATS[opts[Math.round(card.p.sync)]] ?? 1 : card.p.time_ms / 1000 * H.S.project.tempo / 60);
  const X = (b) => L + b / BEATS * PW;
  const by = Hh - BAND + 3, bx = (f) => L + Math.log(f / 20) / Math.log(1000) * PW, bf = (x) => 20 * Math.pow(1000, clamp((x - L) / PW, 0, 1));
  let st = null;
  const cv = display(card, body, W, Hh, (g) => {
    const T = beats(), fb = card.p.feedback, pp = card.p.ping_pong >= 0.5, col = card.d.bypass ? C.faint : C.cyan;
    for (let b = 0; b <= BEATS; b++) { const x = Math.round(X(b)) + 0.5; g.strokeStyle = b % 4 === 0 ? C.grid2 : C.grid; g.beginPath(); g.moveTo(x, 12); g.lineTo(x, 2 * MID - 12); g.stroke(); }
    g.strokeStyle = C.grid2; g.beginPath(); g.moveTo(L, MID + 0.5); g.lineTo(W - 8, MID + 0.5); g.stroke();
    g.fillStyle = C.faint; g.fillText('L', W - 14, MID - AMP + 4); g.fillText('R', W - 14, MID + AMP - 4);
    g.fillStyle = C.text; g.fillRect(X(0) - 1.5, MID - AMP, 3, 2 * AMP);
    for (let k = 1, a = 1; k <= 64 && a > 0.015 && k * T <= BEATS; k++, a *= fb) {
      const x = X(k * T), hgt = a * AMP, left = !pp || k % 2 === 1, right = !pp || k % 2 === 0;
      // repeats lose highs and lows in the feedback path, so they are drawn dimmer each time
      g.globalAlpha = (0.35 + 0.65 * Math.pow(0.8, k - 1)) * (0.4 + 0.6 * card.p.mix); g.fillStyle = col;
      if (left) g.fillRect(x - 2, MID - hgt, 4, hgt); if (right) g.fillRect(x - 2, MID, 4, hgt);
    }
    g.globalAlpha = 1;
    const on = st.active || st.hover;
    dot(g, X(T), MID - AMP, C.pink, on === 'time');
    if (2 * T <= BEATS) dot(g, X(2 * T), pp ? MID + fb * AMP : MID - fb * AMP, C.warn, on === 'fb');
    // the band that survives in the repeats
    g.fillStyle = C.grid; g.fillRect(L, by, PW, 8); g.fillStyle = col + '88'; g.fillRect(bx(card.p.low_cut), by, Math.max(2, bx(card.p.high_cut) - bx(card.p.low_cut)), 8);
    dot(g, bx(card.p.low_cut), by + 4, C.ok, on === 'lc', 4); dot(g, bx(card.p.high_cut), by + 4, C.ok, on === 'hc', 4);
    g.font = '11px system-ui'; g.fillStyle = on === 'fb' ? C.warn : on === 'lc' || on === 'hc' ? C.ok : on ? C.pink : C.faint;
    const time = synced() ? `${opts[Math.round(card.p.sync)]} note` : `${trim(card.p.time_ms, 0)} ms`;
    g.fillText(on === 'fb' ? `feedback ${Math.round(fb * 100)}%` : on === 'lc' || on === 'hc' ? `repeats keep ${fmtHz(card.p.low_cut)} – ${fmtHz(card.p.high_cut)}` : on ? `time ${time}` : `${time} · two bars shown · drag the first echo for time, the second for feedback`, L + 8, 7);
  });
  st = interact(card, cv, {
    handles: () => {
      const T = beats(), pp = card.p.ping_pong >= 0.5, hs = [{ key: 'time', x: X(T), y: MID - AMP, names: ['sync', 'time_ms'], cursor: 'ew-resize' }];
      if (2 * T <= BEATS) hs.push({ key: 'fb', x: X(2 * T), y: pp ? MID + card.p.feedback * AMP : MID - card.p.feedback * AMP, names: ['feedback'], cursor: 'ns-resize' });
      hs.push({ key: 'lc', x: bx(card.p.low_cut), y: by + 4, names: ['low_cut'], cursor: 'ew-resize', r: 9 }, { key: 'hc', x: bx(card.p.high_cut), y: by + 4, names: ['high_cut'], cursor: 'ew-resize', r: 9 });
      return hs;
    },
    move: (hd, x, y) => {
      if (hd.key === 'fb') return { feedback: +clamp(Math.abs(y - MID) / AMP, 0, 0.95).toFixed(2) };
      if (hd.key === 'lc') return { low_cut: tidy(param(card, 'low_cut'), Math.min(bf(x), card.p.high_cut)) };
      if (hd.key === 'hc') return { high_cut: tidy(param(card, 'high_cut'), Math.max(bf(x), card.p.low_cut)) };
      const b = clamp((x - L) / PW * BEATS, 0.02, BEATS);
      if (!synced()) return { time_ms: +clamp(b * 60 / H.S.project.tempo * 1000, 1, 2000).toFixed(0) };
      // snap to the nearest note value
      let best = 1; for (let i = 1; i < opts.length; i++) if (Math.abs((SYNC_BEATS[opts[i]] ?? 9) - b) < Math.abs((SYNC_BEATS[opts[best]] ?? 9) - b) - 1e-9) best = i;
      return { sync: best };
    },
  });
  const r = row(body);
  const col = el('div', 'vcol'); r.appendChild(col);
  seg(card, col, 'sync'); toggle(card, col, 'ping_pong', 'Ping-pong');
  knob(card, r, 'time_ms', { label: 'time (free)' }); knob(card, r, 'feedback'); knob(card, r, 'low_cut', { label: 'low cut' }); knob(card, r, 'high_cut', { label: 'high cut' }); knob(card, r, 'mix');
  card.widgets.push({ names: ['sync'], sync: () => body.querySelector('[data-param="time_ms"]').classList.toggle('off', synced()) });
  card.widgets[card.widgets.length - 1].sync();
}
function buildChorus(card, body) {
  const t0 = performance.now();
  display(card, body, 250, 130, (g, w, h) => {
    // delay time of the three voices over time; they chase each other a third of a cycle apart
    const ph0 = ((performance.now() - t0) / 1000 * card.p.rate) % 1, mid = h / 2 + 4, amp = (h / 2 - 16) * card.p.depth, cols = [C.cyan, C.pink, C.ok];
    g.strokeStyle = C.grid2; g.beginPath(); g.moveTo(0, mid + 0.5); g.lineTo(w, mid + 0.5); g.stroke();
    for (let k = 0; k < 3; k++) {
      const y = (x) => mid - Math.sin(2 * Math.PI * (ph0 + k / 3 - (w - x) / w * 1.5)) * amp;
      g.beginPath(); for (let x = 0; x <= w - 14; x += 2) { if (x) g.lineTo(x, y(x)); else g.moveTo(x, y(x)); }
      g.strokeStyle = card.d.bypass ? C.faint : cols[k]; g.globalAlpha = 0.35 + 0.65 * card.p.mix; g.lineWidth = 1.5; g.stroke(); g.globalAlpha = 1; g.lineWidth = 1;
      dot(g, w - 12, y(w - 12), card.d.bypass ? C.faint : cols[k], false, 3.5);
    }
    g.fillStyle = C.faint; g.font = '11px system-ui'; g.fillText(`3 voices · 12 ± ${trim(card.p.depth * 6, 1)} ms`, 6, 10);
  }, { anim: true }).title = 'Each line is one chorus voice: its delay time drifting up and down. Depth sets how far, rate how fast.';
  const r = row(body); knob(card, r, 'rate'); knob(card, r, 'depth'); knob(card, r, 'mix');
}

// ------------------------------------------------------------ width and gain
function buildWidth(card, body) {
  const W = 250, Hh = 164, cx = W / 2, cy = 116, R = 96;
  const cv = display(card, body, W, Hh, (g) => {
    const col = card.d.bypass ? C.faint : C.cyan;
    g.strokeStyle = C.grid2; g.beginPath(); g.arc(cx, cy, R, Math.PI, 0); g.closePath(); g.stroke();
    g.strokeStyle = C.grid; g.beginPath(); for (const a of [45, 90, 135]) { g.moveTo(cx, cy); g.lineTo(cx - R * Math.cos(a * Math.PI / 180), cy - R * Math.sin(a * Math.PI / 180)); } g.stroke();
    g.fillStyle = C.faint; g.fillText('L', cx - R - 1, cy + 9); g.fillText('R', cx + R - 6, cy + 9); g.fillText('mono', cx - 12, cy - R - 7);
    // the fan opens with the width setting: shut = mono, quarter circle = unchanged, flat = extra wide
    const half = card.p.width / 2 * Math.PI / 2;
    g.beginPath(); g.moveTo(cx, cy); g.arc(cx, cy, R - 4, -Math.PI / 2 - half, -Math.PI / 2 + half); g.closePath(); g.fillStyle = col + '30'; g.fill(); g.strokeStyle = col; g.stroke();
    if (half < 0.01) { g.strokeStyle = col; g.lineWidth = 2; g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx, cy - R + 4); g.stroke(); g.lineWidth = 1; }
    const m = card.meter;
    if (m && m.out > -70) {
      // how wide the sound coming out actually is
      card.wsm = (card.wsm ?? 0) + (Math.atan2(Math.sqrt(m.side), Math.sqrt(Math.max(0, 1 - m.side))) - (card.wsm ?? 0)) * 0.2;
      g.beginPath(); g.moveTo(cx, cy); g.arc(cx, cy, R * 0.72, -Math.PI / 2 - card.wsm, -Math.PI / 2 + card.wsm); g.closePath(); g.fillStyle = 'rgba(255,95,162,.45)'; g.fill();
    }
    if (card.p.bass_mono > 10) { g.fillStyle = C.warn; g.fillRect(cx - 2, cy - 30, 4, 30); g.fillText(`mono below ${fmtHz(card.p.bass_mono)}`, cx + 8, cy - 10); }
    // phase correlation: +1 mono, 0 wide, below 0 parts cancel when summed to mono
    const y = Hh - 22, x0 = 26, x1 = W - 26; g.fillStyle = C.grid; g.fillRect(x0, y, x1 - x0, 6); g.fillStyle = C.err + '55'; g.fillRect(x0, y, (x1 - x0) / 2, 6);
    g.fillStyle = C.faint; g.fillText('−1', 6, y + 3); g.fillText('+1', x1 + 5, y + 3); g.fillText('correlation', x0, y + 15);
    if (m && m.out > -70) { card.csm = (card.csm ?? 1) + (m.corr - (card.csm ?? 1)) * 0.2; g.fillStyle = card.csm < 0 ? C.err : C.ok; g.fillRect(x0 + (card.csm + 1) / 2 * (x1 - x0) - 2, y - 3, 4, 12); }
    g.fillStyle = C.faint; g.font = '11px system-ui'; g.fillText(`width ${Math.round(card.p.width * 100)}%`, 6, 10);
  }, { live: true });
  cv.title = 'Blue fan: the width setting (drag left or right). Pink: how wide the output really is.\nCorrelation below zero means parts of the sound cancel on a mono speaker.';
  interact(card, cv, { handles: () => [], grab: (x, y) => (y < cy + 6 ? { key: 'w', x, y, names: ['width'], cursor: 'ew-resize' } : null), move: (hd, x, y, e, d) => ({ width: +clamp(d.start.width + (x - d.x0) / 70, 0, 2).toFixed(2) }), dbl: () => ({ width: 1 }) });
  const r = row(body); knob(card, r, 'width'); knob(card, r, 'bass_mono', { label: 'bass mono', fmt: (v) => (v <= 10 ? 'off' : fmtHz(v)) });
}
function meterPair(card, parent, hgt) {
  return display(card, parent, 46, hgt, (g, w, h) => {
    const m = card.meter, y = (db) => 6 + (6 - clamp(db, -60, 6)) / 66 * (h - 20);
    card.msm = card.msm || [-120, -120];
    [m ? m.in : -120, m ? m.out : -120].forEach((db, i) => {
      card.msm[i] = db > card.msm[i] ? db : card.msm[i] - 1.2;
      const x = 6 + i * 20, v = card.msm[i];
      g.fillStyle = C.grid; g.fillRect(x, 6, 12, h - 20);
      if (v > -60) { g.fillStyle = v > 0 ? C.err : v > -6 ? C.warn : i ? C.cyan : C.dim; g.fillRect(x, y(v), 12, h - 14 - y(v)); }
      g.fillStyle = C.faint; g.fillText(i ? 'out' : 'in', x - 1, h - 6);
    });
    g.strokeStyle = C.bg; g.beginPath(); g.moveTo(4, y(0) + 0.5); g.lineTo(w - 4, y(0) + 0.5); g.stroke();
  }, { live: true });
}
function buildGain(card, body) {
  const wrap = el('div', 'hrow'); body.appendChild(wrap);
  knob(card, wrap, 'gain', { big: true });
  meterPair(card, wrap, 120).title = 'Peak level before and after this device';
}

// -------------------------------------------------------------- instruments
/** Envelope you shape by dragging its corners. `n` = [attack, decay, sustain, release] names. */
function adsrView(card, parent, n, W, Hh, col) {
  const [A, D, Su, R] = n.map((x) => param(card, x));
  const x0 = 8, top = 16, bot = Hh - 8, segW = (W - 16) * 0.27, hold = (W - 16) * 0.19;
  const tw = (p) => segW * Math.cbrt(clamp(card.p[p.name] / p.max, 0, 1)), tv = (p, px) => +(p.max * clamp(px / segW, 0, 1) ** 3).toPrecision(3);
  const pts = () => { const a = x0 + tw(A), d = a + tw(D), sy = bot - card.p[Su.name] * (bot - top), s = d + hold, r = s + tw(R); return { a, d, sy, s, r }; };
  let st = null;
  const box = el('div', 'env'); parent.appendChild(box);
  const cv = display(card, box, W, Hh, (g) => {
    const p = pts(), c = card.d.bypass ? C.faint : col;
    g.strokeStyle = C.grid; g.beginPath(); for (const x of [p.a, p.d, p.s]) { g.moveTo(Math.round(x) + 0.5, top); g.lineTo(Math.round(x) + 0.5, bot); } g.stroke();
    const path = () => {
      g.beginPath(); g.moveTo(x0, bot); g.lineTo(p.a, top);
      for (let i = 1; i <= 16; i++) { const t = i / 16; g.lineTo(p.a + (p.d - p.a) * t, p.sy + (top - p.sy) * Math.exp(-4.6 * t)); }
      g.lineTo(p.d, p.sy); g.lineTo(p.s, p.sy);
      for (let i = 1; i <= 16; i++) { const t = i / 16; g.lineTo(p.s + (p.r - p.s) * t, bot - (bot - p.sy) * Math.exp(-4.6 * t)); }
      g.lineTo(p.r, bot);
    };
    path(); g.closePath(); g.fillStyle = c + '2a'; g.fill(); path(); g.strokeStyle = c; g.lineWidth = 1.6; g.stroke(); g.lineWidth = 1;
    const on = st.active || st.hover;
    dot(g, p.a, top, c, on === 'a', 4); dot(g, p.d, p.sy, c, on === 'd', 4); dot(g, p.r, bot, c, on === 'r', 4);
    g.fillStyle = on ? c : C.faint; g.font = '11px system-ui';
    g.fillText(on === 'a' ? `attack ${fmtVal(A, card.p[A.name])}` : on === 'd' ? `decay ${fmtVal(D, card.p[D.name])} · sustain ${fmtVal(Su, card.p[Su.name])}` : on === 'r' ? `release ${fmtVal(R, card.p[R.name])}` : 'note on', x0, 7);
    if (!on) g.fillText('off', p.s - 8, 7);
  });
  cv.title = 'Drag the corners: attack time, decay time and sustain level, release time.';
  st = interact(card, cv, {
    handles: () => { const p = pts(); return [{ key: 'd', x: p.d, y: p.sy, names: [D.name, Su.name] }, { key: 'a', x: p.a, y: top, names: [A.name], cursor: 'ew-resize' }, { key: 'r', x: p.r, y: bot, names: [R.name], cursor: 'ew-resize' }]; },
    move: (hd, x, y) => {
      const p = pts();
      if (hd.key === 'a') return { [A.name]: tv(A, x - x0) };
      if (hd.key === 'r') return { [R.name]: tv(R, x - p.s) };
      return { [D.name]: tv(D, x - p.a), [Su.name]: +clamp((bot - y) / (bot - top), 0, 1).toFixed(2) };
    },
  });
  const r = row(box, 'minis');
  n.forEach((x, i) => knob(card, r, x, { mini: true, label: 'ADSR'[i], color: col }));
}
function oscView(card, parent, i) {
  const wave = (t, ph, pw) => (t === 1 ? (ph < pw ? 1 : -1) : t === 2 ? 1 - 4 * Math.abs(ph - 0.5) : t === 3 ? Math.sin(2 * Math.PI * ph) : 2 * ph - 1);
  display(card, parent, 96, 52, (g, w, h) => {
    const t = Math.round(card.p[`osc${i}_wave`]), lvl = card.p[`osc${i}_level`], pw = card.p.pulse_width;
    g.strokeStyle = C.grid; g.beginPath(); g.moveTo(0, h / 2 + 0.5); g.lineTo(w, h / 2 + 0.5); g.stroke();
    g.beginPath(); for (let x = 0; x <= w; x++) { const ph = (x / w * 2) % 1; const y = h / 2 - wave(t, ph, pw) * (h / 2 - 7) * (0.25 + 0.75 * lvl); if (x) g.lineTo(x, y); else g.moveTo(x, y); }
    g.strokeStyle = lvl > 0 ? (i === 1 ? C.cyan : C.pink) : C.faint; g.lineWidth = 1.5; g.stroke(); g.lineWidth = 1;
    if (lvl <= 0) { g.fillStyle = C.faint; g.fillText('off', 4, 8); }
  });
}
function buildSynth(card, body) {
  const top = el('div', 'hrow'); body.appendChild(top);
  for (const i of [1, 2]) {
    const s = section(top, `Oscillator ${i}`);
    const r = row(s);
    const c = el('div', 'vcol'); r.appendChild(c);
    oscView(card, c, i); seg(card, c, `osc${i}_wave`, { icons: true });
    knob(card, r, `osc${i}_octave`, { label: 'octave' }); knob(card, r, `osc${i}_semi`, { label: 'semi' }); knob(card, r, `osc${i}_fine`, { label: 'fine' }); knob(card, r, `osc${i}_level`, { label: 'level', color: i === 1 ? C.cyan : C.pink });
  }
  let s = section(top, 'Mix'); let r = row(s);
  knob(card, r, 'pulse_width', { label: 'pulse width' }); knob(card, r, 'sub_level', { label: 'sub' }); knob(card, r, 'noise_level', { label: 'noise' });
  s = section(top, 'Unison'); r = row(s);
  knob(card, r, 'unison', { label: 'voices' }); knob(card, r, 'detune'); knob(card, r, 'spread');
  s = section(top, 'Output'); r = row(s);
  knob(card, r, 'glide'); knob(card, r, 'vel_sens', { label: 'velocity' }); knob(card, r, 'level');
  toggle(card, r, 'mono', 'Mono');

  const bot = el('div', 'hrow'); body.appendChild(bot);
  s = section(bot, 'Filter'); const fr = el('div', 'hrow'); s.appendChild(fr);
  filterView(card, fr, 300, 150, { type: 'filter_type', cutoff: 'cutoff', res: 'resonance', slope: 'filter_slope', env: 'env_amount', lfo: 'lfo_cutoff' });
  const fc = el('div', 'vcol'); fr.appendChild(fc);
  const segs = el('div', 'hrow tight'); fc.appendChild(segs);
  seg(card, segs, 'filter_type', { icons: true }); seg(card, segs, 'filter_slope', { labels: ['12 dB', '24 dB'] });
  r = row(fc); knob(card, r, 'cutoff'); knob(card, r, 'resonance'); knob(card, r, 'env_amount', { label: 'envelope', color: C.warn }); knob(card, r, 'key_track', { label: 'key track' });
  s = section(bot, 'Amp envelope'); adsrView(card, s, ['attack', 'decay', 'sustain', 'release'], 210, 106, C.cyan);
  s = section(bot, 'Filter envelope'); adsrView(card, s, ['f_attack', 'f_decay', 'f_sustain', 'f_release'], 210, 106, C.warn);
  s = section(bot, 'LFO'); r = row(s, 'wrap2');
  knob(card, r, 'lfo_rate', { label: 'rate' }); knob(card, r, 'lfo_pitch', { label: '→ pitch' }); knob(card, r, 'lfo_cutoff', { label: '→ cutoff', color: C.ok }); knob(card, r, 'lfo_pw', { label: '→ pulse w.' });
}
const PADS = [
  [49, 'Crash', ['cymbal_level']], [51, 'Ride', ['cymbal_level']], [46, 'Open hat', ['ohat_decay', 'hat_level']], [42, 'Hat', ['hat_decay', 'hat_level']],
  [48, 'Tom hi', ['tom_tune', 'tom_decay', 'tom_level']], [45, 'Tom mid', ['tom_tune', 'tom_decay', 'tom_level']], [41, 'Tom lo', ['tom_tune', 'tom_decay', 'tom_level']], [56, 'Cowbell', ['perc_level']],
  [36, 'Kick', ['kick_tune', 'kick_decay', 'kick_punch', 'kick_level']], [38, 'Snare', ['snare_tune', 'snare_decay', 'snare_noise', 'snare_level']], [39, 'Clap', ['clap_decay', 'clap_level']], [37, 'Rim', ['perc_level']],
];
const padSel = {}; // last pad chosen per device, kept across redraws
function buildDrums(card, body) {
  const wrap = el('div', 'hrow'); body.appendChild(wrap);
  const grid = el('div', 'pads'); wrap.appendChild(grid);
  const side = el('div', 'vcol padside'); wrap.appendChild(side);
  const title = el('div', 'sec-t'); side.appendChild(title);
  const groups = new Map();
  const shared = { cymbal_level: 'crash and ride', hat_level: 'both hats', tom_tune: 'all toms', tom_decay: 'all toms', tom_level: 'all toms', perc_level: 'rim and cowbell' };
  const show = (pitch) => {
    padSel[card.id] = pitch;
    const pad = PADS.find((p) => p[0] === pitch) || PADS[8];
    title.textContent = pad[1];
    grid.querySelectorAll('button').forEach((b) => b.classList.toggle('on', +b.dataset.pitch === pad[0]));
    for (const [k, g] of groups) g.classList.toggle('hidden', k !== pad[0]);
  };
  for (const [pitch, name, names] of PADS) {
    const b = el('button', 'pad', `<b>${name}</b><small>${pitchName(pitch)}</small>`); b.dataset.pitch = pitch; b.title = `Play ${name} and show its controls`;
    b.onpointerdown = () => { H.audition(card.t.id, pitch, 110, 200); show(pitch); b.classList.add('hit'); setTimeout(() => b.classList.remove('hit'), 140); };
    grid.appendChild(b);
    const g = row(side, 'hidden'); groups.set(pitch, g);
    for (const n of names) knob(card, g, n, { label: n.replace(/^[a-z]+_/, '') + (shared[n] ? ' ·' : '') }).title += shared[n] ? `\nShared by ${shared[n]}.` : '';
  }
  const out = row(side, 'padout'); knob(card, out, 'level', { label: 'kit level' });
  side.appendChild(el('div', 'dim small', 'A dot after a name means the control is shared with the neighbouring drums.'));
  show(padSel[card.id] ?? 36);
}
const peakCache = {};
function drawZones(g, w, h, zones) {
  const kx = (k) => (clamp(k, 12, 109) - 12) / 97 * w, vy = (v) => h - 12 - (v / 127) * (h - 14);
  for (const z of zones) {
    const x0 = kx(z.lo), x1 = kx(z.hi + 1), y0 = vy(z.vel_hi), y1 = vy(z.vel_lo - 1);
    g.fillStyle = `hsla(${(z.root * 29 + (z.vel_lo > 1 ? 40 : 0)) % 360}, 70%, 60%, .45)`; g.fillRect(x0 + 0.5, y0 + 0.5, Math.max(1, x1 - x0 - 1), Math.max(1, y1 - y0 - 1));
    const rx = (kx(z.root) + kx(z.root + 1)) / 2; g.fillStyle = '#fff'; g.fillRect(rx - 0.5, y0 + 1, 1, y1 - y0 - 2);
  }
  g.fillStyle = C.faint; g.font = '9px ui-monospace, monospace'; g.textBaseline = 'alphabetic';
  for (let c = 12; c <= 108; c += 12) { g.fillRect(kx(c), h - 11, 1, 3); g.fillText('C' + (c / 12 - 1), kx(c) + 2, h - 2); }
}
function buildSampler(card, body) {
  const d = card.d, zones = d.zones || [];
  const wrap = el('div', 'hrow'); body.appendChild(wrap);
  const left = el('div', 'vcol'); wrap.appendChild(left);
  const cv = display(card, left, 330, 106, (g, w, h) => {
    if (zones.length) { drawZones(g, w, h, zones); return; }
    const pk = d.sample ? peakCache[d.sample] : null;
    g.strokeStyle = C.grid2; g.beginPath(); g.moveTo(0, h / 2 + 0.5); g.lineTo(w, h / 2 + 0.5); g.stroke();
    g.font = '11px system-ui'; g.fillStyle = C.faint;
    if (!d.sample) { g.fillText('No sample yet. Set one with a command, or map a folder of WAV files.', 10, h / 2 - 12); return; }
    if (pk && pk.peaks?.length) {
      g.fillStyle = card.d.bypass ? C.faint : C.cyan;
      for (let x = 0; x < w; x++) { const a = Math.floor(x / w * pk.peaks.length), b = Math.max(a + 1, Math.floor((x + 1) / w * pk.peaks.length)); let v = 0; for (let i = a; i < b; i++) v = Math.max(v, pk.peaks[i]); g.fillRect(x, h / 2 - v * (h / 2 - 6), 1, Math.max(1, v * (h - 12))); }
      g.fillStyle = C.faint; g.fillText(`${trim(pk.seconds, 2)} s`, w - 44, 10);
    }
    g.fillStyle = C.dim; g.fillText(d.sample.split('/').pop(), 6, 10);
  });
  cv.title = zones.length ? 'Sample map: keys left to right (C0 to C8), velocity bottom to top. The white mark is each sample’s original note.' : 'The sample this instrument plays';
  if (d.sample && !zones.length && !peakCache[d.sample]) { peakCache[d.sample] = {}; H.api('/api/peaks?path=' + encodeURIComponent(d.sample)).then((pk) => { peakCache[d.sample] = pk; card.dirty = true; }).catch(() => {}); }
  const r = row(left);
  if (!zones.length) knob(card, r, 'root'); else r.appendChild(el('div', 'dim small padnote', `${zones.length} zones<br>each plays at its own note`));
  knob(card, r, 'tune'); knob(card, r, 'level'); toggle(card, r, 'one_shot', 'One-shot');
  const btns = el('div', 'vcol tight'); r.appendChild(btns);
  const map = el('button', 'btn small', 'Map folder…'); map.title = 'Build a key and velocity map from the WAV files in a project folder'; btns.appendChild(map);
  map.onclick = () => {
    const folder = prompt('Folder inside the project that holds the WAV files (for example samples/fm-piano).\nNote names and velocity layers are read from the file names (C3, F#2, vl2, pp…ff).', 'samples/fm-piano');
    if (!folder) return;
    const match = prompt('Only use files whose name contains (leave empty for all):', '');
    if (match === null) return;
    H.cmd({ cmd: 'set_device', device: d.id, zones: match ? { folder, match } : { folder } });
  };
  if (zones.length) { const clr = el('button', 'btn small', 'Clear map'); btns.appendChild(clr); clr.onclick = () => H.cmd({ cmd: 'set_device', device: d.id, zones: null }); }
  const s = section(wrap, 'Envelope'); adsrView(card, s, ['attack', 'decay', 'sustain', 'release'], 210, 106, C.cyan);
}
function buildGeneric(card, body) {
  const r = row(body, 'wrap');
  for (const p of card.spec.params) {
    if (p.options && p.options.length === 2 && p.options[0] === 'off') toggle(card, r, p.name, p.name.replace(/_/g, ' '));
    else if (p.options && p.options.length <= 6) { const c = el('div', 'vcol'); r.appendChild(c); c.appendChild(el('div', 'sec-t', H.esc(p.name.replace(/_/g, ' ')))); seg(card, c, p.name); }
    else if (p.options) {
      const sel = el('select'); sel.title = `${p.desc} (${p.name})`; sel.innerHTML = p.options.map((o, i) => `<option value="${i}">${H.esc(o)}</option>`).join('');
      sel.onchange = () => card.commit({ [p.name]: +sel.value });
      sel.ctx = () => paramMenu(card, [p.name]);
      card.widgets.push({ names: [p.name], sync: () => { sel.value = Math.round(card.p[p.name]); } }); sel.value = Math.round(card.p[p.name]); r.appendChild(sel);
    } else knob(card, r, p.name);
  }
}
const BUILD = { eq: buildEq, compressor: buildCompressor, limiter: buildLimiter, reverb: buildReverb, delay: buildDelay, chorus: buildChorus, saturator: buildSaturator, filter: buildFilter, width: buildWidth, gain: buildGain, synth: buildSynth, drums: buildDrums, sampler: buildSampler };

// ---------------------------------------------------------------------- rack
function makeCard(t, d, spec) {
  const card = { t, d, spec, id: d.id, p: {}, widgets: [], heroes: [], hold: new Set(), meter: null, hist: [], tg: null, sm: {}, lastProbe: 0, dirty: true };
  for (const p of spec.params) card.p[p.name] = d.params[p.name] ?? p.default;
  const saved = (n) => card.d.params[n] ?? param(card, n).default;
  card.refresh = (names) => { for (const w of card.widgets) if (w.names.some((n) => names.includes(n))) w.sync(); card.dirty = true; };
  card.begin = (names) => names.forEach((n) => card.hold.add(n));
  card.set = (vals) => { Object.assign(card.p, vals); H.send({ type: 'param', device: card.id, params: vals }); card.refresh(Object.keys(vals)); };
  card.end = async (names) => {
    const params = {}; for (const n of names) if (card.p[n] !== saved(n)) params[n] = card.p[n];
    if (Object.keys(params).length) {
      const res = await H.cmd({ cmd: 'set_device', device: card.id, params });
      // refused: put the running engine back to the saved values
      if (!res) H.send({ type: 'param', device: card.id, params: Object.fromEntries(names.map((n) => [n, saved(n)])) });
    }
    names.forEach((n) => card.hold.delete(n));
    card.update(card.d);
  };
  card.commit = (vals) => { const names = Object.keys(vals); card.begin(names); card.set(vals); return card.end(names); };
  card.update = (nd) => {
    card.d = nd; const changed = [];
    for (const p of spec.params) { const v = nd.params[p.name] ?? p.default; if (!card.hold.has(p.name) && card.p[p.name] !== v) { card.p[p.name] = v; changed.push(p.name); } }
    card.el.classList.toggle('bypassed', !!nd.bypass);
    const pw = card.el.querySelector('[data-a="bypass"]'); if (pw) { pw.classList.toggle('on', !nd.bypass); pw.textContent = nd.bypass ? 'Off' : 'On'; }
    card.refresh(changed);
  };

  const isInst = spec.instrument, fxIndex = isInst ? -1 : t.effects.indexOf(d);
  const others = H.S.project.tracks.filter((x) => x.id !== t.id && x.kind !== 'master');
  const c = el('div', `dev fx k-${d.kind.replace(/[^a-z0-9]/gi, '-')}` + (d.bypass ? ' bypassed' : '')); card.el = c; c.dataset.device = d.id;
  const head = el('h3', '', `<span class="title" title="${H.esc(spec.desc)}">${H.esc(TITLES[d.kind] || d.kind)}</span><span class="id">${H.esc(d.id)}</span>
    ${spec.presets.length ? `<select data-a="preset" title="Load a preset"><option value="">Preset…</option>${spec.presets.map((p) => `<option>${H.esc(p[0])}</option>`).join('')}</select>` : ''}
    ${d.kind === 'compressor' ? `<select data-a="sidechain" title="Duck this track from another track's signal"><option value="">Sidechain: none</option>${others.map((x) => `<option value="${H.esc(x.id)}" ${d.sidechain === x.id ? 'selected' : ''}>Key: ${H.esc(x.name)}</option>`).join('')}</select>` : ''}
    ${isInst ? '' : `<button class="btn small" data-a="left" title="Move earlier in the chain" ${fxIndex === 0 ? 'disabled' : ''}>◀</button><button class="btn small" data-a="right" title="Move later in the chain" ${fxIndex === t.effects.length - 1 ? 'disabled' : ''}>▶</button><button class="btn small ${d.bypass ? '' : 'on'}" data-a="bypass" title="Turn this device on or off">${d.bypass ? 'Off' : 'On'}</button><button class="btn small danger" data-a="remove" title="Remove this device">×</button>`}`);
  c.appendChild(head);
  const lvl = el('div', 'lvl', '<i></i>'); lvl.title = 'Output level of this device'; c.appendChild(lvl); card.lvl = lvl.firstChild;
  const body = el('div', 'body'); c.appendChild(body);
  (BUILD[d.kind] || buildGeneric)(card, body);
  head.addEventListener('click', (e) => {
    const a = e.target.dataset?.a; if (!a || e.target.tagName === 'SELECT') return;
    if (a === 'bypass') H.cmd({ cmd: 'set_device', device: d.id, bypass: !card.d.bypass });
    if (a === 'remove') H.cmd({ cmd: 'remove_device', device: d.id });
    if (a === 'left') H.cmd({ cmd: 'set_device', device: d.id, index: fxIndex - 1 });
    if (a === 'right') H.cmd({ cmd: 'set_device', device: d.id, index: fxIndex + 1 });
  });
  // right-click anywhere on an effect that is not one of its controls
  if (!isInst) c.ctx = () => ({ title: TITLES[d.kind] || d.kind, value: d.id, target: { kind: 'device', label: `${TITLES[d.kind] || d.kind} on ${t.name}`, track: t.id, device: d.id, type: d.kind }, items: [
    { label: card.d.bypass ? 'Turn on' : 'Turn off', run: () => H.cmd({ cmd: 'set_device', device: d.id, bypass: !card.d.bypass }) },
    { label: 'Move earlier in the chain', disabled: fxIndex === 0, run: () => H.cmd({ cmd: 'set_device', device: d.id, index: fxIndex - 1 }) },
    { label: 'Move later in the chain', disabled: fxIndex === t.effects.length - 1, run: () => H.cmd({ cmd: 'set_device', device: d.id, index: fxIndex + 1 }) },
    null, { label: 'Remove device', run: () => H.cmd({ cmd: 'remove_device', device: d.id }) },
  ] });
  head.addEventListener('change', (e) => {
    const a = e.target.dataset?.a;
    if (a === 'preset' && e.target.value) { H.cmd({ cmd: 'set_device', device: d.id, preset: e.target.value }); e.target.value = ''; }
    if (a === 'sidechain') H.cmd({ cmd: 'set_device', device: d.id, sidechain: e.target.value || null });
  });
  return card;
}

function addCard(t) {
  const S = H.S, esc = H.esc;
  const add = el('div', 'dev add');
  const buses = S.project.tracks.filter((x) => x.kind === 'bus' && x.id !== t.id);
  add.innerHTML = `<h3>Add effect</h3><div class="addgrid">${S.registry.devices.filter((s) => !s.instrument).map((s) => `<button class="btn small" data-kind="${esc(s.kind)}" title="${esc(s.desc)}">+ ${esc(s.kind.startsWith('clap:') ? s.kind.slice(5) : s.kind)}</button>`).join('')}</div>
    ${t.sends.length || buses.length ? `<h3 style="margin-top:8px">Sends</h3>${buses.map((b) => { const s = t.sends.find((s) => s.target === b.id); return `<label class="field">${esc(b.name)} <input type="range" data-send="${esc(b.id)}" min="-60" max="6" step="1" value="${s ? s.gain_db : -60}"> <span class="val">${s ? trim(s.gain_db, 1) + ' dB' : 'off'}</span></label>`; }).join('')}` : ''}`;
  add.addEventListener('click', (e) => { const k = e.target.dataset?.kind; if (k) H.cmd({ cmd: 'add_device', track: t.id, kind: k }); });
  add.querySelectorAll('input[data-send]').forEach((r) => {
    const bus = buses.find((b) => b.id === r.dataset.send), cur = t.sends.find((s) => s.target === r.dataset.send);
    r.parentNode.ctx = () => ({ title: `Send to ${bus.name}`, value: cur ? trim(cur.gain_db, 1) + ' dB' : 'off', items: [
      H.noAuto('Send levels are not automated; automate the volume of the bus instead'), null,
      { label: 'Set to 0 dB', disabled: cur?.gain_db === 0, run: () => H.cmd({ cmd: 'set_send', track: t.id, target: bus.id, gain_db: 0 }) },
      { label: 'Turn off', disabled: !cur, run: () => H.cmd({ cmd: 'remove_send', track: t.id, target: bus.id }) },
    ] });
    r.onpointerdown = (e) => { if (e.button === 0) sendBusy = true; };
    r.oninput = () => { r.nextElementSibling.textContent = +r.value <= -60 ? 'off' : r.value + ' dB'; };
    r.onchange = () => { sendBusy = false; if (+r.value <= -60) { if (t.sends.some((s) => s.target === r.dataset.send)) H.cmd({ cmd: 'remove_send', track: t.id, target: r.dataset.send }); } else H.cmd({ cmd: 'set_send', track: t.id, target: r.dataset.send, gain_db: +r.value }); };
  });
  return add;
}

/** Draw the selected track's devices into `box`, rebuilding only when the chain itself changed. */
export function render(box, t) {
  const S = H.S;
  if (!t || !S.registry) { box.innerHTML = '<p class="dim">Select a track.</p>'; cards.clear(); structKey = ''; subscribe(); return; }
  const devs = [...(t.instrument ? [t.instrument] : []), ...t.effects];
  const key = JSON.stringify([t.id, devs.map((d) => [d.id, d.kind, d.sidechain, d.sample, d.zones?.length || 0]), t.sends, t.automation.map((l) => l.target), S.project.tracks.map((x) => [x.id, x.name, x.kind]), S.project.sample_rate]);
  if (key === structKey && box.firstChild) { for (const d of devs) { const card = cards.get(d.id); if (card) { card.t = t; card.update(d); } } return; }
  if (sendBusy || [...cards.values()].some((c) => c.hold.size)) return; // mid-gesture: the commit will bring us back here
  structKey = key; const scroll = box.scrollLeft;
  box.innerHTML = ''; cards.clear();
  for (const d of devs) {
    const spec = S.registry.devices.find((s) => s.kind === d.kind); if (!spec) continue;
    const card = makeCard(t, d, spec); cards.set(d.id, card); box.appendChild(card.el);
  }
  box.appendChild(addCard(t));
  box.scrollLeft = scroll;
  subscribe(); frame();
}

/** Tell the server which devices are on screen so it measures them (none when the tab is hidden). */
export function subscribe(visible = true) {
  const list = visible ? [...cards.values()].map((c) => ({ id: c.id, fft: FFT_KINDS.includes(c.d.kind) })) : [];
  const key = JSON.stringify(list);
  if (key === probeKey) return;
  if (H.send({ type: 'probe', devices: list })) probeKey = key;
}
export function reconnect() { probeKey = ''; if (H.S.tab === 'devices') subscribe(); }
export function hide() { subscribe(false); }

/** Measurements from the server ({type:'probe'}), held back until the matching audio plays. */
export function probe(ev) {
  const S = H.S, lag = S.audio ? 130 + (S.audio.ctx.outputLatency || 0) * 1000 : 0;
  queue.push({ at: performance.now() + lag, devices: ev.devices });
  if (queue.length > 60) queue.shift();
}

/** Called every animation frame while the devices tab is showing. */
export function frame() {
  const now = performance.now();
  while (queue.length && queue[0].at <= now) {
    for (const f of queue.shift().devices) {
      const card = cards.get(f.id); if (!card) continue;
      card.meter = { in: f.in ?? -120, out: f.out, gr: f.gr || 0, corr: f.corr, side: f.side };
      if (f.post) card.tg = { post: f.post, pre: f.pre || null };
      card.hist.push({ in: f.in ?? -120, out: f.out, gr: f.gr || 0 }); if (card.hist.length > 260) card.hist.shift();
      card.lastProbe = now; card.faded = false;
    }
  }
  for (const card of cards.values()) {
    const age = now - card.lastProbe;
    if (card.meter && age > 300 && !card.faded) {
      // the engine went quiet: let the displays fall back instead of freezing on the last frame
      card.faded = true; card.meter = { ...card.meter, in: -120, out: -120, gr: 0 };
      if (card.tg) card.tg = { post: card.tg.post.map(() => -120), pre: card.tg.pre && card.tg.pre.map(() => -120) };
    }
    const live = age < 2500;
    for (const hr of card.heroes) if (card.dirty || hr.anim || (hr.live && live)) hr.draw();
    card.dirty = false;
    const out = card.meter ? card.meter.out : -120;
    card.lsm = Math.max(out, (card.lsm ?? -120) - 1.5);
    const pct = clamp((card.lsm + 60) / 66, 0, 1) * 100;
    if (pct !== card.lpct) { card.lpct = pct; card.lvl.style.width = pct.toFixed(1) + '%'; card.lvl.style.background = card.lsm > 0 ? C.err : card.lsm > -6 ? C.warn : C.ok; }
  }
}
