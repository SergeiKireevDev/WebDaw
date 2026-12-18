import { useRef } from 'react';
import { describe, expect, test } from 'vitest';
import { closeMenu, longPressed, openMenuAt, setCtx, useCtx } from '../src/lib/menu';
import { autoItems, noAuto } from '../src/lib/menuItems';
import { askText, askValue, confirm, errMsg, overlayOpen, toast } from '../src/lib/ui';
import { fmt, isTouchDevice, meter, pitchName, posText, sizeCanvas, songEnd, trackKind, trim } from '../src/lib/util';
import { isLog } from '../src/lib/params';
import { useRedraw, rel } from '../src/lib/canvas';
import { bumpRedraw, get, onFrame, runFrame, set } from '../src/state/store';
import { contextMenu, loadSong, menuItem, mouse, pointer, renderUI, tick, until } from './render';
import { server } from './server';
import { project } from './fixtures';

describe('util', () => {
  test('formatting and music helpers', () => {
    expect(fmt(3)).toBe('3'); expect(fmt(123.4)).toBe('123'); expect(fmt(12.34)).toBe('12.3'); expect(fmt(1.234)).toBe('1.23');
    expect(trim(1.50, 2)).toBe('1.5');
    expect(pitchName(60)).toBe('C4'); expect(pitchName(-1)).toBe('B-2');
    const p = project();
    expect(meter(p)).toEqual({ beat: 960, bar: 3840 });
    expect(posText(p, 3840 + 960 * 2)).toBe('2.3');
    expect(songEnd(p)).toBe(3840 * 8);
    expect(trackKind(p.tracks[0])).toBe('drums'); expect(trackKind(p.tracks[2])).toBe('audio');
    expect(trackKind({ kind: 'instrument', instrument: null })).toBe('instrument');
    expect(typeof isTouchDevice()).toBe('boolean');
    expect(isLog({ name: 'f', min: 20, max: 20000, default: 1000 })).toBe(true);
    expect(isLog({ name: 'g', min: -24, max: 24, default: 0 })).toBe(false);
    const c = document.createElement('canvas'); sizeCanvas(c, 10, 5); expect(c.style.width).toBe('10px'); sizeCanvas(c, 10, 5);
    expect(errMsg(new Error('x'))).toBe('x'); expect(errMsg('y')).toBe('y');
  });
});

describe('dialogs and notifications', () => {
  test('askText, askValue, confirm resolve with what was chosen', async () => {
    await renderUI(<div />);
    const submit = async (v: string) => {
      const input = await until(() => document.querySelector<HTMLInputElement>('.mantine-Modal-content input'));
      input.focus(); document.execCommand('selectAll'); document.execCommand('insertText', false, v);
      input.form!.requestSubmit();
    };
    const gone = () => until(() => !document.querySelector('.mantine-Modal-content'));
    let p: Promise<unknown> = askText('T', 'Name', 'a'); await submit('b'); expect(await p).toBe('b'); await gone();
    p = askValue('Gain', 0, -10, 10, 'dB'); await submit('25'); expect(await p).toBe(10); await gone();
    p = askValue('Gain', 0, -10, 10); await submit('1.5'); expect(await p).toBe(1.5); await gone();
    p = askValue('Gain', 0, -10, 10); await submit('-'); expect(await p).toBeNull(); await gone();
    for (const f of [() => askText('T', 'Name'), () => askValue('Gain', 0, -1, 1)]) {
      p = f();
      (await until(() => [...document.querySelectorAll<HTMLElement>('.mantine-Modal-content button')].find((b) => b.textContent === 'Cancel'))).click();
      expect(await p).toBeNull(); await gone();
    }
    p = askText('T', 'Name'); await until(() => document.querySelector('.mantine-Modal-content'));
    (document.querySelector('.mantine-Modal-close') as HTMLElement).click(); expect(await p).toBeNull(); await gone();
    p = confirm('Sure?', 'Really', 'Yes', true);
    (await until(() => [...document.querySelectorAll<HTMLElement>('button')].find((b) => b.textContent === 'Yes'))).click();
    expect(await p).toBe(true); await gone();
    p = confirm('Sure?', 'Really');
    (await until(() => [...document.querySelectorAll<HTMLElement>('button')].find((b) => b.textContent === 'Cancel'))).click();
    expect(await p).toBe(false);
  });
  test('toast kinds and closing', async () => {
    await renderUI(<div />);
    const close = toast('stays', '', 0); toast('bad', 'err'); toast('agent', 'agent');
    await until(() => document.body.textContent!.includes('stays'));
    close(); await until(() => !document.body.textContent!.includes('stays'));
  });
  test('overlayOpen sees open dialogs and menus only', async () => {
    await renderUI(<div />);
    expect(overlayOpen()).toBe(false);
    const p = askText('T', 'Name');
    await until(() => overlayOpen());
    (document.querySelector('.mantine-Modal-close') as HTMLElement).click(); await p;
    await until(() => !overlayOpen());
  });
});

