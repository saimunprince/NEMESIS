'use strict';
// desktop-presence.js on GNOME: where the Windows helper is missing and the GNOME path is there,
// the living wallpaper goes through the shell extension (electron/platform/gnome-wallpaper.js).
// The GNOME side is a fake here: nothing is installed, enabled or run.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fakeScreen, stubElectron } = require('./_monitors-fixtures');

const servicesDir = path.join(__dirname, '..', '..', 'electron', 'services');
const windows = [];
class FakeWindow {
  constructor(opts) {
    this.opts = opts;
    this.handlers = {};
    this.destroyed = false;
    this.bounds = { x: opts.x, y: opts.y, width: opts.width, height: opts.height };
    this.sent = [];
    this.webContents = {
      setWindowOpenHandler: () => {},
      on: () => {},
      once: (event, fn) => { this.handlers[`wc:${event}`] = fn; },
      send: (channel, payload) => this.sent.push({ channel, payload }),
    };
    windows.push(this);
  }
  on(event, fn) { this.handlers[event] = fn; }
  isDestroyed() { return this.destroyed; }
  isVisible() { return true; }
  showInactive() {}
  hide() { throw new Error('hide() would stop the wallpaper from painting'); }
  setOpacity() {}
  setIgnoreMouseEvents() {}
  setBounds(b) { this.bounds = b; }
  destroy() { this.destroyed = true; this.handlers.closed?.(); }
}
stubElectron(servicesDir, {
  app: { isPackaged: false, getAppPath: () => path.join(__dirname, '..', '..'), getPath: () => os.tmpdir(), on: () => {} },
  BrowserWindow: FakeWindow,
  ipcMain: { handle: () => {}, on: () => {} },
  powerMonitor: { on: () => {}, isOnBatteryPower: () => false },
  screen: fakeScreen('threeInRow'),
});
const gnomeWallpaper = require('../../electron/platform/gnome-wallpaper');
const { DesktopPresence } = require('../../electron/services/desktop-presence');
const { PresenceNative } = require('../../electron/services/desktop-presence-native');

const dirs = [];
const newDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-presence-gnome-'));
  dirs.push(dir);
  return dir;
};
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

/** A stand-in for the GNOME path that answers `state` and records what it was asked. */
function fakeGnome(state, { attached = true } = {}) {
  const calls = [];
  return {
    calls,
    WINDOW_TITLE: gnomeWallpaper.WINDOW_TITLE,
    sourceDir: () => '/nowhere/gnome-wallpaper',
    prepare: async (opts) => { calls.push(['prepare', opts]); return { state, detail: '', copied: false }; },
    waitAttached: async (opts) => { calls.push(['waitAttached', opts]); return attached; },
    readAttached: () => ({ attached: true, at: Date.now() }),
  };
}

function presence(gnome) {
  const p = new DesktopPresence({ userDataDir: newDir(), loadPage: () => {}, gnome });
  p.native = null;
  return p;
}
const settle = () => new Promise((r) => setImmediate(r));

test('the GNOME path is chosen where the Windows helper is not, and only where GNOME can', () => {
  const original = gnomeWallpaper.supportInfo;
  const nativeSupported = PresenceNative.supported;
  // As on Linux: no Windows helper, so the GNOME path is the one asked.
  PresenceNative.supported = () => false;
  try {
    gnomeWallpaper.supportInfo = () => ({ supported: true, reason: '' });
    const yes = new DesktopPresence({ userDataDir: newDir(), loadPage: () => {} });
    assert.equal(yes.gnome, gnomeWallpaper);
    assert.equal(yes._state().supported.wallpaper, true);

    gnomeWallpaper.supportInfo = () => ({ supported: false, reason: 'not-gnome' });
    const no = new DesktopPresence({ userDataDir: newDir(), loadPage: () => {} });
    assert.equal(no.gnome, null);
    const st = no._state();
    assert.equal(st.supported.wallpaper, false);
    assert.equal(st.wallpaper.status, 'unsupported');
    assert.equal(st.wallpaper.reason, 'not-gnome');
    // Unsupported: the switch cannot be turned on.
    assert.equal(no._setPrefs({ wallpaper: true }).prefs.wallpaper, false);
  } finally {
    gnomeWallpaper.supportInfo = original;
    PresenceNative.supported = nativeSupported;
  }
});

test('turned on before the extension is loaded: no window, the status says log out, the switch stays on', async () => {
  const gnome = fakeGnome('needs-logout');
  const p = presence(gnome);
  windows.length = 0;
  p._setPrefs({ wallpaper: true });
  await settle();
  assert.equal(gnome.calls[0][0], 'prepare');
  assert.equal(gnome.calls[0][1].force, true, 'the user asked now: enable again');
  assert.equal(gnome.calls[0][1].source, '/nowhere/gnome-wallpaper');
  assert.equal(windows.length, 0);
  const st = p._state();
  assert.equal(st.prefs.wallpaper, true);
  assert.equal(st.wallpaper.status, 'waiting');
  assert.equal(st.wallpaper.host, 'needs-logout');
  assert.equal(st.wallpaper.error, null);
});

test('extension active: one window as large as all screens, never throttled, titled for the extension', async () => {
  const gnome = fakeGnome('active');
  const p = presence(gnome);
  windows.length = 0;
  p._setPrefs({ wallpaper: true });
  await settle();
  assert.equal(windows.length, 1);
  const win = windows[0];
  assert.equal(win.opts.title, 'Jarvis Living Wallpaper');
  assert.equal(win.opts.webPreferences.backgroundThrottling, false);
  assert.equal(win.opts.focusable, false);
  assert.equal(win.opts.resizable, false);
  // threeInRow: -1920..3840 wide, 0..1440 high.
  assert.deepEqual(win.bounds, { x: -1920, y: 0, width: 5760, height: 1440 });
  // The page's <title> must not rename it.
  let prevented = false;
  win.handlers['page-title-updated']({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);

  // The page drew its first frame: the extension's word is awaited, then it is on.
  await p._attachWallpaper();
  const wait = gnome.calls.find((c) => c[0] === 'waitAttached')[1];
  assert.equal(wait.pid, process.pid);
  assert.equal(p._state().wallpaper.status, 'on');
  assert.equal(p._state().wallpaper.host, 'active');
  assert.ok(win.sent.some((m) => m.channel === 'presence:wallpaper-layout'));
  assert.ok(win.sent.some((m) => m.channel === 'presence:wallpaper-power'));
  p._stopGnomeDetachWatch();

  // Switched off: the window goes (the extension cleans up when it closes).
  p._setPrefs({ wallpaper: false });
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(win.destroyed, true);
  assert.equal(p._state().wallpaper.status, 'off');
});

test('the extension never takes the window: it closes and the switch says why', async () => {
  const gnome = fakeGnome('active', { attached: false });
  const p = presence(gnome);
  windows.length = 0;
  p._setPrefs({ wallpaper: true });
  await settle();
  await p._attachWallpaper();
  assert.equal(windows[0].destroyed, true);
  const st = p._state();
  assert.equal(st.prefs.wallpaper, false);
  assert.equal(st.wallpaper.status, 'error');
  assert.equal(st.wallpaper.error, 'attach');
});

test('an extension in error turns the switch off with the extension state', async () => {
  const p = presence(fakeGnome('error'));
  windows.length = 0;
  p._setPrefs({ wallpaper: true });
  await settle();
  assert.equal(windows.length, 0);
  const st = p._state();
  assert.equal(st.prefs.wallpaper, false);
  assert.equal(st.wallpaper.host, 'error');
  assert.equal(st.wallpaper.error, 'extension');
});
