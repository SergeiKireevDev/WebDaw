import type { ReactNode } from 'react';
import { Text, UnstyledButton } from '@mantine/core';
import { useLocation } from 'wouter';
import { Logo } from '../Logo';
import { UserMenu } from './UserMenu';

/** The mark that leads home, and the app's name beside it: the start of every bar. */
export function HomeMark({ label = true }: { label?: boolean }) {
  const [, go] = useLocation();
  return (
    <UnstyledButton className="homemark" onClick={() => go('/')} aria-label="Web DAW — your projects">
      <Logo size={28} />
      {label && <Text span fw={650} size="sm" className="homemark-name">Web DAW</Text>}
    </UnstyledButton>
  );
}

/** The bar above the projects and library pages: the mark, navigation, and the user's menu. The
 *  editor's bar has the same height, surface, mark and menu, so the app reads as one place. */
export function TopBar({ children }: { children?: ReactNode }) {
  const [loc, go] = useLocation();
  const tab = (path: string, label: string) => (
    <UnstyledButton className="topnav" data-active={loc === path || undefined} onClick={() => go(path)}>{label}</UnstyledButton>
  );
  return (
    <header className="topbar">
      <HomeMark />
      <nav className="topnav-row" aria-label="Sections">{tab('/', 'Projects')}{tab('/library', 'Library')}</nav>
      <div style={{ flex: 1 }} />
      {children}
      <UserMenu size={32} />
    </header>
  );
}
