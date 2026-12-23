'use strict';
// Clean-room black-box tests for electron/services/gesture-control.js (docs/cleanroom/services-a.md, section 12).
// Electron and the mouse library are fakes; the service is driven through its exports, IPC and HUD messages.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');

const servicesDir = path.join(__dirname, '..', '..', 'electron', 'services');
const handles = new Map();
const listeners = new Map();
const shortcuts = { registered: [], unregistered: [], answer: true };
const screen = Object.assign(new EventEmitter(), {
  cursor: { x: 500, y: 300 },
  getCursorScreenPoint() { return this.cursor; },
  getDisplayNearestPoint: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }),
  dipToScreenPoint: (p) => p,
});
const power = new EventEmitter();
const huds = [];
class FakeHud extends EventEmitter {
  constructor(opts) {
    super();
    this.opts = opts;
    this.destroyed = false;
    this.sent = [];
    this.contents = new EventEmitter();
    this.contents.send = (channel, msg) => this.sent.push([channel, msg]);
    this.contents.setWindowOpenHandler = (fn) => { this.openHandler = fn; };
    this.webContents = this.contents;
    huds.push(this);
  }
  isDestroyed() { return this.destroyed; }
  destroy() { this.destroyed = true; }
  setAlwaysOnTop(...a) { this.top = a; }
  setIgnoreMouseEvents(v) { this.clickThrough = v; }
  setPosition(x, y) { this.position = { x, y }; }
  showInactive() { this.shown = true; }
}
const electronPath = require.resolve('electron', { paths: [servicesDir] });
require.cache[electronPath] = {
  id: electronPath, filename: electronPath, loaded: true,
  exports: {
    BrowserWindow: FakeHud,
    ipcMain: { handle: (c, fn) => handles.set(c, fn), on: (c, fn) => listeners.set(c, fn) },
    screen,
    globalShortcut: {
      register: (accel) => { shortcuts.registered.push(accel); return shortcuts.answer; },
      unregister: (accel) => shortcuts.unregistered.push(accel),
    },
    powerMonitor: power,
    app: { isPackaged: true },
  },
};
const robot = { calls: [], moveMouse(x, y) { this.calls.push(['move', x, y]); }, mouseToggle(d, b) { this.calls.push(['toggle', d, b]); }, scrollMouse(x, y) { this.calls.push(['scroll', x, y]); }, keyTap(...a) { this.calls.push(['key', ...a]); }, updateScreenMetrics() {} };
const robotModule = path.join(servicesDir, 'wayland-robot.js');
let robotFails = false;
require.cache[robotModule] = { id: robotModule, filename: robotModule, loaded: true, exports: { loadRobot: () => { if (robotFails) throw new Error('no native module'); return robot; } } };

const { GestureControl, sanitizePrefs, sanitizeTelemetry, STOP_HOTKEY } = require('../../electron/services/gesture-control');

function make(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-gc-'));
  const pages = [];
  const summons = [];
  const g = new GestureControl({ userDataDir: dir, loadPage: (win, query, label) => pages.push([win, query, label]), permissionGate: () => null, onSummon: () => summons.push(1), ...opts });
  const main = { sent: [], isDestroyed: () => false, webContents: { send: (c, p) => main.sent.push([c, p]) } };
  g.setWindow(main);
  g.registerIpc();
  return { g, dir, pages, main, summons };
}
const hudSay = (hud, msg) => listeners.get('gesture:hud')({ sender: hud.webContents }, msg);

test('exports: the stop hotkey and the two sanitisers', () => {
  assert.equal(STOP_HOTKEY, 'CommandOrControl+Alt+G');
  assert.deepEqual(sanitizePrefs(null, { reach: 'medium', naturalScroll: true }), { reach: 'medium', naturalScroll: true });
  assert.deepEqual(sanitizePrefs({ reach: 'large', naturalScroll: false, extra: 1 }, { reach: 'medium', naturalScroll: true }), { reach: 'large', naturalScroll: false });
  assert.deepEqual(sanitizePrefs({ reach: 'huge', naturalScroll: 'no' }, { reach: 'small', naturalScroll: true }), { reach: 'small', naturalScroll: true });
});

