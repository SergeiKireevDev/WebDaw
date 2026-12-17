// The sample library page, and the library drawer in the editor.
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { Router } from 'wouter';
import { LibraryPage, uploadFiles } from '../src/components/library/LibraryPage';
import { LibraryDrawer, placeSample, sampleTargets } from '../src/components/library/LibraryDrawer';
import { duration, format, stopPreview, togglePreview } from '../src/components/library/SampleList';
import { get, set } from '../src/state/store';
import { loadSong, renderUI, tick, until } from './render';
import { ME, server } from './server';

const text = () => document.body.textContent || '';
const btn = (label: string | RegExp) => until(() => [...document.querySelectorAll<HTMLElement>('button, [role="menuitem"], [role="button"]')]
  .find((b) => (typeof label === 'string' ? b.getAttribute('aria-label') === label || b.textContent?.trim() === label : label.test(b.getAttribute('aria-label') || b.textContent || ''))));
const notes = () => [...document.querySelectorAll('.mantine-Notification-root')].map((n) => n.textContent || '');
const wav = (name: string, bytes = 64) => new File([new Uint8Array(bytes)], name, { type: 'audio/wav' });
const fileInput = () => document.querySelector<HTMLInputElement>('.drop input[type="file"]')!;
function pick(input: HTMLInputElement, files: File[]) { const dt = new DataTransfer(); files.forEach((f) => dt.items.add(f)); input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true })); }

let playing: ReturnType<typeof vi.fn>;
beforeEach(() => {
  set({ me: ME });
  playing = vi.fn(async () => {});
  HTMLMediaElement.prototype.play = playing as unknown as () => Promise<void>;
  HTMLMediaElement.prototype.pause = vi.fn();
});

