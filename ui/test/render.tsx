// Rendering components the way the app does, and driving them with real pointer events.
import type { ReactNode } from 'react';
import { MantineProvider } from '@mantine/core';
import { ModalsProvider } from '@mantine/modals';
import { Notifications } from '@mantine/notifications';
import { render } from 'vitest-browser-react';
import { theme } from '../src/theme';
import { ContextMenuHost, initMenus } from '../src/lib/menu';
import { connect, fetchProject } from '../src/state/actions';
import { set } from '../src/state/store';
import { client } from '../src/api/client';
import type { Registry } from '../src/lib/types';
import { ME, PID, server } from './server';

let menus = false;
export async function renderUI(ui: ReactNode) {
  if (!menus) { initMenus(); menus = true; }
  return await render(
    <MantineProvider theme={theme} forceColorScheme="dark">
      <ModalsProvider>
        <Notifications />
        <div style={{ width: 1400, height: 900, display: 'flex', flexDirection: 'column' }}>{ui}</div>
        <ContextMenuHost />
      </ModalsProvider>
    </MantineProvider>,
  );
}

/** Sign in and load the fake server's song into the store, as the editor does when it opens. */
export async function loadSong(opts: { socket?: boolean } = {}) {
  const registry = (await client.GET('/api/devices')).data as unknown as Registry;
  set({ me: ME, authConfig: { google: true }, pid: PID, registry, info: server.projects[0], members: server.members[PID] });
  await fetchProject();
  if (opts.socket) { connect(); await tick(); }
}

export const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
export const frames = (n = 2) => new Promise<void>((r) => { let k = n; const f = () => (--k <= 0 ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); });
/** Wait until `fn` returns truthy (or throw after `ms`). */
export async function until<T>(fn: () => T, ms = 3000): Promise<NonNullable<T>> {
  const t0 = performance.now();
  for (;;) {
    const v = fn(); if (v) return v as NonNullable<T>;
    if (performance.now() - t0 > ms) throw new Error('timed out waiting: ' + fn.toString());
    await tick(10);
  }
}

type Pt = { x: number; y: number };
const opts = (p: Pt, o: PointerEventInit & { pointerType?: string }) => ({ bubbles: true, cancelable: true, composed: true, clientX: p.x, clientY: p.y, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, buttons: 1, ...o });
/** Dispatch a pointer event at viewport coordinates on `el` (default: what is under the point). */
export function pointer(type: string, p: Pt, o: PointerEventInit & { pointerType?: string } = {}, el?: Element) {
  const target = el || document.elementFromPoint(p.x, p.y)!;
  target.dispatchEvent(new PointerEvent(type, opts(p, o)));
  return target;
}
export function mouse(type: string, p: Pt, o: MouseEventInit = {}, el?: Element) {
  const target = el || document.elementFromPoint(p.x, p.y)!;
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, button: 0, ...o }));
  return target;
}
/** Press, move in steps, release: a drag with the mouse (or a finger with pointerType 'touch'). */
export async function drag(el: Element, from: Pt, to: Pt, o: PointerEventInit & { pointerType?: string; steps?: number; hold?: number } = {}) {
  const { steps = 6, hold = 0, ...ev } = o;
  pointer('pointerdown', from, ev, el);
  if (hold) await tick(hold);
  for (let i = 1; i <= steps; i++) { pointer('pointermove', { x: from.x + (to.x - from.x) * i / steps, y: from.y + (to.y - from.y) * i / steps }, ev, el); await tick(); }
  pointer('pointerup', to, { ...ev, buttons: 0 }, el);
  await tick();
}
export const click = async (el: Element, p: Pt, o: PointerEventInit & { pointerType?: string } = {}) => drag(el, p, p, { ...o, steps: 0 });
export function rect(el: Element) { return el.getBoundingClientRect(); }
export const at = (el: Element, x: number, y: number) => { const r = rect(el); return { x: r.left + x, y: r.top + y }; };
export function wheel(el: Element, p: Pt, o: WheelEventInit) { el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, ...o })); }
export function key(k: string, o: KeyboardEventInit = {}, target: EventTarget = window) { target.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k === ' ' ? 'Space' : k, bubbles: true, cancelable: true, ...o })); }
/** Right-click and wait for the menu (any menu still closing is waited out first). */
export async function openCtx(el: Element, p: Pt) {
  await until(() => !document.querySelector('.ctx-menu'));
  contextMenu(el, p);
  await until(() => menuItems().length);
}
export function contextMenu(el: Element, p: Pt) { el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, button: 2 })); }
/** The open context menu's items, by label. */
export function menuItems() { return [...document.querySelectorAll('.ctx-menu [role="menuitem"]')] as HTMLElement[]; }
export function menuItem(label: string | RegExp) {
  return menuItems().find((b) => (typeof label === 'string' ? b.textContent?.startsWith(label) : label.test(b.textContent || '')));
}
