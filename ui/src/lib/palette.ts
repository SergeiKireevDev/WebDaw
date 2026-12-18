// Every colour the canvases draw with, for both colour schemes. The CSS variables in app.css
// and the Mantine theme use the same values. Canvases read `C` at draw time; switching the
// scheme copies the other palette into `C` and asks every canvas to redraw.
//
// Graphite: cool near-black surfaces. Paper: warm off-white surfaces (never pure white), ink
// text, and the same violet accent made deeper so it holds contrast on light.

export type Scheme = 'light' | 'dark';

const DARK = {
  // surfaces and text
  bg: '#0e1013', bg2: '#15171b', bg3: '#1d2026', deep: '#0a0b0d', raised: '#191c21',
  line: '#2a2e36', grid: '#1a1d22', grid2: '#2a2e36', strong: '#3a3f49',
  text: '#e6e8eb', dim: '#8e95a1', faint: '#636a75',
  // accent and status
  pink: '#8c7bff', accentHi: '#b7abff', cyan: '#4cc3ff', ok: '#3ecf8e', warn: '#f5b14c', err: '#ff5c5c', yellow: '#f2e55c', lilac: '#b48cff',
  // arrangement and lanes
  laneSel: '#14161c', laneLine: '#16181d', laneA: '#111317', laneB: '#131519', laneSelAlt: '#191b23', gutterSel: '#1d2026',
  beat: '#14161a', bar: '#181a1f', barMajor: '#1f2228', tickMinor: '#262a31', tickMajor: '#3a3f49', gutter: '#0c0d10',
  pastEnd: 'rgba(0,0,0,.32)', pastEndSoft: 'rgba(0,0,0,.22)', pastEndRoll: 'rgba(6,7,9,.55)', pastEndLanes: 'rgba(6,7,9,.45)',
  loopTop: 'rgba(140,123,255,.20)', loopBody: 'rgba(140,123,255,.04)', dragTop: 'rgba(140,123,255,.32)', dragBody: 'rgba(140,123,255,.07)',
  cyanTop: 'rgba(76,195,255,.18)', cyanBody: 'rgba(76,195,255,.05)', cyanRuler: 'rgba(76,195,255,.30)', dragRuler: 'rgba(140,123,255,.35)',
  playhead: '#f4f5f7', selStroke: '#f4f5f7', clipText: 'rgba(244,245,247,.92)', clipTextSel: 'rgba(10,11,13,.92)', clipFallback: '#8e95a1',
  // clip fills: alpha suffixes appended to the track colour (#rrggbb + aa)
  clipBody: '1c', clipBodySel: '30', clipBand: '5c', clipBandSel: 'e6', clipEdge: '55', loopMark: '55',
  // piano roll
  keyWhite: '#20232a', keyBlack: '#0a0b0d', rowWhite: '#17191e', rowBlack: '#121418',
  noteEdge: 'rgba(255,255,255,.18)', notePicked: 'rgba(255,255,255,.3)', marquee: 'rgba(255,255,255,.08)', ink: '#ffffff',
  // meters
  meterOff: '#16181d', clipOff: '#1d2026', meterBg: '#0a0b0d',
  // device displays
  curve: '#ffffff', curveFill: 'rgba(255,255,255,.07)', curveFillSoft: 'rgba(255,255,255,.06)', curveIdle: 'rgba(230,232,235,.28)',
  specTop: 'rgba(76,195,255,.42)', specBottom: 'rgba(76,195,255,.04)', grFill: 'rgba(140,123,255,.55)', inFill: 'rgba(142,149,161,.30)', widthFill: 'rgba(140,123,255,.45)',
};

export type Palette = typeof DARK;

