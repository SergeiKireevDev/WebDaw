// The editor header's project parts: back, name, contributors, library, and the user menu.
import { beforeEach, describe, expect, test } from 'vitest';
import { userEvent } from 'vitest/browser';
import { Router } from 'wouter';
import { Header } from '../src/components/Header';
import { UserMenu, initials } from '../src/components/account/UserMenu';
import { TopBar } from '../src/components/account/TopBar';
import { ActorBadge } from '../src/components/ActorBadge';
import { get, set } from '../src/state/store';
import { loadSong, renderUI, until } from './render';
import { BOB, ME, PID, server } from './server';

const text = () => document.body.textContent || '';
const btn = (label: string | RegExp) => until(() => [...document.querySelectorAll<HTMLElement>('button, a, [role="menuitem"]')]
  .find((b) => (typeof label === 'string' ? b.getAttribute('aria-label') === label || b.textContent?.trim() === label : label.test(b.getAttribute('aria-label') || b.textContent || ''))));
const notes = () => [...document.querySelectorAll('.mantine-Notification-root')].map((n) => n.textContent || '');

beforeEach(async () => { history.replaceState(null, '', `/p/${PID}`); await loadSong(); });

describe('editor header', () => {
  test('back goes to the projects', async () => {
    await renderUI(<Router><Header mobile={false} /></Router>);
    (await btn('Web DAW — your projects')).click();
    expect(location.pathname).toBe('/');
  });
  test('the owner renames the project in place; Escape and an unchanged name do nothing', async () => {
    await renderUI(<Router><Header mobile={false} /></Router>);
    const name = await until(() => [...document.querySelectorAll<HTMLElement>('.hdr p')].find((p) => p.textContent === 'Test Song'));
    name.click();
    let input = await until(() => document.querySelector<HTMLInputElement>('input[aria-label="Project name"]'));
    await userEvent.fill(input, 'Renamed');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await until(() => get().info?.name === 'Renamed');
    expect(document.title).toBe('Renamed — Web DAW');
    (await until(() => [...document.querySelectorAll<HTMLElement>('.hdr p')].find((p) => p.textContent === 'Renamed'))).click();
    input = await until(() => document.querySelector<HTMLInputElement>('input[aria-label="Project name"]'));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await until(() => !document.querySelector('input[aria-label="Project name"]'));
    (await until(() => [...document.querySelectorAll<HTMLElement>('.hdr p')].find((p) => p.textContent === 'Renamed'))).click();
    input = await until(() => document.querySelector<HTMLInputElement>('input[aria-label="Project name"]'));
    input.blur();
    await until(() => !document.querySelector('input[aria-label="Project name"]'));
    expect(server.calls.filter((c) => c.method === 'PATCH')).toHaveLength(1);
    server.failures[`/api/projects/${PID}`] = [403, 'no'];
    (await until(() => [...document.querySelectorAll<HTMLElement>('.hdr p')].find((p) => p.textContent === 'Renamed'))).click();
    input = await until(() => document.querySelector<HTMLInputElement>('input[aria-label="Project name"]'));
    await userEvent.fill(input, 'Other');
    input.blur();
    await until(() => notes().some((t) => t === 'no' || t.includes('no')));
  });
  test('an editor cannot rename', async () => {
    set({ info: { ...server.projects[0], role: 'editor' } });
    await renderUI(<Router><Header mobile={false} /></Router>);
    (await until(() => [...document.querySelectorAll<HTMLElement>('.hdr p')].find((p) => p.textContent === 'Test Song'))).click();
    expect(document.querySelector('input[aria-label="Project name"]')).toBeNull();
  });
  test('contributors show as avatars; Share and the library open their panels', async () => {
    set({ members: [...server.members[PID], { id: 'u3', email: 'x@e.com', name: 'X', picture: null, role: 'editor', pending: false }, { id: 'u4', email: 'y@e.com', name: 'Y', picture: null, role: 'editor', pending: false }] });
    await renderUI(<Router><Header mobile={false} /></Router>);
    await until(() => document.querySelectorAll('.share .mantine-Avatar-root').length === 4);
    expect(text()).toContain('+1');
    (await btn('Share')).click(); expect(get().sharing).toBe(PID);
    (await btn('More')).click(); (await btn('Sample library')).click(); expect(get().libraryOpen).toBe(true);
  });
  test('the phone menu: projects, contributors, library, account', async () => {
    await renderUI(<Router><Header mobile /></Router>);
    (await btn('Menu')).click(); (await btn('Contributors')).click(); expect(get().sharing).toBe(PID);
    (await btn('Menu')).click(); (await btn('Sample library')).click(); expect(get().libraryOpen).toBe(true);
    (await btn('Menu')).click(); await btn('Account');
    (await btn('Projects')).click(); expect(location.pathname).toBe('/');
  });
});

describe('user menu and top bar', () => {
  beforeEach(() => set({ me: ME }));
  test('shows who is signed in, links the pages and the API reference, and signs out', async () => {
    await renderUI(<Router><UserMenu /></Router>);
    (await btn('Account')).click();
    await until(() => text().includes('ada@example.com'));
    const ref = (await btn('API reference')) as HTMLAnchorElement;
    expect(ref.getAttribute('href')).toBe('/docs/api/'); expect(ref.target).toBe('_blank');
    expect(document.querySelector('.mantine-Menu-dropdown [role="radiogroup"], .mantine-Menu-dropdown .mantine-SegmentedControl-root')).not.toBeNull();
    (await btn('Sample library')).click(); expect(location.pathname).toBe('/library');
    (await btn('Account')).click(); (await btn('Projects')).click(); expect(location.pathname).toBe('/');
    (await btn('Account')).click(); (await btn('Sign out')).click();
    await until(() => location.pathname === '/login');
    expect(server.calls.some((c) => c.path === '/auth/logout')).toBe(true);
    expect(get().me).toBeNull();
  });
  test('nothing when signed out; initials when there is no picture', async () => {
    set({ me: null });
    await renderUI(<Router><UserMenu /></Router>);
    expect(document.querySelector('[aria-label="Account"]')).toBeNull();
    expect(initials('Ada Lovelace', 'a@b.c')).toBe('AL');
    expect(initials(null, 'bob.moog@x.io')).toBe('BM');
    expect(initials('', '')).toBe('?');
  });
  test('the top bar links the pages and marks the current one', async () => {
    history.replaceState(null, '', '/library');
    await renderUI(<Router><TopBar /></Router>);
    const lib = await btn('Library');
    expect(lib.hasAttribute('data-active')).toBe(true);
    (await btn('Projects')).click(); expect(location.pathname).toBe('/');
    (document.querySelector('.topbar img, .topbar svg') as Element).closest('div')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(location.pathname).toBe('/');
  });
  test('actor badges: you, another contributor, an agent', async () => {
    set({ members: server.members[PID] });
    await renderUI(<><ActorBadge actor={ME.name} /><ActorBadge actor={BOB.name} /><ActorBadge actor="claude" /></>);
    const badges = [...document.querySelectorAll('.mantine-Badge-root')];
    expect(badges.map((b) => b.textContent)).toEqual(['you', 'Bob Moog', 'claude']);
  });
});
