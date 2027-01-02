'use strict';
// The small settings files are written whole or not at all (electron/services/atomic-write.js):
// a write that dies half way (power cut, full disk, crash) must leave the old file as it was.
// Each store below is asked to save while the file system fails in the middle of the write.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { stubElectron } = require('./_monitors-fixtures');

const servicesDir = path.join(__dirname, '..', '..', 'electron', 'services');
stubElectron(servicesDir, {
  app: { isPackaged: false, getAppPath: () => servicesDir, getPath: () => os.tmpdir(), on: () => {} },
  BrowserWindow: class {},
  ipcMain: { handle: () => {}, on: () => {} },
  powerMonitor: { on: () => {}, isOnBatteryPower: () => false },
  screen: { getAllDisplays: () => [], getPrimaryDisplay: () => ({ id: 1 }), on: () => {} },
  globalShortcut: { register: () => true, unregister: () => {}, isRegistered: () => false },
});

const dirs = [];
const newDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-atomic-')); dirs.push(d); return d; };
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

/** Runs `save` while every file write stops half way through, as a crash in the middle would. */
async function dyingHalfWay(save) {
  const real = fs.writeFileSync;
  let hits = 0;
  fs.writeFileSync = (file, data) => {
    hits += 1;
    const text = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
    real(file, text.subarray(0, Math.max(1, Math.floor(text.length / 2))));
    throw Object.assign(new Error('EIO: the disk went away'), { code: 'EIO' });
  };
  const warn = console.warn;
  console.warn = () => {};
  try { await save(); } catch { /* a store may throw; the file is what counts */ } finally {
    fs.writeFileSync = real;
    console.warn = warn;
  }
  return hits;
}

const OLD = JSON.stringify({ old: 'kept whole', filler: 'x'.repeat(200) });

const STORES = [
  ['chrome-control.json', 'chrome-control.json', (dir) => require('../../electron/services/chrome-control')
    .createChromeControl({ userDataDir: dir, isLocked: () => false, recordRisk: () => {}, keyStore: { readKey: () => ({}) } }).setEnabled(false)],
  ['browser_settings.json', 'browser_settings.json', (dir) => {
    const s = require('../../electron/services/browser/settings');
    return s.createBrowserSettings({ userDataDir: dir }).rememberPermission('https://example.com', s.PERMISSIONS[0], true);
  }],
  ['chat notebook list', path.join('voice-beta-agent', 'chat-notebooks.json'), (dir) => {
    const { FilesPart } = require('../../electron/services/voice-beta/files');
    return FilesPart.prototype._writeNotebookIndex.call({ userDataDir: dir, _notebookIndexPath: FilesPart.prototype._notebookIndexPath }, { a: 'b'.repeat(100) });
  }],
  ['push-to-talk.json', 'push-to-talk.json', (dir) => require('../../electron/services/push-to-talk')
    .PushToTalk.prototype._persist.call({ _custom: null, _mode: 'hold', _prefsPath: path.join(dir, 'push-to-talk.json') })],
  ['desktop-presence.json', 'desktop-presence.json', (dir) => require('../../electron/services/desktop-presence')
    .DesktopPresence.prototype._savePrefs.call({ userDataDir: dir, prefs: { enabled: true, filler: 'y'.repeat(100) } })],
  ['gesture-control.json', 'gesture-control.json', (dir) => require('../../electron/services/gesture-control')
    .GestureControl.prototype._writePrefs.call({ _prefsPath: path.join(dir, 'gesture-control.json'), _prefs: { reach: 'near', filler: 'z'.repeat(100) } })],
  ['meeting-notes.json', 'meeting-notes.json', (dir) => require('../../electron/services/meeting-notes')
    .createMeetingNotes({ userDataDir: dir, systemSound: {} }).setSettings({ keepAudio: true })],
  ['web-safety.json', 'web-safety.json', (dir) => require('../../electron/services/web-safety')
    .createWebSafetySettings({ userDataDir: dir }).set({ redactPageText: false })],
  ['window state', 'window-state.json', (dir) => require('../../electron/services/window-state')
    .writeState(path.join(dir, 'window-state.json'), { x: 1, y: 2, width: 800, height: 600, filler: 'w'.repeat(100) })],
  ['assistant-name.json', 'assistant-name.json', (dir) => require('../../electron/services/assistant-name')
    .createAssistantName({ userDataDir: dir }).set('Friday')],
  ['machine-id.json', 'machine-id.json', (dir) => require('../../electron/services/machine-id').getMachineId({
    userDataDir: dir,
    si: { cpu: async () => ({ brand: 'b', manufacturer: 'm' }), diskLayout: async () => [{ serialNum: 'S123', device: 'disk0', type: 'SSD', interfaceType: 'NVMe' }] },
  })],
];