test('sanitizeTelemetry: fixed shape, numbers clamped, junk dropped', () => {
  assert.equal(sanitizeTelemetry(null), null);
  const pts = Array.from({ length: 42 }, (_, i) => i / 42);
  assert.deepEqual(sanitizeTelemetry({ mode: 'press', points: pts, box: { x: 1, y: 2, w: 3, h: 4, z: 9 }, pinch: 0.4, fps: 200.6, inferMs: 12.5, action: 'a'.repeat(50), actionAt: 99 }), {
    mode: 'press', points: pts, box: { x: 1, y: 2, w: 3, h: 4 }, pinch: 0.4, fps: 120, inferMs: 12.5, action: 'a'.repeat(40), actionAt: 99,
  });
  assert.deepEqual(sanitizeTelemetry({ mode: 'evil', points: pts.slice(1), box: { x: 'a' }, pinch: 3, fps: -1, inferMs: 1e9, action: 5 }), {
    mode: 'none', points: null, box: null, pinch: 1, fps: 0, inferMs: 10000, action: '', actionAt: 0,
  });
  for (const m of ['none', 'arming', 'hover', 'press', 'right', 'scroll', 'wheel', 'volume']) assert.equal(sanitizeTelemetry({ mode: m }).mode, m);
});

test('prefs: defaults, saved to gesture-control.json, sent to the HUD, read back next time', async () => {
  const { g, dir } = make();
  assert.deepEqual(g.getState(), { phase: 'off', prefs: { reach: 'medium', naturalScroll: true }, error: '', delegate: '' });
  const state = await handles.get('gesture:set-prefs')({}, { reach: 'small', naturalScroll: false });
  assert.deepEqual(state.prefs, { reach: 'small', naturalScroll: false });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'gesture-control.json'), 'utf8')), { reach: 'small', naturalScroll: false });
  const again = new GestureControl({ userDataDir: dir, loadPage: () => {} });
  assert.deepEqual(again.getState().prefs, { reach: 'small', naturalScroll: false });
});

test('start: refused while locked, without the permission, or without the mouse library; the reason is shown', () => {
  const locked = make({ isLocked: () => true });
  assert.deepEqual(locked.g.start(), { phase: 'off', prefs: { reach: 'medium', naturalScroll: true }, error: 'Unlock Jarvis first.', delegate: '' });
  assert.equal(locked.main.sent.at(-1)[0], 'gesture:state');
  const denied = make({ permissionGate: () => ({ errorMessage: 'Needs Accessibility.' }) });
  assert.equal(denied.g.start().error, 'Needs Accessibility.');
  robotFails = true;
  const err = console.error; console.error = () => {};
  try {
    const noRobot = make();
    assert.equal(noRobot.g.start().error, 'Mouse control is not available on this PC.');
  } finally { robotFails = false; console.error = err; }
});

test('start makes the click-through HUD at the pointer, the stop hotkey, then running on the HUD "ready"', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { g, pages, main } = make();
  huds.length = 0;
  shortcuts.registered.length = 0;
  const s = g.start();
  assert.equal(s.phase, 'starting');
  const hud = huds[0];
  assert.equal(hud.opts.width, 320);
  assert.equal(hud.opts.height, 320);
  assert.equal(hud.opts.x, 500 - 160);
  assert.equal(hud.opts.y, 300 - 160);
  assert.equal(hud.opts.transparent, true);
  assert.equal(hud.opts.focusable, false);
  assert.equal(hud.opts.alwaysOnTop, true);
  assert.equal(hud.opts.title, 'Jarvis Gesture');
  assert.equal(hud.clickThrough, true);
  assert.deepEqual(hud.top, [true, 'screen-saver']);
  assert.deepEqual(hud.openHandler(), { action: 'deny' });
  assert.equal(pages[0][1], '?mode=gesture');
  assert.deepEqual(shortcuts.registered, ['CommandOrControl+Alt+G']);
  hud.contents.emit('did-finish-load');
  assert.equal(hud.shown, true);
  hudSay(hud, { t: 'ready', delegate: 'GPU' });
  assert.equal(g.getState().phase, 'running');
  assert.equal(g.getState().delegate, 'GPU');
  // Any other sender is ignored.
  listeners.get('gesture:hud')({ sender: {} }, { t: 'error', message: 'x' });
  assert.equal(g.getState().phase, 'running');
  assert.equal(g.start().phase, 'running', 'start while on: just the state');
  const stopped = g.stop();
  assert.equal(stopped.phase, 'off');
  assert.equal(hud.destroyed, true);
  assert.ok(shortcuts.unregistered.includes('CommandOrControl+Alt+G'));
  assert.deepEqual(main.sent.at(-1), ['gesture:telemetry', null]);
});

