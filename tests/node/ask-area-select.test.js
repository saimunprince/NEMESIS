'use strict';
// Plan R2 (docs/ROAMIES_IDEAS_PLAN.md): ask about an area of the screen. The box-to-pixels mapping
// on screens at different scales, the one-screen picture behind the usual gates, the cut-out, the
// selection window's life (open, Esc, lock, blur), the hotkey and its conflicts, the hand-over to
// the brain's screenshot tool by id, and the `desktop-screenshot` handler's `area` branch.
// Stand-ins only: no real screen, window, key or mouse is touched.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ARRANGEMENTS, fakeScreen } = require('./_monitors-fixtures');
const { electronStub, invoke } = require('./_ipc-electron-stub');

const shots = require('../../electron/services/screen-shots');
const areaMod = require('../../electron/services/area-select');
const { AreaSelect, acceleratorFor, areaOnScreen } = areaMod;
const { sameShortcut } = require('../../electron/services/cursor-ask');

// ── stand-ins ───────────────────────────────────────────────────────────────

function fakeImage(width, height, from = null) {
  return {
    from,
    isEmpty: () => !(width > 0 && height > 0),
    getSize: () => ({ width, height }),
    crop: (r) => fakeImage(r.width, r.height, { crop: r, of: { width, height } }),
    resize: ({ width: w, height: h }) => fakeImage(w, h, { resizedFrom: { width, height } }),
    toJPEG: (q) => Buffer.from(`jpeg:${width}x${height}:q${q}`),
  };
}

function fakeCapturer(name, { windows = [] } = {}) {
  const calls = [];
  return {
    calls,
    async getSources({ types, thumbnailSize }) {
      calls.push({ types, thumbnailSize });
      if (types.includes('window')) return windows.map((title) => ({ name: title }));
      return ARRANGEMENTS[name].displays.map((d) => ({ display_id: String(d.id), thumbnail: fakeImage(thumbnailSize.width, thumbnailSize.height) }));
    },
  };
}

function fakeWindows() {
  const made = [];
  class FakeWin {
    constructor(opts) {
      this.opts = opts;
      this.bounds = { x: opts.x, y: opts.y, width: opts.width, height: opts.height };
      this.destroyed = false;
      this.handlers = {};
      this.calls = [];
      this.sent = [];
      this.webContents = { send: (ch, p) => this.sent.push([ch, p]), setWindowOpenHandler() {}, on() {}, isDestroyed: () => this.destroyed };
      made.push(this);
    }
    setAlwaysOnTop(...a) { this.calls.push(['top', ...a]); }
    setVisibleOnAllWorkspaces() { this.calls.push('all-spaces'); }
    setBounds(b) { this.bounds = { ...b }; }
    isDestroyed() { return this.destroyed; }
    once(ev, fn) { (this.handlers[ev] ||= []).push(fn); }
    on(ev, fn) { (this.handlers[ev] ||= []).push(fn); }
    emit(ev) { for (const fn of this.handlers[ev] || []) fn(); }
    show() { this.calls.push('show'); }
    focus() { this.calls.push('focus'); }
    hide() { this.calls.push('hide'); }
    destroy() { if (this.destroyed) return; this.destroyed = true; this.calls.push('destroy'); this.emit('closed'); }
  }
  return { FakeWin, made };
}

function fakeShortcuts({ taken = [] } = {}) {
  const held = new Map();
  return {
    held,
    register(acc, fn) { if (taken.includes(acc)) return false; held.set(acc, fn); return true; },
    unregister(acc) { held.delete(acc); },
  };
}

function tmpFile(name) {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ask-area-')), name);
}