describe('library page', () => {
  test('lists samples with duration, format and waveform', async () => {
    await renderUI(<Router><LibraryPage /></Router>);
    await until(() => text().includes('Vinyl crackle'));
    expect(text()).toContain('0.62 s · mono · 44.1 kHz');
    expect(text()).toContain('1:15 · stereo · 48 kHz');
    await until(() => [...document.querySelectorAll('.srow canvas')].every((c) => (c as HTMLCanvasElement).width > 0));
  });
  test('formats', () => {
    expect(duration(3.456)).toBe('3.46 s'); expect(duration(12.34)).toBe('12.3 s'); expect(duration(125)).toBe('2:05');
    expect(format({ id: '', name: '', seconds: 1, channels: 6, sample_rate: 96000, bytes: 1, created: 0 })).toBe('6 ch · 96 kHz');
  });
  test('upload: several WAV files, others skipped, failures reported, progress shown', async () => {
    await renderUI(<Router><LibraryPage /></Router>);
    await until(() => text().includes('Kick 808'));
    pick(fileInput(), [wav('Snare.wav'), new File(['x'], 'notes.txt', { type: 'text/plain' }), wav('Hat.WAV'), wav('empty.wav', 1)]);
    await until(() => notes().some((t) => t.includes('Added 2 samples')));
    expect(notes().some((t) => t.includes('1 file is not WAV and was skipped'))).toBe(true);
    expect(notes().some((t) => t.includes('empty.wav: that is not a WAV file'))).toBe(true);
    await until(() => text().includes('Snare') && text().includes('Hat'));
    expect(server.calls.filter((c) => c.path.startsWith('/api/samples?name=')).map((c) => c.path)).toEqual(['/api/samples?name=Snare', '/api/samples?name=Hat', '/api/samples?name=empty']);
  });
  test('progress while uploading, and the plural for several skipped files', async () => {
    const seen: string[] = [];
    await renderUI(<Router><LibraryPage /></Router>);
    const r = await uploadFiles([wav('a.wav'), new File(['x'], 'a.txt'), new File(['x'], 'b.txt')], (d, t) => seen.push(`${d}/${t}`));
    expect(r).toEqual({ uploaded: 1, failed: 0 });
    expect(seen).toEqual(['0/1', '1/1']);
    await until(() => notes().some((t) => t.includes('2 files are not WAV and were skipped')));
  });
  test('drag and drop, and the keyboard opens the picker', async () => {
    await renderUI(<Router><LibraryPage /></Router>);
    const zone = await until(() => document.querySelector<HTMLElement>('.drop'));
    zone.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }));
    await until(() => zone.hasAttribute('data-over'));
    zone.dispatchEvent(new DragEvent('dragleave', { bubbles: true }));
    await until(() => !zone.hasAttribute('data-over'));
    const dt = new DataTransfer(); dt.items.add(wav('Dropped.wav'));
    zone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    await until(() => text().includes('Dropped'));
    const click = vi.spyOn(fileInput(), 'click').mockImplementation(() => {});
    zone.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    zone.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    zone.click();
    expect(click).toHaveBeenCalledTimes(2);
  });
  test('rename inline: Enter saves, Escape cancels, empty or same name changes nothing', async () => {
    await renderUI(<Router><LibraryPage /></Router>);
    const name = await until(() => [...document.querySelectorAll<HTMLElement>('.srow p')].find((p) => p.textContent === 'Kick 808'));
    name.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    let input = await until(() => document.querySelector<HTMLInputElement>('input[aria-label="Sample name"]'));
    await userEvent.fill(input, 'Kick 909');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await until(() => server.samples[0].name === 'Kick 909' && text().includes('Kick 909'));
    (await btn('More for Kick 909')).click(); (await btn('Rename')).click();
    input = await until(() => document.querySelector<HTMLInputElement>('input[aria-label="Sample name"]'));
    await userEvent.fill(input, 'Nope');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await until(() => !document.querySelector('input[aria-label="Sample name"]'));
    expect(server.samples[0].name).toBe('Kick 909');
    (await btn('More for Kick 909')).click(); (await btn('Rename')).click();
    input = await until(() => document.querySelector<HTMLInputElement>('input[aria-label="Sample name"]'));
    await userEvent.fill(input, '  ');
    input.blur();
    await until(() => !document.querySelector('input[aria-label="Sample name"]'));
    server.failures['/api/samples/s1'] = [400, 'name too long'];
    (await btn('More for Kick 909')).click(); (await btn('Rename')).click();
    input = await until(() => document.querySelector<HTMLInputElement>('input[aria-label="Sample name"]'));
    await userEvent.fill(input, 'x'.repeat(10));
    input.blur();
    await until(() => notes().some((t) => t.includes('name too long')));
  });
  test('delete asks first; a refused delete is reported', async () => {
    await renderUI(<Router><LibraryPage /></Router>);
    (await btn('More for Vinyl crackle')).click(); (await btn('Delete…')).click();
    (await until(() => [...document.querySelectorAll<HTMLElement>('.mantine-Modal-content button')].find((b) => b.textContent === 'Delete'))).click();
    await until(() => !document.querySelector('[data-sample="s2"]'));
    server.failures['/api/samples/s1'] = [500, 'locked'];
    (await btn('More for Kick 808')).click(); (await btn('Delete…')).click();
    (await until(() => [...document.querySelectorAll<HTMLElement>('.mantine-Modal-content button')].find((b) => b.textContent === 'Delete'))).click();
    await until(() => notes().some((t) => t.includes('locked')));
  });
  test('preview: one sample at a time; play again stops; the end stops; failures say so', async () => {
    await renderUI(<Router><LibraryPage /></Router>);
    (await btn('Play Kick 808')).click();
    await btn('Stop Kick 808');
    expect(playing).toHaveBeenCalledTimes(1);
    (await btn('Play Vinyl crackle')).click();
    await btn('Stop Vinyl crackle'); await btn('Play Kick 808');
    (await btn('Stop Vinyl crackle')).click();
    await btn('Play Vinyl crackle');
    togglePreview('s1');
    await btn('Stop Kick 808');
    const audio = (HTMLMediaElement.prototype.play as any).mock.contexts?.at(-1) as HTMLAudioElement | undefined;
    audio?.onended?.(new Event('ended'));
    await btn('Play Kick 808');
    playing.mockImplementationOnce(async () => { throw new Error('no audio device'); });
    togglePreview('s2');
    await until(() => notes().some((t) => t.includes('Could not play the sample: no audio device')));
    stopPreview();
    // deleting the sample that plays stops it
    togglePreview('s1'); await btn('Stop Kick 808');
    (await btn('More for Kick 808')).click(); (await btn('Delete…')).click();
    (await until(() => [...document.querySelectorAll<HTMLElement>('.mantine-Modal-content button')].find((b) => b.textContent === 'Delete'))).click();
    await until(() => !document.querySelector('[data-sample="s1"]'));
  });
  test('search; an empty library; a failed load', async () => {
    const r = await renderUI(<Router><LibraryPage /></Router>);
    const search = await until(() => document.querySelector<HTMLInputElement>('[aria-label="Search samples"]'));
    await userEvent.fill(search, 'vinyl');
    await until(() => document.querySelectorAll('.srow').length === 1);
    await userEvent.fill(search, 'zzz');
    await until(() => text().includes('No sample matches “zzz”'));
    (await btn('Refresh')).click();
    await r.unmount();
    server.samples = [];
    const r2 = await renderUI(<Router><LibraryPage /></Router>);
    await until(() => text().includes('No samples yet'));
    await r2.unmount();
    server.failures['/api/samples'] = [500, 'storage offline'];
    await renderUI(<Router><LibraryPage /></Router>);
    await until(() => text().includes('storage offline'));
  });
  test('a waveform that cannot load stays empty', async () => {
    server.failures['/api/samples/s1/peaks'] = [500, 'gone'];
    await renderUI(<Router><LibraryPage /></Router>);
    await until(() => text().includes('Kick 808'));
    await tick(50);
  });
});

