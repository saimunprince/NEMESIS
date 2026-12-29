'use strict';
// The cockpit as the second interface (electron/services/cockpit-ui.js): off by default, never on the screen while locked, one way back.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createCockpitUi, FILE_NAME } = require('../../electron/services/cockpit-ui');

const quiet = { log() {}, warn() {} };
const later = (ms) => new Promise((r) => setTimeout(r, ms));

function rig({ built = true, hands = () => null, refused = () => null, link = { url: 'ws://127.0.0.1:1', token: 't' } } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-ui-')); const root = path.join(dir, 'dist');
  if (built) { fs.mkdirSync(path.join(root, 'page'), { recursive: true }); fs.writeFileSync(path.join(root, 'page', 'index.html'), ''); }
  const seen = { main: 0, away: 0, held: 0, released: 0, opened: [], loaded: [], keys: new Map(), did: [], logged: [] }; const state = { may: true }; const wins = [];
  class Win extends EventEmitter {
    constructor(o) {
      super(); this.o = o; this.dead = false; this.visible = false; wins.push(this);
      const handlers = new Map(); const ons = new EventEmitter();
      this.webContents = Object.assign(new EventEmitter(), { handlers, ons, ipc: { handle: (c, f) => handlers.set(c, f), on: (c, f) => ons.on(c, f) }, session: { setPermissionRequestHandler: (f) => { this.permission = f; } }, setWindowOpenHandler: (f) => { this.popup = f; }, getURL: () => 'file:///page', send: (c, v) => { seen.sent = [c, v]; }, reload: () => { this.reloads = (this.reloads || 0) + 1; } });
    }
    isDestroyed() { return this.dead; } isVisible() { return this.visible && !this.dead; } showInactive() { this.visible = true; }
    destroy() { this.dead = true; this.emit('closed'); } getBounds() { return this.o; } getContentBounds() { return this.o; }
    setBounds() {} setResizable() {} setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} setIgnoreMouseEvents() {}
    async loadFile() { this.emit('ready-to-show'); }
  }
  const display = { id: 1, bounds: { x: 0, y: 0, width: 100, height: 100 }, workArea: { x: 0, y: 0, width: 100, height: 90 } };
  const screen = Object.assign(new EventEmitter(), { getAllDisplays: () => [display], getPrimaryDisplay: () => display, getDisplayMatching: () => display });
  const ui = createCockpitUi({
    userDataDir: dir, root, log: quiet, platform: { os: 'windows' }, mayShow: () => state.may, showMain: () => { seen.main += 1; }, awayMain: () => { seen.away += 1; },
    electron: { BrowserWindow: Win, screen, shell: { openExternal: (u) => { seen.opened.push(u); } }, desktopCapturer: {}, systemPreferences: {}, globalShortcut: { isRegistered: (k) => k === 'Control+Alt+Space', register: (k, f) => { seen.keys.set(k, f); return true; }, unregister: (k) => seen.keys.delete(k) } },
    link: { hold: async () => { seen.held += 1; return link; }, release: () => { seen.released += 1; } },
    syntheticAge: () => hands(), refused, record: (_k, f) => seen.logged.push(f),
    load: (n) => { seen.loaded.push(n); return { Pc: class { constructor() { this.on = new Set(); } allowed(r) { return this.on.has(r); } allow(r, v) { if (v) this.on.add(r); else this.on.delete(r); return v; } async do(r, w, a) { if (!this.on.has(r)) return { off: true }; seen.did.push([r, w, a]); return { ok: true }; } stop() {} }, stopHelper() {}, read: () => ({ cpu: 0.5 }), live: async (t) => ({ topic: t }), stopReader() {} }; },
  });
  return { dir, ui, seen, state, wins, end() { ui.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('off by default: nothing opens, and the present interface is left alone', async () => {
  const r = rig(); r.ui.begin(); await later(20);
  assert.deepEqual([r.ui.status().on, r.wins.length, r.seen.away, r.seen.held], [false, 0, 0, 0]); r.end();
});

test('chosen: it opens over the screen, the main window steps aside, and the choice is kept', async () => {
  const r = rig(); const s = await r.ui.set(true);
  assert.deepEqual([s.on, s.showing, r.seen.away, r.wins.length], [true, true, 1, 1]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(r.dir, FILE_NAME), 'utf8')).on, true);
  assert.deepEqual([r.wins[0].o.width, r.wins[0].o.height], [100, 100], 'the whole monitor, also under the taskbar');
  const p = r.wins[0].o.webPreferences;
  assert.deepEqual([p.contextIsolation, p.nodeIntegration, p.sandbox, p.webviewTag], [true, false, true, false]); r.end();
});

