'use strict';
// Roamies ideas R1, R7 and R12 in the floating window's service (electron/services/desktop-presence.js):
// their preferences (off or as before by default, checked, saved, read back), the capture
// exclusion of the floating window and the look sign, the places on two screens with different
// scaling (switched without a restart, the gentle follow), and the replies passed to the page.
// Stand-in windows, screens and platform answers only: nothing is shown on a real screen.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ARRANGEMENTS, fakeScreen, stubElectron } = require('./_monitors-fixtures');

const servicesDir = path.join(__dirname, '..', '..', 'electron', 'services');
const screen = fakeScreen('mixedDpi');
let cursor = { x: 100, y: 100 };
screen.getCursorScreenPoint = () => ({ ...cursor });

const made = [];
class FakeWindow {
  constructor(opts) {
    this.opts = opts;
    this.bounds = { x: opts.x, y: opts.y, width: opts.width, height: opts.height };
    this.sent = [];
    this.destroyed = false;
    this.visible = false;
    this.webContents = {
      send: (channel, payload) => this.sent.push({ channel, payload }),
      setWindowOpenHandler() {},
      on() {},
    };
    made.push(this);
  }
  on() {}
  isDestroyed() { return this.destroyed; }
  destroy() { this.destroyed = true; }
  setAlwaysOnTop() {}
  setIgnoreMouseEvents() {}
  setBounds(b) { this.bounds = { ...b }; }
  getBounds() { return { ...this.bounds }; }
  showInactive() { this.visible = true; }
  hide() { this.visible = false; }
  last(channel) { return this.sent.filter((m) => m.channel === channel).pop()?.payload; }
}

const ipc = new Map();
stubElectron(servicesDir, {
  app: { isPackaged: false, getAppPath: () => servicesDir, getPath: () => os.tmpdir(), on: () => {} },
  BrowserWindow: FakeWindow,
  ipcMain: { handle: (channel, fn) => ipc.set(channel, fn), on: (channel, fn) => ipc.set(channel, fn) },
  powerMonitor: { on: () => {}, isOnBatteryPower: () => false },
  screen,
});
const { DesktopPresence, overlayBox } = require('../../electron/services/desktop-presence');
const P = require('../../electron/services/presence-placement');

const dirs = [];
const newDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-roamies-presence-'));
  dirs.push(dir);
  return dir;
};
test.after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});
const fileOf = (dir) => path.join(dir, 'desktop-presence.json');

/** The service with stand-in platform answers. `excluded` records every capture-exclusion call. */
function presence({ dir = newDir(), canFollow = true, captureMode = 'left-out' } = {}) {
  const excluded = [];
  const signCalls = [];
  const p = new DesktopPresence({
    userDataDir: dir,
    loadPage: () => {},
    canFollow,
    captureMode,
    excludeFromCapture: (win, on) => { excluded.push({ win, on }); return { success: true }; },
    lookSign: { setCaptureExclusion: (on) => signCalls.push(on) },
  });
  p.native = null;
  return { p, excluded, signCalls, dir };
}

/** The floating window made and on screen, as after a minimise. */
function onScreen(p) {
  p.hostReady = true;
  p.prefs.enabled = true;
  p.wantOverlay = true;
  p._ensureOverlay();
  p.overlayLoaded = true;
  p._syncOverlay();
  assert.equal(p.overlayOnScreen, true);
  p._stopFollow(); // the tests drive the watch by hand
  return p.overlay;
}

const BOX = overlayBox('m');
const inside = (b, area) => b.x >= area.x && b.y >= area.y && b.x + b.width <= area.x + area.width && b.y + b.height <= area.y + area.height;
const [PANEL, MONITOR] = ARRANGEMENTS.mixedDpi.displays; // 2560x1440 at 150 % (1707 DIP), 1920x1080 at 100 % on its right

