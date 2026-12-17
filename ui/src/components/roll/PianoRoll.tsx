// Piano roll for the selected note clip, with a ruler above it. Drawn on canvas.
// Mouse: click adds, drag moves, right edge resizes, Alt/Cmd for fine steps, right-click or
// Ctrl+click deletes, Shift+drag marquee, Shift+click toggles, wheel changes velocity.
// Touch: tap adds, drag a note to move or resize it, drag empty space to scroll, pinch to zoom,
// long-press for the menu.
import { useEffect, useRef, useState } from 'react';
import { Box, Group, Select, Text } from '@mantine/core';
import type { Note } from '../../lib/types';
import { C, MONO, PPQ, clamp, meter, sizeCanvas } from '../../lib/util';
import { tone } from '../../lib/palette';
import { rel, useRedraw } from '../../lib/canvas';
import { overlayOpen } from '../../lib/ui';
import { longPressed, useCtx, type MenuSpec } from '../../lib/menu';
import { T, audition, clearLoop, nowTick, registerRevealNotes, seek, setLoop } from '../../state/actions';
import { bumpRedraw, get, live, nkey, useDaw } from '../../state/store';
import { KEYS_W, chosen, commitNotes, deleteNotes, rollState, rowH, type RollState, type Row } from './rollState';
import './roll.css';

type Member = { n: Note; start: number; length: number; row: number };
type NoteDrag = { mode: 'move' | 'resize'; pointer: number; note: Note; group: Member[]; picked: boolean; tick0: number; row0: number; dt: number; dr: number; dl: number; changed: boolean };
type Marquee = { mode: 'marquee'; pointer: number; x0: number; y0: number; x1: number; y1: number; base: Set<string>; moved: boolean };
type Pan = { mode: 'pan'; pointer: number; cx: number; cy: number; sl: number; st: number; moved: boolean; tap: { row: Row; tick: number } | null };
type Pinch = { mode: 'pinch'; d0: number; ppb0: number; tick: number; vx: number };
type Drag = NoteDrag | Marquee | Pan | Pinch;

const GRIDS = [['240', '1/16'], ['480', '1/8'], ['960', '1/4'], ['120', '1/32'], ['320', '1/8T'], ['160', '1/16T']].map(([value, label]) => ({ value, label }));
const R = live.roll;
const drag = () => R.drag as Drag | null;

// showComment() may ask to reveal notes before this view is mounted: keep the request.
let pendingReveal: Note[] | null = null;
let applyReveal: (() => void) | null = null;
registerRevealNotes((notes) => { pendingReveal = notes.length ? notes : null; applyReveal?.(); bumpRedraw(); });

/** The note under the pointer is part of a selection of two or more. */
type At = { note?: Note | null; st: RollState };
const inGroup = (h: At) => !!h.note && R.sel.has(nkey(h.note)) && chosen(h.st).length > 1;
/** Remove the note under the pointer, or the whole selection when it is one of the selected. */
const removeNote = (h: At) => { deleteNotes(h.st, R.sel.has(nkey(h.note!)) ? chosen(h.st) : [h.note!]); bumpRedraw(); };