const LIGHT: Palette = {
  bg: '#f6f4f0', bg2: '#eeebe5', bg3: '#e4e0d8', deep: '#fbfaf7', raised: '#fdfcfa',
  line: '#d8d3c9', grid: '#ebe7e0', grid2: '#ddd8cf', strong: '#b9b3a7',
  text: '#1c1b21', dim: '#57545f', faint: '#7f7b86',
  pink: '#5d47de', accentHi: '#8c7bff', cyan: '#0571a8', ok: '#127650', warn: '#94600a', err: '#c22e2c', yellow: '#8a7400', lilac: '#7448cc',
  laneSel: '#eeebf8', laneLine: '#e9e5de', laneA: '#f3f1ec', laneB: '#f6f4f0', laneSelAlt: '#ecebf7', gutterSel: '#e6e3f3',
  beat: '#efece6', bar: '#e7e3dc', barMajor: '#dad5cc', tickMinor: '#cfc9be', tickMajor: '#a9a397', gutter: '#efece6',
  pastEnd: 'rgba(80,66,40,.07)', pastEndSoft: 'rgba(80,66,40,.06)', pastEndRoll: 'rgba(80,66,40,.10)', pastEndLanes: 'rgba(80,66,40,.08)',
  loopTop: 'rgba(106,85,234,.16)', loopBody: 'rgba(106,85,234,.05)', dragTop: 'rgba(106,85,234,.28)', dragBody: 'rgba(106,85,234,.08)',
  cyanTop: 'rgba(10,136,199,.14)', cyanBody: 'rgba(10,136,199,.05)', cyanRuler: 'rgba(10,136,199,.22)', dragRuler: 'rgba(106,85,234,.28)',
  playhead: '#1c1b21', selStroke: '#1c1b21', clipText: 'rgba(28,27,33,.88)', clipTextSel: 'rgba(28,27,33,.95)', clipFallback: '#7f7b86',
  clipBody: '2a', clipBodySel: '42', clipBand: '7a', clipBandSel: 'e6', clipEdge: '8a', loopMark: '80',
  keyWhite: '#fdfcfa', keyBlack: '#3a3842', rowWhite: '#f6f4f0', rowBlack: '#ebe8e2',
  noteEdge: 'rgba(28,27,33,.22)', notePicked: 'rgba(255,255,255,.45)', marquee: 'rgba(106,85,234,.08)', ink: '#1c1b21',
  meterOff: '#e4e0d8', clipOff: '#d8d3c9', meterBg: '#ece9e3',
  curve: '#1c1b21', curveFill: 'rgba(28,27,33,.06)', curveFillSoft: 'rgba(28,27,33,.05)', curveIdle: 'rgba(28,27,33,.25)',
  specTop: 'rgba(10,136,199,.32)', specBottom: 'rgba(10,136,199,.03)', grFill: 'rgba(106,85,234,.45)', inFill: 'rgba(87,84,95,.22)', widthFill: 'rgba(106,85,234,.35)',
};

export const PALETTES: Record<Scheme, Palette> = { dark: DARK, light: LIGHT };

/** The palette in use. Mutated in place by applyPalette so every importer sees the change. */
export const C: Palette & { scheme: Scheme } = { ...DARK, scheme: 'dark' };

/** Switch the canvas palette. Returns true when it changed. */
export function applyPalette(scheme: Scheme): boolean {
  if (C.scheme === scheme) return false;
  Object.assign(C, PALETTES[scheme], { scheme });
  return true;
}

/** A colour with an alpha suffix from the palette (`#rrggbb` + `aa`); other forms are returned as they are. */
export const withAlpha = (col: string, aa: string) => (/^#[0-9a-f]{6}$/i.test(col) ? col + aa : col);

/** A track colour for thin marks (notes, curves, waveforms): as it is on graphite, deepened
 *  toward ink on paper so pale colours stay readable. */
export function tone(col: string): string {
  if (C.scheme !== 'light' || !/^#[0-9a-f]{6}$/i.test(col)) return col;
  const n = parseInt(col.slice(1), 16), ink = [0x1c, 0x1b, 0x21], k = 0.38;
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v, i) => Math.round(v * (1 - k) + ink[i] * k));
  return '#' + ch.map((v) => v.toString(16).padStart(2, '0')).join('');
}