test('the box the placement test uses is still the floating window\'s', () => {
  assert.deepEqual({ width: BOX.width, height: BOX.height, stage: BOX.stage }, { width: 412, height: 650, stage: 210 });
});

// ── preferences ──────────────────────────────────────────────────────────────

test('a new profile: the notch as before, nothing kept out of pictures, no replies', () => {
  const { p, signCalls } = presence();
  const s = p._state();
  assert.equal(s.prefs.placement, 'top');
  assert.equal(s.prefs.hideFromCapture, false);
  assert.equal(s.prefs.showReplies, false);
  assert.equal(s.prefs.keepReplies, false);
  assert.deepEqual(s.supported.placements, ['top', 'corner', 'mouse']);
  assert.equal(s.supported.captureExclusion, true);
  assert.deepEqual(s.place, { mode: 'top', anchor: 'top', align: 'center' });
  assert.deepEqual(signCalls, [], 'the look sign is not even told while the choice is off');
});

test('only known places and real booleans change them', () => {
  const { p } = presence();
  for (const bad of ['Corner', 'left', '', 3, null, {}]) assert.equal(p._setPrefs({ placement: bad }).prefs.placement, 'top', JSON.stringify(bad));
  for (const bad of ['true', 1, null, {}]) {
    const s = p._setPrefs({ hideFromCapture: bad, showReplies: bad, keepReplies: bad }).prefs;
    assert.deepEqual([s.hideFromCapture, s.showReplies, s.keepReplies], [false, false, false], JSON.stringify(bad));
  }
  const s = p._setPrefs({ placement: 'corner', hideFromCapture: true, showReplies: true, keepReplies: true });
  assert.deepEqual([s.prefs.placement, s.prefs.hideFromCapture, s.prefs.showReplies, s.prefs.keepReplies], ['corner', true, true, true]);
  assert.equal(p._setPrefs({ placement: 'nowhere' }).prefs.placement, 'corner', 'a bad value does not reset a good one');
});

test('saved in desktop-presence.json and read back at the next start', () => {
  const dir = newDir();
  const { p } = presence({ dir });
  p._setPrefs({ placement: 'mouse', hideFromCapture: true, showReplies: true, keepReplies: true });
  const saved = JSON.parse(fs.readFileSync(fileOf(dir), 'utf8'));
  assert.deepEqual([saved.placement, saved.hideFromCapture, saved.showReplies, saved.keepReplies], ['mouse', true, true, true]);
  const { p: again, signCalls } = presence({ dir });
  assert.deepEqual(
    [again.prefs.placement, again.prefs.hideFromCapture, again.prefs.showReplies, again.prefs.keepReplies],
    ['mouse', true, true, true],
  );
  assert.deepEqual(signCalls, [], 'the look sign is not part of R1 (its order rule keeps it out of Jarvis\'s pictures)');
});

test('a file from before these preferences, or with bad values, reads as the defaults', () => {
  const dir = newDir();
  fs.writeFileSync(fileOf(dir), JSON.stringify({ enabled: true, stayOpen: true }));
  const { p } = presence({ dir });
  assert.deepEqual([p.prefs.placement, p.prefs.hideFromCapture, p.prefs.showReplies, p.prefs.keepReplies], ['top', false, false, false]);
  assert.equal(p.prefs.enabled, true);
  fs.writeFileSync(fileOf(dir), JSON.stringify({ placement: 'sideways', hideFromCapture: 'yes', showReplies: 1, keepReplies: 'true' }));
  const { p: bad } = presence({ dir });
  assert.deepEqual([bad.prefs.placement, bad.prefs.hideFromCapture, bad.prefs.showReplies, bad.prefs.keepReplies], ['top', false, false, false]);
});

