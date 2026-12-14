'use strict';
/**
 * Packs the home screen's orb (src/renderer/features/home/orbScene.ts, with three.js) into one
 * file for the phone page:  node tools/build-phone-orb.js  →  phone/orb.js
 * Run it again when the orb scene changes; phone/orb.js is committed so the page works as it is.
 */
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
(async () => {
  const { build } = await import('vite');
  await build({
    configFile: false,
    root: path.join(ROOT, 'src', 'renderer'),
    logLevel: 'warn',
    build: {
      lib: { entry: path.join(ROOT, 'src', 'renderer', 'features', 'home', 'phoneOrb.ts'), formats: ['es'], fileName: () => 'orb.js' },
      outDir: path.join(ROOT, 'phone'),
      emptyOutDir: false,
      copyPublicDir: false,
      minify: true,
      target: 'es2020',
    },
  });
  console.log('written phone/orb.js');
})().catch((err) => { console.error(err); process.exit(1); });
