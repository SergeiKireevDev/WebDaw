// Every automation lane of the song, one row each, on the time axis of the arrangement above:
// same zoom, same scroll, same left edge, so a curve sits right under the clips it shapes. This is
// what the Automation tab opens on; a double-click (double-tap) on a lane opens it in the editor.
import { useEffect, useRef } from 'react';
import { Box, Button, Group, Text } from '@mantine/core';
import type { AutoLane, Track } from '../../lib/types';
import { C, MONO, PPQ, clamp, fmt, meter, posText, sizeCanvas } from '../../lib/util';
import { tone } from '../../lib/palette';
import { rel, useRedraw } from '../../lib/canvas';
import { longPressed, useCtx } from '../../lib/menu';
import { clearLoop, cmd, nowTick, openAutomation, rulerRelease, scrollTimeline, selectTrack, track, tx, wheelTime, xt } from '../../state/actions';
import { get, set, useDaw } from '../../state/store';
import { autoTargets, barEvery, laneTarget, laneValue, norm, type Target } from './targets';

const RULER = 24;
interface LaneRow { t: Track; lane: AutoLane; tg: Target }

function laneRows(): LaneRow[] {
  const rows: LaneRow[] = [];
  for (const t of get().project!.tracks) {
    if (!t.automation.length) continue;
    const targets = autoTargets(t);
    for (const lane of t.automation) if (lane.points.length) rows.push({ t, lane, tg: laneTarget(t, lane, targets) });
  }
  return rows;
}

type Drag =
  | { mode: 'ruler'; pointer: number; t0: number; t1: number; x0: number; moved: boolean }
  | { mode: 'pan'; pointer: number; cx: number; cy: number; sx: number; st: number; moved: boolean; row: LaneRow | null }
  | { mode: 'pinch'; d0: number; ppb0: number; tick: number; vx: number };

