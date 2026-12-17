// One automation lane of the selected track, large enough to draw in, on the arrangement's time
// axis. Click (tap) adds a point, drag moves it, right-click (long-press) deletes, Shift+click
// adds a step that holds its value.
import { useEffect, useMemo, useRef } from 'react';
import { ActionIcon, Box, Button, Group, Select, Text } from '@mantine/core';
import { IconArrowLeft } from '@tabler/icons-react';
import type { AutoPoint } from '../../lib/types';
import { C, MONO, PPQ, clamp, fmt, meter, posText, sizeCanvas } from '../../lib/util';
import { tone } from '../../lib/palette';
import { rel, useRedraw } from '../../lib/canvas';
import { overlayOpen } from '../../lib/ui';
import { longPressed, useCtx } from '../../lib/menu';
import { cmd, nowTick, scrollTimeline, track, tx, wheelTime, xt } from '../../state/actions';
import { get, set, useDaw } from '../../state/store';
import { autoTargets, barEvery, denorm, norm } from './targets';

type Drag =
  | { mode: 'point'; pointer: number; point: AutoPoint; changed: boolean }
  | { mode: 'pan'; pointer: number; cx: number; sx: number; moved: boolean; tick: number; py: number; shift: boolean }
  | { mode: 'pinch'; d0: number; ppb0: number; tick: number; vx: number };

// the points being edited: a copy of the lane, refreshed whenever the lane changes on the server
const au = { key: '', points: [] as AutoPoint[], drag: null as Drag | null, h: 0 };
// a right press on a point deletes it at once; the contextmenu event that follows must not open the lane's menu
let lastRightDelete = 0;

function ctxOf(G: number) {
  const s = get(); const t = track(s.sel.track); if (!t || !s.project) return null;
  const targets = autoTargets(t);
  const tg = targets.find((x) => x.id === s.autoTarget) || targets[0];
  const lane = t.automation.find((l) => l.target === tg.id);
  const key = JSON.stringify([s.project.revision, t.id, tg.id]);
  if (key !== au.key && !au.drag) { au.key = key; au.points = lane ? lane.points.map((p) => ({ ...p })) : []; }
  const x = (tick: number) => G + tx(tick), tickAt = (px: number) => Math.max(0, xt(px - G));
  const y = (v: number) => 10 + (1 - norm(tg, v)) * (au.h - 20);
  const valAt = (py: number) => denorm(tg, 1 - (py - 10) / (au.h - 20));
  return { t, targets, tg, lane, x, tickAt, y, valAt };
}

function commit(G: number) {
  const c = ctxOf(G); if (!c) return;
  au.points.sort((a, b) => a.time - b.time);
  if (!au.points.length) { if (c.lane) cmd({ cmd: 'clear_automation', track: c.t.id, target: c.tg.id }); return; }
  cmd({ cmd: 'set_automation', track: c.t.id, target: c.tg.id, points: au.points.map((p) => ({ time: p.time / PPQ, value: p.value, hold: !!p.hold })) });
}

