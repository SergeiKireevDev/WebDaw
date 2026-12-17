// Context menus. Anything can offer one: register a function on an element with `setCtx` (or the
// `useCtx` hook) that returns a MenuSpec for the event, or null to leave it to an enclosing
// element. Opened by right-click, the Menu key, or a long press on a touch screen. Every menu
// ends with a way to comment on what it was opened on.
import { useEffect, useRef, useState, type RefObject } from 'react';
import { Menu, Text } from '@mantine/core';
import { IconMessage } from '@tabler/icons-react';
import type { CommentTarget } from './types';
import { openComment } from '../state/actions';

export type MenuItem = { label: string; hint?: string; title?: string; disabled?: boolean; danger?: boolean; run: () => void } | null;
export interface MenuSpec { title: string; value?: string; items: MenuItem[]; target?: CommentTarget }
export interface MenuEvent { clientX: number; clientY: number; target: EventTarget | null; pointerType?: string }
type CtxFn = (e: MenuEvent) => MenuSpec | null;

const registry = new WeakMap<Element, CtxFn>();
export function setCtx(el: Element, fn: CtxFn | null) { if (fn) registry.set(el, fn); else registry.delete(el); }
/** Give the element behind `ref` a context menu. `fn` may change on every render. */
export function useCtx(ref: RefObject<Element | null>, fn: CtxFn) {
  const f = useRef(fn); f.current = fn;
  useEffect(() => { const el = ref.current; if (!el) return; setCtx(el, (e) => f.current(e)); return () => setCtx(el, null); }, [ref]);
}

function menuFor(e: MenuEvent): MenuSpec | null {
  const el = e.target as Element | null; if (!el || !(el as Element).tagName) return null;
  // fields you type in keep the browser's own menu (paste, spelling…)
  if (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !['range', 'checkbox', 'button'].includes((el as HTMLInputElement).type))) return null;
  for (let n: Element | null = el; n; n = n.parentElement) { const fn = registry.get(n); if (fn) { const m = fn(e); if (m) return m; } }
  return null;
}

type Open = { x: number; y: number; m: MenuSpec } | null;
let openFn: (o: Open) => void = () => {};
export const closeMenu = () => openFn(null);
export function openMenuAt(x: number, y: number, m: MenuSpec) {
  const target = m.target || { kind: 'control', label: [m.title, m.value].filter(Boolean).join(' · ') };
  openFn({ x, y, m: { ...m, items: [...m.items, ...(m.items.length ? [null] : []), { label: 'Comment…', title: 'Write a comment about this; it is sent to the webhook', run: () => openComment(target) }] } });
}

// --------------------------------------------------------------- long press
// A touch held still opens the menu. Canvases that handle their own gestures ask `longPressed`
// on pointermove/pointerup to drop the gesture the press turned into a menu.
const LONG_MS = 480, SLOP = 9;
let pressing: { id: number; x: number; y: number; timer: number } | null = null;
let fired = { id: -1, at: 0 };
// What the browser still sends for the finger that opened a menu: its own contextmenu, emulated
// mouse events and a click. Each is swallowed once, and only shortly after the press: a later
// tap elsewhere must still work.
const pending = { contextmenu: false, mouse: false, click: false };
const owed = (k: keyof typeof pending) => { const due = pending[k] && performance.now() - fired.at < 900; pending[k] = false; return due; };
export const longPressed = (pointerId: number) => fired.id === pointerId && performance.now() - fired.at < 5000;

