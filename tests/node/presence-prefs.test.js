'use strict';
// The floating window's preferences (electron/services/desktop-presence.js): each one is checked,
// kept in <userData>/desktop-presence.json, read back at the next start and sent to every window.
// Here: "Stay open while talking" (stayOpen), which only the floating window's page acts on.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fakeScreen, stubElectron } = require('./_monitors-fixtures');

const servicesDir = path.join(__dirname, '..', '..', 'electron', 'services');
const ipc = new Map();
stubElectron(servicesDir, {
  app: { isPackaged: false, getAppPath: () => servicesDir, getPath: () => os.tmpdir(), on: () => {} },
  BrowserWindow: class {},
  ipcMain: { handle: (channel, fn) => ipc.set(channel, fn), on: (channel, fn) => ipc.set(channel, fn) },
  powerMonitor: { on: () => {}, isOnBatteryPower: () => false },
  screen: fakeScreen('single'),
});
const { DesktopPresence } = require('../../electron/services/desktop-presence');

const dirs = [];
const newDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-presence-prefs-'));
  dirs.push(dir);
  return dir;
};
test.after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

const fileOf = (dir) => path.join(dir, 'desktop-presence.json');
const saved = (dir) => JSON.parse(fs.readFileSync(fileOf(dir), 'utf8'));

function fakeWin() {
  const sent = [];
  return {
    sent,
    isDestroyed: () => false,
    webContents: { send: (channel, payload) => sent.push({ channel, payload }) },
    last(channel) { return sent.filter((m) => m.channel === channel).pop()?.payload; },
  };
}

/** The service over a profile folder, as after a start of the app. No helper process is started. */
function presence(dir = newDir()) {
  const p = new DesktopPresence({ userDataDir: dir, loadPage: () => {} });
  p.native = { place: async () => ({ ok: true }), acquire: async () => true, release: () => {}, stop: () => {}, on: () => {}, refresh: async () => {} };
  return p;
}

test('stayOpen is off in a new profile, and off for a file written before it existed', () => {
  assert.equal(presence()._state().prefs.stayOpen, false);

  const dir = newDir();
  fs.writeFileSync(fileOf(dir), JSON.stringify({ enabled: true, size: 'm', wallpaper: false, show: 'always', hideInCalls: true }));
  const old = presence(dir);
  assert.equal(old._state().prefs.stayOpen, false);
  // The rest of that file is still read.
  assert.equal(old._state().prefs.enabled, true);
});

test('stayOpen: only a real true or false changes it', () => {
  const p = presence();
  for (const bad of ['true', 1, null, undefined, {}, [], 'yes']) {
    assert.equal(p._setPrefs({ stayOpen: bad }).prefs.stayOpen, false, `${JSON.stringify(bad)} must not switch it on`);
  }
  assert.equal(p._setPrefs({ stayOpen: true }).prefs.stayOpen, true);
  for (const bad of ['false', 0, null, undefined, '']) {
    assert.equal(p._setPrefs({ stayOpen: bad }).prefs.stayOpen, true, `${JSON.stringify(bad)} must not switch it off`);
  }
  // A patch that is not an object changes nothing.
  assert.equal(p._setPrefs(null).prefs.stayOpen, true);
  assert.equal(p._setPrefs('stayOpen').prefs.stayOpen, true);
  assert.equal(p._setPrefs({ stayOpen: false }).prefs.stayOpen, false);
});

test('stayOpen is saved in desktop-presence.json and read back at the next start', () => {
  const dir = newDir();
  const p = presence(dir);
  p._setPrefs({ stayOpen: true });
  assert.equal(saved(dir).stayOpen, true);
  assert.equal(presence(dir)._state().prefs.stayOpen, true);
  p._setPrefs({ stayOpen: false });
  assert.equal(saved(dir).stayOpen, false);
  assert.equal(presence(dir)._state().prefs.stayOpen, false);

  // A file changed by hand: anything but a real true is off.
  for (const bad of ['true', 1, null, 'on']) {
    fs.writeFileSync(fileOf(dir), JSON.stringify({ enabled: true, stayOpen: bad }));
    assert.equal(presence(dir)._state().prefs.stayOpen, false, JSON.stringify(bad));
  }
  fs.writeFileSync(fileOf(dir), '{ not json');
  assert.equal(presence(dir)._state().prefs.stayOpen, false);
});

