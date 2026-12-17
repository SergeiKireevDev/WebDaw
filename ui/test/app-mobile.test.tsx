import { expect, test } from 'vitest';
import { page } from 'vitest/browser';
import { App } from '../src/App';
import { get, set } from '../src/state/store';
import { renderUI, until } from './render';

test('a narrow screen gets the phone layout: one view at a time, a bottom bar, comments in a drawer', async () => {
  await page.viewport(390, 844);
  await renderUI(<App />);
  await until(() => get().connected);
  await until(() => get().mobile);
  expect(get().headerW).toBe(132);
  expect(document.querySelector('.mobile-nav')).not.toBeNull();
  expect(document.querySelector('.hdr-m')).not.toBeNull();
  // the arrangement fills the screen until a tab is chosen
  await until(() => document.querySelector('canvas.gesture'));
  set({ mobileView: 'panel', tab: 'history' });
  await until(() => document.body.textContent!.includes('Undo my last change'));
  expect(document.querySelector('.th')).toBeNull();
  set({ commentsOpen: true });
  await until(() => document.querySelector('.mantine-Drawer-content'));
});
