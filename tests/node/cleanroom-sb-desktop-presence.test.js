'use strict';
// Clean-room black-box tests for electron/services/desktop-presence.js (docs/cleanroom/services-b.md, section 12).
// Electron is a stand-in; no helper process starts (PresenceNative.supported is turned off, gnome is null).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fakeScreen, stubElectron } = require('./_monitors-fixtures');

const servicesDir = path.join(__dirname, '..', '..', 'electron', 'services');
const ipc = new Map();
const windows = [];

class FakeWindow {
  constructor(opts = {}) {
    this.opts = opts;
    this.destroyed = false;
    this.visible = false;
    this.events = new Map();
    this.sent = [];
    this.bounds = { x: opts.x || 0, y: opts.y || 0, width: opts.width || 0, height: opts.height || 0 };
    this.webContents = {
      send: (channel, payload) => this.sent.push({ channel, payload }),
      setWindowOpenHandler: (fn) => { this.openHandler = fn; },
      on: () => {},
      once: () => {},
    };
    windows.push(this);
  }
  on(name, fn) { this.events.set(name, fn); return this; }
  once(name, fn) { return this.on(name, fn); }
  emit(name, ...args) { this.events.get(name)?.(...args); }
  isDestroyed() { return this.destroyed; }
  destroy() { this.destroyed = true; }
  getBounds() { return { ...this.bounds }; }
  getNormalBounds() { return { ...this.bounds }; }
  setBounds(b) { this.bounds = { ...this.bounds, ...b }; }
  isVisible() { return this.visible; }
  showInactive() { this.visible = true; }
  show() { this.visible = true; }
  hide() { this.visible = false; }
  isMinimized() { return Boolean(this.minimized); }
  minimize() { this.minimized = true; this.emit('minimize'); }
  restore() { this.minimized = false; }
  focus() {}
  moveTop() {}
  setAlwaysOnTop() {}
  setIgnoreMouseEvents(ignore, opts) { this.ignore = [ignore, opts]; }
  setOpacity(v) { this.opacity = v; }
  setSkipTaskbar() {}
  setVisibleOnAllWorkspaces() {}
  getNativeWindowHandle() { return Buffer.alloc(8); }
  last(channel) { return this.sent.filter((m) => m.channel === channel).pop()?.payload; }
}

stubElectron(servicesDir, {
  app: { isPackaged: false, getAppPath: () => servicesDir, getPath: () => os.tmpdir(), on: () => {}, focus: () => {} },
  BrowserWindow: FakeWindow,
  ipcMain: { handle: (channel, fn) => ipc.set(channel, fn), on: (channel, fn) => ipc.set(channel, fn) },
  powerMonitor: { on: () => {}, isOnBatteryPower: () => false },
  screen: fakeScreen('single'),
});
const native = require('../../electron/services/desktop-presence-native');
native.PresenceNative.supported = () => false;
const { DesktopPresence, overlayBox, wallpaperLayout, fractionIn } = require('../../electron/services/desktop-presence');

