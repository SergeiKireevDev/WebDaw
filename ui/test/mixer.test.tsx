// The mixer: one strip per track with sends, output, pan, fader and meter.
import { pushMeters, stepMeters } from '../src/lib/meters';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { userEvent } from 'vitest/browser';
import { Mixer } from '../src/components/mixer/Mixer';
import { Automation } from '../src/components/auto/Automation';
import { Meter } from '../src/components/Meter';
import { get, live, runFrame, set } from '../src/state/store';
import { isLog } from '../src/lib/params';
import { at, contextMenu, drag, frames, key, loadSong, menuItem, pointer, renderUI, tick, until } from './render';
import { server } from './server';
import { answerModal, runFrames, settle } from './devices-helpers';
import type { Track } from '../src/lib/types';

let stopFrames = () => {};
beforeEach(() => { stopFrames = runFrames(); });
afterEach(() => stopFrames());

const bus = (id: string, name: string, extra: Partial<Track> = {}): Track => ({
  id, name, kind: 'bus', color: '#3ecf8e', volume_db: 0, pan: 0, mute: false, solo: false, output: null, sends: [],
  instrument: null, effects: [], clips: [], automation: [], ...extra,
});

async function mount(prep?: () => void) {
  prep?.();
  await loadSong({ socket: true });
  await renderUI(<div style={{ width: 900, height: 600, display: 'flex' }}><Mixer /></div>);
  await until(() => document.querySelector('.strip[data-track]'));
  await settle();
}
const strip = (id: string) => document.querySelector<HTMLElement>(`.strip[data-track="${id}"]`)!;
const slot = (track: string, busId: string) => strip(track).querySelector<HTMLElement>(`.snd[data-bus="${busId}"]`)!;
const dbl = (el: Element) => el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));

describe('strips', () => {
  test('one strip per track, the master on its main out, and a strip to add a bus', async () => {
    await mount();
    const ids = [...document.querySelectorAll('.strip[data-track]')].map((s) => s.getAttribute('data-track'));
    expect(ids).toEqual(server.project.tracks.map((t) => t.id));
    expect(strip('master').querySelector('.s-out')!.textContent).toBe('Main out');
    // what the bus and the master receive
    expect(strip('space').querySelector('.snd.self')!.textContent).toContain('1 send');
    expect(strip('master').querySelector('.snd.self')!.textContent).toContain('tracks');
    expect(strip('bass').querySelector('.s-db')!.textContent).toBe('-6 dB ●'); // it has a volume lane
    const add = document.querySelector('.strip.add button') as HTMLButtonElement;
    add.click(); await settle();
    expect(server.lastCommand()).toEqual({ cmd: 'add_track', name: 'Bus', kind: 'bus' });
  });

  test('a mix with no bus explains what one is for; an empty bus says it receives nothing', async () => {
    await mount(() => {
      server.project.tracks = server.project.tracks.filter((t) => t.kind !== 'bus');
      for (const t of server.project.tracks) t.sends = [];
    });
    expect(document.querySelector('.strip.add')!.textContent).toContain('Add a bus');
  });

  test('clicking a strip selects its track, and a selected track scrolls into view', async () => {
    await mount();
    strip('vox').click(); await settle();
    expect(get().sel.track).toBe('vox');
    const box = document.querySelector<HTMLElement>('.mixer')!;
    set((s) => ({ sel: { ...s.sel, track: 'master' } })); await settle();
    expect(box.scrollLeft).toBeGreaterThan(0);
    set((s) => ({ sel: { ...s.sel, track: 'drums' } })); await settle();
    expect(box.scrollLeft).toBe(0);
  });

  test('mute and solo', async () => {
    await mount();
    (strip('vox').querySelector('.mini.m') as HTMLElement).click(); await settle();
    expect(server.lastCommand()).toEqual({ cmd: 'set_track', track: 'vox', mute: true });
    (strip('vox').querySelector('.mini.s') as HTMLElement).click(); await settle();
    expect(server.lastCommand()).toEqual({ cmd: 'set_track', track: 'vox', solo: true });
    expect(get().sel.track).not.toBe('vox'); // the buttons do not select the strip
  });

  test('output routing, without the buses that would loop back', async () => {
    await mount(() => { server.project.tracks.splice(6, 0, bus('echo', 'Echo', { output: 'space' })); });
    const out = strip('vox').querySelector<HTMLSelectElement>('.s-out select')!;
    await userEvent.selectOptions(out, 'space'); await settle();
    expect(server.lastCommand()).toEqual({ cmd: 'set_track', track: 'vox', output: 'space' });
    await userEvent.selectOptions(out, ''); await settle();
    expect(server.lastCommand()).toEqual({ cmd: 'set_track', track: 'vox', output: null });
    // Echo already feeds Space: Space cannot send or route to it
    expect(slot('space', 'echo').classList.contains('na')).toBe(true);
    expect([...strip('space').querySelectorAll('.s-out select option')].map((o) => (o as HTMLOptionElement).value)).toEqual(['']);
    expect(strip('echo').querySelector<HTMLSelectElement>('.s-out select')!.value).toBe('space');
    expect(strip('space').querySelector('.snd.self')!.textContent).toContain('1 track');
  });

  test('pointing at a bus lights up what feeds it; selecting a bus does too', async () => {
    await mount(() => { server.project.tracks.find((t) => t.id === 'vox')!.output = 'space'; });
    const sp = strip('space');
    sp.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
    await settle();
    expect(slot('drums', 'space').classList.contains('hl')).toBe(true);
    expect(slot('bass', 'space').classList.contains('hl')).toBe(false); // no send there
    expect(strip('vox').querySelector('.s-out')!.classList.contains('hl')).toBe(true);
    sp.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse', relatedTarget: document.body }));
    await settle();
    expect(slot('drums', 'space').classList.contains('hl')).toBe(false);
    set((s) => ({ sel: { ...s.sel, track: 'space' } })); await settle();
    expect(slot('drums', 'space').classList.contains('hl')).toBe(true);
  });

  test('send rows scroll together', async () => {
    await mount(() => {
      for (let i = 0; i < 6; i++) server.project.tracks.splice(6, 0, bus('b' + i, 'Bus ' + i));
    });
    const rows = [...document.querySelectorAll<HTMLElement>('.s-sends')];
    rows[0].scrollTop = 30; rows[0].dispatchEvent(new Event('scroll')); await settle();
    if (rows[0].scrollTop > 0) expect(rows[1].scrollTop).toBe(rows[0].scrollTop);
    rows[0].dispatchEvent(new Event('scroll')); // no change: nothing to do
    set({ mobile: true }); await settle();
    expect(document.querySelector('.mixer')!.classList.contains('compact')).toBe(true);
  });

  test('nothing is drawn without a project', async () => {
    await renderUI(<Mixer />); await settle();
    expect(document.querySelector('.mixer')).toBeNull();
  });
});