for (const [label, rel, save] of STORES) {
  test(`${label}: a save that dies half way leaves the old file whole`, async () => {
    const dir = newDir();
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, OLD);
    const hits = await dyingHalfWay(() => save(dir));
    assert.ok(hits >= 1, 'the store tried to write');
    assert.equal(fs.readFileSync(file, 'utf8'), OLD, 'the old file is untouched');
    assert.deepEqual(fs.readdirSync(path.dirname(file)).filter((n) => n.includes('.tmp')), [], 'no scratch file is left');
  });
}

// The stores that read "anything unreadable is the defaults": the damaged file is kept beside
// itself before the save writes a new one (electron/services/set-aside.js). The window place, the
// machine id and the assistant name are left out: they are worked out again or are one word.
const KEPT = new Set(['chrome-control.json', 'browser_settings.json', 'chat notebook list', 'push-to-talk.json', 'desktop-presence.json', 'gesture-control.json', 'meeting-notes.json', 'web-safety.json']);
const DAMAGED = '{"sites":["example.com","exam';

for (const [label, rel, save] of STORES.filter(([name]) => KEPT.has(name))) {
  test(`${label}: a damaged file is kept aside before a save writes a new one`, async () => {
    const dir = newDir();
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, DAMAGED);
    const warn = console.warn;
    console.warn = () => {};
    try { await save(dir); } finally { console.warn = warn; }
    const kept = fs.readdirSync(path.dirname(file)).filter((n) => n.startsWith(`${path.basename(file)}.damaged-`));
    assert.equal(kept.length, 1, 'the damaged file is kept');
    assert.equal(fs.readFileSync(path.join(path.dirname(file), kept[0]), 'utf8'), DAMAGED);
    assert.equal(typeof JSON.parse(fs.readFileSync(file, 'utf8')), 'object', 'the new file is whole');
    // A second save over the now good file keeps nothing more.
    try { console.warn = () => {}; await save(dir); } finally { console.warn = warn; }
    assert.equal(fs.readdirSync(path.dirname(file)).filter((n) => n.includes('.damaged-')).length, 1);
  });
}

test('a save that goes through replaces the file and leaves no scratch file', () => {
  const dir = newDir();
  const file = path.join(dir, 'window-state.json');
  fs.writeFileSync(file, OLD);
  const { writeState, readState } = require('../../electron/services/window-state');
  assert.equal(writeState(file, { x: 5, y: 6, width: 900, height: 700 }), true);
  assert.equal(readState(file).width, 900);
  assert.deepEqual(fs.readdirSync(dir), ['window-state.json']);
});

test('the phone certificate and the language choice go through the same writer', () => {
  const read = (rel) => fs.readFileSync(path.join(servicesDir, '..', rel), 'utf8');
  const phone = read('services/phone-server.js');
  // Round 4 (R4-DATA-1): the file is written with or without the key, by the same writer either way.
  assert.match(phone, /writeAtomic\(certFile, JSON\.stringify\(kept \? \{ cert: fresh\.cert, addresses \} : fresh\), \{ mode: 0o600 \}\)/);
  assert.doesNotMatch(phone, /fs\.writeFileSync\(certFile/);
  const main = require('./_main-source').mainSource();
  assert.doesNotMatch(main, /fs\.writeFileSync\(languageFile\(\)/);
  assert.match(main, /writeJson\(languageFile\(\), \{ mode \}\)/);
  assert.match(main, /function writeJson\(file, data\) \{[\s\S]{0,500}atomic-write'\)\.writeAtomic\(/);
});
