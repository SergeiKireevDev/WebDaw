// The Clip tab on an audio clip: its settings are sliders that commit one set_clip each, with
// mute, split at the playhead and fit-to-audio beside them.
import { describe, expect, test } from 'vitest';
import { userEvent } from 'vitest/browser';
import { ClipEditor } from '../src/components/roll/ClipEditor';
import { live, set } from '../src/state/store';
import { contextMenu, menuItem, renderUI, tick, until, loadSong, rect, mouse } from './render';
import { server, SONG } from './server';
import { nextCommand } from './roll-helpers';

async function open() {
  await loadSong();
  set({ sel: { track: 'vox', clip: 'vox/take' } });
  await renderUI(<ClipEditor />);
  await until(() => document.querySelector('.clip-panel'));
  await until(() => document.querySelector('.clip-panel h5')?.textContent?.includes('4 s')); // the peaks arrived
}
const sliders = () => [...document.querySelectorAll('.clip-panel [role="slider"]')] as HTMLElement[];
const rowEl = (i: number) => document.querySelectorAll('.clip-panel .sl')[i] as HTMLElement;
const button = (name: string) => [...document.querySelectorAll('.clip-panel button')].find((b) => b.textContent === name) as HTMLButtonElement;

describe('audio clip panel', () => {
  test('shows the file, its length and one slider per setting', async () => {
    await open();
    expect(document.querySelector('.clip-panel h5')!.textContent).toContain('audio/take.wav · 4 s · 8 beats');
    expect(sliders()).toHaveLength(6);
    expect([...document.querySelectorAll('.clip-panel .val')].map((v) => v.textContent)).toEqual(['-3 dB', '0 st', '1 ×', '0.10 s', '0.20 s', '0.50 s']);
  });

  test('moving a slider commits the new value once', async () => {
    await open();
    const n = server.commands.length;
    sliders()[0].focus();
    await userEvent.keyboard('{ArrowRight}');
    const c = await nextCommand(n);
    expect(c).toEqual({ cmd: 'set_clip', clip: 'vox/take', gain_db: -2.5 });
    expect(live.sliderBusy).toBe(0);
  });

  test('dragging a slider holds the value locally until release', async () => {
    await open();
    const n = server.commands.length;
    const r = rect(rowEl(1).querySelector('.mantine-Slider-root')!);
    await userEvent.hover(sliders()[1]);
    mouse('mousedown', { x: r.left + r.width / 2, y: r.top + r.height / 2 }, {}, sliders()[1]);
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: r.left + r.width * 0.75, clientY: r.top + r.height / 2 }));
    await tick(30);
    expect(live.sliderBusy).toBe(1);
    document.dispatchEvent(new MouseEvent('mouseup', { clientX: r.left + r.width * 0.75, clientY: r.top + r.height / 2 }));
    const c = await nextCommand(n);
    expect(c.cmd).toBe('set_clip');
    expect(c.transpose).toBeGreaterThan(8);
    expect(live.sliderBusy).toBe(0);
  });

  test('double-click resets a setting; its menu types a value or resets it', async () => {
    await open();
    let n = server.commands.length;
    rowEl(0).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(await nextCommand(n)).toEqual({ cmd: 'set_clip', clip: 'vox/take', gain_db: 0 });
    const r = rect(rowEl(0));
    contextMenu(rowEl(0), { x: r.left + 5, y: r.top + 5 });
    await until(() => menuItem('Reset to default'));
    expect(menuItem('Open automation')!.hasAttribute('data-disabled') || (menuItem('Open automation') as HTMLButtonElement).disabled).toBe(true);
    n = server.commands.length;
    menuItem('Reset to default')!.click();
    expect(await nextCommand(n)).toEqual({ cmd: 'set_clip', clip: 'vox/take', gain_db: 0 });
    await until(() => !document.querySelector('.ctx-menu'));
    contextMenu(rowEl(2), { x: rect(rowEl(2)).left + 5, y: rect(rowEl(2)).top + 5 });
    await until(() => menuItem('Enter value…'));
    menuItem('Enter value…')!.click();
    const input = await until(() => document.querySelector('.mantine-Modal-content input') as HTMLInputElement);
    await userEvent.clear(input);
    await userEvent.type(input, '1.5{Enter}');
    n = server.commands.length;
    expect(await nextCommand(n - 1)).toEqual({ cmd: 'set_clip', clip: 'vox/take', stretch: 1.5 });
  });

  test('a value equal to the current one sends nothing', async () => {
    await open();
    const n = server.commands.length;
    contextMenu(rowEl(1), { x: rect(rowEl(1)).left + 5, y: rect(rowEl(1)).top + 5 });
    await until(() => menuItem('Reset to default'));
    expect((menuItem('Reset to default') as HTMLButtonElement).disabled || menuItem('Reset to default')!.hasAttribute('data-disabled')).toBe(true);
    rowEl(1).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await tick(100);
    expect(server.commands.length).toBe(n);
  });

  test('mute, split at the playhead and fit the length to the audio', async () => {
    await open();
    let n = server.commands.length;
    button('Mute').click();
    expect(await nextCommand(n)).toEqual({ cmd: 'set_clip', clip: 'vox/take', muted: true });
    // the playhead is at the start of the song, outside the clip
    n = server.commands.length;
    button('Split at playhead').click();
    await until(() => document.body.textContent?.includes('Move the playhead inside the selected clip'));
    expect(server.commands.length).toBe(n);
    live.transport = { tick: 9600, at: performance.now() };
    button('Split at playhead').click();
    expect(await nextCommand(n)).toEqual({ cmd: 'split_clip', clip: 'vox/take', at: 10 });
    n = server.commands.length;
    button('Fit length to audio').click();
    // 4 s of file, 0.5 s skipped, at 120 BPM
    expect(await nextCommand(n)).toEqual({ cmd: 'set_clip', clip: 'vox/take', length: 7 });
  });

  test('a muted clip says so', async () => {
    server.project.tracks[2].clips[0].muted = true;
    server.project.tracks[2].clips[0].audio = { path: 'audio/take.wav' };
    await open();
    expect(button('Muted')).toBeTruthy();
    expect([...document.querySelectorAll('.clip-panel .val')].map((v) => v.textContent)).toEqual(['0 dB', '0 st', '1 ×', '0 s', '0 s', '0 s']);
  });

  test('without peaks yet, fit is disabled', async () => {
    server.failures[SONG + '/peaks'] = [500, 'no file'];
    await loadSong();
    set({ sel: { track: 'vox', clip: 'vox/take' } });
    await renderUI(<ClipEditor />);
    await until(() => document.querySelector('.clip-panel'));
    await tick(100);
    expect(button('Fit length to audio').disabled).toBe(true);
    button('Fit length to audio').click();
  });
});
