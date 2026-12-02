import preact from '@preact/preset-vite';
import { defineConfig } from 'vitest/config';

// Dev: `pnpm --filter @agent-bridge/pwa dev` proxies /api and /ws to a local server (AB_SERVER, default :7420).
const server = process.env.AB_SERVER ?? 'http://127.0.0.1:7420';

export default defineConfig({
  plugins: process.env.VITEST ? [] : [preact()],
  oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
  build: {
    outDir: 'dist',
    target: 'es2022',
    sourcemap: true,
    rolldownOptions: {
      // The service worker must live at a stable, unhashed URL at the root to control `/`.
      input: { index: 'index.html', sw: 'src/sw/sw.ts' },
      output: {
        entryFileNames: (chunk) => (chunk.name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js'),
      },
    },
  },
  server: {
    proxy: {
      '/api': server,
      '/ws': { target: server.replace(/^http/, 'ws'), ws: true },
    },
  },
  test: {
    name: '@agent-bridge/pwa',
    environment: 'happy-dom',
  },
});
