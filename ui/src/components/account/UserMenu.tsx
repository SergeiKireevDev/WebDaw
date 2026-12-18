import { Avatar, Group, Menu, Text, UnstyledButton } from '@mantine/core';
import { IconApi, IconBooks, IconLayoutGrid, IconLogout } from '@tabler/icons-react';
import { useLocation } from 'wouter';
import { useDaw } from '../../state/store';
import { signOut } from '../../state/session';
import { ThemeToggle } from '../ThemeToggle';
import { API_DOCS_URL } from '../Logo';

/** Initials for an avatar without a picture. */
export const initials = (name?: string | null, email?: string) => ((name || email || '?').split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?');

/** The signed-in user's avatar, opening their menu: projects, library, theme, API reference, sign out. */
export function UserMenu({ size = 30 }: { size?: number }) {
  const me = useDaw((s) => s.me);
  const [, go] = useLocation();
  if (!me) return null;
  return (
    <Menu position="bottom-end" width={240} withinPortal>
      <Menu.Target>
        <UnstyledButton aria-label="Account" title={`${me.name} · ${me.email}`} style={{ borderRadius: '50%' }}>
          <Avatar src={me.picture || undefined} size={size} radius="xl" color="accent" alt={me.name}>{initials(me.name, me.email)}</Avatar>
        </UnstyledButton>
      </Menu.Target>
      <Menu.Dropdown>
        <Group gap={10} px={10} py={8} wrap="nowrap">
          <Avatar src={me.picture || undefined} size={34} radius="xl" color="accent">{initials(me.name, me.email)}</Avatar>
          <div style={{ minWidth: 0 }}>
            <Text size="sm" fw={600} truncate>{me.name}</Text>
            <Text size="xs" c="dimmed" truncate>{me.email}</Text>
          </div>
        </Group>
        <Menu.Divider />
        <Menu.Item leftSection={<IconLayoutGrid size={15} />} onClick={() => go('/')}>Projects</Menu.Item>
        <Menu.Item leftSection={<IconBooks size={15} />} onClick={() => go('/library')}>Sample library</Menu.Item>
        <Menu.Item leftSection={<IconApi size={15} />} component="a" href={API_DOCS_URL} target="_blank" rel="noopener">API reference</Menu.Item>
        <Menu.Divider />
        <div style={{ padding: '4px 10px 8px' }}><ThemeToggle /></div>
        <Menu.Divider />
        <Menu.Item leftSection={<IconLogout size={15} />} onClick={() => { signOut(); }}>Sign out</Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}
