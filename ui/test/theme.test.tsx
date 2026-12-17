import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { render } from 'vitest-browser-react';
import { MantineProvider } from '@mantine/core';
import { ModalsProvider } from '@mantine/modals';
import type { ReactNode } from 'react';
import { theme } from '../src/theme';
import { applyPalette, C, PALETTES, tone, withAlpha } from '../src/lib/palette';
import { colorSchemeManager, PaletteSync, syncScheme, THEME_KEY } from '../src/lib/themeMode';
import { ThemeToggle } from '../src/components/ThemeToggle';
import { BrandMark } from '../src/components/BrandMark';
import { Logo } from '../src/components/Logo';
import { Arrangement } from '../src/components/arrange/Arrangement';
import { Panels } from '../src/components/Panels';
import { Meter } from '../src/components/Meter';
import { pushMeters, stepMeters } from '../src/lib/meters';
import { get, runFrame, set, type DawState } from '../src/state/store';
import type { Tab } from '../src/lib/types';
import { project, registry } from './fixtures';

const frames = (n = 3) => new Promise<void>((r) => { let k = n; const f = () => (--k <= 0 ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); });
const until = async <T,>(fn: () => T, ms = 3000): Promise<NonNullable<T>> => {
  const t0 = performance.now();
  for (;;) { const v = fn(); if (v) return v as NonNullable<T>; if (performance.now() - t0 > ms) throw new Error('timed out: ' + fn); await new Promise((r) => setTimeout(r, 10)); }
};
const scheme = () => document.documentElement.getAttribute('data-mantine-color-scheme');

// the system's preference, injected where Mantine reads it (window.matchMedia)
const realMatchMedia = window.matchMedia;
function systemPrefers(dark: boolean) {
  const listeners = new Set<(e: MediaQueryListEvent) => void>();
  const mql = (q: string) => ({
    matches: q.includes('prefers-color-scheme: dark') ? dark : realMatchMedia.call(window, q).matches, media: q, onchange: null,
    addEventListener: (_: string, l: (e: MediaQueryListEvent) => void) => listeners.add(l), removeEventListener: (_: string, l: (e: MediaQueryListEvent) => void) => listeners.delete(l),
    addListener: (l: (e: MediaQueryListEvent) => void) => listeners.add(l), removeListener: (l: (e: MediaQueryListEvent) => void) => listeners.delete(l), dispatchEvent: () => true,
  });
  window.matchMedia = mql as unknown as typeof window.matchMedia;
  return { flip(next: boolean) { dark = next; for (const l of listeners) l({ matches: next } as MediaQueryListEvent); } };
}

async function app(ui: ReactNode, opts: { force?: 'light' | 'dark' } = {}) {
  return render(
    <MantineProvider theme={theme} {...(opts.force ? { forceColorScheme: opts.force } : { defaultColorScheme: 'auto' as const, colorSchemeManager })}>
      <ModalsProvider><PaletteSync />{ui}</ModalsProvider>
    </MantineProvider>,
  );
}

beforeEach(() => { applyPalette('dark'); localStorage.removeItem(THEME_KEY); });
afterEach(() => { window.matchMedia = realMatchMedia; applyPalette('dark'); });

