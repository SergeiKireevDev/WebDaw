import { defineConfig, mergeConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';
import viteConfig from './vite.config.ts';

// The UI is mostly canvases and pointer gestures, so the tests run in real Chromium (browser
// mode) rather than a simulated DOM: layout, canvas drawing and pointer capture behave as in use.
// The server is faked per test (test/server.ts): fetch and the WebSocket are answered in memory.
export default mergeConfig(viteConfig, defineConfig({
  server: { host: '127.0.0.1' },
  test: {
    api: { host: '127.0.0.1' },
    include: ['test/**/*.test.{ts,tsx}'],
    setupFiles: ['test/setup.ts'],
    testTimeout: 20000,
    // one file at a time: tests use real clicks and focus, which parallel iframes would share
    fileParallelism: false,
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: 'chromium' }],
      viewport: { width: 1400, height: 900 },
      screenshotFailures: false,
    },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/main.tsx', 'src/**/*.d.ts'],
      reporter: ['text-summary', 'text', 'html'],
      thresholds: { statements: 85, lines: 85, functions: 85, branches: 85 },
    },
  },
}));
