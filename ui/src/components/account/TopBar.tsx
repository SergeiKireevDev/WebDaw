import type { ReactNode } from 'react';
import { Group, Text, UnstyledButton } from '@mantine/core';
import { useLocation } from 'wouter';
import { Logo } from '../Logo';
import { UserMenu } from './UserMenu';

/** The bar above the projects and library pages: the mark, navigation, and the user's menu. */
export function TopBar({ children }: { children?: ReactNode }) {
  const [loc, go] = useLocation();
  const tab = (path: string, label: string) => (
    <UnstyledButton className="topnav" data-active={loc === path || undefined} onClick={() => go(path)}>{label}</UnstyledButton>
  );
  return (
    <header className="topbar">
      <Group gap={10} wrap="nowrap" style={{ cursor: 'pointer' }} onClick={() => go('/')}>
        <Logo size={28} />
        <Text fw={700} size="sm" visibleFrom="xs" style={{ letterSpacing: '.02em' }}>Web DAW</Text>
      </Group>
      <nav className="topnav-row">{tab('/', 'Projects')}{tab('/library', 'Library')}</nav>
      <div style={{ flex: 1 }} />
      {children}
      <UserMenu />
    </header>
  );
}