describe('library drawer in the editor', () => {
  beforeEach(async () => { await loadSong(); });
  test('says which track is selected and why a sample cannot go there', async () => {
    set({ sel: { track: 'drums', clip: null }, libraryOpen: true });
    await renderUI(<LibraryDrawer />);
    await until(() => text().includes('Selected track: Drums'));
    const add = await btn('Add Kick 808 to the selected audio track');
    expect((add as HTMLButtonElement).disabled).toBe(true);
    expect(sampleTargets().audio).toBe('Select an audio track to add the sample to it.');
    expect(sampleTargets().sampler).toBe('Select a track with a sampler to load the sample into it.');
    set({ sel: { track: null, clip: null } });
    await until(() => text().includes('Select a track in the arrangement'));
  });
  test('adds a sample as a clip at the playhead on the selected audio track', async () => {
    set({ sel: { track: 'vox', clip: null }, libraryOpen: true });
    await renderUI(<LibraryDrawer />);
    (await btn('Add Kick 808 to the selected audio track')).click();
    await until(() => server.lastCommand()?.cmd === 'add_audio_clip');
    expect(server.lastCommand()).toEqual({ cmd: 'add_audio_clip', track: 'vox', path: 'samples/kick-808.wav', start: 0 });
    expect(server.calls.find((c) => c.path === '/api/projects/p1/library')!.body).toEqual({ sample_id: 's1' });
    await until(() => notes().some((t) => t.includes('Added “Kick 808” to Vox')));
  });
  test('loads a sample into the selected sampler', async () => {
    set({ sel: { track: 'keys', clip: null }, libraryOpen: true });
    await renderUI(<LibraryDrawer />);
    (await btn('Load Vinyl crackle into the selected sampler')).click();
    await until(() => server.lastCommand()?.cmd === 'set_device');
    expect(server.lastCommand()).toEqual({ cmd: 'set_device', device: 'keys/sampler', sample: 'samples/vinyl-crackle.wav' });
    await until(() => notes().some((t) => t.includes('sampler now plays “Vinyl crackle”')));
  });
  test('a sample that cannot be copied is reported; with nothing selected nothing happens', async () => {
    set({ sel: { track: 'vox', clip: null } });
    await renderUI(<div />);
    await placeSample({ ...server.samples[0], id: 'gone' }, 'clip');
    await until(() => notes().some((t) => t.includes('no such sample')));
    set({ sel: { track: null, clip: null } });
    await placeSample(server.samples[0], 'clip');
    expect(server.calls.filter((c) => c.path.endsWith('/library'))).toHaveLength(1);
  });
  test('upload from the drawer, an empty library, closing', async () => {
    server.samples = [];
    set({ sel: { track: 'vox', clip: null }, libraryOpen: true });
    await renderUI(<LibraryDrawer />);
    await until(() => text().includes('Your library is empty'));
    pick(fileInput(), [wav('Pad.wav')]);
    await until(() => text().includes('Pad'));
    pick(fileInput(), [new File(['x'], 'a.txt')]);
    (document.querySelector('.mantine-Drawer-close') as HTMLElement).click();
    await until(() => !get().libraryOpen);
  });
  test('a failed load is reported', async () => {
    server.failures['/api/samples'] = [500, 'library down'];
    set({ libraryOpen: true });
    await renderUI(<LibraryDrawer />);
    await until(() => notes().some((t) => t.includes('library down')));
  });
});
