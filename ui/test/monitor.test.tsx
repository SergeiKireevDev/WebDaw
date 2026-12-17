import { beforeEach, describe, expect, test } from 'vitest';
import { userEvent } from 'vitest/browser';
import { MonitorVolume } from '../src/components/MonitorVolume';
import { Header } from '../src/components/Header';
import * as A from '../src/state/actions';
import { get, live, set } from '../src/state/store';
import { loadSong, renderUI, until } from './render';
import { FakeAudioContext, type FakeGain } from './setup';

const gainNode = () => live.audio!.gain as unknown as FakeGain;

beforeEach(async () => { set({ monitorVolume: 80, monitorMuted: false }); await loadSong({ socket: true }); });

describe('listening volume', () => {
  test('the stream goes through a gain set from the volume, on an even-feeling curve', async () => {
    set({ monitorVolume: 50 });
    await A.audioOn();
    const ctx = FakeAudioContext.last!;
    expect(ctx.gains).toHaveLength(1);
    expect(gainNode().gain.value).toBeCloseTo(0.25);
    expect((live.audio!.node as any).connected).toEqual([gainNode()]);
    expect(gainNode().connected).toEqual([ctx.destination]);
  });

  test('changing the volume ramps the gain and is remembered', async () => {
    await A.audioOn();
    A.setMonitorVolume(100);
    expect(gainNode().gain.targets.at(-1)).toBe(1);
    expect(localStorage.getItem('daw-monitor-volume')).toBe('100');
    A.setMonitorVolume(150); expect(get().monitorVolume).toBe(100);
    A.setMonitorVolume(-3); expect(get().monitorVolume).toBe(0);
    expect(gainNode().gain.targets.at(-1)).toBe(0);
    A.setMonitorVolume(33.6); expect(get().monitorVolume).toBe(34);
  });

  test('mute silences without losing the level; moving the volume unmutes', async () => {
    await A.audioOn();
    A.setMonitorVolume(60);
    A.toggleMonitorMute();
    expect(get()).toMatchObject({ monitorMuted: true, monitorVolume: 60 });
    expect(gainNode().gain.targets.at(-1)).toBe(0);
    expect(localStorage.getItem('daw-monitor-muted')).toBe('1');
    A.toggleMonitorMute();
    expect(gainNode().gain.targets.at(-1)).toBeCloseTo(0.36);
    A.toggleMonitorMute(); A.setMonitorVolume(70);
    expect(get().monitorMuted).toBe(false);
    expect(gainNode().gain.targets.at(-1)).toBeCloseTo(0.49);
  });

  test('works before audio is on: the level applies when it starts', async () => {
    A.setMonitorVolume(40); A.toggleMonitorMute();
    expect(live.audio).toBeNull();
    await A.audioOn();
    expect(gainNode().gain.value).toBe(0);
    A.toggleMonitorMute();
    expect(gainNode().gain.value).toBeCloseTo(0.16);
  });
});

describe('the control', () => {
  test('the slider sets the volume; the button mutes; the wheel nudges', async () => {
    await renderUI(<MonitorVolume />);
    const thumb = await until(() => document.querySelector<HTMLElement>('[aria-label="Listening volume"] .mantine-Slider-thumb, .mantine-Slider-thumb'));
    thumb.focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(get().monitorVolume).toBe(81);
    await userEvent.keyboard('{Home}');
    expect(get().monitorVolume).toBe(0);
    await until(() => document.querySelector('.monitor.silent'));
    A.setMonitorVolume(30);
    await until(() => !document.querySelector('.monitor.silent'));
    (document.querySelector('[aria-label="Mute"]') as HTMLElement).click();
    expect(get().monitorMuted).toBe(true);
    (await until(() => document.querySelector<HTMLElement>('[aria-label="Unmute"]'))).click();
    expect(get().monitorMuted).toBe(false);
    const box = document.querySelector('.monitor')!;
    box.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -100 })); await until(() => get().monitorVolume === 35);
    box.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 100 })); await until(() => get().monitorVolume === 30);
    box.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaX: 10 })); expect(get().monitorVolume).toBe(30);
    A.setMonitorVolume(80);
    await until(() => document.querySelector('.monitor:not(.silent)'));
  });

  test('dimmed while live audio is off; the phone menu has a wide version with the level written out', async () => {
    await renderUI(<><MonitorVolume /><MonitorVolume wide /></>);
    expect(document.querySelectorAll('.monitor[data-off]').length).toBe(2);
    expect(document.body.textContent).toContain('80%');
    A.toggleMonitorMute();
    await until(() => document.body.textContent!.includes('muted'));
    await A.audioOn();
    await until(() => !document.querySelector('.monitor[data-off]'));
  });

  test("it is in the header's listening popover, and in the phone menu", async () => {
    await renderUI(<Header mobile={false} />);
    expect(document.querySelector('.monitor')).toBeNull();
    (document.querySelector('[aria-label="Listening"]') as HTMLElement).click();
    await until(() => document.querySelector('.monitor'));
  });
});