test('locked or signed out: refused, taken off the screen, and back afterwards without a second window', async () => {
  const r = rig(); r.state.may = false; assert.equal((await r.ui.set(true)).code, 'locked'); assert.equal(r.wins.length, 0);
  r.state.may = true; await r.ui.set(true); r.state.may = false; r.ui.look();
  assert.equal(r.wins[0].dead, true); assert.equal(r.ui.status().on, true); assert.equal(r.seen.released >= 1, true); assert.equal(r.seen.main, 0);
  r.state.may = true; r.ui.look(); r.ui.look(); await later(20); assert.equal(r.wins.length, 2); assert.equal(r.ui.status().showing, true); r.end();
});

test('Classic interface: it closes, the main window comes back, and it stays that way', async () => {
  const r = rig(); await r.ui.set(true); r.wins[0].webContents.ons.emit('cockpit:close', {}); await later(5);
  assert.deepEqual([r.ui.status().on, r.wins[0].dead, r.seen.main], [false, true, 1]); r.ui.look(); await later(10); assert.equal(r.wins.length, 1); r.end();
});

test('shortcuts: only while it is open, never one that is taken, and never a Yes', async () => {
  const r = rig(); await r.ui.set(true); const w = r.wins[0];
  assert.equal(r.seen.keys.has('Control+Alt+Y'), false); assert.equal(r.seen.keys.has('Control+Alt+Space'), false); assert.equal(await w.webContents.handlers.get('cockpit:type-key')(), 'Ctrl+Alt+I');
  r.seen.keys.get('Control+Alt+V')(); assert.deepEqual(r.seen.sent, ['cockpit:hotkey', 'talk']); await r.ui.set(false); assert.equal(r.seen.keys.size, 0); r.end();
});

test('a page that keeps failing gives way to the present interface', async () => {
  const r = rig(); await r.ui.set(true); for (let i = 0; i < 3; i++) r.wins[0].webContents.emit('render-process-gone', {}, { reason: 'crashed' }); await later(5);
  assert.deepEqual([r.ui.status().on, r.ui.status().error, r.seen.main], [false, 'stopped', 1]); r.end();
});

test('not built in, or no link: it does not open', async () => {
  const a = rig({ built: false }); assert.equal((await a.ui.set(true)).code, 'not_built'); a.end();
  const b = rig({ link: null }); const s = await b.ui.set(true); assert.deepEqual([s.showing, s.error, b.seen.away], [false, 'link', 0]); b.end();
});

test('its page: readings by a fixed list, web addresses only, no camera or microphone', async () => {
  const r = rig(); await r.ui.set(true); const w = r.wins[0];
  assert.deepEqual(await w.webContents.handlers.get('cockpit:live')({}, 'apps'), { topic: 'apps' }); assert.equal(await w.webContents.handlers.get('cockpit:live')({}, 'constructor'), null);
  w.webContents.ons.emit('cockpit:open-link', {}, 'file:///C:/Windows'); w.popup({ url: 'https://example.com/a' }); assert.deepEqual(r.seen.opened, ['https://example.com/a']);
  let asked = null; w.permission({}, 'media', (v) => { asked = v; }); assert.equal(asked, false); r.end();
});

