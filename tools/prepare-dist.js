'use strict';
/**
 * Before packaging: the dev tree links python-runtime/python to the machine's CPython 3.11; the
 * installer needs a real copy. This stages one under release/stage/python-runtime/python and checks
 * that every runtime the installer bundles is present.
 *
 *   node tools/prepare-dist.js
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const src = fs.realpathSync(path.join(ROOT, 'python-runtime', 'python'));
const dest = path.join(ROOT, 'release', 'stage', 'python-runtime', 'python');

for (const need of ['voice-runtime/venv', 'computer-runtime/venv', 'wake-runtime/venv', 'python-runtime/python/python.exe', 'dist/index.html']) {
  if (!fs.existsSync(path.join(ROOT, need))) { console.error(`missing: ${need} — run "pnpm engines:setup" first`); process.exit(1); }
}

fs.mkdirSync(dest, { recursive: true });
// robocopy: mirror, skip bytecode caches; exit codes below 8 mean success.
const r = spawnSync('robocopy', [src, dest, '/MIR', '/XD', '__pycache__', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:1', '/W:1'], { stdio: 'inherit', shell: false });
if (r.status === null || r.status >= 8) { console.error('python copy failed, robocopy exit', r.status); process.exit(1); }
if (!fs.existsSync(path.join(dest, 'python.exe'))) { console.error('staged python.exe missing'); process.exit(1); }
console.log('staged', dest);
