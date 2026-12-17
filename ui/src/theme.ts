import { createTheme, rem, type MantineColorsTuple } from '@mantine/core';

// Graphite (dark) or warm paper (light) surfaces with one violet accent. Status colours follow
// studio conventions: green plays, red records, amber mutes, blue solos. Track colours are the
// only other colour on screen. The same values are CSS variables (app.css) and the canvas
// palette (lib/palette.ts).
const dark: MantineColorsTuple = ['#e6e8eb', '#c1c6cd', '#8e95a1', '#636a75', '#2a2e36', '#1d2026', '#15171b', '#0e1013', '#0a0b0d', '#060708'];
const accent: MantineColorsTuple = ['#efecff', '#dcd6ff', '#b7abff', '#a191ff', '#8c7bff', '#7d6af7', '#6f5ce8', '#5f4dcf', '#5242b5', '#44369a'];
// warm greys for the light scheme (Mantine draws light surfaces and borders from `gray`)
const gray: MantineColorsTuple = ['#fbfaf7', '#f6f4f0', '#eeebe5', '#e4e0d8', '#d8d3c9', '#b9b3a7', '#8f8a80', '#6b675f', '#4a4740', '#2c2a26'];
const cyan: MantineColorsTuple = ['#e3f6ff', '#c9ecff', '#97daff', '#6dceff', '#4cc3ff', '#36bbff', '#26b6ff', '#0b9fe4', '#008dcc', '#007ab4'];

export const theme = createTheme({
  primaryColor: 'accent',
  // a deeper violet on paper keeps text and filled buttons at 4.5:1 or better
  primaryShade: { light: 7, dark: 4 },
  colors: { dark, gray, accent, cyan },
  white: '#fdfcfa',
  black: '#1c1b21',
  fontFamily: 'Inter, "SF Pro Text", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  fontFamilyMonospace: '"JetBrains Mono", "SF Mono", ui-monospace, Menlo, monospace',
  headings: { fontWeight: '600' },
  defaultRadius: 'md',
  radius: { xs: rem(3), sm: rem(5), md: rem(7), lg: rem(10), xl: rem(14) },
  fontSizes: { xs: rem(11), sm: rem(12.5), md: rem(14), lg: rem(16), xl: rem(19) },
  cursorType: 'pointer',
  focusRing: 'auto',
  components: {
    Tooltip: { defaultProps: { openDelay: 450, withArrow: true, arrowSize: 5, fz: 'xs', color: 'dark.5', transitionProps: { duration: 90 } } },
    ActionIcon: { defaultProps: { variant: 'subtle', color: 'gray' } },
    Button: { defaultProps: { variant: 'default' } },
    Menu: { defaultProps: { radius: 'md', shadow: 'lg', transitionProps: { transition: 'pop', duration: 90 } } },
    Modal: { defaultProps: { radius: 'lg', centered: true, overlayProps: { backgroundOpacity: 0.55, blur: 3 } } },
    Drawer: { defaultProps: { overlayProps: { backgroundOpacity: 0.5, blur: 2 } } },
    Notification: { defaultProps: { radius: 'md' } },
    Badge: { defaultProps: { radius: 'sm' } },
    Slider: { defaultProps: { size: 'sm', thumbSize: 12 } },
    Kbd: { defaultProps: { size: 'xs' } },
  },
});