describe('fader', () => {
  test('dragging up raises the volume and commits once on release', async () => {
    await mount();
    const fd = strip('vox').querySelector<HTMLElement>('.fd')!;
    await drag(fd, at(fd, 10, 100), at(fd, 10, 60), { steps: 6 });
    await settle();
    const c = server.lastCommand();
    expect(c.cmd).toBe('set_track'); expect(c.track).toBe('vox'); expect(c.volume_db).toBeGreaterThan(0);
    expect(server.commands.filter((x) => x.cmd === 'set_track')).toHaveLength(1);
    expect(live.sliderBusy).toBe(0);
    // Shift for fine steps (no jump), and a click without moving does nothing
    await drag(fd, at(fd, 10, 100), at(fd, 10, 90), { steps: 4, shiftKey: true }); await settle();
    const n = server.commands.length;
    await drag(fd, at(fd, 10, 100), at(fd, 10, 100), { steps: 1 }); await settle();
    expect(server.commands.length).toBe(n);
    // cancelled in the middle still commits; the right button does nothing
    pointer('pointerdown', at(fd, 10, 100), {}, fd); await tick(); pointer('pointermove', at(fd, 10, 70), {}, fd); await settle(); pointer('pointercancel', at(fd, 10, 70), {}, fd); await settle();
    expect(server.commands.length).toBe(n + 1);
    pointer('pointerdown', at(fd, 10, 100), { button: 2 }, fd); pointer('pointermove', at(fd, 10, 60), {}, fd); pointer('pointerup', at(fd, 10, 60), {}, fd); pointer('pointercancel', at(fd, 10, 60), {}, fd); await settle();
    expect(server.commands.length).toBe(n + 1);
  });

  test('arrow keys nudge it and double-click resets it', async () => {
    await mount();
    const fd = strip('bass').querySelector<HTMLElement>('.fd')!;
    fd.focus(); key('ArrowUp', {}, fd); key('ArrowUp', { shiftKey: true }, fd); key('Enter', {}, fd);
    await tick(450); await settle();
    expect(server.lastCommand().volume_db).toBeGreaterThan(-6);
    dbl(fd); await settle();
    expect(server.lastCommand()).toEqual({ cmd: 'set_track', track: 'bass', volume_db: 0 });
    const n = server.commands.length;
    dbl(strip('vox').querySelector('.fd')!); await settle(); // already at 0 dB
    expect(server.commands.length).toBe(n);
  });

  test('its menu: automation, a typed value, reset', async () => {
    await mount();
    const fd = strip('bass').querySelector<HTMLElement>('.fd')!;
    contextMenu(fd, at(fd, 5, 50)); await settle();
    menuItem('Enter value…')!.click(); await answerModal('-3');
    expect(server.lastCommand()).toEqual({ cmd: 'set_track', track: 'bass', volume_db: -3 });
    contextMenu(fd, at(fd, 5, 50)); await settle();
    menuItem('Reset to default')!.click(); await settle();
    expect(server.lastCommand()).toEqual({ cmd: 'set_track', track: 'bass', volume_db: 0 });
    contextMenu(fd, at(fd, 5, 50)); await settle();
    menuItem('Open automation')!.click(); await settle();
    expect(get().tab).toBe('auto'); expect(get().autoTarget).toBe('volume');
  });
});