test('where the pointer cannot be followed (Linux): no "beside the mouse", also not from an old file', () => {
  const dir = newDir();
  fs.writeFileSync(fileOf(dir), JSON.stringify({ placement: 'mouse' }));
  const { p } = presence({ dir, canFollow: false });
  assert.equal(p.prefs.placement, 'top');
  assert.deepEqual(p._state().supported.placements, ['top', 'corner']);
  assert.equal(p._setPrefs({ placement: 'mouse' }).prefs.placement, 'top');
  assert.equal(p._setPrefs({ placement: 'corner' }).prefs.placement, 'corner');
});

test('where windows cannot be kept out of pictures (Linux, old Windows): the choice stays off', () => {
  for (const captureMode of ['none', 'black']) {
    const dir = newDir();
    fs.writeFileSync(fileOf(dir), JSON.stringify({ hideFromCapture: true }));
    const { p, excluded, signCalls } = presence({ dir, captureMode });
    assert.equal(p.prefs.hideFromCapture, false, captureMode);
    assert.equal(p._state().supported.captureExclusion, false);
    assert.equal(p._setPrefs({ hideFromCapture: true }).prefs.hideFromCapture, false);
    onScreen(p);
    assert.deepEqual(excluded, []);
    assert.deepEqual(signCalls, []);
  }
});

// ── R1: capture exclusion ────────────────────────────────────────────────────

test('R1 off (the default): the floating window is never touched, as before', () => {
  const { p, excluded } = presence();
  onScreen(p);
  p._setPrefs({ stayOpen: true });
  assert.deepEqual(excluded, []);
});

test('R1 on: the floating window is kept out of pictures now and when it is made again; off undoes it', () => {
  const { p, excluded, signCalls } = presence();
  const first = onScreen(p);
  p._setPrefs({ hideFromCapture: true });
  assert.deepEqual(excluded.map((e) => [e.win, e.on]), [[first, true]]);
  assert.deepEqual(signCalls, [], 'the look sign is not touched');

  p._destroyOverlay();
  const second = onScreen(p);
  assert.notEqual(second, first);
  assert.deepEqual(excluded.at(-1), { win: second, on: true }, 'a new floating window is protected as it is made');

  p._setPrefs({ hideFromCapture: false });
  assert.deepEqual(excluded.at(-1), { win: second, on: false });
  assert.deepEqual(signCalls, []);
  const calls = excluded.length;
  p._setPrefs({ hideFromCapture: false });
  assert.equal(excluded.length, calls, 'no change, no call');
});

test('R1: the main window is never touched (it stays in pictures)', () => {
  const { p, excluded } = presence();
  const main = new FakeWindow({ x: 0, y: 0, width: 800, height: 600 });
  main.isMinimized = () => true;
  p.main = main;
  onScreen(p);
  p._setPrefs({ hideFromCapture: true });
  assert.ok(excluded.every((e) => e.win !== main));
});

test('R1: a failed platform call does not stop the floating window', () => {
  const { p } = presence();
  p.excludeFromCapture = () => ({ success: false, errorMessage: 'no' });
  p._setPrefs({ hideFromCapture: true });
  const win = onScreen(p);
  assert.equal(win.visible, true);
});

// ── R7: places on two screens with different scaling ─────────────────────────

test('top (default): where it was before R7, on the main window\'s screen', () => {
  const { p } = presence();
  const win = onScreen(p);
  const area = PANEL.workArea;
  assert.deepEqual(win.bounds, { x: Math.round((area.width - BOX.width) / 2), y: 0, width: BOX.width, height: BOX.height });
  cursor = { x: 2500, y: 500 };
  p._followTick(Date.now());
  assert.equal(p.followTimer, null, 'no watch for the notch');
});

