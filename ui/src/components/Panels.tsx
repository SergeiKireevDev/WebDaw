import { Box, Menu, Tabs, Text, UnstyledButton } from '@mantine/core';
import { IconAdjustmentsHorizontal, IconDots, IconHistory, IconLayoutRows, IconPiano, IconPlugConnected, IconTimeline, IconWaveSine } from '@tabler/icons-react';
import type { Tab } from '../lib/types';
import { set, useDaw } from '../state/store';
import { setTab } from '../state/actions';
import { Mixer } from './mixer/Mixer';
import { DeviceRack } from './devices/DeviceRack';
import { ClipEditor } from './roll/ClipEditor';
import { Automation } from './auto/Automation';
import { History } from './History';
import { Agents } from './Agents';

const TABS: { id: Tab; label: string; icon: React.ReactNode }[] = [
  { id: 'mixer', label: 'Mixer', icon: <IconAdjustmentsHorizontal size={15} /> },
  { id: 'devices', label: 'Devices', icon: <IconWaveSine size={15} /> },
  { id: 'roll', label: 'Clip', icon: <IconPiano size={15} /> },
  { id: 'auto', label: 'Automation', icon: <IconTimeline size={15} /> },
  { id: 'history', label: 'History', icon: <IconHistory size={15} /> },
  { id: 'agents', label: 'Agents', icon: <IconPlugConnected size={15} /> },
];

function Body({ tab }: { tab: Tab }) {
  switch (tab) {
    case 'mixer': return <Mixer />;
    case 'devices': return <DeviceRack />;
    case 'roll': return <ClipEditor />;
    case 'auto': return <Automation />;
    case 'history': return <History />;
    case 'agents': return <Agents />;
  }
}

/** The tabbed panel under the arrangement (on a phone: the whole screen when a tab is chosen). */
export function Panels() {
  const tab = useDaw((s) => s.tab);
  const mobile = useDaw((s) => s.mobile);
  // the Automation tab always opens on the overview of every lane
  const choose = (t: string | null) => { if (!t) return; if (t === 'auto') set({ autoView: 'all' }); setTab(t as Tab); };
  return (
    <Box style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', background: 'var(--bg)' }}>
      {!mobile && (
        <Tabs value={tab} onChange={choose} className="ptabs">
          <Tabs.List>
            {TABS.map((t) => <Tabs.Tab key={t.id} value={t.id} leftSection={t.icon}>{t.label}</Tabs.Tab>)}
          </Tabs.List>
        </Tabs>
      )}
      <Box style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', position: 'relative' }}><Body tab={tab} /></Box>
    </Box>
  );
}

/** Bottom navigation on a phone: the arrangement, then one entry per tab (the rarer ones under “More”). */
export function MobileNav() {
  const tab = useDaw((s) => s.tab), view = useDaw((s) => s.mobileView);
  const item = (key: string, label: string, icon: React.ReactNode, active: boolean, onClick: () => void) => (
    <UnstyledButton key={key} className="navbtn" data-active={active || undefined} onClick={onClick} aria-label={label}>
      {icon}<Text span size="10px" lh={1.1}>{label}</Text>
    </UnstyledButton>
  );
  const isTab = (t: Tab) => view === 'panel' && tab === t;
  const go = (t: Tab) => () => { if (t === 'auto') set({ autoView: 'all' }); setTab(t); };
  return (
    <Box component="nav" className="mobile-nav">
      {item('arrange', 'Arrange', <IconLayoutRows size={20} />, view === 'arrange', () => set({ mobileView: 'arrange' }))}
      {item('mixer', 'Mixer', <IconAdjustmentsHorizontal size={20} />, isTab('mixer'), go('mixer'))}
      {item('devices', 'Devices', <IconWaveSine size={20} />, isTab('devices'), go('devices'))}
      {item('roll', 'Clip', <IconPiano size={20} />, isTab('roll'), go('roll'))}
      {item('auto', 'Automation', <IconTimeline size={20} />, isTab('auto'), go('auto'))}
      <Menu position="top-end" withinPortal>
        <Menu.Target>
          <UnstyledButton className="navbtn" data-active={isTab('history') || isTab('agents') || undefined} aria-label="More">
            <IconDots size={20} /><Text span size="10px" lh={1.1}>More</Text>
          </UnstyledButton>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Item leftSection={<IconHistory size={16} />} onClick={go('history')}>History</Menu.Item>
          <Menu.Item leftSection={<IconPlugConnected size={16} />} onClick={go('agents')}>Agents</Menu.Item>
        </Menu.Dropdown>
      </Menu>
    </Box>
  );
}