export function AutoEditor() {
  const mobile = useDaw((s) => s.mobile);
  const G = useDaw((s) => s.headerW);
  const t = useDaw((s) => s.project?.tracks.find((x) => x.id === s.sel.track));
  const target = useDaw((s) => s.autoTarget);
  useDaw((s) => s.registry);
  const wrapRef = useRef<HTMLDivElement>(null);
  const cvRef = useRef<HTMLCanvasElement>(null);
  const readRef = useRef<HTMLParagraphElement>(null);
  const R = mobile ? 14 : 8; // hit radius of a point

  const options = useMemo(() => {
    if (!t) return [];
    const lanes = new Set(t.automation.map((l) => l.target));
    return autoTargets(t).map((x) => ({ value: x.id, label: `${lanes.has(x.id) ? '● ' : ''}${x.name}` }));
  }, [t]);
  useEffect(() => { if (t && options.length && !options.some((o) => o.value === target)) set({ autoTarget: 'volume' }); }, [t, options, target]);

  const draw = () => {
    const wrap = wrapRef.current, cv = cvRef.current; if (!wrap || !cv || !wrap.clientWidth) return;
    const w = wrap.clientWidth; au.h = Math.max(80, wrap.clientHeight - 2);
    const g = sizeCanvas(cv, w, au.h); const c = ctxOf(G);
    g.fillStyle = C.bg; g.fillRect(0, 0, w, au.h);
    if (!c) return;
    const p = get().project!, m = meter(p);
    const barPx = m.bar / PPQ * get().view.ppb, every = barEvery(barPx);
    const firstBar = Math.max(0, Math.floor(xt(0) / m.bar)), lastBar = Math.ceil(xt(w - G) / m.bar);
    g.font = `10px ${MONO}`; g.textBaseline = 'middle';
    g.fillStyle = C.gutter; g.fillRect(0, 0, G, au.h); g.strokeStyle = C.barMajor; g.beginPath(); g.moveTo(G - 0.5, 0); g.lineTo(G - 0.5, au.h); g.stroke();
    g.save(); g.beginPath(); g.rect(G, 0, w - G, au.h); g.clip();
    const end = Math.max(p.length, ...p.tracks.flatMap((t) => t.clips.map((cl) => cl.start + cl.length)));
    if (c.x(end) < w) { g.fillStyle = C.pastEndSoft; g.fillRect(Math.max(G, c.x(end)), 0, w, au.h); } // past the end of the song
    for (let b = firstBar - (firstBar % every); b <= lastBar; b += every) { const px = Math.round(c.x(b * m.bar)) + 0.5; g.strokeStyle = C.barMajor; g.beginPath(); g.moveTo(px, 0); g.lineTo(px, au.h); g.stroke(); g.fillStyle = C.faint; g.fillText(String(b + 1), px + 3, au.h - 6); }
    const pts = au.points; const col = tone(c.t.color || C.cyan);
    const d = au.drag;
    if (!pts.length) {
      const py = Math.round(c.y(c.tg.now)) + 0.5; g.setLineDash([5, 5]); g.strokeStyle = C.faint; g.beginPath(); g.moveTo(G, py); g.lineTo(w, py); g.stroke(); g.setLineDash([]);
      g.fillStyle = C.faint; g.font = '12px system-ui'; g.fillText(`No automation: ${c.tg.name} stays at ${fmt(c.tg.now)} ${c.tg.unit}. ${mobile ? 'Tap' : 'Click'} to add a point.`, G + 16, Math.max(16, py - 12));
    } else {
      g.strokeStyle = col; g.lineWidth = 1.5; g.beginPath();
      g.moveTo(G, c.y(pts[0].value));
      pts.forEach((pt, i) => { g.lineTo(c.x(pt.time), c.y(pt.value)); if (pt.hold && pts[i + 1]) g.lineTo(c.x(pts[i + 1].time), c.y(pt.value)); });
      g.lineTo(Math.max(w, c.x(pts[pts.length - 1].time)), c.y(pts[pts.length - 1].value)); g.stroke(); g.lineWidth = 1;
      const r = mobile ? 6.5 : 4.5;
      for (const pt of pts) { g.fillStyle = d?.mode === 'point' && pt === d.point ? C.ink : col; g.beginPath(); g.arc(c.x(pt.time), c.y(pt.value), r, 0, 7); g.fill(); if (pt.hold) { g.strokeStyle = C.ink; g.strokeRect(c.x(pt.time) - r - 2, c.y(pt.value) - r - 2, 2 * r + 4, 2 * r + 4); } }
    }
    const px = Math.round(c.x(nowTick())) + 0.5; g.strokeStyle = C.pink; g.beginPath(); g.moveTo(px, 0); g.lineTo(px, au.h); g.stroke();
    g.restore();
    // gutter: the control and the ends of its range
    g.font = `10px ${MONO}`; g.textAlign = 'right'; g.fillStyle = C.dim;
    g.fillText(`${fmt(c.tg.max)} ${c.tg.unit}`, G - 8, 10); g.fillText(`${fmt(c.tg.min)} ${c.tg.unit}`, G - 8, au.h - 10);
    g.textAlign = 'left'; g.font = '12px system-ui'; g.fillStyle = C.text; g.save(); g.beginPath(); g.rect(0, 0, G - 8, au.h); g.clip(); g.fillText(c.tg.name, 10, au.h / 2); g.restore();
    const dp = d?.mode === 'point' ? d.point : null;
    if (readRef.current) readRef.current.textContent = dp ? `${posText(p, dp.time)} → ${fmt(dp.value)} ${c.tg.unit}` : pts.length ? `${pts.length} point${pts.length > 1 ? 's' : ''}` : '';
  };
  useRedraw(draw, wrapRef, { everyFrameWhilePlaying: true });

  const hit = (e: { clientX: number; clientY: number }) => {
    const c = ctxOf(G); const cv = cvRef.current; if (!c || !cv) return null;
    const { x: px, y: py } = rel(e, cv);
    const point = au.points.find((p) => Math.hypot(c.x(p.time) - px, c.y(p.value) - py) < R) || null;
    return { c, px, py, point };
  };
  const snap = (tick: number, fine: boolean) => { const g = fine ? PPQ / 4 : meter(get().project!).beat; return Math.round(tick / g) * g; };
  const addPoint = (h: NonNullable<ReturnType<typeof hit>>, fine: boolean, hold: boolean) => {
    // one point per position: clicking above or below an existing point moves that point
    const time = snap(h.c.tickAt(h.px), fine);
    let point = au.points.find((q) => q.time === time);
    if (point) point.value = h.c.valAt(h.py); else { point = { time, value: h.c.valAt(h.py), hold }; au.points.push(point); au.points.sort((a, b) => a.time - b.time); }
    return point;
  };

  useEffect(() => {
    const cv = cvRef.current!;
    const touches = new Map<number, { x: number; y: number }>();
    const pinch = () => { const [a, b] = [...touches.values()]; return { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2 }; };
    const abort = () => { const d = au.drag; au.drag = null; if (d?.mode === 'point' && d.changed) au.key = ''; draw(); };
    const down = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (touches.size === 2) {
          abort();
          const p = pinch(), vx = p.mx - cv.getBoundingClientRect().left - G;
          au.drag = { mode: 'pinch', d0: Math.max(20, p.d), ppb0: get().view.ppb, vx, tick: xt(vx) }; return;
        }
        if (touches.size > 2) return;
      }
      const h = hit(e); if (!h) return;
      if (e.button === 2 && h.point && e.pointerType !== 'touch') { e.preventDefault(); lastRightDelete = performance.now(); au.points.splice(au.points.indexOf(h.point), 1); commit(G); draw(); return; }
      if (e.button !== 0 || (!h.point && h.px < G)) return;
      cv.setPointerCapture(e.pointerId);
      if (h.point) { au.drag = { mode: 'point', pointer: e.pointerId, point: h.point, changed: false }; draw(); return; }
      if (e.pointerType === 'touch') {
        // a finger on empty space scrolls through the song; lifted without moving, it adds a point
        au.drag = { mode: 'pan', pointer: e.pointerId, cx: e.clientX, sx: get().view.scrollX, moved: false, tick: h.c.tickAt(h.px), py: h.py, shift: false };
        return;
      }
      au.drag = { mode: 'point', pointer: e.pointerId, point: addPoint(h, e.altKey, e.shiftKey), changed: true }; draw();
    };
    const move = (e: PointerEvent) => {
      if (touches.has(e.pointerId)) touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const d = au.drag;
      if (d?.mode === 'pinch') {
        if (touches.size < 2) return;
        const p = pinch(), ppb = clamp(d.ppb0 * p.d / d.d0, 3, 240);
        set((s) => ({ view: { ...s.view, ppb, scrollX: Math.max(0, d.tick / PPQ * ppb - d.vx), free: s.playing } }));
        return;
      }
      if (!d) { if (e.pointerType === 'mouse') { const h = hit(e); cv.style.cursor = h?.point ? 'grab' : h && h.px >= G ? 'crosshair' : 'default'; } return; }
      if (d.pointer !== e.pointerId) return;
      if (longPressed(e.pointerId)) { abort(); return; }
      if (d.mode === 'pan') {
        const dx = e.clientX - d.cx; if (!d.moved && Math.abs(dx) < 8) return;
        d.moved = true; scrollTimeline(d.sx - dx); return;
      }
      const h = hit(e); if (!h) return;
      d.point.time = snap(h.c.tickAt(h.px), e.altKey); d.point.value = h.c.valAt(h.py); d.changed = true;
      au.points.sort((a, b) => a.time - b.time); draw();
    };
    const up = (e: PointerEvent) => {
      touches.delete(e.pointerId);
      const d = au.drag; if (!d) return;
      if (d.mode === 'pinch') { if (touches.size < 2) au.drag = null; return; }
      if (d.pointer !== e.pointerId) return;
      if (longPressed(e.pointerId)) { abort(); return; }
      au.drag = null;
      if (d.mode === 'pan') {
        if (d.moved) return;
        const h = hit(e); if (!h) return;
        addPoint(h, false, false); commit(G); draw(); return;
      }
      if (d.changed) commit(G);
      draw();
    };
    const cancel = (e: PointerEvent) => { touches.delete(e.pointerId); abort(); };
    // the editor has nothing to scroll up or down, so the plain wheel moves through the song as well
    const wheel = (e: WheelEvent) => { const r = cv.getBoundingClientRect(); wheelTime(e, e.clientX - r.left - G, true); };
    const noMenu = (e: Event) => e.preventDefault();
    cv.addEventListener('pointerdown', down); cv.addEventListener('pointermove', move); cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', cancel);
    cv.addEventListener('wheel', wheel, { passive: false }); cv.addEventListener('contextmenu', noMenu);
    return () => {
      cv.removeEventListener('pointerdown', down); cv.removeEventListener('pointermove', move); cv.removeEventListener('pointerup', up); cv.removeEventListener('pointercancel', cancel);
      cv.removeEventListener('wheel', wheel); cv.removeEventListener('contextmenu', noMenu);
      au.drag = null;
    };
  }, [G, R]); // eslint-disable-line react-hooks/exhaustive-deps

  // Esc goes back to every lane of the song
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || overlayOpen()) return;
      const a = document.activeElement as HTMLElement | null;
      if (a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && (a as HTMLInputElement).type !== 'range'))) return;
      e.preventDefault(); e.stopImmediatePropagation(); set({ autoView: 'all' });
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);

  // a right-click on a point deletes it at once (mouse); a long press on one offers to (touch)
  useCtx(cvRef, (e) => {
    if (performance.now() - lastRightDelete < 700) return null;
    const h = hit(e); if (!h) return null;
    const c = h.c, label = `Automation of ${c.tg.name} on ${c.t.name}`;
    const target = { kind: 'automation', label, track: c.t.id, param: c.tg.id, points: au.points.length };
    if (h.point) {
      if (e.pointerType !== 'touch') return null;
      const pt = h.point;
      return { title: `Point at ${posText(get().project!, pt.time)}`, value: `${fmt(pt.value)} ${c.tg.unit}`, target, items: [
        { label: 'Delete point', danger: true, run: () => { au.points.splice(au.points.indexOf(pt), 1); commit(G); draw(); } },
        { label: pt.hold ? 'Ramp to the next point' : 'Hold until the next point', run: () => { pt.hold = !pt.hold; commit(G); draw(); } },
      ] };
    }
    if (h.px < G) return null;
    return { title: c.tg.name, value: c.t.name, target, items: [
      { label: 'Clear lane', danger: true, disabled: !au.points.length, run: () => { au.points = []; commit(G); draw(); } },
      { label: 'Back to all lanes', hint: 'Esc', run: () => set({ autoView: 'all' }) },
    ] };
  });

  return (
    <Box className="automation">
      <Group className="auto-bar" gap="xs" wrap="nowrap">
        <ActionIcon size="md" onClick={() => set({ autoView: 'all' })} title="Back to every lane of the song (Esc)" aria-label="All lanes"><IconArrowLeft size={16} /></ActionIcon>
        {!mobile && <Text size="sm" fw={700} truncate maw={160}>{t?.name}</Text>}
        <Select size="xs" data={options} value={t ? target : null} onChange={(v) => v && set({ autoTarget: v })} allowDeselect={false} searchable
          aria-label="Lane" placeholder={t ? 'Lane' : 'Select a track'} style={{ flex: mobile ? 1 : '0 1 280px', minWidth: 0 }} comboboxProps={{ withinPortal: true }} />
        <Button size="compact-sm" variant="default" disabled={!t} onClick={() => { au.points = []; commit(G); draw(); }}>{mobile ? 'Clear' : 'Clear lane'}</Button>
        {!mobile && <Text span size="xs" c="dimmed" ref={readRef} style={{ whiteSpace: 'nowrap' }} />}
      </Group>
      <div ref={wrapRef} className="auto-wrap edit"><canvas ref={cvRef} className="gesture" /></div>
    </Box>
  );
}
