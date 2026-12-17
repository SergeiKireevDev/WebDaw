// The colour scheme: light, dark, or auto (follows the system, the default). Mantine applies
// it (data-mantine-color-scheme on <html>, remembered in localStorage); PaletteSync keeps the
// canvas palette and the browser's theme colour in step with it.
import { useLayoutEffect } from 'react';
import { localStorageColorSchemeManager, useComputedColorScheme, useMantineColorScheme, type MantineColorScheme } from '@mantine/core';
import { applyPalette, PALETTES, type Scheme } from './palette';
import { bumpRedraw } from '../state/store';

export type ThemePref = MantineColorScheme; // 'light' | 'dark' | 'auto'
export const THEME_KEY = 'daw-theme';
export const colorSchemeManager = localStorageColorSchemeManager({ key: THEME_KEY });

/** The chosen preference and the scheme in effect. */
export function useTheme() {
  const { colorScheme, setColorScheme } = useMantineColorScheme();
  const scheme = useComputedColorScheme('dark', { getInitialValueInEffect: false }) as Scheme;
  return { pref: colorScheme as ThemePref, scheme, setPref: (p: ThemePref) => setColorScheme(p) };
}

/** Apply a scheme to everything that is not CSS: the canvas palette (and redraw) and theme-color. */
export function syncScheme(scheme: Scheme) {
  if (applyPalette(scheme)) bumpRedraw();
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]:not([media])');
  if (meta) meta.content = PALETTES[scheme].bg2;
}

/** Mount once inside MantineProvider. */
export function PaletteSync() {
  const scheme = useComputedColorScheme('dark', { getInitialValueInEffect: false }) as Scheme;
  useLayoutEffect(() => { syncScheme(scheme); }, [scheme]);
  return null;
}
