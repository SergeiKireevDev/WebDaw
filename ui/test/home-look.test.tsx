import { describe, expect, test, vi } from 'vitest';
import { Router } from 'wouter';
import { ProjectsHome } from '../src/components/projects/ProjectsHome';
import { ProjectCover, coverOf } from '../src/components/ProjectCover';
import { PageHero } from '../src/components/PageHero';
import { Header } from '../src/components/Header';
import { set } from '../src/state/store';
import { loadSong, renderUI, until } from './render';
import { ME, PID, server } from './server';

const text = () => document.body.textContent || '';
const click = (sel: string) => (document.querySelector(sel) as HTMLElement).click();

describe('project covers', () => {
  test('each project gets its own cover, the same one every time', () => {
    const a = coverOf('p1'), b = coverOf('p1'), c = coverOf('another-project');
    expect(a).toEqual(b);
    expect(a.bars).toHaveLength(36);
    expect(a.bars.every((v) => v >= 0.12 && v <= 1)).toBe(true);
    expect([a.a, a.bars.join()].join()).not.toBe([c.a, c.bars.join()].join());
  });
  test('the full cover has a waveform; the mini one only the gradient', async () => {
    await renderUI(<><div id="full"><ProjectCover id="p1" /></div><div id="mini"><ProjectCover id="p1" mini /></div></>);
    expect(document.querySelectorAll('#full svg > g rect').length).toBe(36);
    expect(document.querySelector('#mini svg > g')).toBeNull();
  });
});

describe('page hero', () => {
  test('eyebrow, title, subtitle and actions; each optional but the title', async () => {
    await renderUI(<><PageHero eyebrow="Library" title="Your sounds" subtitle="3 samples" actions={<button>Go</button>} /><PageHero title="Plain" /></>);
    expect(text()).toContain('Library'); expect(text()).toContain('Your sounds'); expect(text()).toContain('3 samples');
    expect(document.querySelectorAll('.hero-actions')).toHaveLength(1);
  });
});

describe('projects home', () => {
  test('greets by first name and time of day, and sums up whose projects are there', async () => {
    set({ me: { ...ME, name: 'Ada Lovelace' } });
    for (const [h, word] of [[3, 'Good night'], [9, 'Good morning'], [14, 'Good afternoon'], [20, 'Good evening']] as const) {
      vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 0, 1, h));
      const r = await renderUI(<ProjectsHome />);
      await until(() => text().includes('Ada') && text().includes(word));
      await r.unmount(); vi.useRealTimers();
    }
    await renderUI(<ProjectsHome />);
    await until(() => /\d+ projects? of yours · \d+ shared with you/.test(text()));
  });
  test('filters: all, yours, shared — and the new-project tile opens the dialog', async () => {
    await renderUI(<Router><ProjectsHome /></Router>);
    await until(() => document.querySelectorAll('.pcard:not(.pcard-new)').length > 1);
    const all = document.querySelectorAll('.pcard:not(.pcard-new)').length;
    const seg = (label: string) => [...document.querySelectorAll<HTMLLabelElement>('.mantine-SegmentedControl-label')].find((l) => l.textContent === label)!;
    seg('Shared').click();
    await until(() => text().includes('Shared with you') && !document.querySelector('.pcard-new'));
    const shared = document.querySelectorAll('.pcard:not(.pcard-new)').length;
    seg('Yours').click();
    await until(() => text().includes('Your projects') && document.querySelector('.pcard-new'));
    expect(document.querySelectorAll('.pcard:not(.pcard-new)').length + shared).toBe(all);
    seg('All').click(); await until(() => text().includes('Recent'));
    click('.pcard-new');
    await until(() => document.querySelector('.mantine-Modal-content'));
    expect(text()).toContain('Create and open');
  });
  test('with only projects of your own there is no filter', async () => {
    server.projects = server.projects.filter((p) => p.role === 'owner');
    await renderUI(<ProjectsHome />);
    await until(() => document.querySelector('.pcard:not(.pcard-new)'));
    expect(document.querySelector('.mantine-SegmentedControl-root')).toBeNull();
  });
});

describe('editor bar', () => {
  test('starts like the projects page: the mark home, then the project with its cover', async () => {
    history.replaceState(null, '', `/p/${PID}`); await loadSong();
    await renderUI(<Router><Header mobile={false} /></Router>);
    await until(() => document.querySelector('.homemark'));
    expect(document.querySelector('.crumb-sep')).not.toBeNull();
    await until(() => document.querySelector('.crumb-cover'));
  });
  test('on a phone the mark leads the bar and undo is in the menu', async () => {
    history.replaceState(null, '', `/p/${PID}`); await loadSong();
    server.canUndo = true;
    await renderUI(<Router><Header mobile /></Router>);
    expect(document.querySelector('.hdr-m .homemark')).not.toBeNull();
    expect(document.querySelector('.hdr-m [aria-label="Undo"]')).toBeNull();
    (document.querySelector('[aria-label="Menu"]') as HTMLElement).click();
    const undo = await until(() => [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Undo'));
    undo.click(); await until(() => server.calls.some((c) => c.song === '/undo'));
  });
});