/** A new press, later than the one before it. */
const click = (w) => { const t = Date.now(); while (Date.now() <= t); w.webContents.emit('input-event', {}, { type: 'mouseUp', button: 'left' }); };
test('PC actions: nothing before the owner allowed it, and every act needs a press of its own', async () => {
  const r = rig(); await r.ui.set(true); const w = r.wins[0]; const pc = (...a) => w.webContents.handlers.get('cockpit:pc')({}, ...a); const allow = (...a) => w.webContents.handlers.get('cockpit:allow')({}, ...a);
  assert.deepEqual(await pc('programs', 'list'), { off: true }); assert.equal(await allow('programs', true), false, 'a script alone cannot allow it'); click(w); assert.equal(await allow('programs', true), true);
  assert.equal(await pc('programs', 'start', 'x'), null, 'the press was spent on allowing'); assert.deepEqual(await pc('programs', 'list'), { ok: true });
  click(w); assert.deepEqual(await pc('programs', 'power', 'off'), { ok: true }); assert.equal(await pc('programs', 'power', 'off'), null); assert.deepEqual(r.seen.did, [['programs', 'list', undefined], ['programs', 'power', 'off']]);
  assert.equal(await pc('__proto__', 'list'), null); assert.equal(await allow('programs', false), false); assert.deepEqual(await pc('programs', 'list'), { off: true });
  const other = w.webContents.handlers.get('cockpit:pc'); click(w); assert.equal(await other({ senderFrame: {} }, 'programs', 'list'), null, 'a frame inside the page asks in vain'); r.end();
});

test('PC actions: a press made by Jarvis\'s own screen hands never counts, nor when it cannot be told', async () => {
  for (const [hands, want] of [[() => 300, null], [() => { throw new Error('no answer'); }, null], [() => undefined, null], [() => 60_000, { ok: true }], [() => null, { ok: true }]]) {
    let ask = () => null; const r = rig({ hands: () => ask() }); await r.ui.set(true); const w = r.wins[0]; click(w); await w.webContents.handlers.get('cockpit:allow')({}, 'files', true); await later(5);
    ask = hands; click(w); assert.deepEqual(await w.webContents.handlers.get('cockpit:pc')({}, 'files', 'open', 'C:\\a.txt'), want); r.end();
  }
});

test('PC actions: not while locked, nor for someone People keeps out', async () => {
  let no = null; const r = rig({ refused: () => no }); await r.ui.set(true); const w = r.wins[0]; const pc = (...a) => w.webContents.handlers.get('cockpit:pc')({}, ...a);
  click(w); await w.webContents.handlers.get('cockpit:allow')({}, 'files', true); assert.deepEqual(await pc('files', 'list'), { ok: true }); no = { ok: false }; assert.equal(await pc('files', 'list'), null); no = null; r.state.may = false; assert.equal(await pc('files', 'list'), null); r.end();
});

test('nothing in the imported cockpit carries another product\'s name', () => {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  const root = path.join(__dirname, '../../src/cockpit'); const files = walk(root).filter((f) => /\.(ts|mts|html|json)$/.test(f));
  assert.ok(files.length > 100);
  for (const f of files) { const s = fs.readFileSync(f, 'utf8'); assert.doesNotMatch(s, /itachi|sharingan|শারিঙ্গান/i, f); }
});

test('its page may load only its own files and talk only to this PC', () => {
  const html = fs.readFileSync(path.join(__dirname, '../../src/cockpit/page/index.html'), 'utf8'); const csp = /Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1] ?? '';
  assert.match(csp, /default-src 'none'/); assert.match(csp, /script-src 'self';/); assert.match(csp, /connect-src 'self' ws:\/\/127\.0\.0\.1:\*;/); assert.doesNotMatch(csp, /https?:|unsafe-eval/);
});
