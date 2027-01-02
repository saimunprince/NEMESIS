'use strict';
// Production readiness housekeeping: every package allowed to run install scripts
// (pnpm-workspace.yaml allowBuilds) is really a dependency in the lock file. A stale entry would
// silently allow scripts for a package if it ever came back as a dependency of a dependency.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');

test('allowBuilds names only packages that are in pnpm-lock.yaml', () => {
  const yaml = fs.readFileSync(path.join(root, 'pnpm-workspace.yaml'), 'utf8');
  const lock = fs.readFileSync(path.join(root, 'pnpm-lock.yaml'), 'utf8');
  const block = yaml.split(/\r?\n/);
  const start = block.findIndex((l) => /^allowBuilds:\s*$/.test(l));
  assert.ok(start >= 0, 'allowBuilds block');
  const names = [];
  for (const line of block.slice(start + 1)) {
    const m = /^\s+'?([@\w./-]+)'?:\s*true\s*$/.exec(line);
    if (!m) break;
    names.push(m[1]);
  }
  assert.ok(names.length > 0);
  const stale = names.filter((n) => !lock.includes(`${n}@`));
  assert.deepEqual(stale, []);
});

// CI, 30 Dec 2026: the Windows installer job stopped in `pnpm install`. better-sqlite3 13 has a
// binding.gyp but no install script, so once it was allowed to build pnpm ran the implicit
// `node-gyp rebuild`, a compile that needs Visual Studio. Its N-API prebuild is what the app loads
// (tools/check-native.js proves it under Electron), so it must never be on a build list again.
test('better-sqlite3 is not built from source: its prebuild is used', () => {
  const yaml = fs.readFileSync(path.join(root, 'pnpm-workspace.yaml'), 'utf8');
  assert.doesNotMatch(yaml, /^\s+'?better-sqlite3'?:\s*true\s*$/m);
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.ok(!((pkg.pnpm && pkg.pnpm.onlyBuiltDependencies) || []).includes('better-sqlite3'));
  const prebuilds = path.join(root, 'node_modules', 'better-sqlite3', 'prebuilds');
  if (!fs.existsSync(path.join(root, 'node_modules', 'better-sqlite3'))) return; // not installed here
  for (const file of ['win32-x64.node', 'linux-x64.node', 'darwin-arm64.node']) {
    assert.ok(fs.existsSync(path.join(prebuilds, file)), `${file} ships with the package`);
  }
});

// CI, same day: the unit-test jobs install with --ignore-scripts, so the Electron binary is absent
// and every `require('electron')` in a test process started a download of it. Each such step has to
// name ELECTRON_OVERRIDE_DIST_PATH, which makes that require answer a path without fetching.
test('CI unit-test steps after a script-less install never let Electron download itself', () => {
  const ci = fs.readFileSync(path.join(root, '.github', 'workflows', 'ci.yml'), 'utf8').split(/\r?\n/);
  const jobs = [];
  let job = null;
  for (let i = 0; i < ci.length; i += 1) {
    const head = /^ {2}([\w-]+):\s*$/.exec(ci[i]);
    if (head) { job = { name: head[1], lines: [] }; jobs.push(job); continue; }
    if (job) job.lines.push(ci[i]);
  }
  let checked = 0;
  for (const j of jobs) {
    const text = j.lines.join('\n');
    if (!/--ignore-scripts/.test(text)) continue;
    const steps = text.split(/\n(?= {6}- )/);
    for (const step of steps) {
      if (!/node --test|run-node-tests\.js/.test(step)) continue;
      checked += 1;
      assert.match(step, /ELECTRON_OVERRIDE_DIST_PATH:/, `job ${j.name}: the unit-test step sets ELECTRON_OVERRIDE_DIST_PATH`);
    }
  }
  // Two jobs install without scripts and then run the unit tests: Windows and Ubuntu.
  assert.ok(checked >= 2, `found ${checked} unit-test steps`);
});
