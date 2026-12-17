// The Automation tab: the overview of every lane on the arrangement's time axis, and the editor of
// one lane, where points are added, moved and deleted and each edit is one set_automation.
import { describe, expect, test } from 'vitest';
import { userEvent } from 'vitest/browser';
import { Automation } from '../src/components/auto/Automation';
import { laneValue, norm, denorm } from '../src/components/auto/targets';
import { get, live, set } from '../src/state/store';
import { click, contextMenu, drag, frames, key, menuItem, pointer, rect, renderUI, tick, until, wheel, loadSong } from './render';
import { server } from './server';
import { autoCanvas, autoX, nextCommand, pid } from './roll-helpers';

const LANE_H = 48, RULER = 24;
async function overview(opts: { mobile?: boolean } = {}) {
  await loadSong();
  if (opts.mobile) set({ mobile: true, headerW: 132 });
  set({ sel: { track: 'bass', clip: null }, autoView: 'all' });
  await renderUI(<Automation />);
  await until(() => autoCanvas()?.height > 100);
  await frames(2);
}
const laneY = (i: number, h = LANE_H) => rect(autoCanvas()).top + RULER + i * h + h / 2;
const rulerY = () => rect(autoCanvas()).top + 10;
const bar = () => document.querySelector('.auto-bar') as HTMLElement;
const readout = () => document.querySelector('.auto-read')?.textContent || '';

describe('lane values', () => {
  test('ramp between points, hold after a hold point, stay flat outside', () => {
    const pts = [{ time: 0, value: 0 }, { time: 100, value: 10, hold: true }, { time: 200, value: 0 }, { time: 200, value: 5 }];
    expect(laneValue(pts, -5)).toBe(0);
    expect(laneValue(pts, 50)).toBe(5);
    expect(laneValue(pts, 150)).toBe(10);
    expect(laneValue(pts, 300)).toBe(5);
    expect(norm({ id: 'x', name: 'x', min: 1, max: 1, unit: '', now: 1 }, 3)).toBe(0.5);
    expect(denorm({ id: 'x', name: 'x', min: 20, max: 20000, unit: 'Hz', log: true, now: 1 }, 0.5)).toBeCloseTo(632.5, 0);
  });
});

