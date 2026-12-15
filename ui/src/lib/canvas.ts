// Canvas views draw imperatively. `useRedraw` calls `draw` at most once per animation frame
// whenever the store changes, the element is resized, or (while the transport plays) every frame.
import { useEffect, useRef } from 'react';
import { get, onFrame, useDaw } from '../state/store';

export function useRedraw(draw: () => void, observe: React.RefObject<Element | null>, opts: { everyFrameWhilePlaying?: boolean; everyFrame?: boolean } = {}) {
  const d = useRef(draw); d.current = draw;
  const o = useRef(opts); o.current = opts;
  useEffect(() => {
    let queued = 0;
    const schedule = () => { if (!queued) queued = requestAnimationFrame(() => { queued = 0; d.current(); }); };
    const unsub = useDaw.subscribe(schedule);
    const unframe = onFrame(() => { if (o.current.everyFrame || (o.current.everyFrameWhilePlaying && get().playing)) d.current(); });
    const ro = new ResizeObserver(schedule);
    if (observe.current) ro.observe(observe.current);
    schedule();
    return () => { unsub(); unframe(); ro.disconnect(); cancelAnimationFrame(queued); };
  }, [observe]);
  // a re-render (new props) redraws too
  useEffect(() => { d.current(); });
}

/** Pointer position relative to an element. */
export function rel(e: { clientX: number; clientY: number }, el: Element) {
  const r = el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top };
}
