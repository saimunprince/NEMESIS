'use strict';
// QA-INV-01: with Local-only mode on, the wake word never uses the online (Google) recognizer.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { wakeArgsForLocalOnly, CODE } = require('../../electron/services/wake-local-only');

const src = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8').replace(/\r\n/g, '\n');

test('Local-only off: the launch arguments are unchanged', () => {
  assert.deepEqual(wakeArgsForLocalOnly(['--mode', 'online'], false), { ok: true, args: ['--mode', 'online'] });
  assert.deepEqual(wakeArgsForLocalOnly(['--models-dir', 'M'], false), { ok: true, args: ['--models-dir', 'M'] });
});

test('Local-only on, no offline model (online mode): the listener is not started', () => {
  const r = wakeArgsForLocalOnly(['--mode', 'online'], true);
  assert.equal(r.ok, false);
  assert.equal(r.code, CODE);
  assert.match(r.message, /Local-only/);
  // No --models-dir at all is the same: "auto" would go online.
  assert.equal(wakeArgsForLocalOnly([], true).ok, false);
  assert.equal(wakeArgsForLocalOnly(undefined, true).ok, false);
});

test('Local-only on, offline model: forced to --mode offline (no online fallback)', () => {
  const r = wakeArgsForLocalOnly(['--models-dir', 'M', '--extra-site', 'S'], true);
  assert.deepEqual(r, { ok: true, args: ['--models-dir', 'M', '--extra-site', 'S', '--mode', 'offline'] });
  // An auto (or any) mode given is replaced, never kept beside it.
  const again = wakeArgsForLocalOnly(['--models-dir', 'M', '--mode', 'auto'], true);
  assert.deepEqual(again.args, ['--models-dir', 'M', '--mode', 'offline']);
});

test('main.js startWakeWord asks the Local-only rule before it spawns, and passes its arguments', () => {
  const fn = /function startWakeWord\(\) \{[\s\S]*?\n\}/.exec(src)?.[0] || '';
  assert.ok(fn, 'startWakeWord found');
  const check = fn.indexOf("require('./services/wake-local-only').wakeArgsForLocalOnly(py.wakeArgs, require('./services/local-only').enabled())");
  const spawnAt = fn.indexOf('spawn(py.python');
  assert.ok(check > 0 && spawnAt > check, 'the check comes before the spawn');
  assert.match(fn, /if \(!lo\.ok\) \{[\s\S]*?return;\n {2}\}/);
  assert.match(fn, /\.\.\.lo\.args, '--parent-pid'/);
  assert.doesNotMatch(fn, /\.\.\.\(py\.wakeArgs \|\| \[\]\)/, 'the raw arguments are no longer used');
});

test('main.js restarts the wake listener when Local-only is switched', () => {
  assert.match(src, /require\('\.\/services\/local-only'\)\.onChange\(\(\) => \{\n\s+if \(quitting \|\| safeMode \|\| !wakeSettings\(\)\.enabled \|\| wake\.gaveUp\) return;\n\s+if \(wake\.child \|\| wake\.timer \|\| wake\.localOnlyPaused\) \{ wake\.restarts = 0; startWakeWord\(\); \}/);
});

test('wake_word_bg.py: only an explicit --mode online goes online; offline and auto never do (the rule main.js relies on)', () => {
  const py = fs.readFileSync(path.join(__dirname, '..', '..', 'wake_word_bg.py'), 'utf8').replace(/\r\n/g, '\n');
  const body = py.slice(py.indexOf('def choose_mode('), py.indexOf('\n# ── Listening'));
  assert.match(body, /wanted = _flag\(argv, "--mode"\)\n\s+if wanted is None:\n\s+wanted = environ\.get\("JARVIS_WAKE_MODE"/, 'the argument wins over the environment');
  assert.match(body, /if wanted == "online":\n\s+return "online", ONLINE_REASON/);
  assert.match(py, /ONLINE_REASON = "online mode requested"/);
  assert.equal((body.match(/return "online"/g) || []).length, 1, 'no other way to online');
  assert.match(body, /return "offline", problem if problem is not None else READY_REASON\n/);
  // Owner decision W-1: the cloud recognizer itself is gone, so even --mode online cannot send audio.
  assert.doesNotMatch(py, /recognize_google|import speech_recognition/);
});
