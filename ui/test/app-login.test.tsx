import { expect, test } from 'vitest';
import { App } from '../src/App';
import { renderUI, until } from './render';

test('with no token the app asks for one', async () => {
  localStorage.removeItem('daw-token');
  await renderUI(<App />);
  await until(() => document.body.textContent!.includes('Access token'));
  expect(document.querySelector('input')).not.toBeNull();
});
