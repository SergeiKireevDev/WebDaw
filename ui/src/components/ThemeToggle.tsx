// Light, dark, or follow the system. The full control is a segmented switch; the compact one is
// an icon button that cycles Auto → Light → Dark.
import { ActionIcon, Center, SegmentedControl, Tooltip } from '@mantine/core';
import { IconDeviceDesktop, IconMoon, IconSun } from '@tabler/icons-react';
import { useTheme, type ThemePref } from '../lib/themeMode';

const ORDER: ThemePref[] = ['auto', 'light', 'dark'];
const LABEL: Record<ThemePref, string> = { auto: 'Auto', light: 'Light', dark: 'Dark' };
const ICON = { auto: IconDeviceDesktop, light: IconSun, dark: IconMoon } as const;

export function ThemeToggle({ compact = false }: { compact?: boolean }) {
  const { pref, scheme, setPref } = useTheme();
  if (compact) {
    const Icon = ICON[pref];
    const next = ORDER[(ORDER.indexOf(pref) + 1) % ORDER.length];
    const label = `Theme: ${LABEL[pref]}${pref === 'auto' ? ` (${LABEL[scheme]})` : ''} · click for ${LABEL[next]}`;
    return (
      <Tooltip label={label}>
        <ActionIcon size={30} onClick={() => setPref(next)} aria-label={label}><Icon size={17} /></ActionIcon>
      </Tooltip>
    );
  }
  return (
    <SegmentedControl size="xs" value={pref} onChange={(v) => setPref(v as ThemePref)} aria-label="Theme" fullWidth
      data={ORDER.map((p) => { const Icon = ICON[p]; return { value: p, label: <Center style={{ gap: 6 }}><Icon size={14} /><span>{LABEL[p]}</span></Center> }; })} />
  );
}
