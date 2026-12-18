// Controls bound to device parameters: knobs, option buttons, toggles, and displays with
// points you drag. They all read and write a CardModel; while one moves, the value is heard
// (live preview) and on release it is saved as one undo step.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Button, SegmentedControl } from '@mantine/core';
import { setCtx, useCtx, longPressed, type MenuSpec } from '../../lib/menu';
import { autoItems } from '../../lib/menuItems';
import { clamp, trim } from '../../lib/util';
import { useDaw } from '../../state/store';
import { DC, MONO10, TITLES, fmtVal, fromNorm, isInt, tidy, toNorm, useCard, type CardModel } from './model';

/** The context menu for one or more parameters of a device: each one's automation lane, then
 *  the usual value actions. `o.edit` types a value into the control. */
export function paramMenu(card: CardModel, names: string[], o: { edit?: () => void } = {}): MenuSpec | null {
  const ps = [...new Set(names)].map((n) => card.param(n)).filter((p): p is NonNullable<typeof p> => !!p); if (!ps.length) return null;
  const label = (p: { name: string }) => p.name.replace(/_/g, ' ');
  const items = ps.flatMap((p) => autoItems(card.t.id, `${card.id}:${p.name}`, ps.length > 1 ? ': ' + label(p) : ''));
  items.push(null);
  if (o.edit) items.push({ label: 'Enter value…', run: o.edit });
  items.push({ label: 'Reset to default', hint: ps.length === 1 ? fmtVal(ps[0], ps[0].default) : '', disabled: ps.every((p) => card.p[p.name] === p.default), run: () => { card.commit(Object.fromEntries(ps.map((p) => [p.name, p.default]))); } });
  const title = `${TITLES[card.d.kind] || card.d.kind} · ${ps.map(label).join(', ')}`, value = ps.length === 1 ? fmtVal(ps[0], card.p[ps[0].name]) : '';
  // what a comment made from this menu is about
  const target = { kind: 'param', label: `${card.t.name} · ${title}${value ? ', ' + value : ''}`, track: card.t.id, device: card.id, params: Object.fromEntries(ps.map((p) => [p.name, card.p[p.name]])) };
  return { title, value, target, items };
}