export function PianoRoll() {
  const mobile = useDaw((s) => s.mobile);
  const [grid, setGrid] = useState(String(R.grid));
  const wrapRef = useRef<HTMLDivElement>(null);
  const cvRef = useRef<HTMLCanvasElement>(null);
  const rulerRef = useRef<HTMLCanvasElement>(null);
  const titleRef = useRef<HTMLSpanElement>(null);

  // ------------------------------------------------------------------ draw
  const drawNow = () => {
    const c = cvRef.current, wrap = wrapRef.current; if (!c || !wrap) return;
    const st = rollState();
    drawRuler(st);
    if (!st) return;
    const { t, clip, rows, content, notes } = st;
    const sel = notes.filter((n) => R.sel.has(nkey(n))).length;
    if (titleRef.current) titleRef.current.textContent = `${clip.name} · ${notes.length} notes${sel ? ` · ${sel} selected` : ''}${clip.loop_length ? ' · looped' : ''}`;
    const rh = rowH(t);
    const w = Math.max(wrap.clientWidth, KEYS_W + content / PPQ * R.ppb + 40), h = rows.length * rh;
    const g = sizeCanvas(c, w, h);
    const m = meter(get().project!); const x = (tick: number) => KEYS_W + tick / PPQ * R.ppb;
    g.fillStyle = C.bg; g.fillRect(0, 0, w, h);
    g.font = '10px system-ui'; g.textBaseline = 'middle';
    rows.forEach((r, i) => {
      const black = [1, 3, 6, 8, 10].includes(r.pitch % 12) && rows.length > 20;
      g.fillStyle = black ? C.rowBlack : C.rowWhite; g.fillRect(KEYS_W, i * rh, w, rh - 1);
      g.fillStyle = black ? C.keyBlack : C.keyWhite; g.fillRect(0, i * rh, KEYS_W - 1, rh - 1);
      if (rows.length <= 20 || r.pitch % 12 === 0 || rh >= 15) { g.fillStyle = r.pitch % 12 === 0 || rows.length <= 20 ? C.text : C.faint; g.fillText(r.name, 5, i * rh + rh / 2); }
    });
    for (let tk = 0; tk <= content; tk += R.grid) {
      const bar = tk % m.bar === 0, beat = tk % m.beat === 0;
      if (!beat && R.grid / PPQ * R.ppb < 7) continue;
      g.strokeStyle = bar ? C.strong : beat ? C.grid2 : C.grid;
      const px = Math.round(x(tk)) + 0.5; g.beginPath(); g.moveTo(px, 0); g.lineTo(px, h); g.stroke();
    }
    g.fillStyle = C.pastEndRoll; g.fillRect(x(content), 0, w, h);
    const col = tone(t.color || C.cyan);
    const d = drag();
    for (const n of notes) {
      const i = rows.findIndex((r) => r.pitch === n.pitch); if (i < 0) continue;
      const nx = x(n.start), nw = Math.max(3, n.length / PPQ * R.ppb - 1);
      g.globalAlpha = 0.4 + 0.6 * n.velocity / 127; g.fillStyle = col; g.beginPath(); g.roundRect(nx, i * rh + 1, nw, rh - 3, 2.5); g.fill();
      const picked = R.sel.has(nkey(n)) || (d && 'group' in d && d.picked && d.group.some((q) => q.n === n));
      g.globalAlpha = 1;
      if (picked) { g.fillStyle = C.notePicked; g.beginPath(); g.roundRect(nx, i * rh + 1, nw, rh - 3, 2.5); g.fill(); }
      g.strokeStyle = picked || (d && 'note' in d && n === d.note) ? C.ink : C.noteEdge; g.beginPath(); g.roundRect(nx + 0.5, i * rh + 1.5, nw - 1, rh - 4, 2); g.stroke();
    }
    if (d?.mode === 'marquee' && d.moved) {
      const mx = Math.min(d.x0, d.x1), my = Math.min(d.y0, d.y1), mw = Math.abs(d.x1 - d.x0), mh = Math.abs(d.y1 - d.y0);
      g.fillStyle = C.marquee; g.fillRect(mx, my, mw, mh);
      g.strokeStyle = C.ink; g.setLineDash([4, 3]); g.strokeRect(mx + 0.5, my + 0.5, mw, mh); g.setLineDash([]);
    }
    const tick = nowTick() - clip.start;
    if (tick >= 0 && tick < clip.length) { const px = x(tick % content); g.strokeStyle = C.pink; g.beginPath(); g.moveTo(px, 0); g.lineTo(px, h); g.stroke(); }
    // first time this clip is shown: bring its notes (or the middle of the keyboard) into view
    if (pendingReveal) reveal(st, pendingReveal);
    else if (R.centered !== clip.id && wrap.clientHeight) {
      R.centered = clip.id;
      if (rows.length > 20) {
        const mid = notes.length ? notes.reduce((a, n) => a + n.pitch, 0) / notes.length : 64;
        const i = rows.findIndex((r) => r.pitch <= mid);
        wrap.scrollTop = Math.max(0, i * rh - wrap.clientHeight / 2);
      } else wrap.scrollTop = 0;
      wrap.scrollLeft = 0;
    }
  };
  const reveal = (st: RollState, notes: Note[]) => {
    const wrap = wrapRef.current; if (!wrap || !notes.length) return;
    pendingReveal = null; R.centered = st.clip.id;
    const first = notes.reduce((a, n) => (n.start < a.start ? n : a));
    wrap.scrollLeft = Math.max(0, first.start / PPQ * R.ppb - 80);
    wrap.scrollTop = Math.max(0, st.rows.findIndex((r) => r.pitch === first.pitch) * rowH(st.t) - wrap.clientHeight / 2);
  };

  // ruler: bars numbered as on the timeline, the loop, the playhead
  const rulerDrag = useRef<{ pointer: number; t0: number; t1: number; x0: number; moved: boolean } | null>(null);
  const drawRuler = (st: RollState | null) => {
    const cv = rulerRef.current, wrap = wrapRef.current; if (!cv || !wrap || !st) return;
    const w = wrap.clientWidth, H = mobile ? 26 : 20; if (!w) return;
    const g = sizeCanvas(cv, w, H); const m = meter(get().project!); const { clip, content } = st;
    const x = (tick: number) => KEYS_W + tick / PPQ * R.ppb - wrap.scrollLeft;
    g.fillStyle = C.bg2; g.fillRect(0, 0, w, H);
    g.font = `10px ${MONO}`; g.textBaseline = 'middle';
    const first = Math.ceil(clip.start / m.beat) * m.beat - clip.start;
    for (let tk = first; tk <= content; tk += m.beat) {
      const px = Math.round(x(tk)) + 0.5; if (px < KEYS_W - 1 || px > w) continue;
      const abs = clip.start + tk, bar = abs % m.bar === 0;
      g.strokeStyle = bar ? C.strong : C.grid2; g.beginPath(); g.moveTo(px, bar ? 0 : H - 6); g.lineTo(px, H); g.stroke();
      if (bar) { g.fillStyle = C.dim; g.fillText(String(abs / m.bar + 1), px + 4, H / 2 - 1); }
    }
    const span = (a: number, b: number, fill: string) => { const xa = Math.max(KEYS_W, x(a)), xb = Math.min(w, x(b)); if (xb > xa) { g.fillStyle = fill; g.fillRect(xa, 0, xb - xa, H); } };
    const loop = get().loop;
    if (loop) span(Math.max(0, loop[0] - clip.start), Math.min(content, loop[1] - clip.start), C.cyanRuler);
    const rd = rulerDrag.current;
    if (rd?.moved) span(Math.min(rd.t0, rd.t1), Math.max(rd.t0, rd.t1), C.dragRuler);
    const tick = nowTick() - clip.start;
    if (tick >= 0 && tick < clip.length) { const px = x(tick % content); if (px >= KEYS_W) { g.fillStyle = C.pink; g.beginPath(); g.moveTo(px - 5, 0); g.lineTo(px + 5, 0); g.lineTo(px, 8); g.fill(); g.fillRect(px - 0.75, 0, 1.5, H); } }
    g.fillStyle = C.bg2; g.fillRect(0, 0, KEYS_W - 1, H);
  };

  const drawRef = useRef(drawNow); drawRef.current = drawNow;
  // effects registered once call the latest draw (it reads props such as `mobile`)
  const draw = () => drawRef.current();
  useRedraw(drawNow, wrapRef, { everyFrameWhilePlaying: true });
  useEffect(() => { applyReveal = () => { const st = rollState(); if (st && pendingReveal) reveal(st, pendingReveal); }; return () => { applyReveal = null; }; });

  // ---------------------------------------------------------------- ruler
  useEffect(() => {
    const cv = rulerRef.current!, wrap = wrapRef.current!;
    const tickAt = (e: PointerEvent | MouseEvent) => { const st = rollState(); if (!st) return null; const px = rel(e, cv).x; return { st, px, tick: clamp((px - KEYS_W + wrap.scrollLeft) / R.ppb * PPQ, 0, st.content) }; };
    const snap = (t: number, fine: boolean) => { const g = fine ? 5 : R.grid; return Math.round(t / g) * g; };
    const down = (e: PointerEvent) => {
      if (e.button !== 0) return; const h = tickAt(e); if (!h || h.px < KEYS_W) return;
      e.preventDefault(); cv.setPointerCapture(e.pointerId);
      rulerDrag.current = { pointer: e.pointerId, t0: h.tick, t1: h.tick, x0: h.px, moved: false };
    };
    const move = (e: PointerEvent) => { const d = rulerDrag.current; if (!d || d.pointer !== e.pointerId) return; const h = tickAt(e); if (!h) return; d.t1 = h.tick; if (Math.abs(h.px - d.x0) > 4) d.moved = true; draw(); };
    const up = async (e: PointerEvent) => {
      const d = rulerDrag.current; if (!d || d.pointer !== e.pointerId) return; rulerDrag.current = null;
      const st = rollState(); if (!st || longPressed(e.pointerId)) { draw(); return; }
      const fine = e.metaKey || e.altKey, base = st.clip.start;
      if (!d.moved) { await seek(base + Math.min(st.content, snap(d.t0, fine))); return; }
      const a = snap(Math.min(d.t0, d.t1), fine); let b = snap(Math.max(d.t0, d.t1), fine);
      if (b - a < (fine ? 10 : R.grid)) b = a + R.grid;
      await setLoop(base + a, base + b);
    };
    const cancel = () => { rulerDrag.current = null; draw(); };
    const onScroll = () => draw();
    cv.addEventListener('pointerdown', down); cv.addEventListener('pointermove', move); cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', cancel);
    cv.addEventListener('dblclick', clearLoop); wrap.addEventListener('scroll', onScroll);
    return () => {
      cv.removeEventListener('pointerdown', down); cv.removeEventListener('pointermove', move); cv.removeEventListener('pointerup', up); cv.removeEventListener('pointercancel', cancel);
      cv.removeEventListener('dblclick', clearLoop); wrap.removeEventListener('scroll', onScroll);
    };
  }, []);

  // ----------------------------------------------------------- the notes
  const lastRightDelete = useRef(0);
  const locate = (e: { clientX: number; clientY: number }, touch = false) => {
    const st = rollState(); const c = cvRef.current; if (!st || !c) return null;
    const { x, y } = rel(e, c);
    const rh = rowH(st.t);
    const row = st.rows[Math.floor(y / rh)] as Row | undefined; const tick = (x - KEYS_W) / R.ppb * PPQ;
    const minW = (touch ? 10 : 3) / R.ppb * PPQ;
    const note = row ? [...st.notes].reverse().find((n) => n.pitch === row.pitch && tick >= n.start && tick < n.start + Math.max(n.length, minW)) || null : null;
    const edgePx = touch ? 14 : 6;
    const edge = !!note && (note.start + note.length - tick) / PPQ * R.ppb < Math.min(edgePx, note.length / PPQ * R.ppb / 2);
    return { st, x, y, row, tick, note, edge };
  };
  type Hit = NonNullable<ReturnType<typeof locate>>;
  // the note under the pointer is part of a selection of two or more

  useEffect(() => {
    const c = cvRef.current!, wrap = wrapRef.current!;
    const touches = new Map<number, { x: number; y: number }>();
    const member = (st: RollState, n: Note): Member => ({ n, start: n.start, length: n.length, row: st.rows.findIndex((r) => r.pitch === n.pitch) });
    const startNoteDrag = (e: PointerEvent, h: Hit) => {
      const picked = R.sel.has(nkey(h.note!));
      if (!picked) R.sel.clear();
      R.drag = { mode: h.edge ? 'resize' : 'move', pointer: e.pointerId, note: h.note!, group: (picked ? chosen(h.st) : [h.note!]).map((n) => member(h.st, n)), picked, tick0: h.tick, row0: h.st.rows.indexOf(h.row!), dt: 0, dr: 0, dl: 0, changed: false } satisfies NoteDrag;
    };
    const abort = () => { const d = drag(); R.drag = null; if (d && 'changed' in d && d.changed) R.notes = null; draw(); };
    const pinchState = () => { const [a, b] = [...touches.values()]; return { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2 }; };

    const down = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (touches.size === 2) {
          abort();
          const p = pinchState(), vx = p.mx - wrap.getBoundingClientRect().left;
          R.drag = { mode: 'pinch', d0: Math.max(20, p.d), ppb0: R.ppb, vx, tick: (vx + wrap.scrollLeft - KEYS_W) / R.ppb * PPQ } satisfies Pinch;
          return;
        }
        if (touches.size > 2) return;
      }
      const touch = e.pointerType === 'touch';
      const h = locate(e, touch); if (!h || !h.row) return;
      // delete on the press itself: right button, or Ctrl+click (the Mac trackpad "right click").
      // A right press on one of several selected notes, or beside the notes, opens the menu instead.
      if (e.button === 2 && (!h.note || inGroup(h))) { e.preventDefault(); return; }
      if (e.button === 2 || (e.button === 0 && e.ctrlKey && !e.metaKey)) { e.preventDefault(); if (h.note) { lastRightDelete.current = performance.now(); removeNote(h); } return; }
      if (e.button !== 0) return;
      c.setPointerCapture(e.pointerId);
      if (h.x < KEYS_W) { audition(h.st.t.id, h.row.pitch); return; }
      if (!touch && (e.shiftKey || live.shift)) {
        // Shift: click a note to add it to (or take it out of) the selection, drag from empty space for a rectangle
        e.preventDefault();
        if (h.note) { const k = nkey(h.note); if (!R.sel.delete(k)) R.sel.add(k); }
        else R.drag = { mode: 'marquee', pointer: e.pointerId, x0: h.x, y0: h.y, x1: h.x, y1: h.y, base: new Set(R.sel), moved: false } satisfies Marquee;
        draw(); return;
      }
      if (h.note) { startNoteDrag(e, h); draw(); return; }
      if (touch) {
        // a finger on empty space scrolls; lifted without moving, it is a tap that adds a note
        R.drag = { mode: 'pan', pointer: e.pointerId, cx: e.clientX, cy: e.clientY, sl: wrap.scrollLeft, st: wrap.scrollTop, moved: false, tap: h.tick < h.st.content ? { row: h.row, tick: h.tick } : null } satisfies Pan;
        return;
      }
      if (R.sel.size) { R.sel.clear(); draw(); return; } // a click on empty space first lets go of the selection
      if (h.tick >= h.st.content) return;
      const note: Note = { pitch: h.row.pitch, start: Math.floor(h.tick / R.grid) * R.grid, length: R.lastLen, velocity: 100 };
      h.st.notes.push(note);
      R.drag = { mode: 'resize', pointer: e.pointerId, note, group: [member(h.st, note)], picked: false, tick0: note.start + note.length, row0: h.st.rows.indexOf(h.row), dt: 0, dr: 0, dl: 0, changed: true } satisfies NoteDrag;
      audition(h.st.t.id, note.pitch);
      draw();
    };

    const move = (e: PointerEvent) => {
      if (e.pointerType === 'touch' && touches.has(e.pointerId)) touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const d = drag();
      if (!d) {
        if (e.pointerType === 'mouse') { const h = locate(e); R.hover = h?.note || null; c.style.cursor = h?.note ? (h.edge ? 'ew-resize' : 'grab') : h && h.x < KEYS_W ? 'pointer' : 'crosshair'; }
        return;
      }
      if (d.mode === 'pinch') {
        if (touches.size < 2) return;
        const p = pinchState();
        R.ppb = clamp(d.ppb0 * p.d / d.d0, 20, 480);
        draw();
        wrap.scrollLeft = Math.max(0, KEYS_W + d.tick / PPQ * R.ppb - d.vx);
        return;
      }
      if (d.pointer !== e.pointerId) return;
      if (longPressed(e.pointerId)) { abort(); return; }
      if (d.mode === 'pan') {
        const dx = e.clientX - d.cx, dy = e.clientY - d.cy;
        if (!d.moved && Math.hypot(dx, dy) < 8) return;
        d.moved = true; wrap.scrollLeft = d.sl - dx; wrap.scrollTop = d.st - dy; return;
      }
      const h = locate(e); if (!h) return;
      if (d.mode === 'marquee') {
        d.x1 = Math.max(KEYS_W, h.x); d.y1 = h.y; if (Math.abs(d.x1 - d.x0) + Math.abs(d.y1 - d.y0) > 3) d.moved = true;
        const rh = rowH(h.st.t);
        const x0 = Math.min(d.x0, d.x1), x1 = Math.max(d.x0, d.x1), y0 = Math.min(d.y0, d.y1), y1 = Math.max(d.y0, d.y1);
        R.sel = new Set(d.base);
        for (const n of h.st.notes) {
          const i = h.st.rows.findIndex((r) => r.pitch === n.pitch); if (i < 0) continue;
          const nx = KEYS_W + n.start / PPQ * R.ppb, nw = Math.max(3, n.length / PPQ * R.ppb - 1);
          if (nx < x1 && nx + nw > x0 && i * rh < y1 && (i + 1) * rh > y0) R.sel.add(nkey(n));
        }
        draw(); return;
      }
      // Cmd (or Alt) while dragging: free of the grid, in 5-tick steps (about 1/200 of a beat)
      const fine = e.metaKey || e.altKey;
      const snap = (t: number) => (fine ? Math.round(t / 5) * 5 : Math.round(t / R.grid) * R.grid);
      const lead = d.group.find((q) => q.n === d.note)!;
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
      draw();
    };

    const up = (e: PointerEvent) => {
      touches.delete(e.pointerId);
      const d = drag(); if (!d) return;
      if (d.mode === 'pinch') { if (touches.size < 2) { R.drag = null; draw(); } return; }
      if (d.pointer !== e.pointerId) return;
      if (longPressed(e.pointerId)) { abort(); return; }
      R.drag = null;
      if (d.mode === 'marquee') { draw(); return; }
      if (d.mode === 'pan') {
        if (d.moved || !d.tap) return;
        const st = rollState(); if (!st) return;
        if (R.sel.size) { R.sel.clear(); draw(); return; }
        const note: Note = { pitch: d.tap.row.pitch, start: Math.floor(d.tap.tick / R.grid) * R.grid, length: R.lastLen, velocity: 100 };
        st.notes.push(note); audition(st.t.id, note.pitch); commitNotes(); draw(); return;
      }
      R.lastLen = d.note.length;
      if (d.picked) R.sel = new Set(d.group.map((q) => nkey(q.n)));
      if (d.changed) commitNotes();
      draw();
    };
    const cancel = (e: PointerEvent) => { touches.delete(e.pointerId); const d = drag(); if (d && (d.mode === 'pinch' || d.pointer === e.pointerId)) abort(); };

    let velTimer: number | undefined;
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        // zoom the roll horizontally around the pointer
        e.preventDefault();
        const vx = e.clientX - wrap.getBoundingClientRect().left, tick = (vx + wrap.scrollLeft - KEYS_W) / R.ppb * PPQ;
        R.ppb = clamp(R.ppb * (e.deltaY < 0 ? 1.15 : 1 / 1.15), 20, 480); draw();
        wrap.scrollLeft = Math.max(0, KEYS_W + tick / PPQ * R.ppb - vx); return;
      }
      const h = locate(e); if (!h?.note) return;
      e.preventDefault();
      for (const n of R.sel.has(nkey(h.note)) ? chosen(h.st) : [h.note]) n.velocity = clamp(n.velocity + (e.deltaY < 0 ? 6 : -6), 1, 127);
      draw(); clearTimeout(velTimer); velTimer = window.setTimeout(commitNotes, 500);
    };
    const noMenu = (e: Event) => e.preventDefault();
    const leave = () => { R.hover = null; };
    c.addEventListener('pointerdown', down); c.addEventListener('pointermove', move); c.addEventListener('pointerup', up); c.addEventListener('pointercancel', cancel);
    c.addEventListener('wheel', wheel, { passive: false }); c.addEventListener('contextmenu', noMenu); c.addEventListener('pointerleave', leave);
    return () => {
      c.removeEventListener('pointerdown', down); c.removeEventListener('pointermove', move); c.removeEventListener('pointerup', up); c.removeEventListener('pointercancel', cancel);
      c.removeEventListener('wheel', wheel); c.removeEventListener('contextmenu', noMenu); c.removeEventListener('pointerleave', leave);
      clearTimeout(velTimer); R.drag = null; R.hover = null;
    };
  }, []);

  // The menu is for the selected notes (pressed on one of several, or beside the notes) or, with
  // nothing selected, for the clip. A right press on any other note deletes it; on a touch
  // screen, a long press on it offers to.
  useCtx(cvRef, (e): MenuSpec | null => {
    const h = locate(e, e.pointerType === 'touch'); if (!h || h.x < KEYS_W) return null;
    if (performance.now() - lastRightDelete.current < 700) return null;
    const picked = chosen(h.st);
    const delPicked = { label: 'Delete', hint: 'Del', danger: true, run: () => { deleteNotes(h.st, picked); draw(); } };
    if (h.note && !inGroup(h)) {
      if (e.pointerType !== 'touch') return null;
      const n = h.note;
      return { title: `Note ${h.row!.name}`, value: `velocity ${n.velocity}`, target: T.notes(h.st.t, h.st.clip, [n]), items: [
        { label: 'Delete note', danger: true, run: () => removeNote(h) },
        { label: R.sel.has(nkey(n)) ? 'Deselect' : 'Select', run: () => { const k = nkey(n); if (!R.sel.delete(k)) R.sel.add(k); draw(); } },
        { label: 'Louder', hint: '+16', run: () => { n.velocity = Math.min(127, n.velocity + 16); commitNotes(); draw(); } },
        { label: 'Softer', hint: '−16', run: () => { n.velocity = Math.max(1, n.velocity - 16); commitNotes(); draw(); } },
      ] };
    }
    const selectAll = { label: 'Select all notes', hint: 'Ctrl+A', disabled: !h.st.notes.length, run: () => { R.sel = new Set(h.st.notes.map(nkey)); draw(); } };
    if (!picked.length) return { title: h.st.clip.name, value: 'clip', target: T.clip(h.st.t, h.st.clip), items: [selectAll] };
    return { title: `${picked.length} selected note${picked.length > 1 ? 's' : ''}`, value: h.st.clip.name, target: T.notes(h.st.t, h.st.clip, picked), items: [
      delPicked,
      { label: 'Deselect', hint: 'Esc', run: () => { R.sel.clear(); draw(); } },
      selectAll,
    ] };
  });

  // ------------------------------------------------------------ keyboard
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const a = document.activeElement as HTMLElement | null;
      if (a && (a.isContentEditable || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || (a.tagName === 'INPUT' && (a as HTMLInputElement).type !== 'range'))) return;
      if (overlayOpen()) return;
      const st = rollState(); if (!st) return;
      const done = () => { e.preventDefault(); e.stopImmediatePropagation(); draw(); };
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { R.sel = new Set(st.notes.map(nkey)); done(); }
      else if (e.key === 'Escape' && R.sel.size) { R.sel.clear(); done(); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && chosen(st).length) { deleteNotes(st, chosen(st)); done(); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && R.hover && st.notes.includes(R.hover)) { deleteNotes(st, [R.hover]); done(); }
    };
    const shift = (e: KeyboardEvent) => { live.shift = e.key === 'Shift' ? e.type === 'keydown' : e.shiftKey; };
    const blur = () => { live.shift = false; };
    window.addEventListener('keydown', key, true);
    window.addEventListener('keydown', shift, true); window.addEventListener('keyup', shift, true); window.addEventListener('blur', blur);
    return () => { window.removeEventListener('keydown', key, true); window.removeEventListener('keydown', shift, true); window.removeEventListener('keyup', shift, true); window.removeEventListener('blur', blur); };
  }, []);

  return (
    <Box className="roll">
      <Group className="roll-bar" gap="xs" wrap="nowrap">
        <Text size="sm" truncate><span ref={titleRef} /></Text>
        <Box style={{ flex: 1 }} />
        <Select size="xs" w={mobile ? 84 : 96} data={GRIDS} value={grid} allowDeselect={false} aria-label="Grid" comboboxProps={{ withinPortal: true }}
          leftSection={mobile ? undefined : <Text size="xs" c="dimmed">Grid</Text>} leftSectionWidth={mobile ? undefined : 38}
          onChange={(v) => { if (!v) return; setGrid(v); R.grid = +v; R.lastLen = R.grid; draw(); }} />
      </Group>
      <canvas ref={rulerRef} className="gesture roll-ruler" title="Click to move the playhead · drag to loop a span · double-click to clear the loop" />
      <div ref={wrapRef} className="roll-wrap"><canvas ref={cvRef} className="gesture" /></div>
    </Box>
  );
}
