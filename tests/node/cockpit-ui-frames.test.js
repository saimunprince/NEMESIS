'use strict';
// N6, N7 (29 Dec 2026): the cockpit window's channels (electron/services/cockpit-ui.js).
//   N6  every cockpit:* channel answers the main frame of that window only, as cockpit:pc and cockpit:allow do;
//   N7  a link is opened outside only when it is https: or mailto:, as openOutside in main.js does.
// Written against the patched behaviour: until the patch in the security report of 29 Dec is in cockpit-ui.js,
// the tests marked N6 and N7 fail.
// Run: node --test tests/node/cockpit-ui-frames.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createCockpitUi } = require('../../electron/services/cockpit-ui');

const quiet = { log() {}, warn() {} };
const later = (ms) => new Promise((r) => setTimeout(r, ms));

function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-frames-')); const root = path.join(dir, 'dist');
  fs.mkdirSync(path.join(root, 'page'), { recursive: true }); fs.writeFileSync(path.join(root, 'page', 'index.html'), '');
  const seen = { main: 0, opened: [], loaded: [], focus: [], mouse: [], sources: 0 }; const wins = [];
  class Win extends EventEmitter {
    constructor(o) {
      super(); this.o = o; this.dead = false; this.visible = false; wins.push(this);
      const handlers = new Map(); const ons = new EventEmitter();
      this.webContents = Object.assign(new EventEmitter(), { handlers, ons, mainFrame: { name: 'main' }, ipc: { handle: (c, f) => handlers.set(c, f), on: (c, f) => ons.on(c, f) }, session: { setPermissionRequestHandler() {} }, setWindowOpenHandler: (f) => { this.popup = f; }, getURL: () => 'file:///page', send() {}, reload() {} });
    }
    isDestroyed() { return this.dead; } isVisible() { return this.visible && !this.dead; } showInactive() { this.visible = true; }
    destroy() { this.dead = true; this.emit('closed'); } getBounds() { return this.o; } getContentBounds() { return this.o; }
    setBounds(b) { this.o = { ...this.o, ...b }; } setResizable() {} setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {}
    setIgnoreMouseEvents(...a) { seen.mouse.push(a); } setFocusable() {} setSkipTaskbar() {} focus() { seen.focus.push('focus'); } blur() { seen.focus.push('blur'); }
    async loadFile() { this.emit('ready-to-show'); }
  }
  const display = { id: 1, bounds: { x: 0, y: 0, width: 100, height: 100 }, workArea: { x: 0, y: 0, width: 100, height: 90 } };
  const other = { id: 2, bounds: { x: -200, y: 0, width: 200, height: 100 }, workArea: { x: -200, y: 0, width: 200, height: 100 } };
  const screen = Object.assign(new EventEmitter(), { getAllDisplays: () => [display, other], getPrimaryDisplay: () => display, getDisplayMatching: () => display, getCursorScreenPoint: () => ({ x: 5, y: 5 }), getDisplayNearestPoint: () => display });
  const ui = createCockpitUi({
    userDataDir: dir, root, log: quiet, platform: { os: 'windows' }, mayShow: () => true, showMain: () => { seen.main += 1; },
    electron: {
      BrowserWindow: Win, screen, shell: { openExternal: (u) => { seen.opened.push(u); } },
      desktopCapturer: { getSources: async () => { seen.sources += 1; return []; } },
      systemPreferences: { getAnimationSettings: () => ({ prefersReducedMotion: true }) },
      globalShortcut: { isRegistered: () => false, register: () => true, unregister() {} },
    },
    link: { hold: async () => ({ url: 'ws://127.0.0.1:1', token: 'held-code-of-the-window' }), release() {} },
    load: (n) => { seen.loaded.push(n); return { Pc: class { allowed() { return false; } allow() { return false; } async do() { return { ok: true }; } stop() {} }, stopHelper() {}, read: () => ({ cpu: 0.5, ram: 0.25, gpu: 0, heat: 40 }), live: async (t) => ({ topic: t }), stopReader() {} }; },
  });
  return { dir, ui, seen, wins, end() { ui.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

/** As a request from a frame inside the page (an <iframe> it made, or one put there) arrives. */
const inner = () => ({ senderFrame: { name: 'inner' } });
/** As one from the page itself arrives. */
const top = (w) => ({ senderFrame: w.webContents.mainFrame });

const ASKS = [
  ['cockpit:readings', []], ['cockpit:vitals', []], ['cockpit:live', ['apps']], ['cockpit:work-area', []], ['cockpit:reduced-motion', []],
  ['cockpit:type-key', []], ['cockpit:next-screen', []], ['cockpit:follow', [false]], ['cockpit:backdrop', [[[0, 0, 10, 10]]]],
  ['cockpit:pc', ['files', 'list']], ['cockpit:allow', ['files', true]],
];

test('the page itself is answered on every channel (the patch takes nothing from it)', async () => {
  const r = rig(); await r.ui.set(true); const w = r.wins[0]; const ask = (c, ...a) => w.webContents.handlers.get(c)(top(w), ...a);
  assert.deepEqual([...w.webContents.handlers.keys()].sort(), ASKS.map(([c]) => c).sort(), 'the list above is every channel the window answers');
  assert.equal((await ask('cockpit:readings')).cpu, 0.5);
  assert.deepEqual(await ask('cockpit:vitals'), { cpu: 0.5, ram: 0.25, gpu: 0, heat: 40 });
  assert.deepEqual(await ask('cockpit:live', 'apps'), { topic: 'apps' });
  assert.deepEqual(await ask('cockpit:work-area'), { x: 0, y: 0, width: 100, height: 90 });
  assert.equal(await ask('cockpit:reduced-motion'), true);
  assert.equal(typeof (await ask('cockpit:type-key')), 'string');
  assert.equal((await ask('cockpit:follow', false)).follow, false);
  const link = {}; w.webContents.ons.emit('cockpit:link', Object.assign(link, top(w)));
  assert.equal(link.returnValue.link.url, 'ws://127.0.0.1:1');
  w.webContents.ons.emit('cockpit:focus', top(w), true); assert.deepEqual(r.seen.focus, ['focus']);
  w.webContents.ons.emit('cockpit:close', top(w)); await later(5);
  assert.deepEqual([w.dead, r.seen.main], [true, 1]); r.end();
});

test('N6: a frame inside the page gets nothing on any channel that answers', async () => {
  const r = rig(); await r.ui.set(true); const w = r.wins[0];
  for (const [channel, args] of ASKS) {
    const reply = await w.webContents.handlers.get(channel)(inner(), ...args);
    assert.ok(reply === null || reply === false, `${channel} gave a frame ${JSON.stringify(reply)}`);
  }
  assert.equal(r.seen.loaded.includes('live'), false, 'the live lists were not started');
  assert.equal(r.seen.loaded.includes('readings'), false, 'the readings were not read');
  assert.equal(r.seen.sources, 0, 'the screen was not looked at');
  // Still on the first monitor and still following: neither was changed.
  assert.equal((await w.webContents.handlers.get('cockpit:follow')(top(w), true)).follow, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(r.dir, 'cockpit-ui.json'), 'utf8')).follow, true);
  r.end();
});

