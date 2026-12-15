import { expect, test } from 'vitest';
import { App } from '../src/App';
import { renderUI, until } from './render';
import { server } from './server';

test('a server that fails at start says why and stays on the loader', async () => {
  server.failures['/api/devices'] = [500, 'registry exploded'];
  await renderUI(<App />);
  await until(() => document.body.textContent!.includes('registry exploded'));
  expect(document.querySelector('canvas.gesture')).toBeNull();
});
