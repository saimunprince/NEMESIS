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
const { cockpitWindowing, cockpitStartSwitches, startSwitches, restartOptions, switchGiven, isXWindow } = require('../../electron/platform/cockpit-window');
const { registerCockpitUi } = require('../../electron/main/ipc/cockpit-link-handlers');
const { describe } = require('../../electron/platform');

const quiet = { log() {}, warn() {} };
const later = (ms) => new Promise((r) => setTimeout(r, ms));
const X11 = { os: 'linux', sessionType: 'x11' };
const WAYLAND = { os: 'linux', sessionType: 'wayland' };
const COSMIC = { os: 'linux', sessionType: 'wayland', desktop: 'COSMIC' };
const GNOME = { os: 'linux', sessionType: 'wayland', desktop: 'ubuntu:GNOME' };

function rig({ platform = X11, ozone = '', env = {}, two = false, chosen = false, shape = async () => {}, sources = [], handle = 0x2a00007, above = async () => true, now = () => Date.now() } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-linux-')); const root = path.join(dir, 'dist');
  fs.mkdirSync(path.join(root, 'page'), { recursive: true }); fs.writeFileSync(path.join(root, 'page', 'index.html'), '');
  if (chosen) fs.writeFileSync(path.join(dir, FILE_NAME), JSON.stringify({ on: true }));
  const seen = { main: 0, away: 0, shapes: [], through: [], looked: 0, loaded: [], keys: new Map(), sent: [], above: [], cosmicKeys: [], hidden: 0, fronts: [] }; const state = { mouse: { x: 5, y: 5 } }; const wins = [];
  class Win extends EventEmitter {
    constructor(o) {
      super(); this.o = o; this.dead = false; this.visible = false; wins.push(this);
      const handlers = new Map(); const ons = new EventEmitter();
      this.webContents = Object.assign(new EventEmitter(), { handlers, ons, ipc: { handle: (c, f) => handlers.set(c, f), on: (c, f) => ons.on(c, f) }, session: { setPermissionRequestHandler() {} }, setWindowOpenHandler() {}, getURL: () => 'file:///page', send: (c, v) => { seen.sent.push([c, v]); }, reload() {} });
    }
    isDestroyed() { return this.dead; } isVisible() { return this.visible && !this.dead; } showInactive() { this.visible = true; this.emit('show'); } hide() { this.visible = false; seen.hidden += 1; }
    destroy() { this.dead = true; this.emit('closed'); } getBounds() { return this.o; } getContentBounds() { return this.o; }
    setBounds(b) { this.o = { ...this.o, ...b }; } setResizable() {} setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} setIgnoreMouseEvents(...a) { seen.through.push(a); }
    getNativeWindowHandle() { const b = Buffer.alloc(8); b.writeUInt32LE(handle, 0); return b; }
    async loadFile() { this.emit('ready-to-show'); }
  }
  // A top bar of 32 px, as GNOME has: the work area is the monitor without it.
  const display = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 32, width: 1920, height: 1048 } };
  const other = { id: 2, bounds: { x: -1280, y: 0, width: 1280, height: 720 }, workArea: { x: -1280, y: 0, width: 1280, height: 720 } };
  const screen = Object.assign(new EventEmitter(), { getAllDisplays: () => (two ? [display, other] : [display]), getPrimaryDisplay: () => display, getDisplayMatching: () => display, getCursorScreenPoint: () => state.mouse, getDisplayNearestPoint: (p) => (two && p.x < 0 ? other : display) });
  const ui = createCockpitUi({
    userDataDir: dir, root, log: quiet, now, platform, env, argv: ['jarvis', ...(ozone ? [`--ozone-platform=${ozone}`] : [])], mayShow: () => true, showMain: () => { seen.main += 1; }, awayMain: () => { seen.away += 1; },
    electron: {
      // As Electron 45 answers on Wayland: 'wayland', also when nobody gave the switch.
      app: { commandLine: { getSwitchValue: (n) => (n === 'ozone-platform' ? ozone || (platform.sessionType === 'wayland' ? 'wayland' : '') : '') } }, BrowserWindow: Win, screen, shell: { openExternal() {} }, systemPreferences: {},
      desktopCapturer: { getSources: async () => { seen.looked += 1; return sources; } },
      globalShortcut: { isRegistered: () => false, register: (k, f) => { seen.keys.set(k, f); return true; }, unregister: (k) => seen.keys.delete(k) },
    },
    link: { hold: async () => ({ url: 'ws://127.0.0.1:1', token: 't' }), release() {} },
    load: (n) => {
      seen.loaded.push(n);
      if (n === 'cosmic') return { above: (title) => { seen.above.push(title); return above(title); }, cosmicKeys: (d, press) => { seen.cosmicKeys.push([d, press]); }, fronts: (title, tell) => { seen.tell = tell; return { take: (name) => seen.fronts.push(name ? `take ${name}` : 'take'), back: () => seen.fronts.push('back'), end: () => seen.fronts.push('end') }; } };
      if (n === 'shape') return { touchable: (id, boxes) => { seen.shapes.push([id, boxes]); return shape(id, boxes); } }; return { stopHelper() {}, stopReader() {}, ringLuma: () => [0.5] };
    },
  });
  return { dir, ui, seen, state, wins, end() { ui.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('which sessions can give the cockpit its window, and how clicks pass through it', () => {
  const of = (platform, env, ozone = '') => cockpitWindowing({ desc: describe({ platform, env }), ozone, env });
  assert.deepEqual(of('win32', {}), { ok: true, reason: '', through: 'forward', pointer: true, backdrop: true, area: 'bounds', xwayland: false, restart: false, cosmic: false });
  assert.deepEqual(of('darwin', {}), { ok: true, reason: '', through: 'forward', pointer: true, backdrop: false, area: 'bounds', xwayland: false, restart: false, cosmic: false });
  assert.deepEqual(of('linux', { XDG_SESSION_TYPE: 'x11', DISPLAY: ':0' }), { ok: true, reason: '', through: 'x11-shape', pointer: true, backdrop: true, area: 'workArea', xwayland: false, restart: false, cosmic: false });
  // GNOME or COSMIC on Wayland, as the owner's PCs run: a process that is a Wayland client cannot show the cockpit, and could after a restart.
  const wayland = { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' };
  assert.deepEqual([of('linux', wayland).ok, of('linux', wayland).reason, of('linux', wayland).through, of('linux', wayland).restart], [false, 'wayland', 'none', true]);
  // The owner's own switch stands: a restart would change nothing.
  assert.deepEqual([of('linux', wayland, 'wayland').ok, of('linux', wayland, 'auto').ok, of('linux', wayland, 'wayland').restart, of('linux', wayland, 'auto').restart], [false, false, false, false]);
  // Started with --ozone-platform=x11: an X11 client under XWayland. The X11 way, without the pointer and without looking at the screen.
  assert.deepEqual(of('linux', wayland, 'x11'), { ok: true, reason: '', through: 'x11-shape', pointer: false, backdrop: false, area: 'workArea', xwayland: true, restart: false, cosmic: false });
  // The desktop's name comes from the resolver: COSMIC is asked itself for "above the others" and for the keys.
  assert.equal(describe({ platform: 'linux', env: { ...wayland, XDG_CURRENT_DESKTOP: 'COSMIC' } }).desktop, 'COSMIC');
  assert.equal(describe({ platform: 'win32', env: { XDG_CURRENT_DESKTOP: 'COSMIC' } }).desktop, '');
  assert.deepEqual([of('linux', { ...wayland, XDG_CURRENT_DESKTOP: 'COSMIC' }, 'x11').cosmic, of('linux', { ...wayland, XDG_CURRENT_DESKTOP: 'pop:COSMIC' }).cosmic, of('linux', { ...wayland, XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' }, 'x11').cosmic, of('win32', { XDG_CURRENT_DESKTOP: 'COSMIC' }).cosmic], [true, true, false, false]);
  assert.deepEqual([of('linux', {}).restart, of('linux', { XDG_SESSION_TYPE: 'tty' }).restart], [false, false]);
  // XDG_SESSION_TYPE=x11 set by hand in a Wayland session does the same to Electron: still XWayland.
  assert.equal(of('linux', { XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' }).xwayland, true);
  assert.deepEqual([of('linux', {}).ok, of('linux', {}).reason, of('linux', { XDG_SESSION_TYPE: 'tty' }).reason], [false, 'no-session', 'no-session']);
});

test('before ready: which switches the app starts with for the cockpit, on every system and session', () => {
  const sw = (platform, env, chosen, argv = ['/opt/Jarvis/jarvis']) => cockpitStartSwitches({ desc: describe({ platform, env }), chosen, argv });
  const wayland = { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' }; const x11 = { XDG_SESSION_TYPE: 'x11', DISPLAY: ':0' };
  const seeThrough = [['enable-transparent-visuals', ''], ['disable-gpu-vsync', '']];
  // Windows and macOS: never anything, chosen or not, whatever the environment says.
  for (const p of ['win32', 'darwin', 'freebsd']) for (const chosen of [true, false]) assert.deepEqual(sw(p, { ...wayland, XDG_CURRENT_DESKTOP: 'COSMIC' }, chosen), [], `${p} ${chosen}`);
  // Linux, the cockpit not chosen: the app starts exactly as it did before.
  assert.deepEqual([sw('linux', wayland, false), sw('linux', x11, false), sw('linux', wayland, undefined), sw('linux', wayland, 'yes')], [[], [], [], []]);
  // Linux X11, chosen: a window that can be seen through; it is an X11 client already.
  assert.deepEqual(sw('linux', x11, true), seeThrough);
  // Linux Wayland, chosen: the whole app as an X11 client, and the same two.
  assert.deepEqual(sw('linux', wayland, true), [['ozone-platform', 'x11'], ...seeThrough]);
  assert.deepEqual(sw('linux', { WAYLAND_DISPLAY: 'wayland-1' }, true)[0], ['ozone-platform', 'x11'], 'a Wayland session that only its socket tells of');
  // The owner's own switch stands, in either spelling and whatever it asks for.
  for (const own of [['--ozone-platform=wayland'], ['--ozone-platform', 'wayland'], ['--ozone-platform=x11'], ['--ozone-platform=auto'], ['--ozone-platform']]) assert.deepEqual(sw('linux', wayland, true, ['/opt/Jarvis/jarvis', '--hidden', ...own]), seeThrough, own.join(' '));
  assert.deepEqual(sw('linux', wayland, true, ['/opt/Jarvis/jarvis', '--ozone-platform-hint=auto', '--no-ozone-platform'])[0], ['ozone-platform', 'x11'], 'another switch is not that one');
  // No graphical session (a console, ssh): nothing.
  assert.deepEqual([sw('linux', {}, true), sw('linux', { XDG_SESSION_TYPE: 'tty' }, true)], [[], []]);
  assert.deepEqual([switchGiven(['a', '--ozone-platform=x11'], 'ozone-platform'), switchGiven(['a', '--ozone-platform', 'wayland'], 'ozone-platform'), switchGiven(['a', '--ozone-platform', '--other'], 'ozone-platform'), switchGiven(['a'], 'ozone-platform'), switchGiven(null, 'ozone-platform')], ['x11', 'wayland', '', null, null]);
});

test('a start from the icon on Wayland starts the app once more with the switch on the command line, once only, and nowhere else', () => {
  const { startAgain, AGAIN } = require('../../electron/platform/cockpit-window');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-again-')); const way = describe({ platform: 'linux', env: { XDG_SESSION_TYPE: 'wayland' } });
  const ask = (o) => startAgain({ userDataDir: dir, argv: ['/opt/Jarvis/jarvis', '--hidden'], desc: way, env: {}, ...o });
  assert.equal(ask(), null, 'the cockpit is not chosen: the app stays a Wayland client');
  fs.writeFileSync(path.join(dir, FILE_NAME), JSON.stringify({ on: true }));
  assert.deepEqual(ask().args, ['--hidden', '--ozone-platform=x11']);
  assert.deepEqual(ask({ env: { APPIMAGE: '/home/u/Jarvis.AppImage' } }), { args: ['--hidden', '--ozone-platform=x11'], execPath: '/home/u/Jarvis.AppImage' });
  assert.equal(ask({ argv: ['/opt/Jarvis/jarvis', '--ozone-platform=x11'] }), null, 'started with it: nothing more');
  assert.equal(ask({ argv: ['/opt/Jarvis/jarvis', '--ozone-platform=wayland'] }), null, "the owner's own switch stays");
  assert.equal(ask({ env: { [AGAIN]: '1' } }), null, 'once only');
  assert.equal(ask({ desc: describe({ platform: 'linux', env: { XDG_SESSION_TYPE: 'x11' } }) }), null);
  let reads = 0; const read = () => { reads += 1; return '{"on":true}'; };
  for (const platform of ['win32', 'darwin']) assert.equal(startAgain({ userDataDir: dir, argv: ['jarvis'], desc: describe({ platform, env: { XDG_SESSION_TYPE: 'wayland' } }), env: {}, read }), null);
  assert.equal(reads, 0, 'Windows and macOS: the file is not even opened');
  const main = fs.readFileSync(path.join(__dirname, '../../electron/main.js'), 'utf8');
  assert.match(main, /const again = SMOKE \? null : cw\.startAgain\(/, 'never in a smoke run');
  assert.ok(main.indexOf('cw.startAgain(') < main.indexOf('requestSingleInstanceLock'), 'before the app takes its single place');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('before ready: the choice is read from the profile folder on Linux only, and a missing or broken file means not chosen', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-start-')); const linux = describe({ platform: 'linux', env: { XDG_SESSION_TYPE: 'wayland' } });
  let reads = 0; const read = (...a) => { reads += 1; return fs.readFileSync(...a); };
  assert.deepEqual(startSwitches({ userDataDir: dir, argv: ['jarvis'], desc: linux, read }), [], 'first run: no file');
  fs.writeFileSync(path.join(dir, FILE_NAME), '{broken'); assert.deepEqual(startSwitches({ userDataDir: dir, argv: ['jarvis'], desc: linux, read }), []);
  fs.writeFileSync(path.join(dir, FILE_NAME), JSON.stringify({ on: false })); assert.deepEqual(startSwitches({ userDataDir: dir, argv: ['jarvis'], desc: linux, read }), []);
  fs.writeFileSync(path.join(dir, FILE_NAME), JSON.stringify({ on: 'true' })); assert.deepEqual(startSwitches({ userDataDir: dir, argv: ['jarvis'], desc: linux, read }), []);
  fs.writeFileSync(path.join(dir, FILE_NAME), JSON.stringify({ on: true, displayId: 3 }));
  assert.deepEqual(startSwitches({ userDataDir: dir, argv: ['jarvis'], desc: linux, read }).map((s) => s[0]), ['ozone-platform', 'enable-transparent-visuals', 'disable-gpu-vsync']);
  assert.equal(reads, 5); reads = 0;
  for (const platform of ['win32', 'darwin']) assert.deepEqual(startSwitches({ userDataDir: dir, argv: ['jarvis'], desc: describe({ platform, env: { XDG_SESSION_TYPE: 'wayland' } }), read }), []);
  assert.equal(reads, 0, 'Windows and macOS: the file is not even opened');
  assert.deepEqual(startSwitches({ userDataDir: dir }), startSwitches({ userDataDir: dir, argv: process.argv, desc: describe() }), 'and on this PC, as the app itself calls it');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Restart now: the switch goes on the command line itself, an AppImage starts from its own file, and elsewhere nothing is added', () => {
  const wayland = describe({ platform: 'linux', env: { XDG_SESSION_TYPE: 'wayland' } }); const argv = ['/opt/Jarvis/jarvis', '--hidden'];
  assert.deepEqual(restartOptions({ desc: wayland, argv, chosen: true, env: {} }), { args: ['--hidden', '--ozone-platform=x11'] });
  assert.deepEqual(restartOptions({ desc: wayland, argv: [...argv, '--ozone-platform=wayland'], chosen: true, env: {} }), {}, 'the owner\'s own switch is not doubled');
  assert.deepEqual(restartOptions({ desc: wayland, argv, chosen: true, env: { APPIMAGE: '/home/o/Jarvis.AppImage' } }), { args: ['--hidden', '--ozone-platform=x11'], execPath: '/home/o/Jarvis.AppImage' });
  assert.deepEqual(restartOptions({ desc: X11, argv, chosen: true, env: {} }), {});
  for (const platform of ['win32', 'darwin']) assert.deepEqual(restartOptions({ desc: describe({ platform, env: {} }), argv, chosen: true, env: { APPIMAGE: 'x' } }), {});
});

test('electron/main.js: the switches are appended before ready from the platform layer, and Restart now never runs in a smoke run', () => {
  const main = fs.readFileSync(path.join(__dirname, '../../electron/main.js'), 'utf8');
  const at = main.indexOf("require('./platform/cockpit-window').startSwitches({ userDataDir: USER_DATA, argv: process.argv })");
  assert.ok(at > main.indexOf("app.setPath('userData', target)"), 'after the profile folder is known');
  assert.ok(at > 0 && at < main.indexOf('app.whenReady()'), 'before ready');
  assert.match(main, /restart: \(\) => \{ if \(SMOKE\) return; app\.relaunch\(require\('\.\/platform\/cockpit-window'\)\.restartOptions\(\{ chosen: true \}\)\); app\.quit\(\); \}/);
  assert.doesNotMatch(main, /appendSwitch\('ozone-platform/, 'which switches, and when, is the platform layer\'s to say');
});

test('Wayland: chosen, the choice is saved and a restart is asked for; nothing opens in this run, and the present interface is left alone', async () => {
  const r = rig({ platform: GNOME }); assert.deepEqual(r.ui.status(), { ok: true, on: false, available: true, showing: false, error: '', reason: 'wayland', needsRestart: false, cosmic: false });
  assert.equal(r.ui.mayRestart(), false);
  const s = await r.ui.set(true);
  assert.deepEqual(s, { ok: true, on: true, available: true, showing: false, error: '', reason: 'wayland', needsRestart: true, cosmic: false, restart: true });
  assert.deepEqual([r.wins.length, r.seen.away, r.seen.main, r.seen.keys.size, r.seen.loaded.length], [0, 0, 0, 0, 0]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(r.dir, FILE_NAME), 'utf8')).on, true, 'the next start reads it');
  r.ui.begin(); r.ui.look(); await later(30); assert.equal(r.wins.length, 0, 'and still nothing opens');
  assert.deepEqual([r.ui.status().needsRestart, r.ui.mayRestart()], [true, true]);
  // Turned off again in the same run: only the choice goes.
  const off = await r.ui.set(false);
  assert.deepEqual([off.ok, off.on, off.needsRestart, off.restart, r.seen.main, r.ui.mayRestart()], [true, false, false, false, 0, false]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(r.dir, FILE_NAME), 'utf8')).on, false); r.end();
});

test('Wayland: the gates stay: locked it is refused, a profile without the cockpit says so, and the owner\'s own Wayland switch is not argued with', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-linux-')); let may = false;
  const ui = createCockpitUi({ userDataDir: dir, root: path.join(dir, 'none'), log: quiet, platform: GNOME, env: {}, mayShow: () => may, electron: { app: { commandLine: { getSwitchValue: () => '' } } }, link: {} });
  assert.deepEqual(await ui.set(true), { ok: false, code: 'locked' }); may = true;
  assert.deepEqual(await ui.set(true), { ok: false, code: 'not_built' }); assert.deepEqual([ui.status().available, ui.status().needsRestart], [false, false]);
  assert.equal(fs.existsSync(path.join(dir, FILE_NAME)), false); fs.rmSync(dir, { recursive: true, force: true });
  const r = rig({ platform: GNOME, ozone: 'wayland' }); const s = await r.ui.set(true);
  assert.deepEqual([s.ok, s.code, s.reason], [false, 'unsupported', 'wayland']);
  assert.deepEqual(r.ui.status(), { ok: true, on: false, available: false, showing: false, error: '', reason: 'wayland', needsRestart: false, cosmic: false });
  assert.equal(fs.existsSync(path.join(r.dir, FILE_NAME)), false, 'nothing is written down'); r.end();
});

test('Wayland: a choice made earlier opens nothing in a Wayland client, waits for a restart, and is still there afterwards', async () => {
  const r = rig({ platform: WAYLAND, chosen: true }); r.ui.begin(); r.ui.look(); await later(30);
  assert.deepEqual([r.wins.length, r.seen.away, r.ui.status().on, r.ui.status().showing, r.ui.status().needsRestart], [0, 0, true, false, true]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(r.dir, FILE_NAME), 'utf8')).on, true); r.end();
  const x = rig({ platform: X11, chosen: true }); x.ui.begin(); await later(30); assert.deepEqual([x.wins.length, x.ui.status().on, x.ui.status().needsRestart], [1, true, false]); x.end();
});

test('Wayland, after the restart (an X11 client under XWayland): it opens by itself with the X input shape, on the work area', async () => {
  const r = rig({ platform: GNOME, ozone: 'x11', chosen: true, env: { WAYLAND_DISPLAY: 'wayland-0' } }); r.ui.begin(); await later(30);
  assert.deepEqual([r.wins.length, r.seen.away], [1, 1]); const o = r.wins[0].o;
  assert.deepEqual([o.x, o.y, o.width, o.height, o.title], [0, 32, 1920, 1048, 'Cockpit']);
  assert.deepEqual(r.seen.shapes[0], [0x2a00007, []]); assert.deepEqual(r.seen.through, []);
  assert.deepEqual(r.ui.status(), { ok: true, on: true, available: true, showing: true, error: '', reason: '', needsRestart: false, cosmic: false });
  assert.deepEqual([r.seen.loaded.includes('cosmic'), r.seen.above.length, r.seen.cosmicKeys.length], [false, 0, 0], 'GNOME: nothing of COSMIC\'s');
  assert.equal(r.seen.keys.has('Control+Alt+H'), true, 'its keys are asked of the X server, as before'); r.end();
});

test('a process that was to be an X11 client and is not: the cockpit closes before its window takes every click', async () => {
  assert.deepEqual([isXWindow(0x2a00007), isXWindow(0x200000), isXWindow(1), isXWindow(7), isXWindow(0), isXWindow(NaN)], [true, true, false, false, false, false]);
  const r = rig({ platform: GNOME, ozone: 'x11', chosen: true, handle: 3 }); r.ui.begin(); await later(30);
  assert.deepEqual([r.wins.length, r.wins[0].dead, r.seen.shapes.length, r.seen.main, r.ui.status().on, r.ui.status().error], [1, true, 0, 1, false, 'mouse']); r.end();
});

test('Restart now (cockpit-ui:restart): only for a cockpit that waits for a restart, and not while locked', async () => {
  const wire = (ui) => { const h = new Map(); let n = 0; registerCockpitUi({ ui, restart: () => { n += 1; }, ipcMain: { handle: (c, f) => h.set(c, f) } }); return { ask: () => h.get('cockpit-ui:restart')({}), n: () => n }; };
  const r = rig({ platform: GNOME }); const a = wire(r.ui);
  assert.deepEqual([await a.ask(), a.n()], [{ ok: false, code: 'not_needed' }, 0]);
  await r.ui.set(true); assert.deepEqual([await a.ask(), a.n()], [{ ok: true }, 1]);
  await r.ui.set(false); assert.deepEqual([await a.ask(), a.n()], [{ ok: false, code: 'not_needed' }, 1]); r.end();
  for (const platform of [X11, { os: 'windows' }, { os: 'macos' }]) { const x = rig({ platform }); const b = wire(x.ui); await x.ui.set(true); assert.deepEqual([await b.ask(), b.n()], [{ ok: false, code: 'not_needed' }, 0], platform.os); x.end(); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-linux-')); fs.mkdirSync(path.join(dir, 'dist', 'page'), { recursive: true }); fs.writeFileSync(path.join(dir, 'dist', 'page', 'index.html'), ''); fs.writeFileSync(path.join(dir, FILE_NAME), JSON.stringify({ on: true }));
  const locked = createCockpitUi({ userDataDir: dir, root: path.join(dir, 'dist'), log: quiet, platform: GNOME, env: {}, mayShow: () => false, electron: { app: { commandLine: { getSwitchValue: () => '' } } }, link: {} });
  const c = wire(locked); assert.deepEqual([locked.status().needsRestart, await c.ask(), c.n()], [true, { ok: false, code: 'not_needed' }, 0]); fs.rmSync(dir, { recursive: true, force: true });
});

test('COSMIC, after the restart: kept above the others through COSMIC, its place given back, and the keys taken through COSMIC once', async () => {
  // What COSMIC does to a window it puts above the rest: it makes it as big as the screen.
  const r = rig({ platform: COSMIC, ozone: 'x11', chosen: true, above: async () => { r.wins[0].setBounds({ x: 0, y: 0, width: 1920, height: 1080 }); return true; } });
  assert.equal(r.ui.status().cosmic, true); r.ui.begin(); await later(30);
  assert.deepEqual([r.wins.length, r.wins[0].o.title], [1, 'Cockpit overlay']); const w = r.wins[0];
  assert.equal(r.seen.cosmicKeys.length, 1); assert.equal(r.seen.cosmicKeys[0][0], path.join(r.dir, 'cockpit')); assert.equal(fs.existsSync(path.join(r.dir, 'cockpit')), true);
  await later(200); assert.deepEqual(r.seen.above, ['Cockpit overlay']); assert.equal(w.o.height, 1080);
  await later(400); assert.deepEqual([w.o.x, w.o.y, w.o.width, w.o.height], [0, 32, 1920, 1048], 'and it has its place beside the panel again');
  // The keys: a word from COSMIC goes the same way as a key from the X server, and the same key coming both ways counts once.
  const press = r.seen.cosmicKeys[0][1]; const words = () => r.seen.sent.filter(([c]) => c === 'cockpit:hotkey').map(([, v]) => v);
  press('talk'); assert.deepEqual(words(), ['talk']); r.seen.keys.get('Control+Alt+V')(); assert.deepEqual(words(), ['talk'], 'once');
  press('hud'); assert.deepEqual(words(), ['talk', 'hud']); await later(300); press('hud'); assert.deepEqual(words(), ['talk', 'hud', 'hud']);
  // Closed and opened again in the same run: the shortcuts file is not gone through a second time, and a press with no cockpit does nothing.
  await r.ui.set(false); press('talk'); assert.deepEqual(words(), ['talk', 'hud', 'hud']);
  await r.ui.set(true); await later(20); assert.deepEqual([r.wins.length, r.seen.cosmicKeys.length], [2, 1]); r.end();
});

test('COSMIC makes room for its panel only after a while (a busy PC): the cockpit keeps that size, not the whole screen', async () => {
  const r = rig({ platform: COSMIC, ozone: 'x11', above: async () => { r.wins[0].setBounds({ y: 0, height: 1080 }); return true; } });
  await r.ui.set(true); const w = r.wins[0]; w.setBounds({ y: 0, height: 1080 }); setTimeout(() => w.setBounds({ height: 1024 }), 350);
  await later(1100); assert.deepEqual([r.seen.above.length, w.o.height], [1, 1024]); r.end();
});

test('COSMIC: when the work area changes the window is hidden, fitted and shown anew, and put above the others again', async () => {
  const r = rig({ platform: COSMIC, ozone: 'x11', two: true }); await r.ui.set(true); await later(600); const w = r.wins[0];
  assert.deepEqual([r.seen.above.length, r.seen.hidden], [1, 0]);
  assert.equal(await w.webContents.handlers.get('cockpit:next-screen')(), 2); await later(250);
  assert.deepEqual([r.seen.hidden, w.o.x, w.o.width, w.visible], [1, -1280, 1280, true]);
  await later(1300); assert.equal(r.seen.above.length, 2); r.end();
  // COSMIC does not know the window yet: asked a few times, then left as it is.
  const slow = rig({ platform: COSMIC, ozone: 'x11', above: async () => false }); await slow.ui.set(true); await later(1300);
  assert.ok(slow.seen.above.length >= 2 && slow.seen.above.length <= 6); assert.equal(slow.ui.status().showing, true); slow.end();
  const broken = rig({ platform: COSMIC, ozone: 'x11', above: async () => { throw new Error('no socket'); } }); await broken.ui.set(true); await later(400);
  assert.deepEqual([broken.seen.above.length, broken.ui.status().showing, broken.ui.status().on], [1, true, true], 'the cockpit stays; it is only not above the rest'); broken.end();
});

test('COSMIC: the open cockpit has the keyboard and gives it back, and becomes the orb when another program comes in front', async () => {
  let t = 1e6; const r = rig({ platform: COSMIC, ozone: 'x11', now: () => t }); await r.ui.set(true); await later(20); const w = r.wins[0]; const e = { sender: w.webContents, senderFrame: w.webContents.mainFrame };
  Object.assign(w, { setFocusable() {}, setSkipTaskbar() {}, focus() {}, blur() {} }); const words = () => r.seen.sent.filter(([c]) => c === 'cockpit:hotkey').map(([, v]) => v); const say = (c, v) => w.webContents.ons.emit(c, e, v);
  r.seen.tell(); assert.deepEqual(words(), [], 'only the orb: nothing to do');
  say('cockpit:focus', true); say('cockpit:focus', false); assert.deepEqual(r.seen.fronts, ['take', 'back'], 'the orb: the keyboard for the line, and back');
  say('cockpit:front', true); say('cockpit:focus', true); say('cockpit:focus', false); assert.deepEqual(r.seen.fronts.slice(2), ['take', 'take'], 'open it keeps the keyboard');
  r.seen.tell(); assert.deepEqual(words(), ['hud.off']);
  // A page of Jarvis's own goes: what COSMIC puts in front for a moment is not the owner's doing.
  const page = { isDestroyed: () => false, isVisible: () => true, getTitle: () => 'Jarvis', getBounds: () => ({ x: 517, y: 128, width: 887, height: 594 }) };
  assert.equal(r.ui.gone(page, false), true); r.seen.tell(); assert.deepEqual(words(), ['hud.off']); t += 800; r.seen.tell(); assert.deepEqual(words(), ['hud.off', 'hud.off']);
  say('cockpit:front', false); assert.equal(r.seen.fronts.at(-1), 'back'); await r.ui.set(false); assert.equal(r.seen.fronts.at(-1), 'end'); r.end();
});

test('COSMIC: a page of Jarvis\'s own is put over the cockpit, which is told where it stands', async () => {
  const r = rig({ platform: COSMIC, ozone: 'x11' }); await r.ui.set(true); await later(600); r.seen.above.length = 0; const shown = [];
  const w = { x: 320, isDestroyed: () => false, isVisible: () => true, getTitle: () => 'Jarvis', hide: () => shown.push('hide'), showInactive() { shown.push('show'); w.x = 517; }, getBounds: () => ({ x: w.x, y: 128, width: 887, height: 594 }) };
  assert.deepEqual(await r.ui.over(w, true), { x: 517, y: 128, width: 887, height: 594 }); assert.deepEqual(shown, ['hide', 'show'], 'at the left edge it had: opened anew, in the middle');
  assert.ok(r.seen.above.length >= 2 && r.seen.above.every((n) => n === 'Jarvis')); assert.equal(r.seen.fronts.at(-1), 'take Jarvis'); assert.deepEqual(r.seen.sent.filter(([c]) => c === 'cockpit:seat').at(-1)[1], { x: 517, y: 96 }); r.end();
  const gnome = rig({ platform: GNOME, ozone: 'x11' }); await gnome.ui.set(true); await later(20); assert.equal(await gnome.ui.over(w, true), null); assert.equal(gnome.ui.gone(w, true), false); gnome.end();
});

// The stand-in for COSMIC listens on a Unix socket, which Windows does not have; COSMIC itself is a Linux desktop.
test('COSMIC\'s own words: who is in front, the keyboard taken and given back, over a real socket', { skip: process.platform === 'win32' && 'needs a Unix socket; COSMIC is a Linux desktop' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cosmic-front-')); const mod = path.join(dir, 'cosmic.mjs'); fs.writeFileSync(mod, require('node:module').stripTypeScriptTypes(fs.readFileSync(path.join(__dirname, '../../src/cockpit/shell/cosmic.ts'), 'utf8')));
  const { fronts, wire } = await import(require('node:url').pathToFileURL(mod).href); const env = { ...process.env }; const asked = []; let to;
  const names = ['wl_seat', 'zcosmic_toplevel_manager_v1', 'zcosmic_toplevel_info_v1', 'ext_foreign_toplevel_list_v1']; const ids = {}; const wins = [['code', 'Editor'], ['jarvis', 'Cockpit overlay'], ['jarvis', 'Jarvis']]; const handles = [];
  const state = (h, on) => { const b = Buffer.from(wire(h, 8, on ? 4 : 0, ...(on ? [2] : []))); return b; }; const front = (i) => { to.write(Buffer.concat([...handles.map((h, n) => state(h, n === i)), wire(ids.zcosmic_toplevel_info_v1, 2)])); };
  const server = require('node:net').createServer((s) => { to = s; let got = Buffer.alloc(0); s.on('error', () => {}); s.on('data', (d) => {
    got = Buffer.concat([got, d]);
    while (got.length >= 8 && got.length >= got.readUInt16LE(6)) {
      const obj = got.readUInt32LE(0); const op = got.readUInt16LE(4); const n = got.readUInt16LE(6); const m = Buffer.from(got.subarray(8, n)); got = got.subarray(n);
      if (obj === 1 && op === 0) s.write(Buffer.concat([...names.map((x, i) => wire(2, 0, i + 1, x, 3)), wire(m.readUInt32LE(0), 0, 0)]));
      else if (obj === 2) { const name = names[m.readUInt32LE(0) - 1]; ids[name] = m.readUInt32LE(m.length - 4); if (name === names[3]) wins.forEach(([app, title], i) => s.write(Buffer.concat([wire(ids[name], 0, 0xff000001 + i), wire(0xff000001 + i, 2, title), wire(0xff000001 + i, 3, app)]))); }
      else if (obj === ids.zcosmic_toplevel_info_v1 && op === 1) { handles.push(m.readUInt32LE(0)); if (handles.length === wins.length) front(0); }
      else if (obj === ids.zcosmic_toplevel_manager_v1 && op === 2) { const i = handles.indexOf(m.readUInt32LE(0)); asked.push(wins[i][1]); front(i); }
    }
  }); });
  await new Promise((done) => server.listen(path.join(dir, 'wl'), done)); let told = 0;
  try {
    Object.assign(process.env, { XDG_RUNTIME_DIR: dir, WAYLAND_DISPLAY: 'wl' }); const f = fronts('Cockpit overlay', () => { told += 1; }); await later(60);
    assert.equal(told, 0, 'what was in front before is no news'); f.take(); await later(30); f.take('Jarvis'); await later(30); assert.deepEqual([asked, told], [['Cockpit overlay', 'Jarvis'], 0], 'its own windows are no other program');
    front(0); await later(30); assert.equal(told, 1, 'the owner pressed the editor'); f.take(); await later(30); f.back(); await later(30); assert.deepEqual([asked.at(-1), told], ['Editor', 1], 'handed back: not the owner\'s press');
    const all = f.all(); assert.deepEqual(all.map((x) => [x.app, x.title, x.front]), [['code', 'Editor', true], ['jarvis', 'Jarvis', false]], 'Open windows: all but the cockpit itself');
    assert.equal(f.show(Number(all[1].id)), true); await later(30); assert.equal(asked.at(-1), 'Jarvis'); assert.equal(f.show(999), false); f.end(); await later(20); assert.equal(f.all(), null);
  } finally { process.env.XDG_RUNTIME_DIR = env.XDG_RUNTIME_DIR; process.env.WAYLAND_DISPLAY = env.WAYLAND_DISPLAY; if (env.XDG_RUNTIME_DIR === undefined) delete process.env.XDG_RUNTIME_DIR; if (env.WAYLAND_DISPLAY === undefined) delete process.env.WAYLAND_DISPLAY; server.close(); to?.destroy(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('COSMIC: nothing of it before the cockpit is chosen, in a Wayland client, or on any other system', async () => {
  const off = rig({ platform: COSMIC, ozone: 'x11' }); off.ui.begin(); off.ui.look(); await later(30);
  assert.deepEqual([off.wins.length, off.seen.loaded.includes('cosmic'), off.seen.cosmicKeys.length, off.seen.above.length], [0, false, 0, 0], 'not chosen: COSMIC\'s shortcuts are not touched'); off.end();
  const waiting = rig({ platform: COSMIC }); const s = await waiting.ui.set(true); await later(30);
  assert.deepEqual([s.restart, s.cosmic, waiting.seen.loaded.includes('cosmic'), waiting.seen.cosmicKeys.length], [true, true, false, 0], 'chosen but not restarted: not yet'); waiting.end();
  for (const platform of [{ os: 'windows', desktop: 'COSMIC' }, { os: 'macos', desktop: 'COSMIC' }, X11, GNOME]) {
    const x = rig({ platform, ozone: 'x11' }); await x.ui.set(true); await later(250);
    assert.deepEqual([x.wins.length, x.wins[0].o.title, x.seen.loaded.includes('cosmic'), x.seen.cosmicKeys.length, x.seen.above.length, x.ui.status().cosmic, x.ui.status().needsRestart], [1, 'Cockpit', false, 0, 0, false, false], platform.os); x.end();
  }
});

test('the imported COSMIC helper: no key says yes, and the key file and the texts in COSMIC\'s list are the cockpit\'s own', () => {
  const s = fs.readFileSync(path.join(__dirname, '../../src/cockpit/shell/cosmic.ts'), 'utf8');
  const keys = /COSMIC_KEYS[^=]*=\s*(\[\[.*?\]\]);/.exec(s)[1];
  assert.doesNotMatch(keys, /approve|allow|yes|'y'/i); assert.match(keys, /'decline'/);
  assert.match(s, /description: Some\("Cockpit: \$\{what\}"\)/); assert.match(s, /\$XDG_RUNTIME_DIR\/cockpit\.key/); assert.match(s, /own \+ '\.before-cockpit'/);
  assert.doesNotMatch(s, /jarvis/i, 'the assistant\'s name is the customer\'s to change');
  // Every word COSMIC can send is one the X server's keys send too: no new way in.
  const ui = fs.readFileSync(path.join(__dirname, '../../electron/services/cockpit-ui.js'), 'utf8');
  for (const m of keys.matchAll(/, '([\w.]+)'\]/g)) assert.ok(ui.includes(`'${m[1]}'`), m[1]);
  assert.match(fs.readFileSync(path.join(__dirname, '../../tools/import-cockpit.js'), 'utf8'), /'landed', 'cosmic'\]/);
});

test('COSMIC: keys an earlier program left in the list, with the same words in a file of its own, open the cockpit too', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cosmic-keys-')); const list = path.join(dir, 'cosmic/com.system76.CosmicSettings.Shortcuts/v1/custom'); fs.mkdirSync(path.dirname(list), { recursive: true });
  const old = '{\n    (\n        modifiers: [\n            Ctrl,\n            Alt,\n        ],\n        key: "h",\n    ): Spawn("echo hud > \\"$XDG_RUNTIME_DIR/older.key\\""),\n    (modifiers: [Super], key: "b"): Spawn("echo reboot > \\"$XDG_RUNTIME_DIR/other.key\\""),\n}'; fs.writeFileSync(list, old); fs.writeFileSync(path.join(dir, 'cosmic-keys'), '');
  const mod = path.join(dir, 'cosmic.mjs'); fs.writeFileSync(mod, require('node:module').stripTypeScriptTypes(fs.readFileSync(path.join(__dirname, '../../src/cockpit/shell/cosmic.ts'), 'utf8')));
  const { cosmicKeys } = await import(require('node:url').pathToFileURL(mod).href); const env = { ...process.env };
  const watch = fs.watch; const open = []; fs.watch = (...a) => { const w = watch(...a); open.push(w); return w; };
  t.after(() => { for (const w of open) w.close(); fs.watch = watch; process.env = env; fs.rmSync(dir, { recursive: true, force: true }); });
  Object.assign(process.env, { XDG_RUNTIME_DIR: dir, XDG_CONFIG_HOME: dir, XDG_CURRENT_DESKTOP: 'COSMIC' }); const got = [];
  cosmicKeys(dir, (w) => got.push(w)); await later(50);
  assert.equal(fs.existsSync(path.join(dir, 'other.key')), false, 'a file with other words is nobody\'s business here');
  fs.writeFileSync(path.join(dir, 'older.key'), 'hud\n'); for (let i = 0; i < 40 && !got.length; i++) await later(25); assert.deepEqual([...new Set(got)], ['hud']);
  fs.writeFileSync(path.join(dir, 'older.key'), 'approve\n'); await later(150); assert.deepEqual([...new Set(got)], ['hud'], 'no key says yes');
  assert.equal(fs.readFileSync(list, 'utf8'), old, 'the owner\'s list is not changed');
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
    isMaximized: () => false, maximize() {}, unmaximize() {}, hide() { s.shown = false; }, show() { s.shown = true; }, showInactive() { s.shown = true; }, isVisible: () => Boolean(s.shown), minimize() {}, restore() {}, isMinimized: () => false, focus() {}, moveTop() {}, setShape: () => { s.shape += 1; }, setAlwaysOnTop: (v) => { s.top = v; },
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

test('Linux: a minimised window is restored before it is hidden, and a page takes the focus when it first shows, so it is not stacked under the cockpit; moving the card does not take it again', () => {
  const s = { bounds: { x: 0, y: 0, width: 1280, height: 820 }, shown: true, min: true, calls: [] };
  const w = Object.assign(new EventEmitter(), {
    isDestroyed: () => false, getMinimumSize: () => [1100, 640], setMinimumSize() {}, getNormalBounds: () => ({ ...s.bounds }), getBounds: () => ({ ...s.bounds }), setBounds: (b) => { s.bounds = { ...b }; },
    isMaximized: () => false, maximize() {}, unmaximize() {}, minimize() {}, restore() { s.min = false; s.calls.push('restore'); }, isMinimized: () => s.min, focus() {}, moveTop() {}, setShape() {}, setAlwaysOnTop() {},
    hide() { s.shown = false; s.calls.push('hide'); }, show() { s.shown = true; s.calls.push('show'); }, showInactive() { s.shown = true; s.calls.push('showInactive'); }, isVisible: () => s.shown,
    webContents: { send() {}, setZoomFactor() {} },
  });
  const pages = createCockpitPages({ main: () => w, origin: () => ({ x: 0, y: 0 }), buttons: () => {}, later: (f) => f(), os: 'linux', log: quiet });
  pages.open('notes');
  pages.place('notes', { x: 400, y: 200, width: 896, height: 600 });
  pages.place('notes', { x: 420, y: 210, width: 896, height: 600 });
  // Minimised at start: restored while still mapped, then hidden; shown with the focus once.
  assert.deepEqual(s.calls, ['restore', 'hide', 'show', 'showInactive']);
});