test('N6: a frame inside the page cannot read the link code, close the cockpit, take the mouse or the keyboard, or open a link', async () => {
  const r = rig(); await r.ui.set(true); const w = r.wins[0]; const say = (c, ...a) => { const e = inner(); w.webContents.ons.emit(c, e, ...a); return e; };
  const asked = say('cockpit:link');
  assert.ok(asked.returnValue === null || asked.returnValue === undefined, 'no address and no code');
  assert.equal(JSON.stringify(asked.returnValue ?? null).includes('held-code-of-the-window'), false);
  const before = r.seen.mouse.length;
  say('cockpit:through', false); say('cockpit:touch', [[0, 0, 100, 100]]); say('cockpit:focus', true); say('cockpit:busy', true);
  say('cockpit:open-link', 'https://example.com/from-a-frame'); say('cockpit:close'); await later(5);
  assert.equal(r.seen.mouse.length, before, 'the window still lets clicks through');
  assert.deepEqual(r.seen.focus, []);
  assert.deepEqual(r.seen.opened, []);
  assert.deepEqual([w.dead, r.ui.status().on, r.seen.main], [false, true, 0], 'the cockpit is still there');
  r.end();
});

test('N7: only https: and mailto: are opened outside, from the channel and from a new-window request', async () => {
  const r = rig(); await r.ui.set(true); const w = r.wins[0]; const open = (url) => w.webContents.ons.emit('cockpit:open-link', top(w), url);
  for (const url of ['http://192.168.1.1/admin', 'http://example.com/', 'file:///C:/Windows/System32/calc.exe', 'javascript:alert(1)', 'ms-settings:privacy', 'smb://host/share', 'data:text/html,x', 'not an address', '', null]) open(url);
  assert.deepEqual(r.seen.opened, [], 'nothing but https: and mailto:');
  assert.deepEqual(w.popup({ url: 'http://example.com/popup' }), { action: 'deny' });
  assert.deepEqual(r.seen.opened, []);
  open('https://example.com/a'); open('mailto:someone@example.com');
  assert.deepEqual(w.popup({ url: 'https://example.com/b' }), { action: 'deny' });
  assert.deepEqual(r.seen.opened, ['https://example.com/a', 'mailto:someone@example.com', 'https://example.com/b']);
  r.end();
});