function make({ arrangement = 'mixedDpi', on = true, platform = { os: 'windows', sessionType: '' }, others, taken, windows, locked } = {}) {
  const file = tmpFile('area-select.json');
  if (on) fs.writeFileSync(file, JSON.stringify({ on: true }));
  const screen = fakeScreen(arrangement);
  const { FakeWin, made } = fakeWindows();
  const gs = fakeShortcuts({ taken });
  const notes = [];
  const bubbleCalls = [];
  const flashed = [];
  const lock = { on: Boolean(locked) };
  let clock = 1_000_000;
  let n = 0;
  const capturer = fakeCapturer(arrangement, { windows });
  const area = new AreaSelect({
    file,
    loadPage: (win, query) => { win.loaded = query; },
    isLocked: () => lock.on,
    platform,
    otherShortcuts: others || (() => []),
    bubble: { openForArea: (o) => { bubbleCalls.push(o); return { ok: true }; } },
    notifyMain: (ch, p) => notes.push([ch, p]),
    capture: { desktopCapturer: capturer, nativeImage: {}, lookSign: { async beforeCapture() {}, flash: (ids) => { flashed.push(ids.map(String)); return ids; } }, focus: () => null },
    BrowserWindow: FakeWin,
    screen,
    globalShortcut: gs,
    preload: 'preload.js',
    now: () => clock,
    randomId: () => `area-id-${String(++n).padStart(4, '0')}`,
    log: { log() {}, warn() {} },
  });
  area.start();
  return { area, made, gs, notes, bubbleCalls, flashed, lock, capturer, screen, file, tick: (ms) => { clock += ms; } };
}

// ── the box in real pixels ──────────────────────────────────────────────────

test('box to pixels: a screen at 100% maps one to one', () => {
  assert.deepEqual(shots.areaToPixels({ x: 100, y: 50, width: 300, height: 200 }, { width: 1920, height: 1080 }, { width: 1920, height: 1080 }), { x: 100, y: 50, width: 300, height: 200 });
});

test('box to pixels: a 2560x1440 panel at 150% (1707x960 DIP) lands on the right real pixels', () => {
  // The selection window covers the panel in DIP; its picture is in real pixels.
  const px = shots.areaToPixels({ x: 100, y: 50, width: 200, height: 100 }, { width: 1707, height: 960 }, { width: 2560, height: 1440 });
  const sx = 2560 / 1707;
  assert.deepEqual(px, { x: Math.floor(100 * sx), y: 75, width: Math.ceil(300 * sx) - Math.floor(100 * sx), height: 150 });
  // The whole window is the whole picture, whatever the scale.
  assert.deepEqual(shots.areaToPixels({ x: 0, y: 0, width: 1707, height: 960 }, { width: 1707, height: 960 }, { width: 2560, height: 1440 }), { x: 0, y: 0, width: 2560, height: 1440 });
  // The 1920x1080 monitor at 100% beside it: one to one.
  assert.deepEqual(shots.areaToPixels({ x: 10, y: 10, width: 50, height: 40 }, { width: 1920, height: 1080 }, { width: 1920, height: 1080 }), { x: 10, y: 10, width: 50, height: 40 });
});

test('box to pixels: a page zoom (view smaller than the DIP screen) still maps by share of the window', () => {
  // A 1920x1080 screen with the page zoomed to 125%: the window is 1536x864 CSS px.
  assert.deepEqual(shots.areaToPixels({ x: 768, y: 432, width: 384, height: 216 }, { width: 1536, height: 864 }, { width: 1920, height: 1080 }), { x: 960, y: 540, width: 480, height: 270 });
});

test('box to pixels: dragged up and left, partly outside, too small, or nonsense', () => {
  const view = { width: 1000, height: 500 };
  const image = { width: 2000, height: 1000 };
  assert.deepEqual(shots.areaToPixels({ x: 300, y: 200, width: -100, height: -50 }, view, image), { x: 400, y: 300, width: 200, height: 100 });
  assert.deepEqual(shots.areaToPixels({ x: 950, y: 450, width: 200, height: 200 }, view, image), { x: 1900, y: 900, width: 100, height: 100 });
  assert.equal(shots.areaToPixels({ x: 10, y: 10, width: 3, height: 3 }, view, image), null, 'a 6x6 px box is a click');
  assert.equal(shots.areaToPixels({ x: 2000, y: 10, width: 50, height: 50 }, view, image), null, 'wholly outside');
  assert.equal(shots.areaToPixels({ x: 'a', y: 0, width: 10, height: 10 }, view, image), null);
  assert.equal(shots.areaToPixels({ x: 0, y: 0, width: 10, height: 10 }, { width: 0, height: 0 }, image), null);
});

test('box on the desktop: the answer box goes beside the right place on a scaled or second screen', () => {
  // The mixed-DPI arrangement's second screen starts at DIP x 1707.
  assert.deepEqual(areaOnScreen({ x: 100, y: 50, width: 200, height: 100 }, { width: 1920, height: 1080 }, { x: 1707, y: 0, width: 1920, height: 1080 }), { x: 1807, y: 50, width: 200, height: 100 });
  // The owner's left screen sits 48 px higher.
  assert.deepEqual(areaOnScreen({ x: 10, y: 20, width: -5, height: 30 }, { width: 1920, height: 1080 }, { x: -1920, y: -48, width: 1920, height: 1080 }), { x: -1915, y: -28, width: 5, height: 30 });
});