function arc(a0: number, a1: number) {
  const pt = (a: number) => [22 + 16 * Math.cos(a * Math.PI / 180), 22 + 16 * Math.sin(a * Math.PI / 180)];
  if (Math.abs(a1 - a0) < 0.5) return '';
  const [lo, hi] = a0 < a1 ? [a0, a1] : [a1, a0];
  const [x0, y0] = pt(lo), [x1, y1] = pt(hi);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A16 16 0 ${hi - lo > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}
const TRACK_ARC = arc(135, 405);

export interface KnobProps { card: CardModel; name: string; label?: string; mini?: boolean; big?: boolean; color?: string; fmt?: (v: number) => string; off?: boolean; note?: string }

/** A knob (or, with `mini`, a compact number you drag) bound to one parameter. */
export function Knob({ card, name, label, mini, big, color, fmt, off, note }: KnobProps) {
  useCard(card);
  const p = card.param(name);
  const ref = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState(false);
  const drag = useRef<{ y: number; n: number; moved: boolean; onValue: boolean; scale: number; id: number } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const nudge = (dn: number) => {
    if (!p) return;
    const cur = card.p[name];
    let v = fromNorm(p, toNorm(p, cur) + dn);
    if (isInt(p) && v === cur) v = clamp(cur + Math.sign(dn), p.min, p.max);
    card.begin([name]); card.set({ [name]: v });
    clearTimeout(timer.current); timer.current = window.setTimeout(() => card.end([name]), 350);
  };
  const nudgeRef = useRef(nudge); nudgeRef.current = nudge;
  // the wheel only turns a knob that has been clicked, so scrolling past never changes a value
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const h = (e: WheelEvent) => { if (document.activeElement !== el) return; e.preventDefault(); nudgeRef.current((e.deltaY < 0 ? 1 : -1) * (e.shiftKey ? 0.002 : 0.02)); };
    el.addEventListener('wheel', h, { passive: false });
    return () => el.removeEventListener('wheel', h);
  }, []);
  useCtx(ref, () => paramMenu(card, [name], { edit: () => setEditing(true) }));
  if (!p) return null;

  const v = card.p[name], n = toNorm(p, v);
  const text = (x: number) => (fmt ? fmt(x) : fmtVal(p, x));
  const bipolar = p.min < 0 && p.max > 0;
  const a = 135 + 270 * n;
  const auto = card.t.automation.some((l) => l.target === `${card.id}:${name}`);
  const title = `${p.desc || name} (${name})\nDrag up or down · Shift for fine steps · double-click to reset · click the value to type one · right-click or long-press for automation and more`
    + (auto ? '\nThis parameter has an automation lane, which takes over during playback.' : '') + (note ? '\n' + note : '');

  return (
    <div ref={ref} className={'knob' + (mini ? ' mini' : '') + (big ? ' big' : '') + (auto ? ' auto' : '') + (off ? ' off' : '')}
      tabIndex={0} role="slider" data-param={name} aria-label={name} aria-valuemin={p.min} aria-valuemax={p.max} aria-valuenow={v} aria-valuetext={text(v)}
      title={title} style={color ? ({ '--kc': color } as CSSProperties) : undefined}
      onPointerDown={(e) => {
        if (e.button !== 0 || (e.target as HTMLElement).tagName === 'INPUT') return;
        e.currentTarget.setPointerCapture(e.pointerId); e.currentTarget.focus({ preventScroll: true });
        drag.current = { y: e.clientY, n: toNorm(p, card.p[name]), moved: false, onValue: !!(e.target as HTMLElement).closest('.kv'), scale: 0, id: e.pointerId };
      }}
      onPointerMove={(e) => {
        const d = drag.current; if (!d || d.id !== e.pointerId) return;
        if (longPressed(e.pointerId)) { drag.current = null; if (d.moved) { e.currentTarget.classList.remove('drag'); card.end([name]); } return; }
        const dy = d.y - e.clientY;
        if (!d.moved) { if (Math.abs(dy) < 3) return; d.moved = true; card.begin([name]); e.currentTarget.classList.add('drag'); }
        // Shift slows the knob down from wherever it is, without a jump
        const scale = e.shiftKey ? 1400 : e.pointerType === 'touch' ? 220 : 170;
        if (d.scale !== scale) { d.n = toNorm(p, card.p[name]); d.y = e.clientY; d.scale = scale; return; }
        card.set({ [name]: fromNorm(p, d.n + dy / scale) });
      }}
      onPointerUp={(e) => {
        const d = drag.current; drag.current = null; if (!d) return;
        e.currentTarget.classList.remove('drag');
        if (d.moved) card.end([name]); else if (d.onValue && !longPressed(e.pointerId)) setEditing(true);
      }}
      onPointerCancel={(e) => { const d = drag.current; drag.current = null; e.currentTarget.classList.remove('drag'); if (d?.moved) card.end([name]); }}
      onDoubleClick={(e) => { if ((e.target as HTMLElement).tagName !== 'INPUT') card.commit({ [name]: p.default }); }}
      onKeyDown={(e) => {
        if ((e.target as HTMLElement).tagName === 'INPUT') return;
        const dir = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? -1 : 0;
        if (!dir) return;
        e.preventDefault(); e.stopPropagation(); nudge(dir * (e.shiftKey ? 0.002 : 0.02));
      }}>
      {!mini && (
        <svg viewBox="0 0 44 44">
          <path className="kt" d={TRACK_ARC} />
          <path className="ka" d={arc(bipolar ? 135 + 270 * toNorm(p, 0) : 135, a)} />
          <line className="kp" x1="22" y1="22" x2={(22 + 11 * Math.cos(a * Math.PI / 180)).toFixed(2)} y2={(22 + 11 * Math.sin(a * Math.PI / 180)).toFixed(2)} />
        </svg>
      )}
      <div className="kv">{editing ? <ValueInput card={card} name={name} onDone={() => setEditing(false)} /> : text(v)}</div>
      <div className="kl">{label ?? name.replace(/_/g, ' ')}</div>
    </div>
  );
}

function ValueInput({ card, name, onDone }: { card: CardModel; name: string; onDone: () => void }) {
  const p = card.param(name)!;
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  const finish = (ok: boolean) => {
    if (done.current) return; done.current = true;
    const raw = (ref.current?.value || '').trim().toLowerCase(); let v = parseFloat(raw);
    if (/k$/.test(raw)) v *= 1000;
    onDone();
    if (ok && Number.isFinite(v)) card.commit({ [name]: tidy(p, v) });
  };
  return (
    <input ref={ref} defaultValue={trim(card.p[name], 4)} title={`${p.min} to ${p.max}${p.unit ? ' ' + p.unit : ''}`} inputMode="decimal"
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); }}
      onBlur={() => finish(true)} onPointerDown={(e) => e.stopPropagation()} />
  );
}