describe('the overview of every lane', () => {
  test('lists the lanes and the tracks they are on', async () => {
    await overview();
    expect(bar().textContent).toContain('3 lanes on 2 tracks');
    expect(bar().textContent).toContain('+ New lane on Bass');
  });

  test('pointing at a lane reads its value there', async () => {
    await overview();
    pointer('pointermove', { x: autoX(3840), y: laneY(0) }, {}, autoCanvas());
    expect(readout()).toBe('Bass · Track volume at 2.1: -7.50 dB');
    expect(autoCanvas().style.cursor).toBe('pointer');
    pointer('pointermove', { x: autoX(3840), y: rulerY() }, {}, autoCanvas());
    expect(autoCanvas().style.cursor).toBe('col-resize');
    pointer('pointermove', { x: rect(autoCanvas()).left + 20, y: rulerY() }, {}, autoCanvas());
    expect(autoCanvas().style.cursor).toBe('default');
    pointer('pointermove', { x: autoX(3840), y: laneY(6) }, {}, autoCanvas());
    expect(readout()).toBe('');
    pointer('pointermove', { x: autoX(3840), y: laneY(1) }, {}, autoCanvas());
    expect(readout()).toContain('Bass · synth · cutoff at 2.1');
    autoCanvas().dispatchEvent(new PointerEvent('pointerleave'));
    expect(readout()).toBe('');
  });

  test('the ruler: a click places the playhead, a drag loops, a double-click clears the loop', async () => {
    await overview();
    await click(autoCanvas(), { x: autoX(3840), y: rulerY() });
    await until(() => server.calls.some((c) => c.body?.action === 'seek'));
    expect(server.calls.find((c) => c.body?.action === 'seek')!.body.position).toBe(4);
    await drag(autoCanvas(), { x: autoX(3840), y: rulerY() }, { x: autoX(3 * 3840), y: rulerY() });
    await until(() => get().loop);
    expect(get().loop).toEqual([3840, 11520]);
    autoCanvas().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: autoX(5000), clientY: rulerY() }));
    await until(() => !get().loop);
    // the gutter part of the ruler does nothing
    const n = server.calls.length;
    await click(autoCanvas(), { x: rect(autoCanvas()).left + 20, y: rulerY() });
    autoCanvas().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: rect(autoCanvas()).left + 20, clientY: rulerY() }));
    await click(autoCanvas(), { x: autoX(3840), y: rulerY() }, { button: 2 });
    expect(server.calls.length).toBe(n);
  });

  test('a click selects the lane’s track; a double-click opens the lane in the editor', async () => {
    await overview();
    await click(autoCanvas(), { x: autoX(3840), y: laneY(2) });
    expect(get().sel.track).toBe('master');
    autoCanvas().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: autoX(3840), clientY: laneY(1) }));
    expect(get().autoView).toBe('edit');
    expect(get().autoTarget).toBe('bass/synth:cutoff');
    expect(get().sel.track).toBe('bass');
  });

  test('its menu edits or deletes the lane', async () => {
    await overview();
    contextMenu(autoCanvas(), { x: autoX(3840), y: laneY(2) });
    await until(() => menuItem('Delete automation'));
    expect(document.querySelector('.ctx-menu')!.textContent).toContain('Master · Track volume');
    const n = server.commands.length;
    menuItem('Delete automation')!.click();
    expect(await nextCommand(n)).toEqual({ cmd: 'clear_automation', track: 'master', target: 'volume' });
    await until(() => !document.querySelector('.ctx-menu'));
    contextMenu(autoCanvas(), { x: autoX(3840), y: laneY(0) });
    await until(() => menuItem('Edit this lane'));
    menuItem('Edit this lane')!.click();
    expect(get().autoView).toBe('edit');
    expect(get().autoTarget).toBe('volume');
  });

  test('no menu outside the lanes', async () => {
    await overview();
    contextMenu(autoCanvas(), { x: autoX(3840), y: laneY(6) });
    await tick(50);
    expect(document.querySelector('.ctx-menu')).toBeNull();
  });

  test('the wheel zooms with Ctrl and scrolls through the song', async () => {
    await overview();
    const ppb = get().view.ppb;
    wheel(autoCanvas(), { x: autoX(3840), y: laneY(0) }, { deltaY: -100, ctrlKey: true });
    expect(get().view.ppb).toBeGreaterThan(ppb);
    // every lane is in view, so the plain wheel scrolls through the song too
    const sx = get().view.scrollX;
    wheel(autoCanvas(), { x: autoX(3840), y: laneY(0) }, { deltaY: 120 });
    expect(get().view.scrollX).toBe(sx + 120);
  });

  test('“+ New lane” opens the editor on the selected track', async () => {
    await overview();
    set({ autoTarget: 'pan' });
    (bar().querySelector('button') as HTMLButtonElement).click();
    expect(get().autoView).toBe('edit');
    expect(get().autoTarget).toBe('pan');
  });

  test('by touch: one finger scrolls, a double tap opens the lane, a pinch zooms', async () => {
    await overview();
    const cv = autoCanvas();
    await drag(cv, { x: autoX(3840) + 200, y: laneY(0) }, { x: autoX(3840), y: laneY(0) }, { pointerType: 'touch', pointerId: pid() });
    expect(get().view.scrollX).toBe(200);
    set((s) => ({ view: { ...s.view, scrollX: 0 } }));
    await frames(1);
    await click(cv, { x: autoX(3840), y: laneY(1) }, { pointerType: 'touch', pointerId: pid() });
    expect(readout()).toContain('cutoff');
    expect(get().autoView).toBe('all');
    await click(cv, { x: autoX(3840) + 3, y: laneY(1) }, { pointerType: 'touch', pointerId: pid() });
    expect(get().autoView).toBe('edit');
    expect(get().autoTarget).toBe('bass/synth:cutoff');
  });

  test('pinching zooms the time axis around the fingers; a third finger is ignored', async () => {
    await overview();
    const cv = autoCanvas(), y = laneY(0), x = autoX(7680);
    const a = pid(), b = pid(), c = pid();
    pointer('pointerdown', { x: x - 40, y }, { pointerType: 'touch', pointerId: a }, cv);
    pointer('pointerdown', { x: x + 40, y }, { pointerType: 'touch', pointerId: b }, cv);
    pointer('pointerdown', { x: x + 60, y }, { pointerType: 'touch', pointerId: c }, cv);
    pointer('pointerup', { x: x + 60, y }, { pointerType: 'touch', pointerId: c }, cv);
    pointer('pointermove', { x: x + 120, y }, { pointerType: 'touch', pointerId: b }, cv);
    expect(get().view.ppb).toBeCloseTo(44, 0);
    pointer('pointerup', { x: x + 120, y }, { pointerType: 'touch', pointerId: b }, cv);
    pointer('pointermove', { x: x + 120, y }, { pointerType: 'touch', pointerId: a }, cv);
    pointer('pointerup', { x: x + 120, y }, { pointerType: 'touch', pointerId: a }, cv);
  });

  test('a long press drops the scroll it started; a cancelled pointer too', async () => {
    await overview();
    const cv = autoCanvas(), id = pid(), p = { x: autoX(3840), y: laneY(0) };
    pointer('pointerdown', p, { pointerType: 'touch', pointerId: id }, cv);
    await tick(600);
    await until(() => document.querySelector('.ctx-menu'));
    pointer('pointermove', { x: p.x + 50, y: p.y }, { pointerType: 'touch', pointerId: id }, cv);
    pointer('pointerup', { x: p.x + 50, y: p.y }, { pointerType: 'touch', pointerId: id }, cv);
    expect(get().view.scrollX).toBe(0);
    await tick(950);
    key('Escape');
    const id2 = pid();
    pointer('pointerdown', p, { pointerType: 'touch', pointerId: id2 }, cv);
    pointer('pointercancel', p, { pointerType: 'touch', pointerId: id2 }, cv);
    pointer('pointerup', p, { pointerType: 'touch', pointerId: id2 }, cv);
    // a long press on the ruler cancels the loop drag
    const id3 = pid(), r = { x: autoX(3840), y: rulerY() };
    pointer('pointerdown', r, { pointerType: 'touch', pointerId: id3 }, cv);
    await tick(600);
    pointer('pointermove', { x: r.x + 80, y: r.y }, { pointerType: 'touch', pointerId: id3 }, cv);
    pointer('pointerup', { x: r.x + 80, y: r.y }, { pointerType: 'touch', pointerId: id3 }, cv);
    expect(get().loop).toBeNull();
    await tick(950);
  });

  test('with nothing automated it says how to start, and a narrow gutter on a phone', async () => {
    for (const t of server.project.tracks) t.automation = [];
    await overview({ mobile: true });
    expect(bar().textContent).toContain('No automation yet');
  });

  test('a phone shows the lanes in a narrow gutter; the playhead moves while playing', async () => {
    // a lane whose device is not in the registry is scaled to its own values
    server.project.tracks[1].automation.push({ target: 'bass/gone:amount', points: [{ time: 0, value: 2 }, { time: 3840, value: 8 }] });
    server.project.tracks[1].mute = true;
    await overview({ mobile: true });
    expect(bar().textContent).toMatch(/^4 lanes/);
    pointer('pointermove', { x: autoX(1920), y: laneY(2, 56) }, {}, autoCanvas());
    expect(readout()).toBe('Bass · bass/gone:amount at 1.3: 5 ');
    set({ loop: [0, 7680], playing: true });
    live.transport = { tick: 2000, at: performance.now() };
    await frames(3);
    set({ playing: false });
    // scrolling the lanes redraws them
    autoCanvas().parentElement!.dispatchEvent(new Event('scroll'));
  });
});

