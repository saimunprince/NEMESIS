/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * The new interface (src/renderer) → dist/next, served by the app's local page server at
 * /next/index.html. Relative asset paths (base './'), no inline scripts in the HTML (so a strict CSP
 * without 'unsafe-inline' works), nothing loaded from the network.
 *
 *   pnpm ui:build   build      pnpm ui:dev   preview in a browser (the app never loads the dev server)
 *   pnpm ui:test    Vitest + Testing Library (jsdom)
 */
export default defineConfig({
  root: here,
  base: './',
  plugins: [react()],
  resolve: {
    // The transport's default media manager (daily-js) is never used; see services/stubs/daily-js.ts.
    alias: { '@daily-co/daily-js': path.resolve(here, 'services/stubs/daily-js.ts') },
  },
  build: {
    outDir: path.resolve(here, '../../dist/next'),
    emptyOutDir: true,
    target: 'chrome130',
    sourcemap: false,
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
    chunkSizeWarningLimit: 900,
  },
  server: { port: 5174, strictPort: true, host: '127.0.0.1' },
  test: {
    root: here,
    environment: 'jsdom',
    setupFiles: ['./test/setup.ts'],
    include: ['**/*.test.{ts,tsx}'],
    css: false,
    // `pnpm ui:coverage` only (off for `pnpm ui:test`). @vitest/coverage-v8 is a dev dependency,
    // pinned to the vitest version. Every source file counts, also the ones no test loads.
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'json-summary', 'html'],
      reportsDirectory: path.resolve(here, '../../coverage/ui'),
      include: ['**/*.{ts,tsx}'],
      exclude: ['**/*.test.{ts,tsx}', 'test/**', '**/*.d.ts', 'node_modules/**'],
    },
  },
});