describe('palette', () => {
  test('switches every canvas colour in place, once', () => {
    const ref = C; // importers hold the same object
    expect(applyPalette('dark')).toBe(false);
    expect(applyPalette('light')).toBe(true);
    expect(ref.bg).toBe(PALETTES.light.bg);
    expect(ref.scheme).toBe('light');
    expect(applyPalette('light')).toBe(false);
    applyPalette('dark'); expect(ref.text).toBe(PALETTES.dark.text);
    // both schemes define the same tokens
    expect(Object.keys(PALETTES.light).sort()).toEqual(Object.keys(PALETTES.dark).sort());
  });
  test('withAlpha appends to #rrggbb only', () => {
    expect(withAlpha('#112233', '80')).toBe('#11223380');
    expect(withAlpha('rgba(1,2,3,.5)', '80')).toBe('rgba(1,2,3,.5)');
  });
  test('tone deepens pale track colours on paper and leaves them alone on graphite', () => {
    expect(tone('#5fd4ff')).toBe('#5fd4ff');
    applyPalette('light');
    const t = tone('#5fd4ff');
    expect(t).toMatch(/^#[0-9a-f]{6}$/); expect(t).not.toBe('#5fd4ff');
    expect(parseInt(t.slice(1, 3), 16)).toBeLessThan(0x5f);
    expect(tone('var(--cyan)')).toBe('var(--cyan)');
  });
});

describe('scheme', () => {
  test('syncScheme switches the palette, asks canvases to redraw and sets theme-color', () => {
    const meta = document.createElement('meta'); meta.name = 'theme-color'; document.head.appendChild(meta);
    const r0 = get().redraw;
    syncScheme('light');
    expect(C.scheme).toBe('light'); expect(get().redraw).toBe(r0 + 1); expect(meta.content).toBe(PALETTES.light.bg2);
    syncScheme('light'); expect(get().redraw).toBe(r0 + 1); // no change, no redraw
    syncScheme('dark'); expect(meta.content).toBe(PALETTES.dark.bg2);
    meta.remove(); syncScheme('light'); // without the tag nothing breaks
  });
  test('PaletteSync follows the provider', async () => {
    const r = await app(<div />, { force: 'light' });
    await until(() => C.scheme === 'light');
    await r.unmount();
  });
});

describe('ThemeToggle', () => {
  test('Light, Dark and Auto: applied to the page, remembered, and Auto follows the system', async () => {
    const sys = systemPrefers(false);
    await app(<ThemeToggle />);
    await until(() => scheme() === 'light'); // auto, system light
    expect(C.scheme).toBe('light');
    const option = (label: string) => [...document.querySelectorAll<HTMLLabelElement>('.mantine-SegmentedControl-label')].find((l) => l.textContent === label)!;
    option('Dark').click();
    await until(() => scheme() === 'dark');
    expect(localStorage.getItem(THEME_KEY)).toBe('dark'); expect(C.scheme).toBe('dark');
    option('Light').click(); await until(() => C.scheme === 'light');
    expect(localStorage.getItem(THEME_KEY)).toBe('light');
    option('Auto').click(); await until(() => localStorage.getItem(THEME_KEY) === 'auto');
    sys.flip(true); await until(() => scheme() === 'dark' && C.scheme === 'dark');
    sys.flip(false); await until(() => scheme() === 'light');
  });
  test('a stored choice is used at start', async () => {
    systemPrefers(false);
    localStorage.setItem(THEME_KEY, 'dark');
    await app(<ThemeToggle />);
    await until(() => scheme() === 'dark');
  });
  test('compact: one button cycling Auto → Light → Dark, saying what is in effect', async () => {
    systemPrefers(true);
    await app(<ThemeToggle compact />);
    const btn = () => document.querySelector<HTMLButtonElement>('button')!;
    await until(() => btn().getAttribute('aria-label')?.startsWith('Theme: Auto (Dark)'));
    btn().click(); await until(() => btn().getAttribute('aria-label')?.startsWith('Theme: Light'));
    expect(scheme()).toBe('light');
    btn().click(); await until(() => btn().getAttribute('aria-label')?.startsWith('Theme: Dark'));
    btn().click(); await until(() => btn().getAttribute('aria-label')?.startsWith('Theme: Auto'));
  });
});

describe('the mark', () => {
  test('BrandMark and Logo draw the favicon tile at any size, with unique gradient ids', async () => {
    await render(<div><BrandMark size={40} /><Logo /><Logo size={18} /></div>);
    const svgs = [...document.querySelectorAll('svg')];
    expect(svgs.map((s) => s.getAttribute('width'))).toEqual(['40', '26', '18']);
    const ids = svgs.map((s) => s.querySelector('linearGradient')!.id);
    expect(new Set(ids).size).toBe(3);
    expect(svgs[0].querySelectorAll('g rect').length).toBe(3);
  });
});

describe('canvases in the light scheme', () => {
  test('the editor draws every view on paper without errors, and redraws when the scheme changes', async () => {
    const errors: unknown[] = []; const onErr = (e: ErrorEvent) => errors.push(e.error); window.addEventListener('error', onErr);
    set({ pid: 'p1', project: project(), registry: registry(), sel: { track: 'bass', clip: 'bass/a' }, loop: [3840, 7680] } as Partial<DawState>);
    const r = await app(
      <div style={{ width: 1200, height: 800, display: 'flex', flexDirection: 'column' }}>
        <div style={{ height: 380, display: 'flex' }}><Arrangement /></div>
        <div style={{ flex: 1, display: 'flex', minHeight: 0 }}><Panels /></div>
        <Meter id="bass" style={{ height: 60 }} />
      </div>, { force: 'light' });
    await until(() => C.scheme === 'light');
    pushMeters({ bass: [0.6, 1.2] }, performance.now() - 1000); stepMeters(); runFrame(performance.now());
    for (const tab of ['mixer', 'devices', 'roll', 'auto'] as Tab[]) { set({ tab }); await frames(3); runFrame(performance.now()); }
    set({ tab: 'auto', autoView: 'edit', autoTarget: 'bass/synth:cutoff' }); await frames(3);
    for (const t of ['drums', 'vox', 'keys', 'strings', 'plug', 'space']) { set({ tab: 'devices', sel: { track: t, clip: null } }); await frames(3); runFrame(performance.now()); }
    // the arrangement's empty lane is paper, not graphite
    const cv = document.querySelector<HTMLCanvasElement>('canvas.gesture')!;
    const px = (c: HTMLCanvasElement) => [...c.getContext('2d')!.getImageData(c.width - 5, c.height - 5, 1, 1).data.slice(0, 3)];
    const light = px(cv);
    expect(light[0]).toBeGreaterThan(200);
    // switching to graphite redraws it dark
    syncScheme('dark'); await frames(3);
    expect(px(cv)[0]).toBeLessThan(40);
    window.removeEventListener('error', onErr);
    expect(errors).toEqual([]);
    await r.unmount();
  });
});
