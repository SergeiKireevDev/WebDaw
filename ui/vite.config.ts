import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// `npm run dev` serves the UI on :5173 and forwards everything else to a running `daw serve`
// (DAW_URL, default http://127.0.0.1:7890). `npm run build` writes dist/, which the server
// serves with `daw serve --web ui/dist`.
const target = process.env.DAW_URL || 'http://127.0.0.1:7890';

/** The API reference (docs/api/index.html) runs Redoc from its standalone bundle, shipped with
 *  the app instead of loaded from a CDN: copied into the build, and served as is by `npm run dev`. */
export const REDOC_PATH = 'docs/api/redoc.standalone.js';
export function redocBundle(): Plugin {
  const file = () => createRequire(import.meta.url).resolve('redoc/bundles/redoc.standalone.js');
  return {
    name: 'redoc-bundle',
    configureServer(server) {
      server.middlewares.use('/' + REDOC_PATH, (_req, res) => {
        res.setHeader('Content-Type', 'text/javascript');
        res.end(readFileSync(file()));
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: REDOC_PATH, source: readFileSync(file()) });
    },
  };
}

export default defineConfig({
  plugins: [react(), redocBundle()],
  base: '/',
  build: {
    outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 1500,
    rollupOptions: { input: { main: 'index.html', api: 'docs/api/index.html' } },
  },
  server: {
    proxy: {
      '/api': { target, ws: true },
      '/auth': target,
      '/mcp': target,
      '/llms.txt': target,
      '/openapi.json': target,
      '/hooks': target,
    },
  },
});
