'use strict';
// The coverage and audit tools are development-only (owner, 9 Dec 2026). These checks keep them
// out of the app and out of the installer: package.json, electron-builder.yml and the runtime
// setup script. (The built installer itself is checked by listing app.asar; see
// docs/history/PRODUCTION_READINESS.md, "Dependency upgrade, 10 Dec 2026".)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const ROOT = path.join(__dirname, '..', '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const builder = yaml.load(fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8'));
const DEV_ONLY = /coverage|pip-audit|pip_audit/i;

test('@vitest/coverage-v8 is a dev dependency, pinned exactly to the vitest version', () => {
  assert.ok(!('@vitest/coverage-v8' in (pkg.dependencies || {})), 'must not be a production dependency');
  const cov = pkg.devDependencies['@vitest/coverage-v8'];
  assert.match(cov, /^\d+\.\d+\.\d+$/, 'exact pin, no range');
  assert.strictEqual(cov, pkg.devDependencies.vitest, 'coverage provider and vitest must be the same version');
});

test('no production dependency is a coverage or audit tool', () => {
  for (const name of Object.keys(pkg.dependencies || {})) assert.doesNotMatch(name, DEV_ONLY, name);
});

test('electron-builder files list ships no dev tooling folders', () => {
  for (const entry of builder.files) {
    const p = String(entry);
    if (p.startsWith('!')) continue;
    assert.doesNotMatch(p, /^(tools|coverage|\.venv-dev|tests)\b/, p);
  }
});

test('the engine folders copied into the installer leave out the dev requirement files and coverage data', () => {
  for (const from of ['jarvis-voice', 'jarvis-computer']) {
    const entry = builder.extraResources.find((e) => e.from === from);
    assert.ok(entry, `${from} extraResources entry`);
    const filter = entry.filter || [];
    for (const rule of ['!**/requirements-dev.txt', '!**/.coverage*', '!**/htmlcov/**', '!tests/**', '!**/.pytest_cache/**', '!requirements*.txt']) {
      assert.ok(filter.includes(rule), `${from}: filter needs ${rule}`);
    }
  }
  // Test files and the test-only platform adapter are never in app.asar.
  for (const rule of ['!**/*.test.*', '!electron/platform/adapters/fake/**']) assert.ok(builder.files.includes(rule), `files needs ${rule}`);
  // The dev venv and the coverage output are never a resource.
  for (const e of builder.extraResources) assert.doesNotMatch(String(e.from), /^(\.venv-dev|coverage)\b/);
});

test('the production runtime setup installs only requirements.txt, never the -dev file', () => {
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'setup-runtimes.js'), 'utf8');
  assert.doesNotMatch(src, /requirements-dev/);
  assert.doesNotMatch(src, DEV_ONLY);
  assert.match(src, /jarvis-voice', 'requirements\.txt'/);
});

test('the requirements-dev files pin coverage and pip-audit exactly, and only dev tools', () => {
  for (const dir of ['jarvis-voice', 'jarvis-computer']) {
    const lines = fs.readFileSync(path.join(ROOT, dir, 'requirements-dev.txt'), 'utf8')
      .split(/\r?\n/).map((l) => l.replace(/#.*/, '').trim()).filter(Boolean);
    const names = lines.map((l) => l.split('==')[0].toLowerCase());
    assert.deepStrictEqual(names.sort(), ['coverage', 'pip-audit'], dir);
    for (const l of lines) assert.match(l, /^[\w.-]+==\d+(\.\d+)+$/, `${dir}: ${l} must be an exact pin`);
  }
});

test('the dev venv and coverage output are gitignored', () => {
  const ignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8').split(/\r?\n/).map((l) => l.trim());
  assert.ok(ignore.includes('coverage/'), 'coverage/');
  assert.ok(ignore.includes('.venv-dev/'), '.venv-dev/');
});