export function initMenus() {
  window.addEventListener('contextmenu', (e) => {
    // a long press already opened one (Android follows it with its own contextmenu event)
    if (owed('contextmenu')) { e.preventDefault(); return; }
    const m = menuFor(e); if (!m) return;
    e.preventDefault();
    // from the keyboard (Menu key, Shift+F10) there is no pointer position: open beside the control
    const keyed = e.button !== 2 && !e.ctrlKey && e.clientX === 0 && e.clientY === 0;
    const r = (e.target as Element).getBoundingClientRect();
    openMenuAt(keyed ? r.left + r.width / 2 : e.clientX, keyed ? r.bottom : e.clientY, m);
  }, true);
  window.addEventListener('pointerdown', (e) => {
    // a new press is a new gesture: whatever the last long press still expected is not coming
    Object.assign(pending, { contextmenu: false, mouse: false, click: false });
    if (e.pointerType !== 'touch') return;
    if (pressing) { clearTimeout(pressing.timer); pressing = null; return; } // a second finger: a pinch, not a press
    const ev: MenuEvent = { clientX: e.clientX, clientY: e.clientY, target: e.target, pointerType: 'touch' };
    pressing = {
      id: e.pointerId, x: e.clientX, y: e.clientY,
      timer: window.setTimeout(() => {
        pressing = null;
        const m = menuFor(ev); if (!m) return;
        fired = { id: e.pointerId, at: performance.now() };
        Object.assign(pending, { contextmenu: true, mouse: true, click: true });
        navigator.vibrate?.(12);
        openMenuAt(ev.clientX, ev.clientY, m);
      }, LONG_MS),
    };
  }, true);
  const cancel = (e: PointerEvent) => { if (pressing && pressing.id === e.pointerId) { clearTimeout(pressing.timer); pressing = null; } };
  window.addEventListener('pointermove', (e) => { if (pressing && pressing.id === e.pointerId && Math.hypot(e.clientX - pressing.x, e.clientY - pressing.y) > SLOP) cancel(e); }, true);
  window.addEventListener('pointerup', cancel, true);
  window.addEventListener('pointercancel', cancel, true);
  // lifting the finger after a long press must not close the menu it opened: cancelling the
  // touchend stops the emulated mousedown/click that would count as a press outside it
  window.addEventListener('touchend', (e) => { if (performance.now() - fired.at < 5000 && fired.id >= 0 && !(e.target as Element).closest?.('.ctx-menu')) { e.preventDefault(); fired.id = -2; } }, { capture: true, passive: false });
  for (const t of ['mousedown', 'mouseup'] as const) window.addEventListener(t, (e) => {
    if (!pending.mouse || (e.target as Element).closest?.('.ctx-menu')) return;
    if (owed('mouse')) { e.stopPropagation(); if (t === 'mousedown') pending.mouse = true; } // the mouseup still to come
  }, true);
  // the click that ends a long press must not also act on what is under the finger
  window.addEventListener('click', (e) => { if (!(e.target as Element).closest?.('.ctx-menu') && owed('click')) { e.preventDefault(); e.stopPropagation(); } }, true);
}

/** Renders the open context menu. Mount once. */
export function ContextMenuHost() {
  const [open, setOpen] = useState<Open>(null);
  useEffect(() => { openFn = setOpen; const close = () => setOpen(null); window.addEventListener('resize', close); return () => { openFn = () => {}; window.removeEventListener('resize', close); }; }, []);
  if (!open) return null;
  const { x, y, m } = open;
  return (
    <Menu opened onChange={(o) => { if (!o) setOpen(null); }} position="bottom-start" offset={2} withinPortal shadow="md" width={250} keepMounted={false} returnFocus trapFocus>
      <Menu.Target><div style={{ position: 'fixed', left: x, top: y, width: 1, height: 1, pointerEvents: 'none' }} /></Menu.Target>
      <Menu.Dropdown className="ctx-menu" aria-label={m.title}>
        <Menu.Label style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
          <Text span size="xs" fw={700} c="var(--text)" truncate>{m.title}</Text>
          {m.value && <Text span size="xs" c="dimmed" truncate>{m.value}</Text>}
        </Menu.Label>
        {m.items.map((it, i) => (it
          ? <Menu.Item key={i} disabled={it.disabled} title={it.title} color={it.danger ? 'red' : undefined}
              leftSection={it.label === 'Comment…' ? <IconMessage size={14} /> : undefined}
              rightSection={it.hint ? <Text size="xs" c="dimmed">{it.hint}</Text> : undefined}
              onClick={() => { setOpen(null); it.run(); }}>{it.label}</Menu.Item>
          : <Menu.Divider key={i} />))}
      </Menu.Dropdown>
    </Menu>
  );
}