const ICONS: Record<string, string> = {
  saw: 'M1 10L10 2V10L19 2V10', square: 'M1 10V2H10V10H19V2', triangle: 'M1 6L5.5 2L14.5 10L19 6', sine: 'M1 6C4 -2 7 -2 10 6S16 14 19 6',
  lp: 'M1 4H10C14 4 15 6 18 11', hp: 'M2 11C5 6 6 4 10 4H19', bp: 'M1 11C6 11 7 2 10 2S14 11 19 11', off: 'M1 6H19',
};
const icon = (o: string) => <svg className="segicon" viewBox="0 0 20 12"><path d={ICONS[o]} /></svg>;

/** One button per option of an enumerated parameter. */
export function Seg({ card, name, icons, labels, title, fullWidth }: { card: CardModel; name: string; icons?: boolean; labels?: string[]; title?: string; fullWidth?: boolean }) {
  useCard(card);
  const mobile = useDaw((s) => s.mobile);
  const ref = useRef<HTMLDivElement>(null);
  useCtx(ref, () => paramMenu(card, [name]));
  const p = card.param(name); if (!p || !p.options) return null;
  const cur = Math.round(card.p[name]);
  const lab = (o: string, i: number): ReactNode => (icons && ICONS[o] ? icon(o) : labels?.[i] ?? o);
  if (p.options.length <= 5) {
    return (
      <div ref={ref} data-param={name} title={title ?? `${p.desc || name} (${name})`} className="segwrap">
        <SegmentedControl size={mobile ? 'sm' : 'xs'} fullWidth={fullWidth} value={String(cur)} color="dark.5"
          onChange={(v) => card.commit({ [name]: +v })}
          data={p.options.map((o, i) => ({ value: String(i), label: <span title={`${name}: ${o}`}>{lab(o, i)}</span> }))}
          styles={{ root: { background: DC.bg, border: '1px solid var(--line)' }, label: { paddingInline: 6, fontSize: 11 } }} />
      </div>
    );
  }
  return (
    <div ref={ref} className="seg" data-param={name} title={title ?? `${p.desc || name} (${name})`}>
      {p.options.map((o, i) => <button key={i} type="button" className={i === cur ? 'on' : ''} title={`${name}: ${o}`} onClick={() => card.commit({ [name]: i })}>{lab(o, i)}</button>)}
    </div>
  );
}

/** An on/off parameter as a single lit button. */
export function Toggle({ card, name, label }: { card: CardModel; name: string; label: string }) {
  useCard(card);
  const mobile = useDaw((s) => s.mobile);
  const ref = useRef<HTMLButtonElement>(null);
  useCtx(ref, () => paramMenu(card, [name]));
  const p = card.param(name); if (!p) return null;
  const on = card.p[name] >= 0.5;
  return (
    <Button ref={ref} size={mobile ? 'xs' : 'compact-xs'} variant={on ? 'light' : 'default'} color="cyan" data-param={name} title={`${p.desc || name} (${name})`}
      onClick={() => card.commit({ [name]: on ? 0 : 1 })}>{label}</Button>
  );
}

// ------------------------------------------------------------------- displays
export interface Handle { key: string; x: number; y: number; names: string[]; cursor?: string; r?: number; [k: string]: unknown }
export interface DragInfo { hd: Handle; x0: number; y0: number; dx: number; dy: number; start: Record<string, number>; moved: boolean }
type Vals = { [k: string]: number | undefined };
export interface InteractOpts {
  handles: () => Handle[];
  grab?: (x: number, y: number) => Handle | null;
  move: (hd: Handle, x: number, y: number, e: { shiftKey: boolean }, drag: DragInfo) => Vals | null;
  dbl?: (hd: Handle) => Vals | null;
  wheel?: (hd: Handle, e: WheelEvent) => Record<string, number> | null;
}
export interface St { hover: string | null; active: string | null }
export type DrawFn = (g: CanvasRenderingContext2D, w: number, h: number, st: St) => void;

/** A canvas the card redraws when its values change (and every frame while live data flows, or
 *  always with `anim`). With `interact`, points on it can be dragged. Its drawing is at a fixed
 *  logical size and shrinks with the screen; pointer positions are scaled back. */
