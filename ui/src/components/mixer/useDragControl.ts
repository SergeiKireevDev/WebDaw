// A control over 0..1 driven by dragging (mouse, pen or touch), arrow keys and double-click.
// Shift slows the drag down from wherever it is, without a jump. The value shown while the
// gesture is open is the component's own; `end` commits it (one gesture = one undo step).
import { useRef } from 'react';
import { longPressed } from '../../lib/menu';
import { clamp } from '../../lib/util';
import { live } from '../../state/store';

export interface DragOpts {
  axis: 'x' | 'y';
  /** Pixels for the full range. */
  span: () => number;
  get: () => number;
  set: (n: number, fine: boolean) => void;
  end: () => unknown;
  reset: () => void;
  /** Size of one arrow-key step, as a fraction of the range. */
  keyStep?: number;
}

export function useDragControl(o: DragOpts) {
  const opts = useRef(o); opts.current = o;
  const d = useRef<{ at: number; n: number; moved: boolean; fine: boolean; id: number } | null>(null);
  const timer = useRef<number | null>(null);
  const begin = () => { live.sliderBusy++; };
  const finish = async () => { try { await opts.current.end(); } finally { live.sliderBusy = Math.max(0, live.sliderBusy - 1); } };
  const pos = (e: React.PointerEvent) => (opts.current.axis === 'y' ? -e.clientY : e.clientX);
  return {
    tabIndex: 0,
    role: 'slider',
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId); e.currentTarget.focus({ preventScroll: true });
      d.current = { at: pos(e), n: opts.current.get(), moved: false, fine: false, id: e.pointerId };
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      const g = d.current; if (!g || g.id !== e.pointerId) return;
      if (longPressed(e.pointerId)) { if (g.moved) { d.current = null; finish(); } else d.current = null; return; }
      const p = pos(e);
      if (!g.moved) { if (Math.abs(p - g.at) < 3) return; g.moved = true; begin(); e.currentTarget.classList.add('drag'); }
      if (g.fine !== e.shiftKey) { g.fine = e.shiftKey; g.at = p; g.n = opts.current.get(); }
      opts.current.set(clamp(g.n + (p - g.at) / (Math.max(20, opts.current.span()) * (g.fine ? 8 : 1)), 0, 1), g.fine);
    },
    onPointerUp: (e: React.PointerEvent<HTMLElement>) => {
      const g = d.current; d.current = null;
      e.currentTarget.classList.remove('drag');
      if (g && g.moved) finish();
    },
    onPointerCancel: (e: React.PointerEvent<HTMLElement>) => {
      const g = d.current; d.current = null;
      e.currentTarget.classList.remove('drag');
      if (g && g.moved) finish();
    },
    onDoubleClick: (e: React.MouseEvent) => { e.stopPropagation(); opts.current.reset(); },
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
      const dir = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? -1 : 0;
      if (!dir) return;
      e.preventDefault(); e.stopPropagation();
      if (timer.current === null) begin();
      const step = (opts.current.keyStep ?? 1 / 66) * (e.shiftKey ? 0.1 : 1);
      opts.current.set(clamp(opts.current.get() + dir * step, 0, 1), e.shiftKey);
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = window.setTimeout(() => { timer.current = null; finish(); }, 400);
    },
  };
}
