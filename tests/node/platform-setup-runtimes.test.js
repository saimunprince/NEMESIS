'use strict';
// tools/setup-runtimes.js per system (PY-04, PY-05, PY-17, CI-06) and the one-source rule for the
// runtimes' package lists. Pure: nothing is installed. A real install on Linux or macOS is still
// owed (docs/CROSS_PLATFORM_TESTING.md section 10).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const { planRuntimes, COMPUTER_NODEPS, COMPUTER_REQS, VOICE_REQS } = require('../../tools/setup-runtimes');

function reqLines(file) {
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.replace(/\s+#.*$/, '').replace(/^#.*$/, '').trim()).filter(Boolean);
}

/** The lines of a requirements file that apply on one system (only the markers these files use). */
function linesFor(file, system) {
  const facts = {
    windows: { platform_system: 'Windows', sys_platform: 'win32' },
    linux: { platform_system: 'Linux', sys_platform: 'linux' },
    macos: { platform_system: 'Darwin', sys_platform: 'darwin' },
  }[system];
  return reqLines(file).filter((line) => {
    const [, marker] = line.split(';');
    if (!marker) return true;
    const m = /^\s*(platform_system|sys_platform)\s*==\s*"([^"]+)"\s*$/.exec(marker);
    assert.ok(m, `unsupported marker in ${path.basename(file)}: ${line}`);
    return facts[m[1]] === m[2];
  }).map((l) => l.split(';')[0].trim());
}

test('the computer import check matches each system; macOS never imports Xlib (PY-04, CI-06)', () => {
  const win = planRuntimes({ os: 'windows', arch: 'x64' });
  const lin = planRuntimes({ os: 'linux', arch: 'x64' });
  const mac = planRuntimes({ os: 'macos', arch: 'arm64', release: '24.1.0' });
  assert.match(win.computer.check, /pyautogui, pywinauto/);
  assert.match(lin.computer.check, /pyscreeze, Xlib/);
  assert.match(mac.computer.check, /Quartz, AppKit/);
  assert.doesNotMatch(mac.computer.check, /Xlib|pywinauto/);
  assert.equal(win.win, true);
  assert.equal(lin.win, false);
});

test('the macOS voice runtime: stopped on Intel and on macOS older than 14, with the reason (PY-05)', () => {
  assert.match(planRuntimes({ os: 'macos', arch: 'x64', release: '24.0.0' }).voice.blocked, /Intel Mac.*onnxruntime/);
  assert.match(planRuntimes({ os: 'macos', arch: 'arm64', release: '22.6.0' }).voice.blocked, /macOS 14/);
  assert.equal(planRuntimes({ os: 'macos', arch: 'arm64', release: '23.0.0' }).voice.blocked, '');
  assert.equal(planRuntimes({ os: 'linux', arch: 'x64' }).voice.blocked, '');
  assert.equal(planRuntimes({ os: 'windows', arch: 'x64' }).voice.blocked, '');
});

test('the wake word: PyAudio required on Windows only; the note off Windows names the real fallback (PY-17)', () => {
  assert.equal(planRuntimes({ os: 'windows', arch: 'x64' }).wake.pyaudioRequired, true);
  assert.match(planRuntimes({ os: 'linux', arch: 'x64' }).wake.pyaudioHelp, /pw-record/);
  const mac = planRuntimes({ os: 'macos', arch: 'arm64', release: '24.0.0' }).wake.pyaudioHelp;
  assert.match(mac, /brew install portaudio/);
  assert.doesNotMatch(mac, /pw-record|parecord|arecord/, 'macOS has no Linux recorder to fall back on');
});

test('one package source per runtime: the script reads the files and lists no packages itself', () => {
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'setup-runtimes.js'), 'utf8');
  for (const pkg of ['openai>=', 'anthropic>=', 'pyautogui>=', 'pywinauto>=', 'pyobjc', 'gui-agents==']) {
    assert.ok(!src.includes(`'${pkg}`), `setup-runtimes.js lists ${pkg} itself`);
  }
  assert.equal(path.relative(ROOT, COMPUTER_NODEPS).split(path.sep).join('/'), 'jarvis-computer/requirements-nodeps.txt');
  assert.equal(path.relative(ROOT, COMPUTER_REQS).split(path.sep).join('/'), 'jarvis-computer/requirements.txt');
  assert.equal(path.relative(ROOT, VOICE_REQS).split(path.sep).join('/'), 'jarvis-voice/requirements.txt');
});

test('the sidecar lists: gui-agents alone without its deps; the rest per system by marker', () => {
  assert.deepEqual(reqLines(COMPUTER_NODEPS), ['gui-agents==0.3.2']);
  const names = (sys) => linesFor(COMPUTER_REQS, sys).map((l) => l.split(/[<>=!~]/)[0].toLowerCase());
  assert.ok(!names('linux').includes('gui-agents'), 'gui-agents is installed with --no-deps from its own file');
  // Windows installs exactly what the script installed inline before this change.
  assert.deepEqual(linesFor(COMPUTER_REQS, 'windows'), [
    'openai>=1.50,<3', 'anthropic>=0.40', 'backoff>=2.2', 'numpy>=1.26,<3', 'pillow>=10', 'pyautogui>=0.9.54',
    'pyperclip>=1.8', 'pytesseract>=0.3.13', 'tiktoken>=0.7', 'pywin32>=306', 'pywinauto>=0.6.8',
  ]);
  assert.ok(!names('linux').some((n) => /pywin|pyobjc/.test(n)));
  // macOS: pyautogui's backend imports Quartz and AppKit; AppKit is not declared by pyautogui.
  for (const n of ['pyobjc-core', 'pyobjc-framework-quartz', 'pyobjc-framework-cocoa']) assert.ok(names('macos').includes(n), n);
  assert.ok(!names('macos').some((n) => /pywin/.test(n)));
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