export function Display({ card, w, h, draw, live = false, anim = false, interact, title }: { card: CardModel; w: number; h: number; draw: DrawFn; live?: boolean; anim?: boolean; interact?: InteractOpts; title?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const st = useRef<St>({ hover: null, active: null });
  const drawRef = useRef(draw); drawRef.current = draw;
  const ia = useRef(interact); ia.current = interact;
  const drag = useRef<(DragInfo & { id: number }) | null>(null);
  const wheelTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    const hero = {
      live, anim,
      draw: () => {
        const c = ref.current; if (!c) return;
        const dpr = window.devicePixelRatio || 1, W = Math.round(w * dpr), H = Math.round(h * dpr);
        if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
        const g = c.getContext('2d')!; g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.fillStyle = DC.bg; g.fillRect(0, 0, w, h); g.font = MONO10; g.textBaseline = 'middle'; g.textAlign = 'left'; g.lineWidth = 1;
        drawRef.current(g, w, h, st.current);
      },
    };
    card.heroes.add(hero); hero.draw();
    return () => { card.heroes.delete(hero); };
  }, [card, w, h, live, anim]);

  const pos = (e: { clientX: number; clientY: number }) => { const r = ref.current!.getBoundingClientRect(); const s = w / (r.width || w); return [(e.clientX - r.left) * s, (e.clientY - r.top) * s] as const; };
  const find = (x: number, y: number, touch: boolean) => {
    const o = ia.current; if (!o) return null;
    let best: Handle | null = null, bd = 1e9;
    for (const hd of o.handles()) { const d = Math.hypot(hd.x - x, hd.y - y); if (d < (hd.r || 13) * (touch ? 1.7 : 1) && d < bd) { best = hd; bd = d; } }
    return best || (o.grab ? o.grab(x, y) : null);
  };
  const setHover = (k: string | null) => { if (k !== st.current.hover) { st.current.hover = k; card.dirty = true; } };

  useEffect(() => {
    const c = ref.current; if (!c || !interact) return;
    setCtx(c, (e) => { const [x, y] = pos(e); const hd = find(x, y, e.pointerType === 'touch'); return hd ? paramMenu(card, hd.names) : null; });
    const onWheel = (e: WheelEvent) => {
      const o = ia.current; if (!o?.wheel) return;
      const [x, y] = pos(e); const hd = find(x, y, false); if (!hd) return;
      const vals = o.wheel(hd, e); if (!vals) return;
      e.preventDefault(); const names = Object.keys(vals); if (!names.length) return;
      card.begin(names); card.set(vals); clearTimeout(wheelTimer.current); wheelTimer.current = window.setTimeout(() => card.end(names), 350);
    };
    c.addEventListener('wheel', onWheel, { passive: false });
    return () => { setCtx(c, null); c.removeEventListener('wheel', onWheel); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card, !!interact]);

  const end = () => { const d = drag.current; drag.current = null; if (!d) return; st.current.active = null; card.dirty = true; card.end(d.hd.names); };
  const handlers = interact ? {
    onPointerDown: (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (e.button !== 0) return;
      const [x, y] = pos(e); const hd = find(x, y, e.pointerType === 'touch'); if (!hd) return;
      e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { hd, x0: x, y0: y, dx: hd.x - x, dy: hd.y - y, start: { ...card.p }, moved: false, id: e.pointerId };
      st.current.active = hd.key; setHover(hd.key); card.begin(hd.names); card.dirty = true;
    },
    onPointerMove: (e: React.PointerEvent<HTMLCanvasElement>) => {
      const [x, y] = pos(e); const d = drag.current;
      if (!d) { if (e.pointerType === 'mouse') { const hd = find(x, y, false); setHover(hd ? hd.key : null); e.currentTarget.style.cursor = hd ? hd.cursor || 'grab' : 'default'; } return; }
      if (d.id !== e.pointerId) return;
      if (longPressed(e.pointerId)) { end(); return; }
      if (!d.moved && Math.hypot(x - d.x0, y - d.y0) < 2) return;
      d.moved = true;
      const vals = ia.current!.move(d.hd, x + d.dx, y + d.dy, e, d);
      if (vals) card.set(vals as Record<string, number>);
    },
    onPointerUp: (e: React.PointerEvent) => { end(); if (e.pointerType !== 'mouse') setHover(null); },
    onPointerCancel: end,
    onPointerLeave: (e: React.PointerEvent) => { if (!drag.current && e.pointerType === 'mouse') setHover(null); },
    onDoubleClick: (e: React.MouseEvent) => { const o = ia.current; if (!o?.dbl) return; const [x, y] = pos(e); const hd = find(x, y, false); if (hd) { const vals = o.dbl(hd); if (vals) card.commit(vals as Record<string, number>); } },
  } : {};
  return <canvas ref={ref} className={'disp' + (interact ? ' grab' : '')} title={title} style={{ width: w, maxWidth: '100%', aspectRatio: `${w} / ${h}` }} {...handlers} />;
}