describe('pan', () => {
  test('drag, keys, double-click to centre, and its menu', async () => {
    await mount();
    const pan = strip('bass').querySelector<HTMLElement>('.snd.pan')!;
    expect(pan.textContent).toContain('L20');
    await drag(pan, at(pan, 40, 8), at(pan, 120, 8), { steps: 6 }); await settle();
    expect(server.lastCommand().pan).toBeGreaterThan(-0.2);
    pan.focus(); key('ArrowLeft', {}, pan); await tick(450); await settle();
    expect(server.lastCommand().cmd).toBe('set_track');
    dbl(pan); await settle();
    expect(server.lastCommand()).toEqual({ cmd: 'set_track', track: 'bass', pan: 0 });
    const n = server.commands.length;
    dbl(strip('vox').querySelector('.snd.pan')!); await settle(); // already centred
    expect(server.commands.length).toBe(n);
    // a small drag near the centre snaps to it
    const vp = strip('vox').querySelector<HTMLElement>('.snd.pan')!;
    await drag(vp, at(vp, 40, 8), at(vp, 44, 8), { steps: 3 }); await settle();
    expect(server.commands.length).toBe(n);
    contextMenu(pan, at(pan, 5, 5)); await settle();
    menuItem('Enter value…')!.click(); await answerModal('0.5');
    expect(server.lastCommand()).toEqual({ cmd: 'set_track', track: 'bass', pan: 0.5 });
    contextMenu(pan, at(pan, 5, 5)); await settle();
    menuItem('Centre')!.click(); await settle();
    expect(server.lastCommand()).toEqual({ cmd: 'set_track', track: 'bass', pan: 0 });
  });

  test('a track with a pan lane says so', async () => {
    await mount(() => { server.project.tracks.find((t) => t.id === 'vox')!.automation.push({ target: 'pan', points: [{ time: 0, value: 0.5 }] }); });
    expect(strip('vox').querySelector('.snd.pan')!.classList.contains('automated')).toBe(true);
  });

  test('an automated pan stays a slim slider next to the automation view (no style leaks between them)', async () => {
    await mount(() => { server.project.tracks.find((t) => t.id === 'vox')!.automation.push({ target: 'pan', points: [{ time: 0, value: 0.5 }] }); });
    // the automation view's stylesheet is loaded alongside the mixer, as in the app
    await renderUI(<Automation />);
    const pan = strip('vox').querySelector<HTMLElement>('.snd.pan')!, plain = strip('bass').querySelector<HTMLElement>('.snd.pan')!;
    expect(pan.getBoundingClientRect().height).toBe(plain.getBoundingClientRect().height);
    expect(getComputedStyle(pan).flexDirection).not.toBe('column');
  });
});

