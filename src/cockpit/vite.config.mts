import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));

/** The cockpit's page (src/cockpit/page, brought in by tools/import-cockpit.js) -> dist/cockpit/page. Nothing is loaded from the network. */
export default defineConfig({
  root: path.join(here, 'page'),
  base: './',
  build: { outDir: path.resolve(here, '../../dist/cockpit/page'), emptyOutDir: true, target: 'chrome130', sourcemap: false, assetsInlineLimit: 0, modulePreload: { polyfill: false }, chunkSizeWarningLimit: 1500 },
});
