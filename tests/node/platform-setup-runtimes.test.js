'use strict';
// tools/setup-runtimes.js per system (PY-04, PY-05, PY-17, CI-06) and the one-source rule for the
// runtimes' package lists. Pure: nothing is installed. A real install on Linux is still
// owed (docs/CROSS_PLATFORM_TESTING.md section 10).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const { planRuntimes, COMPUTER_REQS, VOICE_REQS } = require('../../tools/setup-runtimes');

function reqLines(file) {
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.replace(/\s+#.*$/, '').replace(/^#.*$/, '').trim()).filter(Boolean);
}

/** The lines of a requirements file that apply on one system (only the markers these files use). */
function linesFor(file, system) {
  const facts = {
    windows: { platform_system: 'Windows', sys_platform: 'win32' },
    linux: { platform_system: 'Linux', sys_platform: 'linux' },
  }[system];
  return reqLines(file).filter((line) => {
    const [, marker] = line.split(';');
    if (!marker) return true;
    const m = /^\s*(platform_system|sys_platform)\s*==\s*"([^"]+)"\s*$/.exec(marker);
    assert.ok(m, `unsupported marker in ${path.basename(file)}: ${line}`);
    return facts[m[1]] === m[2];
  }).map((l) => l.split(';')[0].trim());
}

test('the computer import check: the two HUD packages, nothing that opens a display (PY-04, CI-06)', () => {
  const win = planRuntimes({ os: 'windows', arch: 'x64' });
  const lin = planRuntimes({ os: 'linux', arch: 'x64' });
  for (const plan of [win, lin]) {
    assert.match(plan.computer.check, /^import numpy, PIL;/);
    assert.doesNotMatch(plan.computer.check, /pyautogui|pyscreeze|Xlib|Quartz|AppKit/);
  }
  assert.equal(win.win, true);
  assert.equal(lin.win, false);
});

test('the wake word: PyAudio required on Windows only; the note off Windows names the real fallback (PY-17)', () => {
  assert.equal(planRuntimes({ os: 'windows', arch: 'x64' }).wake.pyaudioRequired, true);
  assert.match(planRuntimes({ os: 'linux', arch: 'x64' }).wake.pyaudioHelp, /pw-record/);
  // sounddevice off Windows, never on Windows.
  assert.match(planRuntimes({ os: 'linux', arch: 'x64' }).wake.sounddevice, /^sounddevice==/);
  assert.equal(planRuntimes({ os: 'windows', arch: 'x64' }).wake.sounddevice, '');
});

test('one package source per runtime: the script reads the files and lists no packages itself', () => {
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'setup-runtimes.js'), 'utf8');
  for (const pkg of ['numpy>=', 'pillow>=']) {
    assert.ok(!src.includes(`'${pkg}`), `setup-runtimes.js lists ${pkg} itself`);
  }
  assert.equal(path.relative(ROOT, COMPUTER_REQS).split(path.sep).join('/'), 'jarvis-computer/requirements.txt');
  assert.equal(path.relative(ROOT, VOICE_REQS).split(path.sep).join('/'), 'jarvis-voice/requirements.txt');
});

test('the HUD runtime: the same two packages on every system', () => {
  for (const sys of ['windows', 'linux']) {
    assert.deepEqual(linesFor(COMPUTER_REQS, sys), ['numpy>=1.26,<3', 'pillow>=10'], sys);
  }
});

test('the voice list: exact pins everywhere, Windows-only packages carry a marker', () => {
  const all = reqLines(VOICE_REQS);
  for (const line of all) assert.match(line.split(';')[0], /^[A-Za-z0-9._-]+==[\w.]+$/, line);
  const lin = linesFor(VOICE_REQS, 'linux').map((l) => l.split('==')[0]);
  const win = linesFor(VOICE_REQS, 'windows').map((l) => l.split('==')[0]);
  for (const n of ['pywin32', 'win32-setctime']) {
    assert.ok(win.includes(n), `${n} on Windows`);
    assert.ok(!lin.includes(n), `${n} not on Linux`);
  }
  assert.equal(win.length, all.length, 'nothing is dropped on Windows');
});