test('corner: bottom-right of the screen the mouse is on, on each of the two screens', () => {
  const { p } = presence();
  p._setPrefs({ placement: 'corner' });
  cursor = { x: 2500, y: 500 }; // on the 100 % monitor
  const win = onScreen(p);
  assert.ok(inside(win.bounds, MONITOR.workArea));
  const card = P.cardRect(win.bounds, p.place, p._card(BOX));
  assert.equal(card.x + card.width, MONITOR.workArea.x + MONITOR.workArea.width - P.CORNER_MARGIN);
  assert.equal(card.y + card.height, MONITOR.workArea.y + MONITOR.workArea.height - P.CORNER_MARGIN);
  assert.deepEqual(p._state().place, { mode: 'corner', anchor: 'bottom', align: 'end' });
  p.registerIpc();
  ipc.get('presence:overlay-ready')({ sender: win.webContents });
  assert.deepEqual(win.last('presence:state').place, { mode: 'corner', anchor: 'bottom', align: 'end' }, 'the page is told when it loads');

  // The mouse goes to the 150 % panel: the next check moves the window there, inside it.
  cursor = { x: 400, y: 300 };
  p._followTick(Date.now());
  assert.ok(inside(win.bounds, PANEL.workArea), JSON.stringify(win.bounds));
  const panelCard = P.cardRect(win.bounds, p.place, p._card(BOX));
  assert.equal(panelCard.x + panelCard.width, PANEL.workArea.x + PANEL.workArea.width - P.CORNER_MARGIN);
});

test('switching place needs no restart: the window moves at once and the watch starts or stops', () => {
  const { p } = presence();
  const win = onScreen(p);
  const atTop = { ...win.bounds };
  cursor = { x: 2500, y: 200 };
  p._setPrefs({ placement: 'mouse' });
  assert.notDeepEqual(win.bounds, atTop);
  assert.ok(inside(win.bounds, MONITOR.workArea));
  assert.ok(p.followTimer, 'the watch runs while it shows beside the mouse');
  assert.equal(p.followEvery, 33);
  p._setPrefs({ placement: 'corner' });
  assert.equal(p.followEvery, 500, 'the corner is checked less often');
  p._setPrefs({ placement: 'top' });
  assert.equal(p.followTimer, null);
  assert.deepEqual(win.bounds, atTop, 'back where the notch was');
  assert.deepEqual(p._state().place, { mode: 'top', anchor: 'top', align: 'center' });
});

test('beside the mouse: follows gently, holds still while reached for, never covers the pointer', () => {
  const { p } = presence();
  p._setPrefs({ placement: 'mouse' });
  cursor = { x: 2000, y: 150 };
  const win = onScreen(p);
  const card = () => P.cardRect(win.bounds, p.place, p._card(BOX));
  assert.equal(P.contains(card(), cursor), false);
  const start = { ...win.bounds };

  // A small move towards the card: it stays (the user may be reaching for it).
  cursor = { x: 2010, y: 160 };
  p.followAt = 0;
  p._followTick(33);
  assert.deepEqual(win.bounds, start);

  // A move far away: one tick goes part of the way, not all of it.
  cursor = { x: 3000, y: 200 };
  p._followTick(66);
  assert.ok(win.bounds.x > start.x, 'it set off');
  const target = P.besidePlace({ area: MONITOR.workArea, box: { width: BOX.width, height: BOX.height }, cursor, card: p._card(BOX) });
  assert.ok(win.bounds.x !== target.x || win.bounds.y !== target.y, 'gently: not there in one step');
  let t = 66;
  for (let i = 0; i < 120 && (win.bounds.x !== target.x || win.bounds.y !== target.y); i += 1) {
    t += 33;
    p._followTick(t);
    assert.ok(inside(win.bounds, MONITOR.workArea));
  }
  assert.deepEqual({ x: win.bounds.x, y: win.bounds.y }, { x: target.x, y: target.y });
  assert.equal(P.contains(card(), cursor), false);

  // The pointer is on the card, or an agent drives the mouse: the window holds still.
  const held = { ...win.bounds };
  cursor = { x: 1800, y: 700 };
  p.pointerInside = true;
  p._followTick(t + 33);
  assert.deepEqual(win.bounds, held);
  p.pointerInside = false;
  p.ghost = true;
  p._followTick(t + 66);
  assert.deepEqual(win.bounds, held);
  p.ghost = false;
});

