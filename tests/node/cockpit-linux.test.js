'use strict';
// The cockpit's window on Linux (electron/services/cockpit-ui.js, electron/platform/cockpit-window.js), with the platform and
// Electron stood in for: nothing here opens a window or speaks to an X server, and none of it proves a real Linux desktop.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createCockpitUi, FILE_NAME } = require('../../electron/services/cockpit-ui');
const { createCockpitPages } = require('../../electron/services/cockpit-pages');
const { cockpitWindowing } = require('../../electron/platform/cockpit-window');
const { describe } = require('../../electron/platform');

const quiet = { log() {}, warn() {} };
const later = (ms) => new Promise((r) => setTimeout(r, ms));
const X11 = { os: 'linux', sessionType: 'x11' };
const WAYLAND = { os: 'linux', sessionType: 'wayland' };

function rig({ platform = X11, ozone = '', env = {}, two = false, chosen = false, shape = async () => {}, sources = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-linux-')); const root = path.join(dir, 'dist');
  fs.mkdirSync(path.join(root, 'page'), { recursive: true }); fs.writeFileSync(path.join(root, 'page', 'index.html'), '');
  if (chosen) fs.writeFileSync(path.join(dir, FILE_NAME), JSON.stringify({ on: true }));
  const seen = { main: 0, away: 0, shapes: [], through: [], looked: 0, loaded: [], keys: new Map() }; const state = { mouse: { x: 5, y: 5 } }; const wins = [];
  class Win extends EventEmitter {
    constructor(o) {
      super(); this.o = o; this.dead = false; this.visible = false; wins.push(this);
      const handlers = new Map(); const ons = new EventEmitter();
      this.webContents = Object.assign(new EventEmitter(), { handlers, ons, ipc: { handle: (c, f) => handlers.set(c, f), on: (c, f) => ons.on(c, f) }, session: { setPermissionRequestHandler() {} }, setWindowOpenHandler() {}, getURL: () => 'file:///page', send() {}, reload() {} });
    }
    isDestroyed() { return this.dead; } isVisible() { return this.visible && !this.dead; } showInactive() { this.visible = true; this.emit('show'); }
    destroy() { this.dead = true; this.emit('closed'); } getBounds() { return this.o; } getContentBounds() { return this.o; }
    setBounds(b) { this.o = { ...this.o, ...b }; } setResizable() {} setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} setIgnoreMouseEvents(...a) { seen.through.push(a); }
    getNativeWindowHandle() { const b = Buffer.alloc(8); b.writeUInt32LE(0x2a00007, 0); return b; }
    async loadFile() { this.emit('ready-to-show'); }
  }
  // A top bar of 32 px, as GNOME has: the work area is the monitor without it.
  const display = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 32, width: 1920, height: 1048 } };
  const other = { id: 2, bounds: { x: -1280, y: 0, width: 1280, height: 720 }, workArea: { x: -1280, y: 0, width: 1280, height: 720 } };
  const screen = Object.assign(new EventEmitter(), { getAllDisplays: () => (two ? [display, other] : [display]), getPrimaryDisplay: () => display, getDisplayMatching: () => display, getCursorScreenPoint: () => state.mouse, getDisplayNearestPoint: (p) => (two && p.x < 0 ? other : display) });
  const ui = createCockpitUi({
    userDataDir: dir, root, log: quiet, platform, env, mayShow: () => true, showMain: () => { seen.main += 1; }, awayMain: () => { seen.away += 1; },
    electron: {
      app: { commandLine: { getSwitchValue: (n) => (n === 'ozone-platform' ? ozone : '') } }, BrowserWindow: Win, screen, shell: { openExternal() {} }, systemPreferences: {},
      desktopCapturer: { getSources: async () => { seen.looked += 1; return sources; } },
      globalShortcut: { isRegistered: () => false, register: (k, f) => { seen.keys.set(k, f); return true; }, unregister: (k) => seen.keys.delete(k) },
    },
    link: { hold: async () => ({ url: 'ws://127.0.0.1:1', token: 't' }), release() {} },
    load: (n) => { seen.loaded.push(n); if (n === 'shape') return { touchable: (id, boxes) => { seen.shapes.push([id, boxes]); return shape(id, boxes); } }; return { stopHelper() {}, stopReader() {}, ringLuma: () => [0.5] }; },
  });
  return { dir, ui, seen, state, wins, end() { ui.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('which sessions can give the cockpit its window, and how clicks pass through it', () => {
  const of = (platform, env, ozone = '') => cockpitWindowing({ desc: describe({ platform, env }), ozone, env });
  assert.deepEqual(of('win32', {}), { ok: true, reason: '', through: 'forward', pointer: true, backdrop: true, area: 'bounds', xwayland: false });
  assert.deepEqual(of('darwin', {}), { ok: true, reason: '', through: 'forward', pointer: true, backdrop: false, area: 'bounds', xwayland: false });
  assert.deepEqual(of('linux', { XDG_SESSION_TYPE: 'x11', DISPLAY: ':0' }), { ok: true, reason: '', through: 'x11-shape', pointer: true, backdrop: true, area: 'workArea', xwayland: false });
  // GNOME or COSMIC on Wayland, as the owner's PCs run: Electron is a Wayland client there and the cockpit is not offered.
  const wayland = { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' };
  assert.deepEqual([of('linux', wayland).ok, of('linux', wayland).reason, of('linux', wayland).through], [false, 'wayland', 'none']);
  assert.deepEqual([of('linux', wayland, 'wayland').ok, of('linux', wayland, 'auto').ok], [false, false]);
  // Started with --ozone-platform=x11: an X11 client under XWayland. The X11 way, without the pointer and without looking at the screen.
  assert.deepEqual(of('linux', wayland, 'x11'), { ok: true, reason: '', through: 'x11-shape', pointer: false, backdrop: false, area: 'workArea', xwayland: true });
  // XDG_SESSION_TYPE=x11 set by hand in a Wayland session does the same to Electron: still XWayland.
  assert.equal(of('linux', { XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' }).xwayland, true);
  assert.deepEqual([of('linux', {}).ok, of('linux', {}).reason, of('linux', { XDG_SESSION_TYPE: 'tty' }).reason], [false, 'no-session', 'no-session']);
});

test('Wayland: the cockpit is refused with the reason, no window is made, and the present interface is left alone', async () => {
  const r = rig({ platform: WAYLAND }); const s = await r.ui.set(true);
  assert.deepEqual([s.ok, s.code, s.reason], [false, 'unsupported', 'wayland']);
  assert.deepEqual([r.wins.length, r.seen.away, r.seen.keys.size, r.seen.loaded.length], [0, 0, 0, 0]);
  assert.deepEqual(r.ui.status(), { ok: true, on: false, available: false, showing: false, error: '', reason: 'wayland' });
  assert.equal(fs.existsSync(path.join(r.dir, FILE_NAME)), false, 'nothing is written down'); r.end();
});

test('Wayland: a choice made on another session (X11, or this profile on Windows) opens nothing, and is still there afterwards', async () => {
  const r = rig({ platform: WAYLAND, chosen: true }); r.ui.begin(); r.ui.look(); await later(30);
  assert.deepEqual([r.wins.length, r.seen.away, r.ui.status().on, r.ui.status().showing], [0, 0, false, false]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(r.dir, FILE_NAME), 'utf8')).on, true); r.end();
  const x = rig({ platform: X11, chosen: true }); x.ui.begin(); await later(30); assert.deepEqual([x.wins.length, x.ui.status().on], [1, true]); x.end();
});

test('X11: over the monitor without the desktop\'s own bars, so the window manager does not take it for a full-screen window', async () => {
  const r = rig(); await r.ui.set(true); const o = r.wins[0].o;
  assert.deepEqual([o.x, o.y, o.width, o.height], [0, 32, 1920, 1048]);
  assert.deepEqual(await r.wins[0].webContents.handlers.get('cockpit:work-area')(), { x: 0, y: 0, width: 1920, height: 1048 });
  r.end();
  const w = rig({ platform: { os: 'windows' } }); await w.ui.set(true); assert.deepEqual([w.wins[0].o.y, w.wins[0].o.height], [0, 1080], 'Windows: the whole monitor, as before'); w.end();
});

test('X11: clicks pass by the rectangles told to the X server, never by Electron\'s own switch; shown, it is told the last ones again', async () => {
  const r = rig(); await r.ui.set(true); const w = r.wins[0];
  assert.deepEqual(r.seen.through, [], 'setIgnoreMouseEvents has no forward on Linux');
  assert.deepEqual(r.seen.shapes, [[0x2a00007, []]], 'until the page says where it takes the mouse, every click goes to the apps below');
  const boxes = [[10, 20, 300, 200], [900, 500, 64, 64]];
  w.webContents.ons.emit('cockpit:touch', {}, [...boxes, 'x', [1, 2, 3], [1, 2, 3, NaN]]);
  w.webContents.ons.emit('cockpit:through', {}, false);
  assert.deepEqual(r.seen.through, []); assert.deepEqual(r.seen.shapes.at(-1), [0x2a00007, boxes]);
  w.emit('show'); assert.deepEqual(r.seen.shapes.at(-1), [0x2a00007, boxes], 'shown again, the orb can still be pressed');
  const n = r.seen.shapes.length; await later(650); assert.equal(r.seen.shapes.length, n + 1, 'and once more when its frame has been made');
  assert.deepEqual(r.seen.shapes.at(-1), [0x2a00007, boxes]); r.end();
  const win = rig({ platform: { os: 'windows' } }); await win.ui.set(true); win.wins[0].webContents.ons.emit('cockpit:touch', {}, boxes);
  assert.deepEqual([win.seen.through, win.seen.shapes], [[[true, { forward: true }]], []], 'Windows: unchanged'); win.end();
});

test('X11: when the X server will not take the rectangles the cockpit closes and the present interface comes back', async () => {
  for (const shape of [async () => { throw new Error('no SHAPE'); }, () => { throw new Error('shape.cjs is missing'); }]) {
    const r = rig({ shape }); await r.ui.set(true); await later(20);
    assert.deepEqual([r.wins.length, r.wins[0].dead, r.seen.main, r.ui.status().on, r.ui.status().error], [1, true, 1, false, 'mouse']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(r.dir, FILE_NAME), 'utf8')).on, false);
    r.ui.look(); await later(20); assert.equal(r.wins.length, 1, 'and it does not try again by itself'); r.end();
  }
});

test('X11: the screen behind the cards is looked at; under XWayland it is not, and the cockpit does not follow a mouse it cannot see', async () => {
  const a = rig(); await a.ui.set(true); await a.wins[0].webContents.handlers.get('cockpit:backdrop')({}, [[0, 0, 10, 10]]); assert.equal(a.seen.looked, 1); a.end();
  const b = rig({ platform: WAYLAND, ozone: 'x11', two: true }); b.state.mouse = { x: -50, y: 5 }; const s = await b.ui.set(true);
  assert.deepEqual([s.on, s.showing, b.wins.length], [true, true, 1]);
  assert.equal(await b.wins[0].webContents.handlers.get('cockpit:backdrop')({}, [[0, 0, 10, 10]]), null); assert.equal(b.seen.looked, 0);
  await later(1200); assert.equal(b.wins[0].o.x, 0, 'it stays on its monitor');
  assert.equal(await b.wins[0].webContents.handlers.get('cockpit:next-screen')(), 2); await later(250); assert.deepEqual([b.wins[0].o.x, b.wins[0].o.width], [-1280, 1280], 'the owner can still send it over');
  b.end();
});

test('a page lent to the cockpit: the window goes back to its place even when its buttons cannot be given back', () => {
  const home = { x: 50, y: 60, width: 1280, height: 820 }; const s = { bounds: { ...home }, top: false, min: [1100, 640], zoom: 1, shape: 0 };
  const w = Object.assign(new EventEmitter(), {
    isDestroyed: () => false, getMinimumSize: () => s.min, setMinimumSize: (a, b) => { s.min = [a, b]; }, getNormalBounds: () => ({ ...s.bounds }), getBounds: () => ({ ...s.bounds }), setBounds: (b) => { s.bounds = { ...b }; },
    isMaximized: () => false, maximize() {}, unmaximize() {}, hide() {}, show() {}, showInactive() {}, minimize() {}, restore() {}, isMinimized: () => false, focus() {}, moveTop() {}, setShape: () => { s.shape += 1; }, setAlwaysOnTop: (v) => { s.top = v; },
    webContents: { send() {}, setZoomFactor: (z) => { s.zoom = z; } },
  });
  const pages = createCockpitPages({ main: () => w, origin: () => ({ x: 0, y: 32 }), buttons: () => { throw new Error('setTitleBarOverlay is not a function'); }, later: (f) => f(), os: 'linux', log: quiet });
  pages.open('notes'); pages.place('notes', { x: 400, y: 200, width: 896, height: 600 });
  assert.deepEqual([s.bounds, s.top, s.zoom], [{ x: 400, y: 232, width: 896, height: 600 }, true, 0.8]);
  pages.release();
  assert.deepEqual([s.bounds, s.top, s.zoom, s.min, pages.lent()], [home, false, 1, [1100, 640], false]);
  assert.equal(s.shape, 0, 'the window is given a shape on Windows only');
});

test('a Linux package carries the cockpit: both builds run for dist:linux and dist:arch, and every part its window loads is built', () => {
  const root = path.join(__dirname, '../..'); const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  const pkg = JSON.parse(read('package.json'));
  for (const s of ['dist:linux', 'dist:arch']) assert.match(pkg.scripts[s], /^pnpm run ui:build && /, s);
  assert.match(pkg.scripts['ui:build'], /pnpm run cockpit:build/);
  assert.match(pkg.scripts['cockpit:build'], /src\/cockpit\/vite\.config\.mts.*src\/cockpit\/vite\.shell\.config\.mts/);
  assert.ok(pkg.dependencies.systeminformation, 'the readings need it at run time: it is left out of the bundle');
  const files = /\nfiles:\n((?:  .*\n)+)/.exec(read('electron-builder.yml').replace(/\r\n/g, '\n'))[1];
  assert.match(files, /- electron\/\*\*/); assert.match(files, /- dist\/\*\*/); assert.doesNotMatch(files, /!.*cockpit/);
  // Linux file names are exact: each name the window loads is an entry of the shell build, and each file one of them imports is there under that very name.
  const built = [.../const names = \[([^\]]+)\]/.exec(read('src/cockpit/vite.shell.config.mts'))[1].matchAll(/'(\w+)'/g)].map((m) => m[1]);
  const loaded = [...new Set([...read('electron/services/cockpit-ui.js').matchAll(/\bload\('(\w+)'\)/g)].map((m) => m[1]))];
  assert.ok(loaded.includes('shape') && loaded.length >= 6); for (const n of loaded) assert.ok(built.includes(n), n);
  const shell = path.join(root, 'src/cockpit/shell'); const there = fs.readdirSync(shell);
  for (const f of there.filter((n) => n.endsWith('.ts'))) for (const m of fs.readFileSync(path.join(shell, f), 'utf8').matchAll(/from '\.\/(\w+)'/g)) assert.ok(there.includes(`${m[1]}.ts`), `${f}: ./${m[1]}`);
  assert.equal(fs.existsSync(path.join(root, 'electron/cockpit-preload.js')), true);
  for (const f of ['AnekBangla.ttf', 'Orbitron.woff2', 'Oxanium.ttf']) assert.ok(fs.readdirSync(path.join(root, 'src/cockpit/page/src/fonts')).includes(f), f);
});