test('stayOpen changes nothing else, and the other preferences do not change it', () => {
  const p = presence();
  p._setPrefs({ enabled: true });
  p.overlay = fakeWin();
  p.wantOverlay = true;
  const state = p._setPrefs({ stayOpen: true });
  assert.deepEqual(state.prefs, { enabled: true, size: 'm', wallpaper: false, show: 'always', hideInCalls: true, stayOpen: true, placement: 'top', hideFromCapture: false, showReplies: false, keepReplies: false });
  // The floating window itself is left as it was: only its page reads this preference.
  assert.equal(p.wantOverlay, true);
  assert.equal(state.overlay, true);
  assert.equal(p._setPrefs({ enabled: true, wallpaper: false }).prefs.stayOpen, true);
  assert.equal(p._setPrefs({}).prefs.stayOpen, true);
});

test('presence:set-prefs answers with it, and the main window, the floating window and the wallpaper are sent it', () => {
  const p = presence();
  p.registerIpc();
  p.main = fakeWin();
  p.overlay = fakeWin();
  p.wallpaper = fakeWin();
  const answer = ipc.get('presence:set-prefs')({}, { stayOpen: true });
  assert.equal(answer.prefs.stayOpen, true);
  for (const [name, win] of [['main', p.main], ['overlay', p.overlay], ['wallpaper', p.wallpaper]]) {
    assert.equal(win.last('presence:state').prefs.stayOpen, true, name);
  }
  assert.equal(ipc.get('presence:get-state')().prefs.stayOpen, true);
  ipc.get('presence:set-prefs')({}, { stayOpen: false });
  assert.equal(p.overlay.last('presence:state').prefs.stayOpen, false);
});

test('a floating window that has just loaded is told the saved preference first', () => {
  const dir = newDir();
  presence(dir)._setPrefs({ stayOpen: true });
  const p = presence(dir);
  p.registerIpc();
  const overlay = fakeWin();
  p.overlay = overlay;
  // Somebody else's page may not say "ready" for the floating window.
  ipc.get('presence:overlay-ready')({ sender: {} });
  assert.equal(overlay.sent.length, 0);
  ipc.get('presence:overlay-ready')({ sender: overlay.webContents });
  assert.equal(overlay.sent[0].channel, 'presence:state');
  assert.equal(overlay.sent[0].payload.prefs.stayOpen, true);
});

// Quiet start (17 Dec 2026): main.js now calls setBackground(quiet.launch); showing the main window ends it.
test('the quiet start shows the floating Jarvis once the app is ready, and showing the main window ends it', () => {
  const p = presence();
  const shown = [];
  p._ensureOverlay = () => { p.overlay = p.overlay || { isDestroyed: () => false }; };
  p._syncOverlay = () => shown.push(p.wantOverlay);
  p._afterOverlayChange = () => {};
  p.isLocked = () => false;
  p.setBackground(true);
  assert.equal(p.background, true);
  assert.deepEqual(shown, [], 'not before the app is ready');
  p.hostReady = true;
  p._presentForBackground();
  assert.equal(p.wantOverlay, true);
  p._onMainRestore();
  assert.equal(p.background, false, 'the main window in front ends the background');
  assert.equal(p.wantOverlay, false);
});

test('main.js starts a quiet launch in the background and ends it when the window is revealed', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  assert.match(main, /if \(quiet\.launch\) \{ try \{ services\.presence\?\.setBackground\(true\)/);
  const reveal = main.slice(main.indexOf('function revealMain()'), main.indexOf('function infoPanelWindow('));
  assert.match(reveal, /setBackground\(false\)/);
  assert.match(reveal, /quiet\.launch = false; mainWindow = createMainWindow\(\)/);
});

test('the dev switch JARVIS_SIMULATE_STARTUP=1 reaches isQuietLaunch as the string it checks', () => {
  const { isQuietLaunch } = require('../../electron/services/launch-at-login');
  assert.equal(isQuietLaunch([], { simulate: '1' }), true);
  assert.equal(isQuietLaunch([], { simulate: undefined }), false);
  const main = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  assert.match(main, /isQuietLaunch\(process\.argv, \{ simulate: process\.env\.JARVIS_SIMULATE_STARTUP \}\)/);
});

test('the quiet start really waits for a calm moment, and opening Jarvis releases the wait', async () => {
  const { waitForQuietMoment } = require('../../electron/services/launch-at-login');
  const timers = [];
  const wait = waitForQuietMoment({ uptimeS: () => 30, cpus: () => null, setTimer: (fn) => { timers.push(fn); return timers.length; }, clearTimer: () => {} });
  assert.equal(typeof wait.promise.then, 'function', 'a { promise, release } pair, not a promise');
  wait.release();
  assert.equal((await wait.promise).reason, 'released');
  const main = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  assert.match(main, /quietWait = waitForQuietMoment\(\{ log: console \}\);\s*const r = await quietWait\.promise;/);
  const reveal = main.slice(main.indexOf('function revealMain()'), main.indexOf('function infoPanelWindow('));
  assert.match(reveal, /quietWait\?\.release\(\)/);
});