test('beside the mouse: to the other screen in one jump, landing inside it (150 % panel and 100 % monitor)', () => {
  const { p } = presence();
  p._setPrefs({ placement: 'mouse' });
  cursor = { x: 2400, y: 300 };
  const win = onScreen(p);
  assert.ok(inside(win.bounds, MONITOR.workArea));
  cursor = { x: 1600, y: 850 }; // near the panel's right and bottom edges
  p._followTick(Date.now());
  assert.ok(inside(win.bounds, PANEL.workArea), JSON.stringify(win.bounds));
  assert.deepEqual({ anchor: p.place.anchor, align: p.place.align }, { anchor: 'bottom', align: 'end' });
  assert.equal(P.contains(P.cardRect(win.bounds, p.place, p._card(BOX)), cursor), false);
  cursor = { x: 1710, y: 20 }; // just across the border, top-left of the monitor
  p._followTick(Date.now());
  assert.ok(inside(win.bounds, MONITOR.workArea), JSON.stringify(win.bounds));
  assert.deepEqual({ anchor: p.place.anchor, align: p.place.align }, { anchor: 'top', align: 'start' });
});

test('the watch stops when the floating window leaves the screen', () => {
  const { p } = presence();
  p._setPrefs({ placement: 'mouse' });
  onScreen(p);
  p._syncFollow();
  assert.ok(p.followTimer);
  p.wantOverlay = false;
  p._syncOverlay();
  assert.equal(p.followTimer, null);
  p._destroyOverlay();
});

// ── R12: replies to the page ─────────────────────────────────────────────────

function host(p) {
  const main = new FakeWindow({ x: 0, y: 0, width: 800, height: 600 });
  p.main = main;
  const snapshot = (s) => ipc.get('presence:snapshot')({ sender: main.webContents }, s);
  return snapshot;
}
const SNAP = { phase: 'idle', working: false, asking: false, core: 'ready', voice: 'off', listenMode: 'conversation', holding: false, line: '' };

test('R12 off (the default): the page and the wallpaper never get a reply', () => {
  const { p } = presence();
  p.registerIpc();
  const snapshot = host(p);
  const win = onScreen(p);
  p.wallpaper = new FakeWindow({ x: 0, y: 0, width: 64, height: 64 });
  snapshot({ ...SNAP, reply: { id: 'a1', text: 'Hello' } });
  assert.equal('reply' in win.last('presence:snapshot'), false);
  assert.equal('reply' in p.wallpaper.last('presence:snapshot'), false);
  assert.equal(win.last('presence:snapshot').core, 'ready', 'the rest arrives as before');
});

test('R12 on: new replies reach the page, cut to size; the one already there when it was turned on does not', () => {
  const { p } = presence();
  p.registerIpc();
  const snapshot = host(p);
  const win = onScreen(p);
  p.wallpaper = new FakeWindow({ x: 0, y: 0, width: 64, height: 64 });
  snapshot({ ...SNAP, reply: { id: 'old', text: 'From before' } });
  p._setPrefs({ showReplies: true });
  snapshot({ ...SNAP, core: 'listening', reply: { id: 'old', text: 'From before' } });
  assert.equal('reply' in win.last('presence:snapshot'), false, 'old news');
  snapshot({ ...SNAP, reply: { id: 'a2', text: 'x'.repeat(5000) } });
  assert.equal(win.last('presence:snapshot').reply.id, 'a2');
  assert.equal(win.last('presence:snapshot').reply.text.length, 1200);
  assert.equal('reply' in p.wallpaper.last('presence:snapshot'), false, 'never to the wallpaper');
  for (const bad of [{ id: '', text: 'x' }, { id: 'a3', text: '   ' }, { id: 4, text: 'x' }, 'text', null]) {
    snapshot({ ...SNAP, reply: bad });
    assert.equal('reply' in win.last('presence:snapshot'), false, JSON.stringify(bad));
  }
});
