'use strict';
// Clean-room black-box tests for electron/services/visual-page-capture.js (docs/cleanroom/services-a.md, section 6).
// Electron is replaced by a recording fake; the module is driven through its exports only.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const servicesDir = path.join(__dirname, '..', '..', 'electron', 'services');
const record = { windows: [], partitions: [], beforeRequest: null, permission: null };

class FakeWindow {
  constructor(opts) {
    this.opts = opts;
    this.destroyed = false;
    this.loads = [];
    this.commands = [];
    this.handlers = {};
    this.pageHeight = FakeWindow.nextHeight;
    const self = this;
    this.webContents = {
      setAudioMuted: (v) => { self.muted = v; },
      setWindowOpenHandler: (fn) => { self.openHandler = fn; },
      on: (name, fn) => { self.handlers[name] = fn; },
      loadURL: async (url) => { self.loads.push(url); },
      executeJavaScript: async (js) => { self.stretched = js; },
      mainFrame: { frames: [{ executeJavaScript: async () => self.pageHeight }] },
      debugger: {
        attached: false,
        attach(v) { this.attached = true; self.protocol = v; },
        isAttached() { return this.attached; },
        detach() { this.attached = false; self.detached = true; },
        sendCommand: async (name, params) => {
          self.commands.push([name, params]);
          if (name === 'Page.captureScreenshot') return { data: Buffer.from('PNGDATA').toString('base64') };
          return {};
        },
      },
    };
    record.windows.push(this);
  }
  isDestroyed() { return this.destroyed; }
  destroy() { this.destroyed = true; }
}
FakeWindow.nextHeight = 2400;

const electronPath = require.resolve('electron', { paths: [servicesDir] });
require.cache[electronPath] = {
  id: electronPath, filename: electronPath, loaded: true,
  exports: {
    BrowserWindow: FakeWindow,
    session: {
      fromPartition: (name) => {
        record.partitions.push(name);
        return {
          webRequest: { onBeforeRequest: (fn) => { record.beforeRequest = fn; } },
          setPermissionRequestHandler: (fn) => { record.permission = fn; },
        };
      },
    },
  },
};

const { captureVisualPage, freezeViewportUnits } = require('../../electron/services/visual-page-capture');

test('freezeViewportUnits: vh, dvh, svh, lvh inside <style> and style attributes become px at the given height', () => {
  const html = '<style>.a{height:100vh;min-height:50dvh}.b{top:.5svh;x:12.5LVH}</style><div style="height:10vh" data-x="10vh"></div><p style=\'margin:1vh\'>20vh</p>';
  const out = freezeViewportUnits(html, 800);
  assert.equal(out, '<style>.a{height:800.00px;min-height:400.00px}.b{top:4.00px;x:100.00px}</style><div style="height:80.00px" data-x="10vh"></div><p style=\'margin:8.00px\'>20vh</p>');
  assert.equal(freezeViewportUnits('<style>.a{width:10vw;height:3vhx}</style>', 800), '<style>.a{width:10vw;height:3vhx}</style>');
});

test('an empty page is refused before any window is made', async () => {
  await assert.rejects(captureVisualPage({ html: '   ' }), /empty_page/);
  await assert.rejects(captureVisualPage({ html: 42 }), /empty_page/);
  assert.equal(record.windows.length, 0);
});

test('a page too large for a data URL is refused and its window destroyed', async () => {
  await assert.rejects(captureVisualPage({ html: 'x'.repeat(1_300_000), width: 1000, height: 700 }), /page_too_large/);
  const win = record.windows.at(-1);
  assert.equal(win.destroyed, true);
  assert.equal(win.loads.length, 0);
});

test('the capture window: hidden, offscreen, sandboxed, its own partition that refuses the network and every permission', async () => {
  const win = record.windows.at(-1);
  assert.equal(win.opts.show, false);
  assert.equal(win.opts.webPreferences.offscreen, true);
  assert.equal(win.opts.webPreferences.sandbox, true);
  assert.equal(win.opts.webPreferences.contextIsolation, true);
  assert.equal(win.opts.webPreferences.nodeIntegration, false);
  assert.ok(record.partitions.includes('visual-hub-capture'));
  const decide = (url) => { let r; record.beforeRequest({ url }, (v) => { r = v; }); return r.cancel; };
  assert.equal(decide('https://example.com/x.png'), true);
  assert.equal(decide('http://localhost:5173/'), true);
  assert.equal(decide('file:///C:/x'), true);
  for (const ok of ['data:text/html,x', 'blob:abc', 'about:blank', 'DEVTOOLS://x']) assert.equal(decide(ok), false, ok);
  let granted;
  record.permission(null, 'media', (v) => { granted = v; });
  assert.equal(granted, false);
});

test('a full capture: sandboxed srcdoc shell, the page height measured, a 2x PNG of the whole page', async () => {
  FakeWindow.nextHeight = 2400;
  const shot = await captureVisualPage({ html: '<h1>Hi "there" & you</h1>', width: 1000, height: 700 });
  const win = record.windows.at(-1);
  assert.equal(win.muted, true);
  assert.deepEqual(win.openHandler(), { action: 'deny' });
  let prevented = false;
  win.handlers['will-navigate']({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  const frameNav = (ev) => { let p = false; win.handlers['will-frame-navigate']({ ...ev, preventDefault: () => { p = true; } }); return p; };
  assert.equal(frameNav({ isMainFrame: false, url: 'https://x' }), true);
  assert.equal(frameNav({ isMainFrame: false, url: 'about:srcdoc' }), false);
  assert.equal(frameNav({ isMainFrame: true, url: 'https://x' }), false);
  assert.equal(win.loads[0], 'about:blank');
  assert.match(win.loads[1], /^data:text\/html;charset=utf-8;base64,/);
  const shell = Buffer.from(win.loads[1].split(',')[1], 'base64').toString('utf8');
  assert.ok(shell.includes('<iframe sandbox="allow-scripts" style="height:700px" srcdoc="<h1>Hi &quot;there&quot; &amp; you</h1>"></iframe>'));
  assert.equal(win.protocol, '1.3');
  const names = win.commands.map(([n]) => n);
  assert.deepEqual(names, ['Emulation.setDeviceMetricsOverride', 'Emulation.setDeviceMetricsOverride', 'Page.captureScreenshot']);
  assert.deepEqual(win.commands[0][1], { width: 1000, height: 700, deviceScaleFactor: 1, mobile: false });
  assert.deepEqual(win.commands[1][1], { width: 1000, height: 2400, deviceScaleFactor: 2, mobile: false });
  assert.deepEqual(win.commands[2][1], { format: 'png', clip: { x: 0, y: 0, width: 1000, height: 2400, scale: 1 } });
  assert.deepEqual(shot, { png: Buffer.from('PNGDATA'), width: 1000, height: 2400, scale: 2 });
  assert.equal(win.detached, true);
  assert.equal(win.destroyed, true);
});

test('sizes are clamped (width 480..2400, height 320..2000, page up to 16000) and very large pages are taken at 1x', async () => {
  FakeWindow.nextHeight = 50000;
  const shot = await captureVisualPage({ html: '<p>x</p>', width: 99999, height: 10 });
  const win = record.windows.at(-1);
  assert.deepEqual(win.commands[0][1], { width: 2400, height: 320, deviceScaleFactor: 1, mobile: false });
  assert.equal(shot.width, 2400);
  assert.equal(shot.height, 16000);
  assert.equal(shot.scale, 1);
});
