import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const names = ['live', 'readings', 'winread', 'winhelp', 'backdrop', 'shape', 'pc', 'walk', 'cosmic'];

/** The cockpit's PC side (src/cockpit/shell) -> dist/cockpit/shell, for Electron's main process (services/cockpit-ui). */
export default defineConfig({
  root: here,
  publicDir: false,
  build: {
    ssr: true, outDir: path.resolve(here, '../../dist/cockpit/shell'), emptyOutDir: true, target: 'node22', minify: false, sourcemap: false,
    rollupOptions: { input: Object.fromEntries(names.map((n) => [n, path.join(here, 'shell', `${n}.ts`)])), external: ['systeminformation'], output: { format: 'cjs', entryFileNames: '[name].cjs', chunkFileNames: '[name].cjs' } },
  },
});
