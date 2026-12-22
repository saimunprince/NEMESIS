'use strict';
// "Jarvis is looking at this screen" (electron/services/look-sign.js) and where it is used:
// on exactly the pictured screens, click-through and never focused, taken down before the next
// picture, quiet while computer control's own glow is up; Awareness looks show it on the screen
// under the pointer and are refused while Jarvis is locked. Stand-in windows and screens only.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { ARRANGEMENTS, fakeScreen, stubElectron } = require('./_monitors-fixtures');

const { LookSign, signPage, FLASH_MS, CLEAR_MS } = require('../../electron/services/look-sign');

function fakeWindows() {
  const made = [];
  class FakeWindow {
    constructor(opts) {
      this.opts = opts;
      this.calls = [];
      this.destroyed = false;
      made.push(this);
    }
    setIgnoreMouseEvents(v) { this.calls.push(['ignoreMouse', v]); }
    setAlwaysOnTop(v, level) { this.calls.push(['onTop', v, level]); }
    setBounds(b) { this.bounds = b; }
    once(ev, fn) { if (ev === 'ready-to-show') this.ready = fn; }
    loadURL(url) { this.url = url; return Promise.resolve(); }
    showInactive() { this.calls.push(['showInactive']); }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; }
  }
  return { FakeWindow, made };
}

function clock() {
  const timers = [];
  return {
    timers,
    setTimeout: (fn, ms) => { const t = { fn, ms, done: false }; timers.push(t); return t; },
    clearTimeout: (t) => { if (t) t.done = true; },
    run: () => { for (const t of timers.splice(0)) if (!t.done) t.fn(); },
  };
}

function make(name = 'ownerPc') {
  const { FakeWindow, made } = fakeWindows();
  const c = clock();
  const sign = new LookSign({ BrowserWindow: FakeWindow, screen: fakeScreen(name), app: { once() {} }, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout });
  return { sign, made, c };
}

test('the sign goes on exactly the pictured screens, at their bounds', () => {
  const { sign, made } = make();
  assert.deepEqual(sign.flash([2720137810]), ['2720137810']);
  assert.equal(made.length, 1);
  assert.deepEqual(made[0].bounds, { x: -1920, y: -48, width: 1920, height: 1080 });
  sign.flash([1931309731, 2720137810]);
  assert.equal(made.filter((w) => !w.destroyed).length, 2, 'the earlier sign is replaced, not stacked');
});

test('click-through, never focused, no taskbar button, above full-screen apps, shown without focus', () => {
  const { sign, made } = make();
  sign.flash([1931309731]);
  const w = made[0];
  assert.equal(w.opts.focusable, false);
  assert.equal(w.opts.skipTaskbar, true);
  assert.equal(w.opts.transparent, true);
  assert.equal(w.opts.webPreferences.javascript, false);
  assert.deepEqual(w.calls.slice(0, 2), [['ignoreMouse', true], ['onTop', true, 'screen-saver']]);
  w.ready();
  assert.deepEqual(w.calls.at(-1), ['showInactive']);
  assert.match(decodeURIComponent(w.url), /Jarvis is looking at this screen/);
});

test('brief: it closes itself after the flash', () => {
  const { sign, made, c } = make();
  sign.flash([1931309731]);
  assert.equal(c.timers.at(-1).ms, FLASH_MS);
  c.run();
  assert.equal(made[0].destroyed, true);
  assert.equal(sign.showing, false);
});

test('before a picture: a sign still showing is taken down and the screen gets time to redraw', async () => {
  const { sign, made, c } = make();
  sign.flash([1931309731]);
  const waiting = sign.beforeCapture();
  assert.equal(made[0].destroyed, true, 'gone before the picture');
  const wait = c.timers.find((t) => t.ms === CLEAR_MS);
  assert.ok(wait, 'waits for the redraw');
  wait.fn();
  await waiting;
  // Nothing showing: no wait at all.
  const { sign: idle, c: c2 } = make();
  await idle.beforeCapture();
  assert.equal(c2.timers.length, 0);
});