// ── the picture of one screen ───────────────────────────────────────────────

test('one screen pictured at its real size; locked, private window and unknown screen refused', async () => {
  const capturer = fakeCapturer('mixedDpi');
  const deps = { desktopCapturer: capturer, screen: fakeScreen('mixedDpi'), nativeImage: {}, isLocked: () => false, focus: () => null };
  const r = await shots.captureScreenImage(deps, { displayId: 1 });
  assert.equal(r.success, true);
  assert.deepEqual(r.image.getSize(), { width: 2560, height: 1440 });
  assert.deepEqual(capturer.calls.find((c) => c.types.includes('screen')).thumbnailSize, { width: 2560, height: 1440 });
  assert.equal(r.display.id, 1);

  assert.equal((await shots.captureScreenImage({ ...deps, isLocked: () => true }, { displayId: 1 })).code, 'LOCKED');
  const priv = { ...deps, desktopCapturer: fakeCapturer('mixedDpi', { windows: ['Vault - KeePassXC'] }) };
  assert.equal((await shots.captureScreenImage(priv, { displayId: 1 })).code, 'PRIVATE_WINDOW');
  assert.equal((await shots.captureScreenImage(deps, { displayId: 99 })).code, 'NO_SUCH_SCREEN');
});

test('Linux path: the screen is cut out of the portal picture, or refused when it cannot be exact', async () => {
  const whole = fakeImage(3840, 1128);
  const deps = { screen: fakeScreen('ownerPc'), nativeImage: { createFromBuffer: () => whole }, isLocked: () => false, focus: () => null, grabWhole: async () => Buffer.from('png') };
  const r = await shots.captureScreenImage(deps, { displayId: 2720137810 });
  assert.equal(r.success, true);
  assert.deepEqual(r.image.from.crop, { x: 0, y: 0, width: 1920, height: 1080 });
  const odd = { ...deps, nativeImage: { createFromBuffer: () => fakeImage(3000, 2000) } };
  assert.equal((await shots.captureScreenImage(odd, { displayId: 2720137810 })).code, 'SCREEN_NOT_CUT');
  assert.equal((await shots.captureScreenImage({ ...deps, focus: () => ({ private: true }) }, { displayId: 1931309731 })).code, 'PRIVATE_WINDOW');
});

test('the cut-out: long side at most 1280, sent as JPEG like a screenshot', () => {
  const big = shots.cutArea(fakeImage(3840, 2160), { x: 0, y: 0, width: 2560, height: 1000 });
  assert.equal(big.mimeType, 'image/jpeg');
  assert.deepEqual(big.resolution, { width: 1280, height: 500 });
  assert.equal(Buffer.from(big.data, 'base64').toString(), `jpeg:1280x500:q${shots.AREA_QUALITY}`);
  const small = shots.cutArea(fakeImage(1920, 1080), { x: 10, y: 10, width: 300, height: 120 });
  assert.deepEqual(small.resolution, { width: 300, height: 120 });
});

// ── the selection window ────────────────────────────────────────────────────

test('off by default: nothing is held, nothing opens', async () => {
  const { area, gs, made } = make({ on: false });
  assert.equal(area.status().on, false);
  assert.equal(gs.held.size, 0);
  assert.deepEqual(await area.open('button'), { ok: false, code: 'off' });
  assert.equal(made.length, 0);
});

test('open: the screen under the mouse, pictured first, then a window over exactly that screen; the flag lights', async () => {
  const { area, made, notes } = make();
  const r = await area.open('hotkey');
  assert.equal(r.ok, true);
  assert.equal(made.length, 1);
  const win = made[0];
  assert.deepEqual(win.bounds, ARRANGEMENTS.mixedDpi.displays[0].bounds);
  assert.equal(win.opts.frame, false);
  assert.equal(win.opts.skipTaskbar, true);
  assert.equal(win.loaded, '?mode=area');
  assert.deepEqual(notes[0], ['ask-area:state', { open: true }]);
  const ready = area.fromPage({ type: 'ready' });
  assert.equal(ready.kind, 'area');
  assert.match(ready.image, /^data:image\/jpeg;base64,/);
  assert.deepEqual([ready.width, ready.height], [2560, 1440]);
});

