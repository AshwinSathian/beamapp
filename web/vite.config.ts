import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

// Dev: Vite on :5173 proxies /api and /ws to the Go server on :8792 (make dev).
// Build: emits dist/ which the Go binary embeds (server/internal/web/dist).
export default defineConfig({
  plugins: [svelte()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': 'http://127.0.0.1:8792',
      '/ws': { target: 'ws://127.0.0.1:8792', ws: true },
    },
  },
  worker: { format: 'es' },
  build: {
    target: 'es2023',
    outDir: '../server/internal/web/dist',
    emptyOutDir: true,
    assetsInlineLimit: 0, // no data: URIs for scripts; CSP stays 'self' only
    sourcemap: false, // no public .map files; dev server has maps
    rollupOptions: {
      input: { app: 'index.html', sw: 'src/sw/sw.ts' },
      output: {
        // The service worker must live at /sw.js with a stable name (sinks.md 3).
        entryFileNames: (chunk) => (chunk.name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js'),
      },
    },
  },
});