test('while computer control glows on every screen, no extra sign (it would land in the agent\'s pictures)', () => {
  const { sign, made } = make();
  sign.flash([1931309731]);
  sign.setSteady(true);
  assert.equal(made[0].destroyed, true);
  assert.deepEqual(sign.flash([1931309731]), []);
  sign.setSteady(false);
  assert.deepEqual(sign.flash([1931309731]), ['1931309731']);
});

test('a screen that is gone gets no sign; the page has no script and escapes its label', () => {
  const { sign } = make('single');
  assert.deepEqual(sign.flash([2720137810]), []);
  assert.doesNotMatch(signPage('<b>x</b>'), /<b>/);
  assert.match(signPage('x'), /default-src 'none'/);
});

// ── computer control tells the sign when its glow is up ─────────────────────

test('computer overlay: steady while a task runs with its HUD process up, not otherwise', () => {
  const { ComputerOverlay } = require('../../electron/services/computer-overlay');
  const states = [];
  const lookSign = { setSteady: (v) => states.push(v) };
  const fakeChild = { stdout: { on() {} }, stderr: { on() {} }, stdin: { on() {}, writable: true, write() {} }, on() {}, pid: 1 };
  const overlay = new ComputerOverlay({ lookSign, spawnProcess: () => fakeChild, runtime: { resolveLaunch: () => ({ python: 'py', env: {} }), resolveOverlayScript: () => path.join('x', 'overlay_hud.py') } });
  overlay._ensureProcess = function () { this.child = fakeChild; };
  overlay.event({ event: 'task_queued', id: 't1', task: 'x' });
  assert.equal(states.at(-1), true);
  overlay.event({ event: 'task_done', id: 't1', status: 'done' });
  assert.equal(states.at(-1), false);
  overlay.destroy();
});

// ── Awareness looks ─────────────────────────────────────────────────────────

test('awareness look: the screen under the pointer, its sign after the picture; refused while Jarvis is locked', { skip: process.platform === 'linux' && 'desktopCapturer path; the Linux portal path is in screens-linux-portal.test.js' }, async () => {
  const screen = fakeScreen('ownerPc'); // pointer on the left screen (fixture: first display)
  const order = [];
  stubElectron(path.join(__dirname, '..', '..', 'electron', 'services'), {
    app: { getPath: () => require('os').tmpdir() },
    BrowserWindow: { getFocusedWindow: () => null },
    powerMonitor: { on() {}, removeListener() {}, getSystemIdleTime: () => 0 },
    screen,
    desktopCapturer: {
      async getSources() {
        order.push('picture');
        return ARRANGEMENTS.ownerPc.displays.map((d) => ({ display_id: String(d.id), thumbnail: { isEmpty: () => false, toJPEG: () => Buffer.from('j') } }));
      },
    },
  });
  let locked = false;
  const indexPath = path.join(__dirname, '..', '..', 'electron', 'main', 'ipc', 'index.js');
  require.cache[indexPath] = { id: indexPath, filename: indexPath, loaded: true, exports: { getFaceLockManager: () => ({ isLocked: () => locked }) } };
  const { getLookSign } = require('../../electron/services/look-sign');
  const shared = getLookSign();
  shared.beforeCapture = async () => { order.push('clear'); };
  shared.flash = (ids) => { order.push(['flash', ids.map(String)]); return ids; };
  const { AwarenessManager } = require('../../electron/services/awareness-manager');
  const mgr = new AwarenessManager({ userDataDir: require('os').tmpdir() });
  mgr.running = true;

  const r = await mgr.captureScreen();
  assert.equal(r.ok, true);
  assert.equal(String(r.screen), '2720137810');
  assert.deepEqual(order, ['clear', 'picture', ['flash', ['2720137810']]]);

  locked = true;
  order.length = 0;
  assert.deepEqual(await mgr.captureScreen(), { ok: false, error: 'app_locked' });
  assert.deepEqual(order, []);
});