test('Esc: the window closes, the picture is dropped, the flag goes off, nothing is kept', async () => {
  const { area, made, notes, bubbleCalls } = make();
  await area.open('hotkey');
  assert.deepEqual(area.fromPage({ type: 'cancel' }), { ok: true });
  assert.equal(made[0].destroyed, true);
  assert.ok(made[0].calls.indexOf('hide') < made[0].calls.indexOf('destroy'));
  assert.equal(area.frozen, null);
  assert.equal(area.area, null);
  assert.deepEqual(notes.at(-1), ['ask-area:state', { open: false }]);
  assert.deepEqual(bubbleCalls, []);
  assert.equal(area.takeArea('area-id-0001').code, 'NO_AREA');
});

test('a box and a question: only the cut-out is kept, the answer box opens beside the box, the brain gets it by id', async () => {
  const { area, made, bubbleCalls, flashed, tick } = make();
  await area.open('hotkey');
  const r = area.fromPage({ type: 'select', rect: { x: 100, y: 50, width: 200, height: 100 }, view: { width: 1707, height: 960 }, question: '  eta ki bolchhe?  ', voice: false });
  assert.equal(r.ok, true);
  assert.equal(made[0].destroyed, true, 'the selection window is gone');
  assert.equal(area.frozen, null, 'the whole-screen picture is dropped');
  assert.equal(bubbleCalls.length, 1);
  assert.deepEqual(bubbleCalls[0].anchor, { x: 100, y: 50, width: 200, height: 100 });
  assert.equal(bubbleCalls[0].question, 'eta ki bolchhe?');
  assert.equal(bubbleCalls[0].areaId, r.id);
  assert.deepEqual(bubbleCalls[0].area, ARRANGEMENTS.mixedDpi.displays[0].workArea);

  const shot = area.takeArea(r.id);
  assert.equal(shot.success, true);
  assert.equal(shot.mimeType, 'image/jpeg');
  assert.deepEqual(shot.resolution, { width: Math.ceil(300 * (2560 / 1707)) - Math.floor(100 * (2560 / 1707)), height: 150 });
  assert.match(shot.note, /only the area/);
  assert.deepEqual(flashed, [['1']], 'the "looking" sign on that screen when the brain looks');

  assert.equal(area.takeArea('area-id-9999').code, 'NO_AREA');
  tick(areaMod.KEEP_MS + 1);
  assert.equal(area.takeArea(r.id).code, 'NO_AREA');
});

test('a box that is too small is refused and the window stays for another try', async () => {
  const { area, made } = make();
  await area.open('hotkey');
  assert.deepEqual(area.fromPage({ type: 'select', rect: { x: 1, y: 1, width: 2, height: 2 }, view: { width: 1707, height: 960 }, question: 'x' }), { ok: false, code: 'too_small' });
  assert.equal(made[0].destroyed, false);
});

test('ask aloud: the box opens with no typed question and the voice flag', async () => {
  const { area, bubbleCalls } = make();
  await area.open('button');
  area.fromPage({ type: 'select', rect: { x: 10, y: 10, width: 100, height: 100 }, view: { width: 1707, height: 960 }, question: '', voice: true });
  assert.equal(bubbleCalls[0].voice, true);
  assert.equal(bubbleCalls[0].question, '');
});

test('locked: nothing opens; locking closes the window and forgets the box; a locked brain gets nothing', async () => {
  const locked = make({ locked: true });
  assert.deepEqual(await locked.area.open('hotkey'), { ok: false, code: 'locked' });

  const { area, made, lock } = make();
  await area.open('hotkey');
  const r = area.fromPage({ type: 'select', rect: { x: 10, y: 10, width: 100, height: 100 }, view: { width: 1707, height: 960 }, question: 'q' });
  lock.on = true;
  assert.equal(area.takeArea(r.id).code, 'LOCKED');
  lock.on = false;
  await area.open('hotkey');
  area.handleLock();
  assert.equal(made[1].destroyed, true);
  assert.equal(area.area, null);
});