export function Lanes() {
  const mobile = useDaw((s) => s.mobile);
  const G = useDaw((s) => s.headerW);
  const selTrack = useDaw((s) => s.sel.track);
  const cur = useDaw((s) => s.project?.tracks.find((t) => t.id === s.sel.track));
  const rowsCount = useDaw((s) => s.project?.tracks.reduce((a, t) => a + t.automation.filter((l) => l.points.length).length, 0) ?? 0);
  const nTracks = useDaw((s) => s.project?.tracks.filter((t) => t.automation.some((l) => l.points.length)).length ?? 0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const cvRef = useRef<HTMLCanvasElement>(null);
  const readRef = useRef<HTMLParagraphElement>(null);
  const rowsRef = useRef<LaneRow[]>([]);
  const dragRef = useRef<Drag | null>(null);
  const LANE_H = mobile ? 56 : 48;

  const draw = () => {
    const wrap = wrapRef.current, cv = cvRef.current, p = get().project; if (!wrap || !cv || !p || !wrap.clientWidth) return;
    const rows = rowsRef.current = laneRows();
    const w = wrap.clientWidth, view = wrap.clientHeight, top = wrap.scrollTop;
    const h = Math.max(view - 2, RULER + rows.length * LANE_H);
    const g = sizeCanvas(cv, w, h); const m = meter(p); const X = (tick: number) => G + tx(tick);
    const now = nowTick(), selId = get().sel.track, loop = get().loop;
    g.fillStyle = C.bg; g.fillRect(0, 0, w, h);
    g.textBaseline = 'middle';
    if (!rows.length) {
      g.fillStyle = C.faint; g.font = '12px system-ui';
      const msg = mobile ? 'Nothing is automated yet. Use “+ New lane”, or long-press a knob or fader.' : 'Nothing is automated in this song. Use “+ New lane”, or right-click a knob or a fader and choose “Open automation”.';
      g.fillText(msg, mobile ? 12 : G + 16, RULER + 28);
    }
    const barPx = m.bar / PPQ * get().view.ppb, every = barEvery(barPx);
    const firstBar = Math.max(0, Math.floor(xt(0) / m.bar)), lastBar = Math.ceil(xt(w - G) / m.bar);
    const narrow = G < 200;
    rows.forEach((r, i) => {
      const y = RULER + i * LANE_H; if (y + LANE_H < top || y > top + view) return;
      const col = tone(r.t.color || C.cyan), pts = r.lane.points, sel = r.t.id === selId;
      const Y = (v: number) => y + 7 + (1 - norm(r.tg, v)) * (LANE_H - 15);
      g.fillStyle = sel ? C.laneSelAlt : i % 2 ? C.laneA : C.laneB; g.fillRect(G, y, w, LANE_H - 1);
      g.save(); g.beginPath(); g.rect(G, y, w - G, LANE_H - 1); g.clip();
      for (let b = firstBar; b <= lastBar; b++) { const px = Math.round(X(b * m.bar)) + 0.5; g.strokeStyle = b % every === 0 ? C.barMajor : C.bar; g.beginPath(); g.moveTo(px, y); g.lineTo(px, y + LANE_H); g.stroke(); }
      g.globalAlpha = r.t.mute ? 0.45 : 1;
      // the curve, flat before the first point and after the last
      g.beginPath(); g.moveTo(G, Y(pts[0].value));
      pts.forEach((pt, k) => { g.lineTo(X(pt.time), Y(pt.value)); if (pt.hold && pts[k + 1]) g.lineTo(X(pts[k + 1].time), Y(pt.value)); });
      g.lineTo(w, Y(pts[pts.length - 1].value));
      g.strokeStyle = col; g.lineWidth = 1.5; g.stroke(); g.lineWidth = 1;
      g.lineTo(w, y + LANE_H); g.lineTo(G, y + LANE_H); g.fillStyle = col + '1c'; g.fill();
      g.fillStyle = col;
      for (const pt of pts) { const px = X(pt.time); if (px < G - 4 || px > w + 4) continue; if (pt.hold) g.fillRect(px - 2.5, Y(pt.value) - 2.5, 5, 5); else { g.beginPath(); g.arc(px, Y(pt.value), 2.5, 0, 7); g.fill(); } }
      g.globalAlpha = 1; g.restore();
      // gutter: track, control, range, and the value under the playhead
      g.fillStyle = sel ? C.gutterSel : C.bg2; g.fillRect(0, y, G - 1, LANE_H - 1);
      g.fillStyle = col; g.fillRect(0, y, 5, LANE_H - 1);
      g.save(); g.beginPath(); g.rect(0, y, G - 6, LANE_H); g.clip();
      const val = `${fmt(laneValue(pts, now))}${r.tg.unit ? ' ' + r.tg.unit : ''}`;
      g.font = `11px ${MONO}`; const vw = g.measureText(val).width;
      let textW = G - 18;
      if (narrow) {
        // a narrow gutter: name on top, control below, value at the right of the control line
        g.fillStyle = C.text; g.fillText(val, G - 8 - vw, y + LANE_H - 14);
        textW = G - 18;
      } else {
        g.fillStyle = C.text; g.fillText(val, G - 10 - vw, y + 15);
        g.fillStyle = C.faint; const range = `${fmt(r.tg.min)} … ${fmt(r.tg.max)}`; const rw = g.measureText(range).width; g.fillText(range, G - 10 - rw, y + 32);
        textW = G - 22 - Math.max(vw, rw);
      }
      g.beginPath(); g.rect(0, y, textW, LANE_H); g.clip();
      g.font = '600 13px system-ui'; g.fillStyle = C.text; g.fillText(r.t.name, 13, y + 15);
      g.font = '11px system-ui'; g.fillStyle = C.dim; g.fillText(narrow ? r.tg.name.split(' · ').pop()! : `${r.tg.name} · ${pts.length} point${pts.length > 1 ? 's' : ''}`, 13, y + 32);
      g.restore();
      g.fillStyle = C.line; g.fillRect(0, y + LANE_H - 1, G, 1);
    });
    // song end and loop, as on the arrangement
    const endX = X(p.length); if (endX < w) { g.fillStyle = C.pastEndLanes; g.fillRect(Math.max(G, endX), RULER, w, h); }
    const span = (a: number, b: number, ruler: string, body: string) => { const xa = Math.max(G, X(a)), xb = Math.min(w, X(b)); if (xb <= xa) return; g.fillStyle = body; g.fillRect(xa, 0, xb - xa, h); g.fillStyle = ruler; g.fillRect(xa, top, xb - xa, RULER); };
    g.fillStyle = C.line; g.fillRect(G - 1, 0, 1, h);
    // the ruler stays at the top of the view while the lanes scroll under it
    g.fillStyle = C.bg2; g.fillRect(0, top, w, RULER);
    if (loop) span(loop[0], loop[1], C.cyanTop, C.cyanBody);
    const d = dragRef.current;
    if (d?.mode === 'ruler' && d.moved) span(Math.min(d.t0, d.t1), Math.max(d.t0, d.t1), C.dragRuler, C.dragBody);
    g.font = `11px ${MONO}`;
    for (let b = firstBar; b <= lastBar; b++) {
      const px = Math.round(X(b * m.bar)) + 0.5; if (px < G || b % every) continue;
      g.strokeStyle = C.tickMajor; g.beginPath(); g.moveTo(px, top); g.lineTo(px, top + RULER); g.stroke();
      g.fillStyle = C.dim; g.fillText(String(b + 1), px + 4, top + RULER / 2);
    }
    g.fillStyle = C.line; g.fillRect(0, top + RULER - 1, w, 1);
    const px = Math.round(X(now)) + 0.5;
    if (px >= G) {
      g.strokeStyle = C.pink; g.lineWidth = 1.5; g.beginPath(); g.moveTo(px, top); g.lineTo(px, h); g.stroke(); g.lineWidth = 1;
      g.fillStyle = C.pink; g.beginPath(); g.moveTo(px - 5, top); g.lineTo(px + 5, top); g.lineTo(px, top + 7); g.fill();
    }
  };
  useRedraw(draw, wrapRef, { everyFrameWhilePlaying: true });

  const at = (e: { clientX: number; clientY: number }) => {
    const cv = cvRef.current!, wrap = wrapRef.current!;
    const { x, y } = rel(e, cv);
    const ruler = y - wrap.scrollTop < RULER;
    return { x, tick: Math.max(0, xt(x - G)), ruler, row: (!ruler && rowsRef.current[Math.floor((y - RULER) / LANE_H)]) || null };
  };
  const readout = (h: ReturnType<typeof at> | null) => {
    if (!readRef.current) return;
    const p = get().project!;
    readRef.current.textContent = h?.row && h.x >= G ? `${h.row.t.name} · ${h.row.tg.name} at ${posText(p, h.tick)}: ${fmt(laneValue(h.row.lane.points, h.tick))} ${h.row.tg.unit}` : '';
  };

  useEffect(() => {
    const cv = cvRef.current!, wrap = wrapRef.current!;
    const touches = new Map<number, { x: number; y: number }>();
    let lastTap = { at: 0, x: 0, y: 0 };
    const pinch = () => { const [a, b] = [...touches.values()]; return { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2 }; };
    const down = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (touches.size === 2) {
          const p = pinch(), vx = p.mx - cv.getBoundingClientRect().left - G;
          dragRef.current = { mode: 'pinch', d0: Math.max(20, p.d), ppb0: get().view.ppb, vx, tick: xt(vx) }; draw(); return;
        }
        if (touches.size > 2) return;
      }
      if (e.button !== 0) return;
      const h = at(e);
      if (h.ruler) { if (h.x >= G) { e.preventDefault(); cv.setPointerCapture(e.pointerId); dragRef.current = { mode: 'ruler', pointer: e.pointerId, t0: h.tick, t1: h.tick, x0: h.x, moved: false }; } return; }
      if (h.row) selectTrack(h.row.t.id);
      if (e.pointerType === 'touch') { cv.setPointerCapture(e.pointerId); dragRef.current = { mode: 'pan', pointer: e.pointerId, cx: e.clientX, cy: e.clientY, sx: get().view.scrollX, st: wrap.scrollTop, moved: false, row: h.row }; }
    };
    const move = (e: PointerEvent) => {
      if (touches.has(e.pointerId)) touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const d = dragRef.current;
      if (d?.mode === 'pinch') {
        if (touches.size < 2) return;
        const p = pinch(), ppb = clamp(d.ppb0 * p.d / d.d0, 3, 240);
        set((s) => ({ view: { ...s.view, ppb, scrollX: Math.max(0, d.tick / PPQ * ppb - d.vx), free: s.playing } }));
        return;
      }
      if (d && d.pointer === e.pointerId) {
        if (longPressed(e.pointerId)) { dragRef.current = null; draw(); return; }
        if (d.mode === 'ruler') { const h = at(e); d.t1 = h.tick; if (Math.abs(h.x - d.x0) > 4) d.moved = true; draw(); return; }
        const dx = e.clientX - d.cx, dy = e.clientY - d.cy;
        if (!d.moved && Math.hypot(dx, dy) < 8) return;
        d.moved = true; scrollTimeline(d.sx - dx); wrap.scrollTop = d.st - dy; return;
      }
      if (e.pointerType !== 'mouse') return;
      const h = at(e);
      cv.style.cursor = h.ruler ? (h.x >= G ? 'col-resize' : 'default') : h.row ? 'pointer' : 'default';
      readout(h);
    };
    const up = (e: PointerEvent) => {
      touches.delete(e.pointerId);
      const d = dragRef.current; if (!d) return;
      if (d.mode === 'pinch') { if (touches.size < 2) dragRef.current = null; return; }
      if (d.pointer !== e.pointerId) return;
      dragRef.current = null;
      if (longPressed(e.pointerId)) { draw(); return; }
      if (d.mode === 'ruler') { rulerRelease(d, e.metaKey || e.altKey); return; }
      if (d.moved) return;
      // a tap shows the value there; a second tap on the same lane opens it in the editor
      readout(at(e));
      const now = performance.now();
      if (d.row && now - lastTap.at < 350 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) { openAutomation(d.row.t.id, d.row.lane.target); lastTap.at = 0; }
      else lastTap = { at: now, x: e.clientX, y: e.clientY };
    };
    const cancel = (e: PointerEvent) => { touches.delete(e.pointerId); dragRef.current = null; draw(); };
    const dbl = (e: MouseEvent) => { const h = at(e); if (h.ruler) { if (h.x >= G) clearLoop(); } else if (h.row) openAutomation(h.row.t.id, h.row.lane.target); };
    // when every lane fits in the view there is nothing to scroll up or down, and the plain wheel moves through the song
    const wheel = (e: WheelEvent) => { const h = at(e); wheelTime(e, h.x - G, h.ruler || wrap.scrollHeight <= wrap.clientHeight + 1); };
    const leave = () => readout(null);
    cv.addEventListener('pointerdown', down); cv.addEventListener('pointermove', move); cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', cancel);
    cv.addEventListener('dblclick', dbl); cv.addEventListener('wheel', wheel, { passive: false }); cv.addEventListener('pointerleave', leave);
    wrap.addEventListener('scroll', draw);
    return () => {
      cv.removeEventListener('pointerdown', down); cv.removeEventListener('pointermove', move); cv.removeEventListener('pointerup', up); cv.removeEventListener('pointercancel', cancel);
      cv.removeEventListener('dblclick', dbl); cv.removeEventListener('wheel', wheel); cv.removeEventListener('pointerleave', leave);
      wrap.removeEventListener('scroll', draw);
    };
  }, [G, LANE_H]); // eslint-disable-line react-hooks/exhaustive-deps

  useCtx(cvRef, (e) => {
    const r = at(e).row; if (!r) return null;
    const n = r.lane.points.length;
    return { title: `${r.t.name} · ${r.tg.name}`, value: `${n} point${n > 1 ? 's' : ''}`, target: { kind: 'automation', label: `Automation of ${r.tg.name} on ${r.t.name}`, track: r.t.id, param: r.lane.target, points: n }, items: [
      { label: 'Edit this lane', title: 'Open it in the editor (double-click does the same)', run: () => openAutomation(r.t.id, r.lane.target) },
      { label: 'Delete automation', danger: true, run: () => cmd({ cmd: 'clear_automation', track: r.t.id, target: r.lane.target }) },
    ] };
  });

  // a lane that does not exist yet: the editor opens on the selected track, where the Lane list picks the control
  const addLane = () => { const t = track(selTrack); if (t) openAutomation(t.id, get().autoTarget); };
  return (
    <Box className="automation">
      <Group className="auto-bar" gap="xs" wrap="nowrap">
        <Text size="sm" c="dimmed" style={{ whiteSpace: 'nowrap' }}>{rowsCount ? `${rowsCount} lane${rowsCount > 1 ? 's' : ''}${mobile ? '' : ` on ${nTracks} track${nTracks > 1 ? 's' : ''}`}` : 'No automation yet'}</Text>
        <Button size="compact-sm" variant="default" disabled={!cur} onClick={addLane} title="Open the editor on the selected track to automate a control that has no lane yet" style={{ minWidth: 0 }}>
          <Text span size="xs" truncate>{cur ? `+ New lane on ${cur.name}` : '+ New lane'}</Text>
        </Button>
        <Text span size="xs" className="auto-read" ref={readRef} />
      </Group>
      <div ref={wrapRef} className="auto-wrap"><canvas ref={cvRef} className="gesture" /></div>
    </Box>
  );
}
