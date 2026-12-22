'use strict';
// The platform layer's app catalog on Windows (Start menu shortcuts) and macOS (.app bundles),
// read from fake folders on any machine (electron/platform/apps.js, same rules as apps.py).
// Run: node --test tests/node/platform-apps.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const apps = require('../../electron/platform/apps');

const made = [];
process.on('exit', () => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* harmless */ } } });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-apps-')); made.push(d); return d; };
const touch = (file) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, ''); };

function startMenu() {
  const programData = tmp();
  const appData = tmp();
  const all = path.join(programData, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  const mine = path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  touch(path.join(all, 'Google Chrome.lnk'));
  touch(path.join(all, 'Accessories', 'Notepad.lnk'));
  touch(path.join(all, 'Visual Studio Code', 'Visual Studio Code.lnk'));
  touch(path.join(all, 'Visual Studio Code', 'Uninstall Visual Studio Code.lnk'));
  touch(path.join(all, 'VLC', 'VLC media player.lnk'));
  touch(path.join(all, 'VLC', 'readme.txt'));
  touch(path.join(mine, 'Spotify.lnk'));
  return { env: { ProgramData: programData, APPDATA: appData }, all, mine };
}

test('Windows: Start menu shortcuts (all users, then the user\'s own), matched by name, started through explorer.exe', () => {
  const { env, all, mine } = startMenu();
  assert.deepEqual(apps.startMenuDirs({ env }), [all, mine]);
  const chrome = apps.findApp('chrome', { os: 'windows', env });
  assert.deepEqual(chrome, { file: path.join(all, 'Google Chrome.lnk'), name: 'Google Chrome', argv: ['explorer.exe', path.join(all, 'Google Chrome.lnk')] });
  assert.equal(apps.findApp('notepad.exe', { os: 'windows', env }).name, 'Notepad');
  assert.equal(apps.findApp('Spotify', { os: 'windows', env }).file, path.join(mine, 'Spotify.lnk'));
  assert.equal(apps.findApp('vs code', { os: 'windows', env }).name, 'Visual Studio Code', 'an alias, and the uninstaller is never picked');
  assert.equal(apps.findApp('vlc', { os: 'windows', env }).name, 'VLC media player');
  assert.equal(apps.findApp('photoshop', { os: 'windows', env }), null);
  const names = apps.readShortcuts(apps.startMenuDirs({ env })).map((a) => a.name);
  assert.ok(!names.some((n) => /uninstall/i.test(n)));
  assert.ok(!names.includes('readme'));
});

test('macOS: .app bundles in the Applications folders and one sub-folder, started with open', () => {
  const root = tmp();
  const sys = tmp();
  const home = tmp();
  fs.mkdirSync(path.join(root, 'Safari.app'), { recursive: true });
  fs.mkdirSync(path.join(root, 'Visual Studio Code.app'), { recursive: true });
  fs.mkdirSync(path.join(root, 'Utilities', 'Activity Monitor.app'), { recursive: true });
  fs.mkdirSync(path.join(root, 'Utilities', 'Deeper', 'Hidden.app'), { recursive: true });
  fs.mkdirSync(path.join(root, 'Foo Uninstaller.app'), { recursive: true });
  fs.mkdirSync(path.join(sys, 'TextEdit.app'), { recursive: true });
  fs.mkdirSync(path.join(sys, 'Safari.app'), { recursive: true });
  assert.deepEqual(apps.macDirs({ home }), ['/Applications', '/System/Applications', path.join(home, 'Applications')]);
  const dirs = [root, sys];
  assert.deepEqual(apps.findApp('safari', { os: 'macos', dirs }), { file: path.join(root, 'Safari.app'), name: 'Safari', argv: ['open', path.join(root, 'Safari.app')] });
  assert.equal(apps.findApp('task manager', { os: 'macos', dirs }).name, 'Activity Monitor');
  assert.equal(apps.findApp('notepad', { os: 'macos', dirs }).name, 'TextEdit');
  assert.equal(apps.findApp('code', { os: 'macos', dirs }).name, 'Visual Studio Code');
  assert.equal(apps.findApp('hidden', { os: 'macos', dirs }), null, 'only one level of sub-folder');
  assert.equal(apps.findApp('foo', { os: 'macos', dirs }), null, 'uninstallers are left out');
  assert.equal(apps.readBundles(dirs).filter((a) => a.name === 'Safari').length, 1, 'the first of one name wins');
});

test('a path, a command or nonsense is never a name; another OS answers null', () => {
  const list = [{ name: 'Notepad', file: 'C:\\x\\Notepad.lnk' }];
  assert.equal(apps.findApp('..\\..\\cmd', { os: 'windows', apps: list }), null);
  assert.equal(apps.findApp('notepad; rm -rf /', { os: 'windows', apps: list }), null);
  assert.equal(apps.findApp('', { os: 'macos', apps: list }), null);
  assert.equal(apps.findApp('notepad', { os: 'unknown', apps: list }), null);
  assert.equal(apps.pickApp([{ name: 'Microsoft Edge' }, { name: 'Edge Dev Tools Extra' }], 'edge').name, 'Microsoft Edge', 'whole word, then the shortest');
});