test('a private window open: no picture, no window, the flag goes off again', async () => {
  const { area, made, notes } = make({ windows: ['InPrivate - Microsoft Edge'] });
  const r = await area.open('hotkey');
  assert.equal(r.ok, false);
  assert.equal(r.code, 'private_window');
  assert.equal(made.length, 0);
  assert.deepEqual(notes.map((x) => x[1].open), [true, false]);
});

test('focus leaving the selection (Alt+Tab) gives it up; a blur before it ever had focus does not', async () => {
  const { area, made } = make();
  await area.open('hotkey');
  made[0].emit('blur');
  assert.equal(made[0].destroyed, false);
  made[0].emit('focus');
  made[0].emit('blur');
  assert.equal(made[0].destroyed, true);
});

// ── the hotkey ──────────────────────────────────────────────────────────────

test('hotkey: Ctrl+Shift+A on Windows and Linux X11, Ctrl+Option+A on a Mac; held only while on', () => {
  assert.equal(acceleratorFor({ os: 'windows' }), 'Control+Shift+A');
  assert.equal(acceleratorFor({ os: 'linux', sessionType: 'x11' }), 'Control+Shift+A');
  assert.equal(acceleratorFor({ os: 'macos' }), 'Control+Option+A');
  // The clash check reads Option as Alt: a Jarvis shortcut spelled Control+Alt+A is the same keys.
  assert.equal(sameShortcut('Control+Option+A', 'Control+Alt+A', 'macos'), true);
  const { area, gs } = make();
  assert.ok(gs.held.has('Control+Shift+A'));
  assert.equal(area.status().shortcut.registered, true);
  area.set(false);
  assert.equal(gs.held.size, 0);
  area.set(true);
  assert.ok(gs.held.has('Control+Shift+A'));
});

test('hotkey conflicts: another Jarvis shortcut, another app, a Wayland desktop', () => {
  const ptt = make({ others: () => ['Control+Alt+Escape', { code: 'KeyA', mods: ['ctrl', 'shift'] }] });
  assert.deepEqual(ptt.area.status().shortcut, { accelerator: 'Control+Shift+A', registered: false, conflict: 'jarvis' });
  assert.equal(ptt.gs.held.size, 0);
  const taken = make({ taken: ['Control+Shift+A'] });
  assert.equal(taken.area.status().shortcut.conflict, 'taken');
  const wayland = make({ platform: { os: 'linux', sessionType: 'wayland' } });
  assert.equal(wayland.area.status().shortcut.conflict, 'unsupported');
  assert.equal(wayland.gs.held.size, 0);
});

test('the switch is kept in its own file; a bad value or a lock is refused', () => {
  const { area, file, lock } = make({ on: false });
  assert.equal(area.set(true).on, true);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).on, true);
  assert.equal(area.set('yes').code, 'bad_request');
  lock.on = true;
  assert.equal(area.set(false).code, 'locked');
});

// ── the desktop-screenshot handler ──────────────────────────────────────────

test('desktop-screenshot with `area`: the selected box, by id, after the lock check', async () => {
  let locked = false;
  const indexPath = path.join(__dirname, '..', '..', 'electron', 'main', 'ipc', 'index.js');
  require.cache[indexPath] = { id: indexPath, filename: indexPath, loaded: true, exports: { getFaceLockManager: () => ({ isLocked: () => locked }), getAwarenessManager: () => null } };
  Object.assign(electronStub, { screen: fakeScreen('ownerPc'), desktopCapturer: fakeCapturer('ownerPc'), nativeImage: { createFromBuffer: () => fakeImage(0, 0) } });
  require('../../electron/services/desktop-manager').registerDesktopHandlers();
  const { area } = make();
  areaMod.setCurrentForTests(area);
  try {
    await area.open('hotkey');
    const sel = area.fromPage({ type: 'select', rect: { x: 0, y: 0, width: 400, height: 300 }, view: { width: 1707, height: 960 }, question: 'what is this' });
    const r = await invoke('desktop-screenshot', { area: sel.id });
    assert.equal(r.success, true);
    assert.match(r.note, /only the area/);
    assert.equal((await invoke('desktop-screenshot', { area: 'area-id-nope' })).code, 'NO_AREA');
    locked = true;
    assert.equal((await invoke('desktop-screenshot', { area: sel.id })).code, 'LOCKED');
  } finally {
    areaMod.setCurrentForTests(null);
  }
  assert.equal(areaMod.takeArea('x').code, 'NO_AREA', 'with the feature not started, nothing is handed out');
});