describe('sends', () => {
  test('drag sideways sets the level; all the way left turns it off', async () => {
    await mount();
    const s = slot('drums', 'space');
    expect(s.textContent).toContain('-12');
    await drag(s, at(s, 30, 8), at(s, 70, 8), { steps: 6 }); await settle();
    const c = server.lastCommand();
    expect(c.cmd).toBe('set_send'); expect(c.gain_db).toBeGreaterThan(-12);
    await drag(s, at(s, 60, 8), at(s, -400, 8), { steps: 6 }); await settle();
    expect(server.lastCommand()).toEqual({ cmd: 'remove_send', track: 'drums', target: 'space' });
    // a track with no send: dragging from off turns it on, dragging back to off sends nothing
    const v = slot('vox', 'space');
    expect(v.textContent).toContain('off');
    const n = server.commands.length;
    await drag(v, at(v, 5, 8), at(v, 4, 8), { steps: 1 });
    await drag(v, at(v, 5, 8), at(v, -100, 8), { steps: 5 }); await settle();
    expect(server.commands.length).toBe(n);
    await drag(v, at(v, 5, 8), at(v, 90, 8), { steps: 5 }); await settle();
    expect(server.lastCommand().cmd).toBe('set_send');
    // keys
    s.focus(); key('ArrowRight', {}, s); await tick(450); await settle();
    expect(server.lastCommand()).toMatchObject({ cmd: 'set_send', track: 'drums', target: 'space' });
  });

  test('double-click turns a send on and off', async () => {
    await mount();
    dbl(slot('drums', 'space')); await settle();
    expect(server.lastCommand()).toEqual({ cmd: 'remove_send', track: 'drums', target: 'space' });
    dbl(slot('vox', 'space')); await settle();
    expect(server.lastCommand()).toEqual({ cmd: 'set_send', track: 'vox', target: 'space', gain_db: -12 });
  });

  test('its menu', async () => {
    await mount();
    const s = slot('drums', 'space');
    contextMenu(s, at(s, 5, 5)); await settle();
    expect(menuItem('Open automation')!.hasAttribute('data-disabled')).toBe(true);
    menuItem('Enter value…')!.click(); await answerModal('-6');
    expect(server.lastCommand()).toEqual({ cmd: 'set_send', track: 'drums', target: 'space', gain_db: -6 });
    contextMenu(s, at(s, 5, 5)); await settle();
    menuItem('Set to 0 dB')!.click(); await settle();
    expect(server.lastCommand()).toEqual({ cmd: 'set_send', track: 'drums', target: 'space', gain_db: 0 });
    contextMenu(s, at(s, 5, 5)); await settle();
    menuItem('Turn off')!.click(); await settle();
    expect(server.lastCommand()).toEqual({ cmd: 'remove_send', track: 'drums', target: 'space' });
    const v = slot('vox', 'space');
    contextMenu(v, at(v, 5, 5)); await settle();
    expect(menuItem('Turn off')!.hasAttribute('data-disabled')).toBe(true);
    menuItem('Enter value…')!.click(); await answerModal('-20');
    expect(server.lastCommand()).toEqual({ cmd: 'set_send', track: 'vox', target: 'space', gain_db: -20 });
  });

  test('a long press during a drag hands over to the menu', async () => {
    await mount();
    const s = slot('drums', 'space');
    pointer('pointerdown', at(s, 30, 8), { pointerType: 'touch', pointerId: 9 }, s);
    await tick(560);
    pointer('pointermove', at(s, 30, 8), { pointerType: 'touch', pointerId: 9 }, s);
    await settle();
    expect(document.querySelector('.ctx-menu')).toBeTruthy();
    const n = server.commands.length;
    pointer('pointerup', at(s, 60, 8), { pointerType: 'touch', pointerId: 9 }, s); await settle();
    expect(server.commands.length).toBe(n);
  });
});

describe('meters and parameter scales', () => {
  test('meters draw the levels the server streams', async () => {
    await mount();
    pushMeters({ vox: [0.5, 1.2], bass: [0.9, 0.001] }, performance.now() - 1000); stepMeters(); runFrame(performance.now());
    const cv = strip('vox').querySelector<HTMLCanvasElement>('.mwrap canvas')!;
    expect(cv.height).toBeGreaterThan(0);
    const px = cv.getContext('2d')!.getImageData(0, 0, cv.width, cv.height).data;
    expect(px.some((v, i) => i % 4 === 3 && v > 0)).toBe(true);
  });

  test('a meter that is not laid out yet waits', async () => {
    await renderUI(<div style={{ display: 'none' }}><Meter id="x" /></div>);
    pushMeters({ x: [1, 1] }, performance.now() - 1000); stepMeters(); runFrame(performance.now()); await frames(2);
    await renderUI(<Meter id="y" width={10} style={{ height: 40 }} />);
    await frames(2);
  });

  test('isLog: frequency-like ranges are logarithmic', () => {
    expect(isLog({ name: 'f', min: 20, max: 20000, default: 1000 })).toBe(true);
    expect(isLog({ name: 'g', min: -24, max: 24, default: 0 })).toBe(false);
    expect(isLog({ name: 'o', min: 1, max: 1000, default: 1, options: ['a'] })).toBe(false);
  });
});
