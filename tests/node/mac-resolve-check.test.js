'use strict';
// tools/mac-resolve-check.js (PY-05): the uv arguments, the reading of uv's answer and the exit
// code, with a fake uv. The real check needs uv and the package index; it is run by hand.
const test = require('node:test');
const assert = require('node:assert/strict');

const { TARGETS, compileArgs, missingWheel, exitCode, runTarget } = require('../../tools/mac-resolve-check');

test('every target asks for wheels only, for a Mac, at the runtimes\' Python', () => {
  for (const t of TARGETS) {
    const args = compileArgs(t);
    assert.deepEqual(args.slice(0, 5), ['pip', 'compile', '--no-deps', '--only-binary', ':all:']);
    assert.equal(args[args.indexOf('--python-platform') + 1], t.platform);
    assert.match(t.platform, /-apple-darwin$/);
    assert.equal(args[args.indexOf('--python-version') + 1], '3.11');
    assert.equal(args.at(-1), t.file);
  }
});

test('the supported Mac is Apple Silicon: macOS 14 for the voice engine, 13 for the rest; Intel is listed, not supported', () => {
  const voice14 = TARGETS.find((t) => t.platform === 'aarch64-apple-darwin' && t.macos === '14.0' && /voice/.test(t.file));
  assert.equal(voice14.supported, true);
  assert.ok(TARGETS.filter((t) => t.platform === 'x86_64-apple-darwin').every((t) => t.supported === false));
});

test('uv\'s "no usable wheels" sentence names the package; other text names none', () => {
  assert.equal(missingWheel('  cause: Because av==17.1.0 has no usable wheels and you require av==17.1.0, we can'), 'av==17.1.0');
  assert.equal(missingWheel('network error'), '');
  assert.equal(missingWheel(undefined), '');
});

test('only a failed supported target fails the run', () => {
  assert.equal(exitCode([{ supported: true, ok: true }, { supported: false, ok: false }]), 0);
  assert.equal(exitCode([{ supported: true, ok: false }]), 1);
});

test('runTarget sets the macOS version for uv and reports what uv said', () => {
  const seen = [];
  const fakeOk = (cmd, args, opts) => { seen.push(opts.env.MACOSX_DEPLOYMENT_TARGET); return { status: 0, stdout: '', stderr: '' }; };
  assert.equal(runTarget(TARGETS[0], fakeOk).ok, true);
  assert.equal(seen[0], TARGETS[0].macos);
  const fakeFail = () => ({ status: 1, stdout: '', stderr: 'Because av==17.1.0 has no usable wheels and' });
  const r = runTarget(TARGETS[1], fakeFail);
  assert.equal(r.ok, false);
  assert.match(r.detail, /av==17\.1\.0/);
  const noUv = () => ({ error: Object.assign(new Error('spawn uv ENOENT'), { code: 'ENOENT' }) });
  assert.match(runTarget(TARGETS[0], noUv).detail, /uv could not run: ENOENT/);
});
