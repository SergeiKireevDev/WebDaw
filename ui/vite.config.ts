import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// `npm run dev` serves the UI on :5173 and forwards everything else to a running `daw serve`
// (DAW_URL, default http://127.0.0.1:7890). `npm run build` writes dist/, which the server
// serves with `daw serve --web ui/dist`.
const target = process.env.DAW_URL || 'http://127.0.0.1:7890';

export default defineConfig({
  plugins: [react()],
  base: './',
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 1500 },
  server: {
    proxy: {
      '/api': { target, ws: true },
      '/mcp': target,
      '/renders': target,
      '/llms.txt': target,
      '/openapi.json': target,
      '/hooks': target,
    },
  },
});
