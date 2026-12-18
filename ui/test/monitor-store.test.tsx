import { expect, test } from 'vitest';

// The level is read from storage when the app loads (a fresh page per test file).
test('the stored level and mute are restored, and nonsense falls back to 80', async () => {
  localStorage.setItem('daw-monitor-volume', '35'); localStorage.setItem('daw-monitor-muted', '1');
  const fresh = await import('../src/state/store?restore1' as string);
  expect(fresh.useDaw.getState()).toMatchObject({ monitorVolume: 35, monitorMuted: true });
  localStorage.setItem('daw-monitor-volume', 'loud'); localStorage.removeItem('daw-monitor-muted');
  const again = await import('../src/state/store?restore2' as string);
  expect(again.useDaw.getState()).toMatchObject({ monitorVolume: 80, monitorMuted: false });
});
