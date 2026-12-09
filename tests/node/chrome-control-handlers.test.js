'use strict';
// B9 Chrome control: IPC channels and the extension's declared rights.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { registerChromeControl, extensionFolder } = require('../../electron/main/ipc/chrome-control-handlers');

function fakeIpc() {
  const handlers = new Map();
  return { handle: (ch, fn) => handlers.set(ch, fn), call: (ch, arg) => handlers.get(ch)({}, arg), handlers };
}

test('the extension asks Chrome for as little as possible', () => {
  const dir = path.join(__dirname, '..', '..', 'extensions', 'jarvis-chrome');
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  assert.equal(m.manifest_version, 3);
  assert.deepEqual([...m.permissions].sort(), ['activeTab', 'alarms', 'scripting', 'storage']);
  for (const p of ['tabs', 'history', 'cookies', 'debugger', 'webRequest', 'management', 'nativeMessaging', '<all_urls>']) {
    assert.ok(!m.permissions.includes(p), p);
    assert.ok(!(m.host_permissions || []).includes(p), p);
  }
  assert.deepEqual(m.host_permissions, ['http://127.0.0.1/*']);
  assert.deepEqual(m.optional_host_permissions, ['https://*/*'], 'site access only when the user hands a tab');
  assert.match(m.content_security_policy.extension_pages, /connect-src http:\/\/127\.0\.0\.1:\*/);
  assert.equal(m.externally_connectable, undefined, 'web pages cannot message it');
  assert.equal(m.content_scripts, undefined, 'nothing runs on pages the user did not hand over');
  for (const f of ['background.js', 'bridge.js', 'page.js', 'popup.html', 'popup.js', 'popup.css']) assert.ok(fs.existsSync(path.join(dir, f)), f);
});

test('extensionFolder: installed copy first, then the repo', () => {
  const repo = path.join(__dirname, '..', '..');
  assert.equal(extensionFolder({ resourcesPath: '', repoRoot: repo }), path.join(repo, 'extensions', 'jarvis-chrome'));
  const res = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-'));
  fs.mkdirSync(path.join(res, 'jarvis-chrome'));
  fs.writeFileSync(path.join(res, 'jarvis-chrome', 'manifest.json'), '{}');
  assert.equal(extensionFolder({ resourcesPath: res, repoRoot: repo }), path.join(res, 'jarvis-chrome'));
  assert.equal(extensionFolder({ resourcesPath: '', repoRoot: res }), '');
});

test('channels: status, switch, sites, pairing, stop; refused while locked (Stop still works)', async () => {
  const ipc = fakeIpc();
  let locked = false;
  const opened = [];
  const events = [];
  const control = registerChromeControl({
    ipcMain: ipc, isLocked: () => locked, recordRisk: () => {}, log: { warn() {} },
    getWindow: () => ({ isDestroyed: () => false, webContents: { send: (ch, e) => events.push([ch, e]) } }),
    openPath: async (p) => { opened.push(p); return ''; },
  });
  try {
    for (const ch of ['chrome:status', 'chrome:set', 'chrome:add-site', 'chrome:remove-site', 'chrome:pair', 'chrome:unpair', 'chrome:stop', 'chrome:open-extension-folder']) {
      assert.ok(ipc.handlers.has(ch), ch);
    }
    let s = await ipc.call('chrome:status');
    assert.equal(s.enabled, false);
    assert.equal((await ipc.call('chrome:set', { enabled: 'yes' })).code, 'bad_request');
    s = await ipc.call('chrome:set', { enabled: true });
    assert.equal(s.enabled, true);
    assert.equal((await ipc.call('chrome:add-site', { site: 'not a site' })).code, 'bad_site');
    s = await ipc.call('chrome:add-site', { site: 'https://www.Example.com/x' });
    assert.deepEqual(s.sites, ['example.com']);
    assert.equal((await ipc.call('chrome:add-site', { site: 'example.com' })).code, 'exists');
    const p = await ipc.call('chrome:pair');
    assert.equal(p.ok, true);
    assert.match(p.code, /^JARVIS-\d+-/);
    assert.equal(p.status.paired, true);
    assert.ok(events.some(([ch, e]) => ch === 'chrome:event' && e.type === 'changed'));
    const o = await ipc.call('chrome:open-extension-folder');
    assert.equal(o.ok, true);
    assert.equal(opened.length, 1);
    locked = true;
    for (const [ch, arg] of [['chrome:set', { enabled: false }], ['chrome:add-site', { site: 'a.com' }], ['chrome:remove-site', { site: 'example.com' }], ['chrome:pair'], ['chrome:unpair'], ['chrome:open-extension-folder']]) {
      assert.equal((await ipc.call(ch, arg)).code, 'locked', ch);
    }
    const st = await ipc.call('chrome:status');
    assert.deepEqual(st.sites, [], 'the list is not shown while locked');
    assert.equal((await ipc.call('chrome:stop')).ok, true);
    locked = false;
    s = await ipc.call('chrome:remove-site', { site: 'example.com' });
    assert.deepEqual(s.sites, []);
    s = await ipc.call('chrome:unpair');
    assert.equal(s.paired, false);
  } finally {
    await control.shutdown();
  }
});

test('voice-beta-manager: the engine\'s chrome event goes to Chrome control and the result back to /chrome/result', async () => {
  const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');
  const calls = [];
  const chromeControl = { run: async (action, args) => ({ ok: true, action, args }) };
  const mgr = new VoiceBetaManager({ userDataDir: os.tmpdir(), chromeControl });
  mgr._request = async (method, route, body) => { calls.push([method, route, body]); return { status: 200, data: { ok: true } }; };
  await mgr._onChrome({ event: 'chrome', id: 'abc123', action: 'read', args: { tab: 7 } });
  assert.deepEqual(calls[0], ['POST', '/chrome/result', { id: 'abc123', result: { ok: true, action: 'read', args: { tab: 7 } } }]);
  await mgr._onChrome({ event: 'chrome', id: '../bad', action: 'read', args: {} });
  assert.equal(calls.length, 1, 'bad ids are dropped');
  const bare = new VoiceBetaManager({ userDataDir: os.tmpdir() });
  const bareCalls = [];
  bare._request = async (m, r, b) => { bareCalls.push(b); return { status: 200, data: {} }; };
  await bare._onChrome({ id: 'x1', action: 'read', args: {} });
  assert.equal(bareCalls[0].result.code, 'unavailable');
});