describe('context menus', () => {
  function Target() {
    const outer = useRef<HTMLDivElement>(null), inner = useRef<HTMLDivElement>(null);
    useCtx(outer, () => ({ title: 'Outer', value: 'v', items: [{ label: 'Outer action', run: () => set({ tab: 'history' }) }] }));
    useCtx(inner, (e) => (e.clientX > 150 ? null : { title: 'Inner', items: [{ label: 'Inner action', hint: 'I', run: () => set({ tab: 'agents' }) }, null, { label: 'Off', disabled: true, run: () => {} }, { label: 'Danger', danger: true, run: () => {} }], target: { kind: 'x', label: 'X target' } }));
    return (
      <div ref={outer} id="outer" style={{ width: 300, height: 100 }}>
        <div ref={inner} id="inner" style={{ width: 200, height: 50 }}>inner</div>
        <input id="text" /><input id="range" type="range" />
      </div>
    );
  }
  test('right-click opens the nearest menu; it ends with Comment…', async () => {
    await loadSong();
    await renderUI(<Target />);
    const inner = document.getElementById('inner')!;
    contextMenu(inner, { x: 20, y: 20 });
    await until(() => menuItem('Inner action'));
    expect(menuItem('Off')!.hasAttribute('data-disabled')).toBe(true);
    menuItem('Comment…')!.click();
    expect(get().composing!.target.label).toBe('X target');
    // beyond x=150 the inner element declines and the outer one answers
    contextMenu(inner, { x: 180, y: 20 });
    await until(() => menuItem('Outer action'));
    menuItem('Outer action')!.click(); expect(get().tab).toBe('history');
    contextMenu(document.getElementById('outer')!, { x: 10, y: 80 }); await until(() => menuItem('Comment…'));
    menuItem('Comment…')!.click(); expect(get().composing!.target.label).toBe('Outer · v');
  });
  test('text fields keep the browser menu; the keyboard menu key opens beside the element', async () => {
    await loadSong();
    await renderUI(<Target />);
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 });
    document.getElementById('text')!.dispatchEvent(ev); expect(ev.defaultPrevented).toBe(false);
    const r = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5, button: 2 });
    document.getElementById('range')!.dispatchEvent(r); expect(r.defaultPrevented).toBe(true);
    closeMenu(); await tick(30);
    const k = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 0, clientY: 0, button: 0 });
    document.getElementById('inner')!.dispatchEvent(k);
    await until(() => menuItem('Inner action'));
    window.dispatchEvent(new Event('resize')); await until(() => !menuItem('Inner action'));
    // nothing registered: no menu
    const none = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 });
    document.body.dispatchEvent(none); expect(none.defaultPrevented).toBe(false);
  });
  test('a long press opens the menu; moving or a second finger cancels it', async () => {
    await loadSong();
    await renderUI(<Target />);
    const inner = document.getElementById('inner')!;
    const T = { pointerType: 'touch' };
    pointer('pointerdown', { x: 20, y: 20 }, { ...T, pointerId: 5 }, inner);
    pointer('pointermove', { x: 60, y: 20 }, { ...T, pointerId: 5 }, inner);
    await tick(560); expect(menuItem('Inner action')).toBeUndefined();
    pointer('pointerup', { x: 60, y: 20 }, { ...T, pointerId: 5 }, inner);
    pointer('pointerdown', { x: 20, y: 20 }, { ...T, pointerId: 6 }, inner);
    pointer('pointerdown', { x: 40, y: 20 }, { ...T, pointerId: 7 }, inner);
    await tick(560); expect(menuItem('Inner action')).toBeUndefined();
    pointer('pointerup', { x: 20, y: 20 }, { ...T, pointerId: 6 }, inner); pointer('pointerup', { x: 20, y: 20 }, { ...T, pointerId: 7 }, inner);
    pointer('pointerdown', { x: 20, y: 20 }, { ...T, pointerId: 8 }, inner);
    await tick(560);
    await until(() => menuItem('Inner action'));
    expect(longPressed(8)).toBe(true); expect(longPressed(9)).toBe(false);
    // the browser's own contextmenu and the click after a long press are swallowed
    const cm = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 });
    inner.dispatchEvent(cm); expect(cm.defaultPrevented).toBe(true);
    const te = new TouchEvent('touchend', { bubbles: true, cancelable: true }); inner.dispatchEvent(te); expect(te.defaultPrevented).toBe(true);
    const md = new MouseEvent('mousedown', { bubbles: true }); inner.dispatchEvent(md);
    const ck = new MouseEvent('click', { bubbles: true, cancelable: true }); inner.dispatchEvent(ck); expect(ck.defaultPrevented).toBe(true);
    // only that one: the next click (a real tap elsewhere) goes through
    const ck2 = new MouseEvent('click', { bubbles: true, cancelable: true }); inner.dispatchEvent(ck2); expect(ck2.defaultPrevented).toBe(false);
    const md2 = new MouseEvent('mouseup', { bubbles: true }); inner.dispatchEvent(md2);
    const cm2 = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }); inner.dispatchEvent(cm2); expect(cm2.defaultPrevented).toBe(true); // a real right-click opens a menu again
    // a long press that the browser follows with no click at all: the next press clears what it was owed
    closeMenu(); await tick(30);
    pointer('pointerdown', { x: 20, y: 20 }, { ...T, pointerId: 12 }, inner); await tick(560);
    pointer('pointerup', { x: 20, y: 20 }, { ...T, pointerId: 12 }, inner);
    pointer('pointerdown', { x: 20, y: 20 }, { pointerId: 13 }, inner); pointer('pointerup', { x: 20, y: 20 }, { pointerId: 13 }, inner);
    const ck3 = new MouseEvent('click', { bubbles: true, cancelable: true }); inner.dispatchEvent(ck3); expect(ck3.defaultPrevented).toBe(false);
    pointer('pointerup', { x: 20, y: 20 }, { ...T, pointerId: 8 }, inner);
    expect(menuItem('Inner action')).toBeTruthy();
    // a long press on nothing with a menu opens nothing
    pointer('pointerdown', { x: 5, y: 5 }, { ...T, pointerId: 10 }, document.body);
    await tick(560); pointer('pointercancel', { x: 5, y: 5 }, { ...T, pointerId: 10 }, document.body);
    mouse('click', { x: 1, y: 1 }, {}, document.body);
  });
  test('openMenuAt and setCtx directly; automation items', async () => {
    await tick(950); // past the window in which a long press swallows the next contextmenu
    await loadSong();
    await renderUI(<div id="plain" style={{ width: 50, height: 50 }} />);
    const el = document.getElementById('plain')!;
    setCtx(el, () => ({ title: 'Plain', items: [] }));
    contextMenu(el, { x: 5, y: 5 }); await until(() => menuItem('Comment…'));
    setCtx(el, null); closeMenu();
    openMenuAt(10, 10, { title: 'Direct', items: [...autoItems('bass', 'volume', ': volume'), noAuto('not here')] });
    await until(() => menuItem('Open automation: volume'));
    expect(menuItem('Open automation')!.hasAttribute('data-disabled')).toBe(false);
    menuItem('Delete automation: volume')!.click(); await until(() => server.lastCommand()?.cmd === 'clear_automation');
    openMenuAt(10, 10, { title: 'Direct', items: [...autoItems('vox', 'pan'), noAuto('not here')] });
    await until(() => menuItem('Open automation'));
    expect(menuItem('Delete automation')).toBeUndefined();
    menuItem('Open automation')!.click(); expect(get()).toMatchObject({ tab: 'auto', autoTarget: 'pan' });
  });
});

describe('canvas helpers and the frame loop', () => {
  test('useRedraw draws on changes, resizes, and every frame while playing', async () => {
    let n = 0;
    function C({ every }: { every?: boolean }) {
      const ref = useRef<HTMLDivElement>(null);
      useRedraw(() => { n++; }, ref, { everyFrameWhilePlaying: true, everyFrame: every });
      return <div ref={ref} style={{ width: 10, height: 10 }} />;
    }
    const r = await renderUI(<C />);
    await until(() => n > 0);
    const a = n; bumpRedraw(); await until(() => n > a);
    set({ playing: true }); const b = n; runFrame(0); expect(n).toBe(b + 1);
    set({ playing: false }); const c = n; runFrame(0); expect(n).toBe(c);
    await r.rerender(<C every />); const d = n; runFrame(0); expect(n).toBeGreaterThan(d);
    await r.unmount();
    const off = onFrame(() => { n = -1; }); runFrame(0); off(); expect(n).toBe(-1);
    expect(rel({ clientX: 15, clientY: 25 }, document.body)).toEqual({ x: 15, y: 25 });
  });
});
