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
const dest = path.join(ROOT, 'release', 'stage', 'python-runtime', 'python');

const win = require('../electron/platform').current().os === 'windows';
const interpreter = win ? 'python.exe' : path.join('bin', 'python3');

for (const need of ['voice-runtime/venv', 'computer-runtime/venv', 'wake-runtime/venv', path.join('python-runtime/python', interpreter), 'dist/next/index.html']) {
  if (!fs.existsSync(path.join(ROOT, need))) { console.error(`missing: ${need} — run "pnpm engines:setup" first`); process.exit(1); }
}
// Resolved only now: on a tree without the runtime this would throw before the message above.
const src = fs.realpathSync(path.join(ROOT, 'python-runtime', 'python'));
// INS-06: a link to a venv's Scripts folder passes the check above (it has a python.exe too) but is no Python
// to ship: it has no standard library and its pyvenv.cfg points at this PC's interpreter.
const { pythonHomeProblem } = require('./python-home');
const linked = pythonHomeProblem(src, { win });
if (linked) { console.error(`python-runtime/python: ${linked}. Run "node tools/setup-runtimes.js python" with no venv active.`); process.exit(1); }

if (win) {
  fs.mkdirSync(dest, { recursive: true });
  // robocopy: mirror, skip bytecode caches; exit codes below 8 mean success.
  const r = spawnSync('robocopy', [src, dest, '/MIR', '/XD', '__pycache__', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:1', '/W:1'], { stdio: 'inherit', shell: false });
  if (r.status === null || r.status >= 8) { console.error('python copy failed, robocopy exit', r.status); process.exit(1); }
} else {
  // Linux and macOS: a fresh copy each time, links inside the interpreter kept as links
  // (bin/python3 -> python3.11), bytecode caches left out.
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(src, dest, { recursive: true, verbatimSymlinks: true, filter: (from) => path.basename(from) !== '__pycache__' });
}
const staged = pythonHomeProblem(dest, { win });
if (staged) { console.error(`staged python: ${staged}`); process.exit(1); }
console.log('staged', dest);