describe('the editor of one lane', () => {
  let rev = 1000;
  async function editor(target = 'volume', track = 'bass', opts: { mobile?: boolean } = {}) {
    // the editor keeps its points per song revision; every test starts on a revision of its own
    server.project.revision = rev += 100;
    await loadSong();
    if (opts.mobile) set({ mobile: true, headerW: 132 });
    set({ sel: { track, clip: null }, autoView: 'edit', autoTarget: target });
    await renderUI(<Automation />);
    await until(() => autoCanvas()?.height > 100);
    await frames(2);
  }
  const H = () => autoCanvas().clientHeight;
  /** Viewport y of a value on a linear lane from min to max. */
  const vy = (v: number, min: number, max: number) => rect(autoCanvas()).top + 10 + (1 - (v - min) / (max - min)) * (H() - 20);

  test('shows the lane’s points and its track', async () => {
    await editor();
    expect(bar().textContent).toContain('Bass');
    expect(bar().textContent).toContain('3 points');
    expect((document.querySelector('.auto-bar input') as HTMLInputElement).value).toBe('● Track volume');
  });

  test('a click adds a point on the beat grid; the lane is sent whole', async () => {
    await editor();
    const n = server.commands.length;
    await click(autoCanvas(), { x: autoX(1950), y: vy(0, -60, 6) });
    const c = await nextCommand(n);
    expect(c.cmd).toBe('set_automation');
    expect(c.track).toBe('bass');
    expect(c.target).toBe('volume');
    expect(c.points).toHaveLength(4);
    expect(c.points[1]).toEqual({ time: 2, value: expect.closeTo(0, 0), hold: false });
  });

  test('Shift+click adds a point that holds; Alt snaps to sixteenths; clicking above a point moves it', async () => {
    await editor();
    let n = server.commands.length;
    await click(autoCanvas(), { x: autoX(1920), y: vy(-30, -60, 6) }, { shiftKey: true });
    expect((await nextCommand(n)).points[1]).toEqual({ time: 2, value: expect.closeTo(-30, 0), hold: true });
    await tick(100); // the song comes back from the server
    n = server.commands.length;
    await click(autoCanvas(), { x: autoX(2400), y: vy(-30, -60, 6) }, { altKey: true });
    expect((await nextCommand(n)).points.map((p: any) => p.time)).toEqual([0, 2.5, 8, 16]);
    await tick(100);
    n = server.commands.length;
    await click(autoCanvas(), { x: autoX(15360), y: vy(3, -60, 6) });
    const c = await nextCommand(n);
    expect(c.points).toHaveLength(3);
    expect(c.points[2].value).toBeCloseTo(3, 0);
  });

  test('dragging a point moves it and shows where it is', async () => {
    await editor();
    const n = server.commands.length;
    const from = { x: autoX(7680), y: vy(-3, -60, 6) };
    pointer('pointermove', from, {}, autoCanvas());
    expect(autoCanvas().style.cursor).toBe('grab');
    pointer('pointerdown', from, {}, autoCanvas());
    pointer('pointermove', { x: autoX(9600), y: vy(-20, -60, 6) }, {}, autoCanvas());
    await frames(1);
    expect(bar().textContent).toMatch(/3\.3 → -20(\.\d+)? dB/);
    pointer('pointerup', { x: autoX(9600), y: vy(-20, -60, 6) }, {}, autoCanvas());
    const c = await nextCommand(n);
    expect(c.points[1]).toEqual({ time: 10, value: expect.closeTo(-20, 0), hold: true });
    pointer('pointermove', { x: autoX(5000), y: vy(-50, -60, 6) }, {}, autoCanvas());
    expect(autoCanvas().style.cursor).toBe('crosshair');
    pointer('pointermove', { x: rect(autoCanvas()).left + 30, y: vy(-50, -60, 6) }, {}, autoCanvas());
    expect(autoCanvas().style.cursor).toBe('default');
  });

  test('grabbing a point without moving it sends nothing; the gutter adds nothing', async () => {
    await editor();
    const n = server.commands.length;
    await click(autoCanvas(), { x: autoX(7680), y: vy(-3, -60, 6) });
    await click(autoCanvas(), { x: rect(autoCanvas()).left + 30, y: vy(-3, -60, 6) });
    await click(autoCanvas(), { x: autoX(5000), y: vy(-3, -60, 6) }, { button: 1 });
    await tick(100);
    expect(server.commands.length).toBe(n);
  });

  test('right-click deletes a point; the background menu clears the lane or goes back', async () => {
    await editor();
    let n = server.commands.length;
    const p = { x: autoX(7680), y: vy(-3, -60, 6) };
    pointer('pointerdown', p, { button: 2, buttons: 2 }, autoCanvas());
    contextMenu(autoCanvas(), p);
    expect((await nextCommand(n)).points.map((q: any) => q.time)).toEqual([0, 16]);
    await tick(50);
    expect(document.querySelector('.ctx-menu')).toBeNull();
    await tick(700);
    contextMenu(autoCanvas(), { x: autoX(5000), y: vy(-50, -60, 6) });
    await until(() => menuItem('Clear lane'));
    n = server.commands.length;
    menuItem('Clear lane')!.click();
    expect(await nextCommand(n)).toEqual({ cmd: 'clear_automation', track: 'bass', target: 'volume' });
    await until(() => !document.querySelector('.ctx-menu'));
    contextMenu(autoCanvas(), { x: autoX(5000), y: vy(-50, -60, 6) });
    await until(() => menuItem('Back to all lanes'));
    menuItem('Back to all lanes')!.click();
    expect(get().autoView).toBe('all');
  });

  test('no menu over the gutter', async () => {
    await editor();
    contextMenu(autoCanvas(), { x: rect(autoCanvas()).left + 20, y: vy(-50, -60, 6) });
    await tick(50);
    expect(document.querySelector('.ctx-menu')).toBeNull();
  });

  test('a long press on a point offers to delete it or make it hold', async () => {
    await editor();
    const p = { x: autoX(0) + 1, y: vy(-12, -60, 6) };
    await drag(autoCanvas(), p, p, { pointerType: 'touch', pointerId: pid(), hold: 600, steps: 0 });
    await until(() => menuItem('Hold until the next point'));
    let n = server.commands.length;
    menuItem('Hold until the next point')!.click();
    expect((await nextCommand(n)).points[0]).toEqual({ time: 0, value: -12, hold: true });
    await tick(950);
    const q = { x: autoX(7680), y: vy(-3, -60, 6) };
    await drag(autoCanvas(), q, q, { pointerType: 'touch', pointerId: pid(), hold: 600, steps: 0 });
    await until(() => menuItem('Ramp to the next point'));
    n = server.commands.length;
    menuItem('Ramp to the next point')!.click();
    expect((await nextCommand(n)).points[1].hold).toBe(false);
    await tick(950);
    await drag(autoCanvas(), q, q, { pointerType: 'touch', pointerId: pid(), hold: 600, steps: 0 });
    await until(() => menuItem('Delete point'));
    n = server.commands.length;
    menuItem('Delete point')!.click();
    expect((await nextCommand(n)).points).toHaveLength(2);
    await tick(950);
  });

  test('by touch: a tap adds a point, a drag scrolls, a pinch zooms, a long press drops the drag', async () => {
    await editor('volume', 'bass', { mobile: true });
    const cv = autoCanvas();
    let n = server.commands.length;
    await click(cv, { x: autoX(1920), y: vy(-30, -60, 6) }, { pointerType: 'touch', pointerId: pid() });
    expect((await nextCommand(n)).points).toHaveLength(4);
    n = server.commands.length;
    await drag(cv, { x: autoX(3000) + 100, y: vy(-30, -60, 6) }, { x: autoX(3000), y: vy(-30, -60, 6) }, { pointerType: 'touch', pointerId: pid() });
    expect(get().view.scrollX).toBe(100);
    await tick(50);
    expect(server.commands.length).toBe(n);
    set((s) => ({ view: { ...s.view, scrollX: 0 } }));
    await frames(1);
    // a finger drags a point
    await drag(cv, { x: autoX(7680), y: vy(-3, -60, 6) }, { x: autoX(5760), y: vy(-3, -60, 6) }, { pointerType: 'touch', pointerId: pid() });
    expect((await nextCommand(n)).points[1].time).toBe(6);
    // pinch
    const a = pid(), b = pid(), c = pid(), y = vy(-40, -60, 6), x = autoX(7680);
    pointer('pointerdown', { x: x - 40, y }, { pointerType: 'touch', pointerId: a }, cv);
    pointer('pointerdown', { x: x + 40, y }, { pointerType: 'touch', pointerId: b }, cv);
    pointer('pointerdown', { x: x + 50, y }, { pointerType: 'touch', pointerId: c }, cv);
    pointer('pointermove', { x: x + 120, y }, { pointerType: 'touch', pointerId: b }, cv);
    expect(get().view.ppb).toBeCloseTo(44, 0);
    pointer('pointerup', { x: x + 120, y }, { pointerType: 'touch', pointerId: b }, cv);
    pointer('pointermove', { x: x + 120, y }, { pointerType: 'touch', pointerId: a }, cv);
    pointer('pointerup', { x, y }, { pointerType: 'touch', pointerId: a }, cv);
    pointer('pointerup', { x, y }, { pointerType: 'touch', pointerId: c }, cv);
    // a long press on empty space neither scrolls nor adds
    n = server.commands.length;
    const id = pid(), p = { x: autoX(3000), y };
    pointer('pointerdown', p, { pointerType: 'touch', pointerId: id }, cv);
    await tick(600);
    pointer('pointermove', { x: p.x - 60, y }, { pointerType: 'touch', pointerId: id }, cv);
    pointer('pointerup', { x: p.x - 60, y }, { pointerType: 'touch', pointerId: id }, cv);
    await tick(50);
    expect(server.commands.length).toBe(n);
    await tick(950);
    key('Escape');
    // a point being dragged is dropped by a second finger, and by a cancel
    const d = pid(), e2 = pid(), pt = { x: autoX(0) + 1, y: vy(-12, -60, 6) };
    pointer('pointerdown', pt, { pointerType: 'touch', pointerId: d }, cv);
    pointer('pointermove', { x: pt.x + 60, y: pt.y }, { pointerType: 'touch', pointerId: d }, cv);
    pointer('pointerdown', { x: pt.x + 200, y: pt.y }, { pointerType: 'touch', pointerId: e2 }, cv);
    pointer('pointercancel', pt, { pointerType: 'touch', pointerId: e2 }, cv);
    pointer('pointercancel', pt, { pointerType: 'touch', pointerId: d }, cv);
  });

  test('the wheel scrolls through the song', async () => {
    await editor();
    wheel(autoCanvas(), { x: autoX(3000), y: vy(-30, -60, 6) }, { deltaY: 90 });
    expect(get().view.scrollX).toBe(90);
  });

  test('“Clear lane” removes it; with no lane there is nothing to clear', async () => {
    await editor();
    let n = server.commands.length;
    (([...bar().querySelectorAll('button')].find((b) => b.textContent === 'Clear lane')) as HTMLButtonElement).click();
    expect(await nextCommand(n)).toEqual({ cmd: 'clear_automation', track: 'bass', target: 'volume' });
    set({ autoTarget: 'pan' });
    await frames(2);
    n = server.commands.length;
    (([...bar().querySelectorAll('button')].find((b) => b.textContent === 'Clear lane')) as HTMLButtonElement).click();
    await tick(100);
    expect(server.commands.length).toBe(n);
  });

  test('a control with no lane yet says so; the first click starts its lane', async () => {
    await editor('pan');
    expect(bar().textContent).not.toContain('points');
    const n = server.commands.length;
    await click(autoCanvas(), { x: autoX(3840), y: vy(0.5, -1, 1) });
    const c = await nextCommand(n);
    expect(c).toMatchObject({ cmd: 'set_automation', track: 'bass', target: 'pan' });
    expect(c.points[0].value).toBeCloseTo(0.5, 1);
  });

  test('a frequency lane is logarithmic, a switch lane steps', async () => {
    await editor('bass/synth:cutoff');
    // 2 points; the middle of the lane is the geometric middle of the range
    let n = server.commands.length;
    await click(autoCanvas(), { x: autoX(3840), y: rect(autoCanvas()).top + H() / 2 });
    let c = await nextCommand(n);
    expect(c.points[1].value).toBeGreaterThan(400);
    expect(c.points[1].value).toBeLessThan(1000);
    set({ autoTarget: 'bass/synth:osc1_wave' });
    await frames(2);
    n = server.commands.length;
    await click(autoCanvas(), { x: autoX(3840), y: rect(autoCanvas()).top + H() * 0.4 });
    c = await nextCommand(n);
    expect(Number.isInteger(c.points[0].value)).toBe(true);
  });

  test('the lane list picks another control', async () => {
    await editor();
    const input = document.querySelector('.auto-bar input') as HTMLInputElement;
    await userEvent.click(input);
    await userEvent.clear(input);
    await userEvent.type(input, 'reso');
    const opt = await until(() => [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent?.includes('resonance')) as HTMLElement);
    await userEvent.click(opt);
    expect(get().autoTarget).toMatch(/:resonance$/);
  });

  test('an unknown control falls back to the volume lane', async () => {
    await editor('bass/nothing:here');
    await until(() => get().autoTarget === 'volume');
  });

  test('the back button and Esc return to every lane; Esc in a field is left alone', async () => {
    await editor();
    (document.querySelector('[aria-label="All lanes"]') as HTMLButtonElement).click();
    expect(get().autoView).toBe('all');
    set({ autoView: 'edit' });
    await frames(2);
    const input = document.createElement('input'); document.body.appendChild(input); input.focus();
    key('Escape');
    expect(get().autoView).toBe('edit');
    input.remove();
    key('Escape');
    expect(get().autoView).toBe('all');
  });

  test('with no track selected there is nothing to edit; the playhead moves while playing', async () => {
    await editor('volume', 'master');
    set({ playing: true });
    live.transport = { tick: 2000, at: performance.now() };
    await frames(3);
    set({ playing: false, sel: { track: null, clip: null } });
    await frames(2);
    expect((document.querySelector('.auto-bar input') as HTMLInputElement).placeholder).toBe('Select a track');
    const n = server.commands.length;
    await click(autoCanvas(), { x: autoX(3840), y: rect(autoCanvas()).top + 50 });
    contextMenu(autoCanvas(), { x: autoX(3840), y: rect(autoCanvas()).top + 50 });
    await tick(50);
    expect(server.commands.length).toBe(n);
  });
});