const dirs = [];
const newDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-cr-presence-')); dirs.push(d); return d; };
const made = [];
test.after(() => {
  for (const p of made) { try { p.shutdown(); } catch { /* */ } }
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function presence(opts = {}) {
  const loads = [];
  const p = new DesktopPresence({
    userDataDir: opts.dir || newDir(),
    loadPage: (win, query, label) => loads.push({ win, query, label }),
    isLocked: opts.isLocked,
    openMain: opts.openMain,
    canFollow: false,
    captureMode: 'none',
    excludeFromCapture: () => ({ success: true }),
    gnome: null,
  });
  made.push(p);
  return { p, loads };
}

const quietly = (fn) => {
  const { log, warn } = console;
  console.log = () => {}; console.warn = () => {};
  try { return fn(); } finally { console.log = log; console.warn = warn; }
};

test('pure helpers: overlayBox, wallpaperLayout, fractionIn', () => {
  assert.deepEqual(overlayBox('m'), { width: 412, height: 650, stage: 210 });
  assert.equal(overlayBox('s').stage, 150);
  assert.equal(overlayBox('l').stage, 280);
  assert.equal(overlayBox('l').width, 412);
  assert.deepEqual(overlayBox('huge'), overlayBox('m'));
  assert.deepEqual(wallpaperLayout([]), { width: 0, height: 0, displays: [] });
  const lay = wallpaperLayout([{ x: -100, y: 0, width: 100, height: 50, primary: 'yes' }, { x: 0, y: 0, width: 100, height: 100, primary: true }, { x: 5, y: 5, width: 0, height: 9 }]);
  assert.equal(lay.width, 200);
  assert.equal(lay.height, 100);
  assert.deepEqual(lay.displays, [{ x: 0, y: 0, width: 0.5, height: 0.5, primary: false }, { x: 0.5, y: 0, width: 0.5, height: 1, primary: true }]);
  const f = fractionIn([{ x: 0, y: 0, width: 200, height: 100 }], { x: 50, y: 25 });
  assert.equal(f.x, 0.25);
  assert.equal(f.y, 0.25);
});

test('a new profile: default prefs and state; no wallpaper path here', () => {
  const { p } = presence();
  const st = p._state();
  assert.deepEqual(st.prefs, { enabled: false, size: 'm', wallpaper: false, show: 'always', hideInCalls: true, stayOpen: false, placement: 'top', hideFromCapture: false, showReplies: false, keepReplies: false });
  assert.equal(st.supported.overlay, true);
  assert.equal(st.supported.wallpaper, false);
  assert.equal(st.supported.captureExclusion, false);
  assert.ok(!st.supported.placements.includes('mouse'), 'mouse placement needs pointer following');
  assert.equal(st.overlay, false);
  assert.equal(st.wallpaper.status, 'unsupported');
  assert.deepEqual(st.place, { mode: 'top', anchor: 'top', align: 'center' });
  assert.equal(p.native, null);
  assert.equal(p.gnome, null);
});

test('prefs: only real booleans change, fixed fields stay fixed, saved and read back', () => {
  const dir = newDir();
  const { p } = presence({ dir });
  p._setPrefs({ stayOpen: 'true', showReplies: 1 });
  assert.equal(p._state().prefs.stayOpen, false);
  assert.equal(p._state().prefs.showReplies, false);
  const st = p._setPrefs({ enabled: true, stayOpen: true, keepReplies: true, size: 'l', show: 'never', hideInCalls: false, wallpaper: true, hideFromCapture: true });
  assert.equal(st.prefs.enabled, true);
  assert.equal(st.prefs.stayOpen, true);
  assert.equal(st.prefs.keepReplies, true);
  assert.equal(st.prefs.size, 'm');
  assert.equal(st.prefs.show, 'always');
  assert.equal(st.prefs.hideInCalls, true);
  assert.equal(st.prefs.wallpaper, false, 'no wallpaper path: the switch stays off');
  assert.equal(st.prefs.hideFromCapture, false, 'capture exclusion not offered here');
  assert.deepEqual(p._setPrefs('nope'), p._state());
  const file = JSON.parse(fs.readFileSync(path.join(dir, 'desktop-presence.json'), 'utf8'));
  assert.equal(file.enabled, true);
  assert.equal(file.stayOpen, true);
  fs.writeFileSync(path.join(dir, 'desktop-presence.json'), JSON.stringify({ ...file, size: 's', show: 'talking', position: 'left' }));
  const again = presence({ dir }).p._state().prefs;
  assert.equal(again.enabled, true);
  assert.equal(again.size, 'm');
  assert.equal(again.show, 'always');
  fs.writeFileSync(path.join(dir, 'desktop-presence.json'), '{broken');
  assert.equal(presence({ dir }).p._state().prefs.enabled, false, 'unreadable file: defaults');
});

test('IPC: messages are only taken from the right window; frames are clamped; commands are checked', () => {
  const { p } = presence();
  p.registerIpc();
  p.registerIpc();
  for (const ch of ['presence:get-state', 'presence:set-prefs', 'presence:go-desktop', 'presence:host-ready', 'presence:snapshot', 'presence:frame', 'presence:overlay-ready', 'presence:hit', 'presence:command', 'presence:open-main', 'presence:wallpaper-ready']) {
    assert.equal(typeof ipc.get(ch), 'function', ch);
  }
  const main = new FakeWindow();
  p.attachMainWindow(main);
  const stranger = { sender: {} };
  ipc.get('presence:snapshot')(stranger, { phase: 'live' });
  assert.equal(p.snapshot, null, 'a snapshot from another page is ignored');
  ipc.get('presence:snapshot')({ sender: main.webContents }, { phase: 'idle' });
  assert.deepEqual(p.snapshot, { phase: 'idle' });

  const overlay = new FakeWindow();
  p.overlay = overlay;
  p.overlayOnScreen = true;
  ipc.get('presence:frame')({ sender: main.webContents }, { ai: 2, mic: -1, rms: 'x', airms: 0.5 });
  assert.deepEqual(overlay.last('presence:frame'), { ai: 1, mic: 0, rms: 0, airms: 0.5 });

  const cmd = (c, from = overlay) => ipc.get('presence:command')({ sender: from.webContents }, c);
  cmd({ type: 'mute' }, main);
  cmd({ type: 'explode' });
  cmd({ type: 'lane', lane: 'turbo' });
  cmd({ type: 'listen', mode: 'shout' });
  cmd({ type: 'ptt', state: 'sideways' });
  assert.equal(main.sent.filter((m) => m.channel === 'presence:command').length, 0);
  cmd({ type: 'mute' });
  assert.deepEqual(main.last('presence:command'), { type: 'mute', lane: undefined });
  cmd({ type: 'lane', lane: 'beta' });
  assert.deepEqual(main.last('presence:command'), { type: 'lane', lane: 'beta' });
  cmd({ type: 'listen', mode: 'ptt', extra: 1 });
  assert.deepEqual(main.last('presence:command'), { type: 'listen', mode: 'ptt' });
  cmd({ type: 'ptt', state: 'down', held: 9e9 });
  assert.deepEqual(main.last('presence:command'), { type: 'ptt', state: 'down', held: 600000 });
  cmd({ type: 'ptt', state: 'up', held: 'soon' });
  assert.deepEqual(main.last('presence:command'), { type: 'ptt', state: 'up', held: 0 });
  cmd({ type: 'ptt', state: 'up', held: 1234.6 });
  assert.equal(main.last('presence:command').held, 1235);
  p.overlay = null;
  quietly(() => p.shutdown());
});

test('settings from the floating window opens the main window first (openMain hook)', () => {
  let opened = 0;
  const { p } = presence({ openMain: () => { opened += 1; } });
  p.registerIpc();
  const main = new FakeWindow();
  p.attachMainWindow(main);
  const overlay = new FakeWindow();
  p.overlay = overlay;
  ipc.get('presence:command')({ sender: overlay.webContents }, { type: 'settings' });
  assert.equal(opened, 1);
  assert.deepEqual(main.last('presence:command'), { type: 'settings', lane: undefined });
  ipc.get('presence:open-main')({ sender: main.webContents });
  assert.equal(opened, 1, 'open-main only from the floating window');
  ipc.get('presence:open-main')({ sender: overlay.webContents });
  assert.equal(opened, 2);
  p.overlay = null;
  quietly(() => p.shutdown());
});

test('replies under the orb: only with showReplies, cut to size, never the reply that was there first', () => {
  const { p } = presence();
  const snap = { phase: 'idle', reply: { id: 'a1', text: 'Hello' } };
  assert.equal('reply' in p._forOverlay(snap), false);
  p._setPrefs({ showReplies: true });
  assert.deepEqual(p._forOverlay(snap).reply, { id: 'a1', text: 'Hello' });
  assert.equal('reply' in p._forOverlay({ reply: { id: '', text: 'x' } }), false);
  assert.equal('reply' in p._forOverlay({ reply: { id: 'b', text: '   ' } }), false);
  assert.equal('reply' in p._forOverlay({ reply: 'text' }), false);
  const long = p._forOverlay({ reply: { id: 'i'.repeat(200), text: 't'.repeat(5000) } }).reply;
  assert.equal(long.id.length, 80);
  assert.equal(long.text.length, 1200);

  const { p: q } = presence();
  q.registerIpc();
  const main = new FakeWindow();
  q.attachMainWindow(main);
  ipc.get('presence:snapshot')({ sender: main.webContents }, { phase: 'idle', reply: { id: 'old', text: 'old news' } });
  q._setPrefs({ showReplies: true });
  assert.equal('reply' in q._forOverlay(q.snapshot), false, 'the reply on screen when the switch went on is the floor');
  assert.equal(q._forOverlay({ reply: { id: 'new', text: 'fresh' } }).reply.id, 'new');
  quietly(() => q.shutdown());
});

test('minimise with floating on: the floating window is made and loaded; restore hides it; lock unwants it', () => {
  const { p, loads } = presence();
  p.registerIpc();
  p._setPrefs({ enabled: true });
  const main = new FakeWindow({ x: 0, y: 0, width: 1200, height: 800 });
  p.attachMainWindow(main);
  main.minimize();
  assert.equal(p.overlay, null, 'host not ready yet: nothing');
  quietly(() => ipc.get('presence:host-ready')({ sender: main.webContents }, true));
  assert.equal(main.last('presence:host-config') !== undefined, true);
  assert.ok(p.overlay, 'already minimised when the host became ready');
  assert.equal(p.wantOverlay, true);
  const win = p.overlay;
  assert.equal(win.opts.width, 412);
  assert.equal(win.opts.height, 650);
  assert.equal(win.opts.focusable, false);
  assert.equal(win.opts.transparent, true);
  assert.equal(win.opts.title, 'Jarvis');
  assert.deepEqual(win.openHandler(), { action: 'deny' });
  assert.equal(loads.at(-1).win, win);
  assert.equal(loads.at(-1).query, '?mode=presence&size=m');
  assert.equal(loads.at(-1).label, 'presence overlay');

  main.restore();
  main.emit('restore');
  assert.equal(p.wantOverlay, false);

  main.minimize();
  assert.equal(p.wantOverlay, true);
  p.handleLock();
  assert.equal(p.wantOverlay, false);
  quietly(() => p.shutdown());
  assert.equal(p.overlay, null);
});

test('locked or floating off: minimising shows nothing; background start presents the floating window', () => {
  const locked = { on: true };
  const { p } = presence({ isLocked: () => locked.on });
  p.registerIpc();
  p._setPrefs({ enabled: true });
  const main = new FakeWindow();
  p.attachMainWindow(main);
  quietly(() => ipc.get('presence:host-ready')({ sender: main.webContents }, true));
  main.minimize();
  assert.equal(p.wantOverlay, false, 'Face Lock: no floating window');
  locked.on = false;
  quietly(() => p.setBackground(true));
  assert.equal(p.background, true);
  assert.equal(p.wantOverlay, true, 'background works even without minimise');
  quietly(() => p._setPrefs({ enabled: false }));
  assert.equal(p.background, false, 'turning floating off ends the background mode');
  assert.equal(p.wantOverlay, false);
  quietly(() => p.shutdown());
});

test('pointer mode: ghost ignores without forwarding; Linux always takes clicks; elsewhere forwards', () => {
  const calls = [];
  const win = { setIgnoreMouseEvents: (...a) => calls.push(a), isDestroyed: () => false };
  DesktopPresence.prototype._applyPointer.call({ ghost: true }, win, true, 'win32');
  DesktopPresence.prototype._applyPointer.call({ ghost: false }, win, false, 'linux');
  DesktopPresence.prototype._applyPointer.call({ ghost: false }, win, true, 'win32');
  DesktopPresence.prototype._applyPointer.call({ ghost: false }, win, false, 'win32');
  assert.equal(calls[0][0], true);
  assert.ok(!calls[0][1] || !calls[0][1].forward);
  assert.equal(calls[1][0], false);
  assert.equal(calls[2][0], false);
  assert.equal(calls[3][0], true);
  assert.equal(calls[3][1].forward, true);
});

test('main.js hands the screen HUD to the floating window as a screen agent, so the ghost watch runs (owner finding 1)', () => {
  const main = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  assert.match(main, /services\.presence\.watchScreenAgent\(services\.overlay\)/);
});