test('a HUD that never says ready is stopped after 30 s with the reason', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { g } = make();
  g.start();
  t.mock.timers.tick(30000);
  assert.deepEqual({ phase: g.getState().phase, error: g.getState().error }, { phase: 'off', error: 'Gesture control took too long to start. Check the camera and try again.' });
});

test('HUD commands drive the mouse; only listed actions; "jarvis" summons unless locked', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let locked = false;
  const { g, summons } = make({ isLocked: () => locked });
  huds.length = 0;
  g.start();
  const hud = huds[0];
  hudSay(hud, { t: 'ready' });
  assert.equal(g.getState().delegate, 'CPU');
  robot.calls.length = 0;
  hudSay(hud, { t: 'cmds', list: [
    { t: 'engage', on: true },
    { t: 'down', button: 'left', x: 2, y: -1 },
    { t: 'up', button: 'left' },
    { t: 'down', button: 'middle', x: 0, y: 0 },
    { t: 'scroll', dx: 0, dy: 1 },
    { t: 'action', id: 'desktop' },
    { t: 'action', id: 'shutdown' },
    { t: 'action', id: 'jarvis' },
    { t: 'arm' },
  ] });
  assert.deepEqual(robot.calls.slice(0, 3), [['move', 1919, 0], ['toggle', 'down', 'left'], ['toggle', 'up', 'left']]);
  assert.ok(robot.calls.some((c) => c[0] === 'scroll'));
  assert.equal(robot.calls.filter((c) => c[0] === 'key').length, 1);
  assert.equal(summons.length, 1);
  const cursorMsg = hud.sent.filter(([c, m]) => c === 'gesture:to-hud' && m.t === 'cursor').at(-1)[1];
  assert.deepEqual(Object.keys(cursorMsg).sort(), ['aspect', 't', 'x', 'y']);
  locked = true;
  hudSay(hud, { t: 'cmds', list: [{ t: 'action', id: 'jarvis' }] });
  assert.equal(summons.length, 1);
  // At most 40 commands per message.
  robot.calls.length = 0;
  hudSay(hud, { t: 'cmds', list: Array.from({ length: 50 }, () => ({ t: 'action', id: 'vol_up' })) });
  assert.equal(robot.calls.length, 40);
  hudSay(hud, { t: 'error', message: 'Camera is busy.' });
  assert.deepEqual({ phase: g.getState().phase, error: g.getState().error }, { phase: 'off', error: 'Camera is busy.' });
});

test('hud-init answers only the HUD; telemetry is forwarded at most every 80 ms', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const { g, main } = make();
  huds.length = 0;
  g.start();
  const hud = huds[0];
  assert.equal(handles.get('gesture:hud-init')({ sender: {} }), null);
  const init = handles.get('gesture:hud-init')({ sender: hud.webContents });
  assert.deepEqual(init.prefs, { reach: 'medium', naturalScroll: true });
  assert.equal(init.aspect, 1920 / 1080);
  assert.ok(Math.abs(init.cursor.x - 500 / 1919) < 1e-12);
  main.sent.length = 0;
  hudSay(hud, { t: 'telemetry', data: { mode: 'hover' } });
  hudSay(hud, { t: 'telemetry', data: { mode: 'press' } });
  t.mock.timers.tick(80);
  hudSay(hud, { t: 'telemetry', data: { mode: 'scroll' } });
  assert.deepEqual(main.sent.filter(([c]) => c === 'gesture:telemetry').map(([, p]) => p.mode), ['hover', 'scroll']);
  g.stop();
});

test('Face Lock, Windows lock and sleep turn it off; a crashed HUD stops with the reason', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const a = make();
  a.g.start();
  a.g.handleLock();
  assert.equal(a.g.getState().phase, 'off');
  const b = make();
  b.g.start();
  power.emit('lock-screen');
  assert.equal(b.g.getState().phase, 'off');
  const c = make();
  c.g.start();
  power.emit('suspend');
  assert.equal(c.g.getState().phase, 'off');
  const d = make();
  huds.length = 0;
  d.g.start();
  const err = console.error; console.error = () => {};
  try { huds[0].contents.emit('render-process-gone', {}, { reason: 'crashed' }); } finally { console.error = err; }
  assert.equal(d.g.getState().error, 'Gesture control stopped unexpectedly. Start it again.');
  const e = make();
  huds.length = 0;
  e.g.start();
  huds[0].emit('closed');
  assert.deepEqual({ phase: e.g.getState().phase, error: e.g.getState().error }, { phase: 'off', error: '' });
  e.g.shutdown();
});