// ── repairs after the independent check ─────────────────────────────────────

/** The picture of the screen waits until the test lets it through (the selection's capture is in flight). */
function holdCapture(area) {
  const real = area._capture.desktopCapturer;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  area._capture = {
    ...area._capture,
    desktopCapturer: { async getSources(o) { if (o.types.includes('screen')) await gate; return real.getSources(o); } },
  };
  return () => release();
}

for (const [what, stop] of [
  ['the switch goes off', (area) => area.set(false)],
  ['a lock or a sign-out (handleLock)', (area) => area.handleLock()],
  ['the app quits (shutdown)', (area) => area.shutdown()],
]) {
  test(`${what} while the screen is being pictured: no selection window opens and the screen flag ends off`, async () => {
    const { area, made, notes } = make();
    const release = holdCapture(area);
    const opening = area.open('hotkey');
    await new Promise((r) => setImmediate(r));
    stop(area);
    release();
    const r = await opening;
    assert.deepEqual(r, { ok: false, code: 'cancelled' });
    assert.equal(made.length, 0, 'no full-screen window');
    assert.equal(area.win, null);
    assert.equal(area.frozen, null, 'the picture is dropped');
    assert.deepEqual(notes.at(-1), ['ask-area:state', { open: false }]);
  });
}

test('a capture that finishes normally still opens, and the flag is on while the window is there', async () => {
  const { area, made, notes } = make();
  const release = holdCapture(area);
  const opening = area.open('hotkey');
  release();
  assert.equal((await opening).ok, true);
  assert.equal(made.length, 1);
  assert.deepEqual(notes.at(-1), ['ask-area:state', { open: true }]);
});

test('signed out counts as locked: main.js gives both features the sign-in hold, and sign-out drops the box and closes both windows', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  const wiring = main.slice(main.indexOf("require('./services/area-select').createAskFeatures("));
  assert.match(wiring.slice(0, 400), /isLocked: heldOrLocked\b/, 'createAskFeatures gets heldOrLocked (Face Lock or signed out)');
  const signOut = main.split(/\r?\n/).find((l) => l.includes("handle('cloud-account:sign-out'"));
  assert.ok(signOut, 'the sign-out handler is there');
  assert.match(signOut, /services\.ask\?\.areaSelect\?\.handleLock\(\)/);
  assert.match(signOut, /services\.ask\?\.bubble\?\.handleLock\(\)/);
});

test('signed out (the hold is on): the hotkey and the command open nothing, and a kept box is not handed out', async () => {
  const { area, made, lock } = make();
  await area.open('hotkey');
  const sel = area.fromPage({ type: 'select', rect: { x: 0, y: 0, width: 400, height: 300 }, view: { width: 1707, height: 960 }, question: 'q' });
  lock.on = true; // heldOrLocked() true: signed out
  assert.equal((await area.open('command')).code, 'locked');
  assert.equal(made.length, 1);
  assert.equal(area.takeArea(sel.id).code, 'LOCKED');
  area.handleLock(); // the sign-out handler
  lock.on = false; // signed in again
  assert.equal(area.takeArea(sel.id).code, 'NO_AREA', 'the box from before the sign-out is gone');
});

test('desktop-screenshot: any `area` that is not a known id is refused, never a picture of every screen', async () => {
  const indexPath = path.join(__dirname, '..', '..', 'electron', 'main', 'ipc', 'index.js');
  require.cache[indexPath] = { id: indexPath, filename: indexPath, loaded: true, exports: { getFaceLockManager: () => ({ isLocked: () => false }), getAwarenessManager: () => null } };
  Object.assign(electronStub, { screen: fakeScreen('ownerPc'), desktopCapturer: fakeCapturer('ownerPc'), nativeImage: { createFromBuffer: () => fakeImage(0, 0) } });
  require('../../electron/services/desktop-manager').registerDesktopHandlers();
  const { area } = make();
  areaMod.setCurrentForTests(area);
  try {
    for (const bad of ['', 'x', 42, { id: 'area-id-0001' }, false]) {
      const r = await invoke('desktop-screenshot', { area: bad });
      assert.equal(r.success, false, `area ${JSON.stringify(bad)} is refused`);
      assert.equal(r.code, 'NO_AREA');
    }
  } finally {
    areaMod.setCurrentForTests(null);
  }
});
