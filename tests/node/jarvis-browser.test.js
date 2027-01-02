'use strict';
// Jarvis Browser (the workspace plan Phase D): shared guards, the app-wide navigation
// guard's exemption (audit finding: it cancelled every link click in the web agent), tab
// lifecycle with a fake WebContentsView, pop-ups, DNS rebinding closing one tab, downloads that
// always ask, automation with sensitive-field refusal and user takeover, emergency stop, IPC
// authorisation (a page cannot reach app IPC), persistence in workspaces.db.
// Run: node --test tests/node/jarvis-browser.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const { handlers, invoke } = require('./_ipc-electron-stub');
const { ShimDatabase } = require('./_memory-sqlite-shim');
const guards = require('../../electron/services/browser/guards');
const { createBrowserController, toUrl, POPUPS_PER_WINDOW } = require('../../electron/services/browser/controller');
const { createBrowserAutomation, validateBrowserAction } = require('../../electron/services/browser/automation');
const { createDownloads, safeFileName } = require('../../electron/services/browser/downloads');
const { createBrowserSettings } = require('../../electron/services/browser/settings');
const { installAppNavigationGuard } = require('../../electron/main/nav-guard');
const { registerBrowser, CHANNELS } = require('../../electron/main/ipc/browser-handlers');
const { createWorkspaceController } = require('../../electron/services/workspaces/controller');
const { createEmergencyStop, TARGETS } = require('../../electron/services/emergency-stop');
const { isAppUrl } = require('../../electron/services/url-guard');
const webAgent = require('../../electron/services/web-agent');

const ROOT = path.join(__dirname, '..', '..');
const quiet = { log() {}, warn() {} };
const made = [];
process.on('exit', () => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* harmless */ } } });
const tmpDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-browser-')); made.push(d); return d; };
const tick = () => new Promise((r) => setImmediate(r));

const fakeLookup = (table) => (host, _opts, cb) => {
  const addrs = table[host];
  if (!addrs) return cb(Object.assign(new Error('nf'), { code: 'ENOTFOUND' }));
  return cb(null, addrs.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })));
};
const lookup = fakeLookup({ 'example.com': ['93.184.216.34'], 'news.example': ['93.184.216.35'], 'intranet.example': ['10.0.0.5'], 'rebind.example': ['93.184.216.36'] });

// ── a fake Electron: sessions, WebContentsView, a window ─────────────────────

function fakeElectron({ isolated = () => null } = {}) {
  let nextId = 100;
  const sessions = new Map();
  const views = [];
  const session = {
    fromPartition(p) {
      if (!sessions.has(p)) {
        const ses = Object.assign(new EventEmitter(), {
          partition: p,
          cleared: 0,
          setPermissionRequestHandler(fn) { this.perm = fn; },
          setPermissionCheckHandler(fn) { this.check = fn; },
          setDevicePermissionHandler() {},
          setDisplayMediaRequestHandler() {},
          clearStorageData: async () => { sessions.get(p).cleared += 1; },
          clearCache: async () => {},
          webRequest: {},
        });
        ses.webRequest.onBeforeRequest = (fn) => { ses.before = fn; };
        ses.webRequest.onResponseStarted = (fn) => { ses.started = fn; };
        sessions.set(p, ses);
      }
      return sessions.get(p);
    },
  };
  class WebContentsView {
    constructor(opts) {
      this.opts = opts;
      this.bounds = null;
      this.visible = true;
      const wc = Object.assign(new EventEmitter(), {
        id: nextId += 1,
        url: '',
        closed: false,
        zoom: 1,
        inserted: '',
        sent: [],
        isDestroyed: () => wc.closed,
        isLoading: () => false,
        close() { wc.closed = true; },
        setAudioMuted() {},
        setWindowOpenHandler(fn) { wc.openHandler = fn; },
        loadURL: async (u) => { wc.url = u; wc.emit('did-navigate', {}, u); wc.emit('page-title-updated', {}, `Title of ${u}`); wc.emit('did-stop-loading'); },
        getURL: () => wc.url,
        getTitle: () => `Title of ${wc.url}`,
        stop() { wc.stopped = (wc.stopped || 0) + 1; },
        reload() { wc.reloaded = true; },
        canGoBack: () => false,
        canGoForward: () => false,
        setZoomFactor(z) { wc.zoom = z; },
        findInPage: () => 7,
        stopFindInPage() {},
        insertText(t) { wc.inserted += t; },
        sendInputEvent(ev) { wc.sent.push(ev); },
        executeJavaScriptInIsolatedWorld: async (_id, scripts) => isolated(scripts[0].code, wc),
        capturePage: async () => ({ isEmpty: () => false, getSize: () => ({ width: 100 }), resize() { return this; }, toPNG: () => Buffer.from('png') }),
      });
      this.webContents = wc;
      views.push(this);
    }
    setBounds(b) { this.bounds = b; }
    setVisible(v) { this.visible = v; }
  }
  const children = new Set();
  const win = {
    destroyed: false,
    isDestroyed() { return this.destroyed; },
    webContents: { id: 1, getZoomFactor: () => 1.25, send() {} },
    contentView: { addChildView: (v) => children.add(v), removeChildView: (v) => children.delete(v) },
  };
  return { electron: { session, WebContentsView }, sessions, views, win, children };
}

function counterIds() {
  let n = 0;
  return () => { n += 1; return `t_${n.toString(16).padStart(16, '0')}`; };
}

function makeBrowser({ data = null, settings = null, maxLive, isolated, saveDelayMs = 5 } = {}) {
  const fake = fakeElectron({ isolated });
  const security = [];
  const events = [];
  const c = createBrowserController({
    electron: fake.electron, getWindow: () => fake.win, data, settings, lookup, log: quiet,
    onSecurity: (kind, fields) => security.push({ kind, ...fields }), idGen: counterIds(), maxLive, saveDelayMs,
  });
  c.on((e) => events.push(e));
  return { c, fake, security, events };
}

// ── shared guards ────────────────────────────────────────────────────────────

test('guards: one module, the web agent and Chrome control use it', () => {
  assert.equal(webAgent.classifyField, guards.classifyField);
  assert.equal(webAgent.precheckUrl, guards.precheckUrl);
  assert.equal(require('../../electron/services/safe-fetch').isBlockedHostname, guards.isBlockedHostname);
  const chrome = fs.readFileSync(path.join(ROOT, 'electron', 'services', 'chrome-control.js'), 'utf8');
  assert.match(chrome, /require\('\.\/browser\/guards'\)/);
  const wa = fs.readFileSync(path.join(ROOT, 'electron', 'services', 'web-agent.js'), 'utf8');
  assert.doesNotMatch(wa, /function isBlockedHostname/, 'no hand copy of the hostname list');
});

test('guards: malicious and private URLs are refused before DNS, private answers after', async () => {
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'chrome://settings', 'data:text/html,<script>1</script>', 'https://u:p@example.com/']) {
    assert.equal(guards.precheckUrl(bad).ok, false, bad);
  }
  for (const local of ['http://127.0.0.1/', 'http://[::1]/', 'http://169.254.169.254/', 'http://printer.local/', 'http://intranet/']) {
    assert.equal(guards.precheckUrl(local).code, 'address_refused', local);
  }
  assert.equal((await guards.checkUrl('https://intranet.example/', { lookup })).code, 'address_refused');
  assert.equal((await guards.checkUrl('https://example.com/', { lookup })).ok, true);
});

test('address bar: addresses and searches', () => {
  assert.equal(toUrl('example.com'), 'https://example.com');
  assert.equal(toUrl('https://example.com/a?b'), 'https://example.com/a?b');
  assert.equal(toUrl('electric cars'), 'https://duckduckgo.com/?q=electric%20cars');
  assert.equal(toUrl('cats', 'bing'), 'https://www.bing.com/search?q=cats');
  assert.equal(toUrl('localhost:3000'), 'https://localhost:3000');
  assert.equal(guards.precheckUrl(toUrl('localhost:3000')).ok, false, 'still refused by the guards');
  assert.equal(toUrl('  '), '');
  assert.equal(toUrl('site:example.com news'), 'https://duckduckgo.com/?q=site%3Aexample.com%20news');
  assert.equal(toUrl('python: sort a list'), 'https://duckduckgo.com/?q=python%3A%20sort%20a%20list');
  for (const kept of ['javascript:alert(1) //x y', 'file:///home/me/my notes.txt', 'file:my notes.txt', 'C:\\Users\\me\\my notes.txt', 'https://example.com/a b', 'data:text/html,<b> x']) {
    assert.equal(toUrl(kept), kept, 'never sent to the search engine');
  }
});

// ── the app-wide navigation guard (audit finding) ───────────────────────────

function fakeContents() {
  return Object.assign(new EventEmitter(), { setWindowOpenHandler(fn) { this.openHandler = fn; } });
}

test('nav guard: an app window stays on the app; the web agent and browser tabs are exempt', () => {
  const outside = [];
  const deps = { isLocalAppUrl: (u) => isAppUrl(u, 'http://127.0.0.1:5173'), openOutside: (u) => outside.push(u), isGuarded: guards.isGuarded, log: quiet };
  // App window: a link elsewhere is cancelled and handed to the user's browser.
  const app = fakeContents();
  installAppNavigationGuard(app, deps);
  let prevented = false;
  app.emit('will-navigate', { url: 'https://example.com/next', preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(outside, ['https://example.com/next']);

  // The bug: the same guard used to cancel a link click inside the web agent's page.
  const page = fakeContents();
  installAppNavigationGuard(page, deps);     // runs at creation, before the page is marked
  guards.guardContents(page, {});            // the web agent / a tab marks it just after
  prevented = false;
  outside.length = 0;
  page.emit('will-navigate', { url: 'https://example.com/next', preventDefault: () => { prevented = true; } });
  assert.equal(prevented, false, 'a public link click on a site is allowed');
  assert.deepEqual(outside, [], 'and not sent to the user\'s browser');
  page.emit('will-redirect', { url: 'https://example.com/r', isMainFrame: true, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, false);
  // ... but still guarded by the shared browser guards.
  page.emit('will-navigate', { url: 'http://192.168.1.1/', preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  prevented = false;
  page.emit('will-redirect', { url: 'http://127.0.0.1:8080/admin', preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true, 'a redirect to a private address is cancelled');
  assert.deepEqual(page.openHandler({ url: 'https://example.com/' }), { action: 'deny' });
});

test('nav guard: the web agent\'s own window is marked guarded', async () => {
  const ses = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, clearStorageData: async () => {}, clearCache: async () => {},
    webRequest: { onBeforeRequest() {}, onResponseStarted() {} },
  });
  let wc = null;
  class BrowserWindow {
    constructor() {
      this.destroyed = false;
      wc = Object.assign(new EventEmitter(), {
        isDestroyed: () => false, setAudioMuted() {}, setWindowOpenHandler() {}, loadURL: async () => {}, getURL: () => 'https://example.com/', getTitle: () => 'x',
      });
      this.webContents = wc;
    }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; }
  }
  const agent = new webAgent.WebAgent({ electron: { BrowserWindow, session: { fromPartition: () => ses } }, lookup });
  assert.equal((await agent.run('open', { url: 'https://example.com/' })).ok, true);
  assert.equal(guards.isGuarded(wc), true);
  agent.shutdown();
});

// ── tabs and placement ───────────────────────────────────────────────────────

test('tabs: open, show over the panel rectangle, switch, close; pages are locked down', async () => {
  const { c, fake, events } = makeBrowser();
  const a = await c.newTab({ url: 'https://example.com/' });
  assert.equal(a.ok, true);
  assert.equal(fake.views.length, 1);
  const prefs = fake.views[0].opts.webPreferences;
  assert.equal(prefs.preload, undefined, 'no preload: a page has no way to app IPC');
  assert.equal(prefs.sandbox, true);
  assert.equal(prefs.contextIsolation, true);
  assert.equal(prefs.nodeIntegration, false);
  assert.equal(prefs.webviewTag, false);
  assert.equal(prefs.session.partition, 'jarvis-browser', 'in-memory partition by default');
  // Permissions denied by default.
  let granted = null;
  prefs.session.perm(null, 'geolocation', (v) => { granted = v; });
  assert.equal(granted, false);
  assert.equal(prefs.session.check(), false);

  // Placement: CSS pixels times the window's zoom factor.
  assert.equal(c.setView({ rect: { x: 10, y: 20, width: 400, height: 300 }, visible: true }).shown, true);
  assert.deepEqual(fake.views[0].bounds, { x: 13, y: 25, width: 500, height: 375 });
  assert.equal(fake.children.size, 1);
  // An app overlay hides it, closing the overlay shows it again.
  c.setOverlay({ open: true, id: 'menu' });
  assert.equal(fake.views[0].visible, false);
  c.setOverlay({ open: false, id: 'menu' });
  assert.equal(fake.views[0].visible, true);

  const b = await c.newTab({ url: 'news.example' });
  assert.equal(b.ok, true);
  assert.equal(fake.views[1].webContents.url, 'https://news.example/');
  assert.equal(fake.views[0].visible, false, 'only the active tab shows');
  assert.equal(c.list({}).activeId, b.tab.id);
  c.switchTab({ tabId: a.tab.id });
  assert.equal(fake.views[0].visible, true);
  assert.equal(fake.views[1].visible, false);
  const closed = c.closeTab({ tabId: a.tab.id });
  assert.equal(closed.activeId, b.tab.id, 'the next tab becomes active');
  assert.equal(fake.views[0].webContents.closed, true);
  assert.equal(fake.children.has(fake.views[0]), false);
  assert.ok(events.some((e) => e.type === 'tab-closed'));
  assert.equal(c.closeTab({ tabId: 't_ffffffffffffffff' }).code, 'not_found');
  assert.equal(c.closeTab({ tabId: 'nope' }).code, 'bad_request');
  c.shutdown();
});

test('tabs: refused URLs, navigation, back/forward, find, zoom, hide', async () => {
  const { c, fake, security } = makeBrowser();
  const t = await c.newTab({ url: 'https://example.com/' });
  assert.equal((await c.navigate({ tabId: t.tab.id, input: 'http://10.0.0.1/' })).code, 'address_refused');
  assert.equal((await c.navigate({ tabId: t.tab.id, input: 'https://intranet.example/' })).code, 'address_refused');
  assert.equal((await c.navigate({ tabId: t.tab.id, input: 'file:///etc/passwd' })).code, 'protocol_refused');
  assert.ok(security.some((s) => s.kind === 'browser_blocked'));
  assert.equal(fake.views[0].webContents.url, 'https://example.com/');
  assert.equal(c.back({ tabId: t.tab.id }).code, 'no_history');
  assert.equal(c.find({ tabId: t.tab.id, text: 'cars' }).requestId, 7);
  assert.equal(c.zoom({ tabId: t.tab.id, delta: 0.5 }).zoom, 1.5);
  assert.equal(c.zoom({ tabId: t.tab.id, level: 99 }).zoom, 5);
  assert.equal(c.zoom({ tabId: t.tab.id, reset: true }).zoom, 1);
  c.setView({ rect: { x: 0, y: 0, width: 100, height: 100 } });
  assert.equal(fake.views[0].visible, true);
  c.setView({ rect: null, visible: false });
  assert.equal(fake.views[0].visible, false);
  assert.equal(c.setView({ rect: { x: 0, y: 0, width: Infinity, height: 1 } }).code, 'bad_request');
  c.shutdown();
});

test('tabs: past the live limit, the least recently used page is suspended (and comes back on show)', async () => {
  const { c, fake } = makeBrowser({ maxLive: 2 });
  c.setView({ rect: { x: 0, y: 0, width: 100, height: 100 } });
  const a = await c.newTab({ url: 'https://example.com/' });
  await c.newTab({ url: 'https://news.example/' });
  await c.newTab({ url: 'https://example.com/3' });
  await tick();
  assert.equal(c.list({}).tabs.filter((t) => t.live).length, 2);
  assert.equal(c.list({}).tabs.find((t) => t.id === a.tab.id).live, false);
  c.switchTab({ tabId: a.tab.id });
  await tick();
  assert.equal(c.list({}).tabs.find((t) => t.id === a.tab.id).live, true);
  assert.equal(fake.views[fake.views.length - 1].webContents.url, 'https://example.com/');
  c.shutdown();
});

// ── pop-ups and DNS rebinding ───────────────────────────────────────────────

test('pop-ups: a public one becomes a new tab, a private one is refused, a flood is refused', async () => {
  const { c, fake, events } = makeBrowser();
  const t = await c.newTab({ url: 'https://example.com/' });
  const wc = fake.views[0].webContents;
  assert.deepEqual(wc.openHandler({ url: 'https://news.example/', disposition: 'foreground-tab' }), { action: 'deny' });
  await tick(); await tick();
  assert.equal(c.list({}).tabs.length, 2);
  wc.openHandler({ url: 'http://192.168.0.1/', disposition: 'foreground-tab' });
  await tick();
  assert.ok(events.some((e) => e.type === 'popup-refused' && e.reason === 'address_refused'));
  for (let i = 0; i < POPUPS_PER_WINDOW + 2; i += 1) wc.openHandler({ url: `https://example.com/p${i}`, disposition: 'new-window' });
  await tick(); await tick();
  assert.ok(events.some((e) => e.type === 'popup-refused' && e.reason === 'too_many_popups'));
  assert.equal(c.list({}).tabs.length, 2 + POPUPS_PER_WINDOW - 1, 'the earlier one counted');
  assert.ok(t.ok);
  c.shutdown();
});

test('DNS rebinding: a private answer after the check closes that one tab, not the others', async () => {
  const { c, fake, security } = makeBrowser();
  const a = await c.newTab({ url: 'https://rebind.example/' });
  const b = await c.newTab({ url: 'https://example.com/' });
  const ses = fake.sessions.get('jarvis-browser');
  // Every request is checked too.
  const ask = (url) => new Promise((resolve) => ses.before({ url, webContentsId: fake.views[0].webContents.id }, resolve));
  assert.deepEqual(await ask('http://127.0.0.1:9222/json'), { cancel: true });
  assert.deepEqual(await ask('https://example.com/app.js'), {});
  ses.started({ url: 'https://rebind.example/x', ip: '127.0.0.1', webContentsId: fake.views[0].webContents.id });
  await tick(); await tick();
  const ids = c.list({}).tabs.map((t) => t.id);
  assert.deepEqual(ids, [b.tab.id]);
  assert.ok(!ids.includes(a.tab.id));
  assert.ok(security.some((s) => s.reason === 'private_address_after_check' && s.closed === 'tab'));
  c.shutdown();
});

// ── downloads ────────────────────────────────────────────────────────────────

function fakeItem(url, name = 'report.pdf') {
  const item = Object.assign(new EventEmitter(), {
    cancelled: false, dialog: null, savePath: '',
    getURL: () => url, getFilename: () => name, getTotalBytes: () => 10, getReceivedBytes: () => 0,
    setSaveDialogOptions(o) { item.dialog = o; }, setSavePath(p) { item.savePath = p; }, getSavePath: () => item.savePath,
    cancel() { item.cancelled = true; }, isPaused: () => false,
  });
  return item;
}

test('downloads: always ask in the chosen folder, never a silent path; private and stacked ones refused', () => {
  const events = [];
  const d = createDownloads({ getFolder: () => '/home/u/Downloads', onEvent: (e) => events.push(e), idGen: (() => { let n = 0; return () => `d_${String(n += 1).padStart(12, '0')}`; })() });
  const ev = () => ({ prevented: false, preventDefault() { this.prevented = true; } });
  const ok = fakeItem('https://example.com/report.pdf', '../../evil.sh');
  assert.equal(d.handle(ev(), ok, {}), true);
  assert.equal(ok.savePath, '', 'no save path: Electron asks with the save dialog');
  assert.equal(ok.dialog.defaultPath, path.join('/home/u/Downloads', 'evil.sh'));
  const second = fakeItem('https://example.com/b.zip');
  const e2 = ev();
  assert.equal(d.handle(e2, second, {}), false, 'one dialog at a time');
  assert.equal(second.cancelled && e2.prevented, true);
  const priv = fakeItem('http://10.0.0.2/x.exe');
  assert.equal(d.handle(ev(), priv, {}), false);
  assert.equal(priv.cancelled, true);
  ok.savePath = '/home/u/Downloads/evil.sh';
  ok.emit('updated', {}, 'progressing');
  ok.emit('done', {}, 'completed');
  assert.equal(d.list().downloads[0].state, 'completed');
  assert.equal(safeFileName('con\u0000trol?.txt'), 'con_trol_.txt');
  assert.ok(events.some((e) => e.download.state === 'refused'));
});

test('downloads: the browser session hands will-download to the asker', async () => {
  const { c, fake, events } = makeBrowser();
  await c.newTab({ url: 'https://example.com/' });
  const ses = fake.sessions.get('jarvis-browser');
  const item = fakeItem('https://example.com/a.pdf');
  ses.emit('will-download', { preventDefault() {} }, item, fake.views[0].webContents);
  assert.ok(item.dialog, 'the save dialog is set up');
  assert.ok(events.some((e) => e.type === 'download' && e.download.state === 'asking'));
  c.shutdown();
});

// ── automation ───────────────────────────────────────────────────────────────

/** Runs the isolated-world script in a tiny fake page with these elements. */
function fakePage(refs) {
  return (code) => {
    const ctx = vm.createContext({
      window: { __jarvisRefs: refs },
      document: { querySelector: () => null, activeElement: null, body: { innerText: 'Hello' }, documentElement: { scrollHeight: 2000 }, title: 'T', querySelectorAll: () => [] },
      location: { href: 'https://example.com/' },
      innerHeight: 800, innerWidth: 1200, scrollY: 0,
      getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }),
      CSS: { escape: (s) => s }, Event: class {}, getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
      scrollBy() {}, scrollTo() {},
    });
    return vm.runInContext(code, ctx);
  };
}
function field(attrs, extra = {}) {
  return {
    tagName: 'INPUT', id: '', isConnected: true, focused: false, attrs, disabled: false, isContentEditable: false, ...extra,
    getAttribute(n) { return this.attrs[n] ?? null; },
    getBoundingClientRect: () => ({ left: 10, top: 10, width: 100, height: 20, right: 110, bottom: 30 }),
    scrollIntoView() {}, focus() { this.focused = true; }, select() {}, closest: () => null, parentElement: null,
    dispatchEvent() {},
  };
}

test('automation: same actions, typing into a password field refused, a search box works', async () => {
  const refs = [field({ type: 'password', name: 'pass' }), field({ type: 'search', name: 'q' })];
  const { c, fake } = makeBrowser({ isolated: fakePage(refs) });
  const auto = createBrowserAutomation({ controller: c, getSettings: () => ({ askBeforeImportant: true, redactPageText: true }) });
  assert.equal((await auto.run('read', {})).code, 'no_tab');
  const opened = await auto.run('open', { url: 'https://example.com/' });
  assert.equal(opened.ok, true);
  c.setView({ rect: { x: 0, y: 0, width: 100, height: 100 } });
  const refused = await auto.run('type', { index: 0, text: 'hunter2' });
  assert.equal(refused.code, 'sensitive_field');
  assert.equal(fake.views[0].webContents.inserted, '');
  assert.equal((await auto.run('type', { index: 1, text: 'electric cars' })).ok, true);
  assert.equal(fake.views[0].webContents.inserted, 'electric cars');
  assert.equal((await auto.run('open', { url: 'http://192.168.1.1/' })).code, 'address_refused');
  assert.equal((await auto.run('tabs', {})).tabs.length, 1);
  assert.equal(validateBrowserAction('explode', {}).code, 'bad_action');
  assert.equal(validateBrowserAction('switch_tab', {}).code, 'bad_request');
  assert.equal(validateBrowserAction('click', { index: 1, tabId: 'x' }).code, 'bad_request');
  c.shutdown();
});

test('automation: a click that would submit asks first; no banner means not done', async () => {
  const btn = field({ type: 'submit' }, { tagName: 'BUTTON', innerText: 'Place order' });
  const { c } = makeBrowser({ isolated: (code) => {
    if (code.includes('focused')) return { ok: true, index: 0, label: 'Place order', kind: 'button', context: 'Pay now', others: [] };
    return fakePage([btn])(code);
  } });
  const auto = createBrowserAutomation({ controller: c, getSettings: () => ({ askBeforeImportant: true }) });
  await auto.run('open', { url: 'https://example.com/' });
  assert.equal((await auto.run('click', { index: 0 })).code, 'needs_user');
  const asked = [];
  const auto2 = createBrowserAutomation({ controller: c, askUser: async (q) => { asked.push(q); return false; } });
  assert.equal((await auto2.run('click', { index: 0 })).code, 'declined');
  assert.equal(asked.length, 1);
  c.shutdown();
});

test('automation: user input in a tab pauses it until released', async () => {
  const refs = [field({ type: 'search', name: 'q' })];
  const { c, fake, events } = makeBrowser({ isolated: fakePage(refs) });
  const auto = createBrowserAutomation({ controller: c });
  await auto.run('open', { url: 'https://example.com/' });
  const wc = fake.views[0].webContents;
  wc.emit('before-mouse-event', {}, { type: 'mouseMove' });
  assert.equal(c.list({}).tabs[0].userControl, false, 'hovering is not taking over');
  wc.emit('before-mouse-event', {}, { type: 'mouseDown' });
  assert.equal(c.list({}).tabs[0].userControl, true);
  assert.ok(events.some((e) => e.type === 'takeover' && e.userControl === true));
  assert.equal((await auto.run('scroll', { direction: 'down' })).code, 'user_control');
  c.release({ tabId: c.list({}).tabs[0].id });
  assert.equal((await auto.run('scroll', { direction: 'down' })).ok, true);
  wc.emit('before-input-event', {}, { type: 'keyDown', key: 'a' });
  assert.equal((await auto.run('read', {})).code, 'user_control');
  c.shutdown();
});

test('automation: the emergency stop ends the running action and is a stop target', async () => {
  assert.ok(TARGETS.includes('browser'));
  let release;
  const { c } = makeBrowser({ isolated: () => new Promise((r) => { release = r; }) });
  const auto = createBrowserAutomation({ controller: c });
  await auto.run('open', { url: 'https://example.com/' });
  const pending = auto.run('read', {});
  const queued = auto.run('scroll', {});
  await tick(); await tick();
  assert.equal(auto.status().running, true);
  const calls = [];
  const stop = createEmergencyStop({ targets: { browser: (why) => { calls.push(why); return auto.stopAll(why); } }, record() {}, log: quiet, targetWaitMs: 200 });
  const r = await stop.stopAll('shortcut');
  assert.equal(r.results.browser.running, true);
  assert.deepEqual(calls, ['shortcut']);
  assert.equal((await pending).code, 'stopped');
  assert.equal((await queued).code, 'stopped');
  release?.(null);
  c.shutdown();
});

// ── persistence in workspaces.db ─────────────────────────────────────────────

test('tabs, history and bookmarks are kept in workspaces.db and come back', async () => {
  const dir = tmpDir();
  let n = 0;
  const ws = createWorkspaceController({ dir, driver: ShimDatabase, log: quiet, idGen: (p) => `${p}_${(n += 1).toString(16).padStart(16, '0')}` });
  const w = ws.create({ title: 'Research' }).workspace;
  const settings = createBrowserSettings({ userDataDir: dir });
  const data = (fn, o) => ws.browserData(fn, o);
  const first = makeBrowser({ data, settings });
  const a = await first.c.newTab({ workspaceId: w.id, url: 'https://example.com/' });
  await first.c.newTab({ workspaceId: w.id, url: 'https://news.example/', activate: false });
  first.c.switchTab({ tabId: a.tab.id });
  const h = first.c.history.list({});
  assert.deepEqual(h.entries.map((e) => e.url).sort(), ['https://example.com/', 'https://news.example/']);
  assert.equal(first.c.history.list({ query: 'news' }).entries.length, 1);
  const bm = first.c.bookmarks.add({ url: 'https://example.com/', title: 'Ex', workspaceId: w.id });
  assert.equal(bm.ok, true);
  assert.equal(first.c.bookmarks.add({ url: 'https://example.com/' }).existed, true);
  assert.equal(first.c.bookmarks.add({ url: 'http://10.0.0.1/' }).code, 'address_refused');
  first.c.shutdown();     // writes the pending tab save

  const second = makeBrowser({ data, settings });
  const back = second.c.restore({ workspaceId: w.id });
  assert.deepEqual(back.tabs.map((t) => t.url), ['https://example.com/', 'https://news.example/']);
  assert.equal(back.activeId, a.tab.id);
  assert.equal(back.tabs.every((t) => !t.live), true, 'pages load when shown');
  assert.equal(second.c.bookmarks.list({}).bookmarks.length, 1);
  assert.equal(second.c.bookmarks.remove({ id: bm.bookmark.id }).ok, true);
  assert.equal(second.c.history.clear({}).removed, 2);
  // History off: nothing recorded.
  settings.set({ recordHistory: false });
  await second.c.newTab({ workspaceId: w.id, url: 'https://example.com/x' });
  assert.equal(second.c.history.list({}).entries.length, 0);
  second.c.shutdown();
  ws.shutdown();
});

test('settings: in-memory profile by default; persistent only when switched on; clear data wipes both', async () => {
  const dir = tmpDir();
  const settings = createBrowserSettings({ userDataDir: dir });
  assert.equal(settings.get().persistProfile, false);
  assert.equal(settings.set({ downloadsDir: 'relative/path' }).code, 'bad_request');
  assert.equal(settings.set({ searchEngine: 'evil' }).code, 'bad_request');
  assert.equal(settings.set({ persistProfile: true }).ok, true);
  const { c, fake } = makeBrowser({ settings });
  await c.newTab({ url: 'https://example.com/' });
  assert.equal(fake.views[0].opts.webPreferences.session.partition, 'persist:jarvis-browser');
  await c.clearData({});
  assert.equal(fake.sessions.get('persist:jarvis-browser').cleared, 1);
  assert.equal(fake.sessions.get('jarvis-browser').cleared, 1);
  c.shutdown();
});

test('clear data: a partition that cannot be cleared is reported, not called cleared', async () => {
  const { c, fake } = makeBrowser();
  await c.newTab({ url: 'https://example.com/' });
  fake.sessions.get('jarvis-browser').clearStorageData = async () => { throw new Error('disk busy'); };
  const res = await c.clearData({});
  assert.equal(res.ok, false);
  assert.equal(res.code, 'failed');
  c.shutdown();
});

// ── IPC ──────────────────────────────────────────────────────────────────────

test('IPC: only the main window is served; input checked; locked hides the page', async () => {
  const { c, fake } = makeBrowser();
  let locked = false;
  registerBrowser({ getController: () => c, settings: createBrowserSettings({}), isLocked: () => locked, getWindow: () => fake.win, log: quiet });
  for (const ch of CHANNELS) assert.ok(handlers.has(ch), ch);
  const main = fake.win.webContents;
  const made = await invoke('browser:new-tab', { url: 'https://example.com/' }, main);
  assert.equal(made.ok, true);
  // A browser page (or any other webContents) gets nothing.
  assert.equal((await invoke('browser:list', {}, fake.views[0].webContents)).code, 'forbidden');
  assert.equal((await invoke('browser:navigate', { tabId: made.tab.id }, main)).code, 'bad_request');
  assert.equal((await invoke('browser:navigate', { tabId: '../x', input: 'a' }, main)).code, 'bad_request');
  assert.equal((await invoke('browser:set-view', { rect: { x: 0, y: 0, width: 'big', height: 1 } }, main)).code, 'bad_request');
  assert.equal((await invoke('browser:list', JSON.parse('{"__proto__": {"polluted": 1}}'), main)).code, 'bad_request');
  assert.equal((await invoke('browser:set-view', { rect: { x: 0, y: 0, width: 100, height: 100 }, visible: true }, main)).ok, true);
  assert.equal(fake.views[0].visible, true);
  locked = true;
  assert.equal((await invoke('browser:set-view', { rect: { x: 0, y: 0, width: 100, height: 100 }, visible: true }, main)).code, 'locked');
  assert.equal(fake.views[0].visible, false, 'locked: no page on screen');
  c.shutdown();
});

test('IPC: wiring (preload allowlist, typed table, main.js, emergency stop) and the app IPC gate refuses web pages', () => {
  const preload = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
  const types = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'types', 'ipc.ts'), 'utf8');
  for (const ch of CHANNELS) {
    assert.ok(preload.includes(`'${ch}',`), `preload: ${ch}`);
    assert.ok(types.includes(`'${ch}':`), `ipc.ts: ${ch}`);
  }
  assert.ok(types.includes("'browser:event': BrowserEvent"));
  const main = require('./_main-source').mainSource();
  assert.match(main, /registerBrowser\(/);
  assert.match(main, /browser: \(reason\) => services\.browserAutomation\?\.stopAll/);
  assert.match(main, /installAppNavigationGuard\(contents/);
  // main.js serves IPC only to the app's own top frame (isAppUrl): a website's frame is refused.
  // The gate itself lives in services/ipc-sender-gate.js; main.js installs it on ipcMain.
  assert.match(fs.readFileSync(path.join(__dirname, '../../electron/services/ipc-sender-gate.js'), 'utf8'), /if \(!trusted\(event\)\) \{ refuse\(channel, event\); throw/);
  assert.match(main, /require\('\.\/services\/ipc-sender-gate'\)/);
  assert.equal(isAppUrl('https://example.com/', 'http://127.0.0.1:5173'), false);
  assert.equal(isAppUrl('http://127.0.0.1:5173@evil.example/', 'http://127.0.0.1:5173'), false);
});

// ── Phase H: window reload, live-page cap, idle suspension ──────────────────

test('Phase H: a window reload or a dead renderer drops overlay ids, so the page is never left hidden', async () => {
  const { c, fake } = makeBrowser();
  c.setView({ rect: { x: 0, y: 0, width: 300, height: 200 } });
  const a = await c.newTab({ url: 'https://example.com/' });
  const view = () => fake.views.find((v) => v.webContents.url === 'https://example.com/');
  assert.equal(view().visible, true);
  // The old page opened a dialog and then reloaded before it could close it.
  c.setOverlay({ open: true, id: 'ws-menu:r1' });
  assert.equal(view().visible, false);
  assert.equal(c.status().overlays, 1);
  assert.deepEqual(c.resetWindow('reload'), { ok: true, cleared: 1 });
  assert.equal(c.status().overlays, 0);
  assert.equal(c.status().shown, false, 'off screen until the new page reports its panel');
  assert.equal(view().visible, false);
  // The new page's browser panel mounts and reports its rectangle: the page shows again.
  assert.equal(c.setView({ rect: { x: 0, y: 0, width: 300, height: 200 } }).shown, true);
  assert.equal(view().visible, true);
  assert.equal(c.list({}).activeId, a.tab.id);
  // render-process-gone does the same.
  c.setOverlay({ open: true, id: 'approval' });
  c.resetWindow('renderer-gone');
  assert.equal(c.status().overlays, 0);
  c.shutdown();
  const main = require('./_main-source').mainSource();
  assert.match(main, /win\.webContents\.on\('did-navigate', \(\) => \{ try \{ services\.browser\?\.resetWindow\?\.\('reload'\)/);
  assert.match(main, /'render-process-gone', \(_e, d\) => \{\s*try \{ services\.browser\?\.resetWindow\?\.\('renderer-gone'\)/);
});

test('Phase H: at most 6 live pages by default; the least recently used ones are suspended', async () => {
  const { MAX_LIVE } = require('../../electron/services/browser/tabs');
  assert.equal(MAX_LIVE, 6);
  const { c } = makeBrowser();
  c.setView({ rect: { x: 0, y: 0, width: 100, height: 100 } });
  for (let i = 0; i < 9; i += 1) await c.newTab({ url: `https://example.com/${i}` });
  await tick();
  assert.equal(c.status().live, 6);
  assert.equal(c.status().maxLive, 6);
  const tabs = c.list({}).tabs;
  assert.deepEqual(tabs.filter((t) => !t.live).map((t) => t.url), ['https://example.com/0', 'https://example.com/1', 'https://example.com/2']);
  c.shutdown();
});

test('Phase H: a background tab not shown for 10 minutes gives its page back and loads again on switch', async () => {
  const fake = fakeElectron();
  const clock = { t: 1_000_000 };
  const c = createBrowserController({ electron: fake.electron, getWindow: () => fake.win, lookup, log: quiet, idGen: counterIds(), now: () => clock.t, sweepMs: 0 });
  c.setView({ rect: { x: 0, y: 0, width: 100, height: 100 } });
  const a = await c.newTab({ url: 'https://example.com/a' });
  const b = await c.newTab({ url: 'https://news.example/b' });
  assert.equal(c.status().live, 2);
  clock.t += 5 * 60 * 1000;
  assert.deepEqual((await c.sweepIdle()).suspended, [], 'not yet');
  clock.t += 6 * 60 * 1000;
  assert.deepEqual((await c.sweepIdle()).suspended, [a.tab.id], 'the hidden tab goes; the shown one stays');
  assert.equal(c.list({}).tabs.find((t) => t.id === a.tab.id).live, false);
  assert.equal(c.list({}).tabs.find((t) => t.id === b.tab.id).live, true);
  c.switchTab({ tabId: a.tab.id });
  await tick();
  assert.equal(c.list({}).tabs.find((t) => t.id === a.tab.id).live, true);
  assert.equal(fake.views.at(-1).webContents.url, 'https://example.com/a', 'its address loads again');
  // With the hub shut nothing is shown, so after the wait every page goes.
  c.setView({ rect: null, visible: false });
  clock.t += 11 * 60 * 1000;
  assert.equal((await c.sweepIdle()).suspended.length, 2);
  assert.equal(c.status().live, 0);
  c.shutdown();
});

test('Phase H: a tab that automation drives or that plays sound is not suspended', async () => {
  const fake = fakeElectron();
  const clock = { t: 1_000_000 };
  const c = createBrowserController({ electron: fake.electron, getWindow: () => fake.win, lookup, log: quiet, idGen: counterIds(), now: () => clock.t, sweepMs: 0 });
  const a = await c.newTab({ url: 'https://example.com/a' });
  const b = await c.newTab({ url: 'https://news.example/b' });
  c._tabs.get(a.tab.id).automating = 1;
  c._tabs.get(b.tab.id).wc.isCurrentlyAudible = () => true;
  clock.t += 60 * 60 * 1000;
  assert.deepEqual((await c.sweepIdle()).suspended, []);
  c.shutdown();
});

test('a browser panel moved to another workspace takes its tabs (memory and workspaces.db); main wires it', async () => {
  const dir = tmpDir();
  let n = 0;
  const ws = createWorkspaceController({ dir, driver: ShimDatabase, log: quiet, idGen: (p) => `${p}_${(n += 1).toString(16).padStart(16, '0')}` });
  const from = ws.create({ title: 'From' }).workspace;
  const to = ws.create({ title: 'To' }).workspace;
  const panel = ws.openPanel({ workspaceId: from.id, type: 'browser' }).panel;
  const data = (fn, o) => ws.browserData(fn, o);
  const { c, events } = makeBrowser({ data });
  ws.on((ev) => { if (ev.type === 'panel-moved' && ev.panelType === 'browser' && ev.from !== ev.to) c.moveWorkspace({ from: ev.from, to: ev.to }); });
  const a = await c.newTab({ workspaceId: from.id, url: 'https://example.com/' });
  await c.newTab({ workspaceId: from.id, url: 'https://news.example/', activate: false });
  const moved = ws.movePanel({ panelId: panel.id, workspaceId: to.id });
  assert.equal(moved.ok, true);
  assert.equal(c.list({ workspaceId: from.id }).tabs.length, 0);
  const there = c.list({ workspaceId: to.id });
  assert.deepEqual(there.tabs.map((t) => t.url), ['https://example.com/', 'https://news.example/']);
  assert.equal(there.activeId, a.tab.id, 'the active tab stays active');
  const rows = ws.browserData((d) => d.prepare('select workspace_id as w from browser_tabs').all()).value;
  assert.deepEqual([...new Set(rows.map((r) => r.w))], [to.id], 'the saved tabs moved too');
  assert.ok(events.some((e) => e.type === 'restored' && e.workspaceId === to.id), 'an open panel there reads them again');
  assert.equal(c.moveWorkspace({ from: 'x', to: to.id }).code, 'bad_request');
  assert.deepEqual(c.moveWorkspace({ from: to.id, to: to.id }), { ok: true, moved: 0 });
  c.shutdown();
  ws.shutdown();
  const main = require('./_main-source').mainSource();
  assert.match(main, /ev\.type === 'panel-moved' && ev\.panelType === 'browser'.*services\.browser\?\.moveWorkspace/);
});

// ── per-site permissions ─────────────────────────────────────────────────────

test('permissions: only camera, microphone, location, notifications and clipboard reading are askable', () => {
  assert.deepEqual(guards.askablePermissions('media', { mediaTypes: ['video'] }), ['camera']);
  assert.deepEqual(guards.askablePermissions('media', { mediaTypes: ['video', 'audio'] }), ['camera', 'microphone']);
  assert.deepEqual(guards.askablePermissions('media', { mediaType: 'audio' }), ['microphone']);
  assert.deepEqual(guards.askablePermissions('media', { mediaTypes: [] }), []);
  for (const p of ['geolocation', 'notifications', 'clipboard-read']) assert.deepEqual(guards.askablePermissions(p), [p]);
  for (const p of ['midi', 'midiSysex', 'pointerLock', 'fullscreen', 'openExternal', 'clipboard-sanitized-write', 'hid', 'serial', 'camera', 'unknown']) assert.deepEqual(guards.askablePermissions(p), [], p);
  assert.equal(guards.permissionOrigin('https://example.com/a?b'), 'https://example.com');
  assert.equal(guards.permissionOrigin('file:///etc/passwd'), '');
  assert.equal(guards.permissionOrigin('not a url'), '');
});

test('permissions: remembered per origin in the browser settings file, listed and revoked; get() leaves them out', () => {
  const dir = tmpDir();
  const s = createBrowserSettings({ userDataDir: dir });
  assert.equal(s.permissionOf('https://example.com', 'camera'), null);
  assert.equal(s.rememberPermission('https://example.com', 'camera', true, 5).ok, true);
  assert.equal(s.rememberPermission('https://example.com', 'geolocation', false, 6).ok, true);
  assert.equal(s.rememberPermission('https://example.com', 'midi', true).code, 'bad_request');
  assert.equal(s.rememberPermission('javascript:alert(1)', 'camera', true).code, 'bad_request');
  assert.equal(s.permissionOf('https://example.com', 'camera'), 'allow');
  assert.equal(s.permissionOf('https://example.com', 'geolocation'), 'deny');
  assert.equal(s.permissionOf('https://other.example', 'camera'), null, 'per origin');
  assert.equal('sitePermissions' in s.get(), false);
  assert.equal(s.set({ recordHistory: false }).ok, true);
  const again = createBrowserSettings({ userDataDir: dir });
  assert.deepEqual(again.listPermissions(), [
    { origin: 'https://example.com', permission: 'geolocation', allow: false, at: 6 },
    { origin: 'https://example.com', permission: 'camera', allow: true, at: 5 },
  ], 'kept across a restart, and a settings change does not lose them');
  assert.equal(again.revokePermission('https://example.com', 'camera').removed, 1);
  assert.equal(again.permissionOf('https://example.com', 'camera'), null);
  assert.equal(again.revokePermission('https://example.com').removed, 1);
  assert.deepEqual(again.listPermissions(), []);
});

function permissionRig() {
  const settings = createBrowserSettings({});
  const rig = makeBrowser({ settings });
  return { ...rig, settings };
}
const askPage = (fake, view, permission, details = {}) => new Promise((resolve) => {
  view.opts.webPreferences.session.perm(view.webContents, permission, resolve, { requestingUrl: view.webContents.url, ...details });
});

test('permissions: a site asks once in the panel; the answer is remembered for that origin and used for checks', async () => {
  const { c, fake, events, settings, security } = permissionRig();
  await c.newTab({ url: 'https://example.com/' });
  const view = fake.views[0];
  const pending = askPage(fake, view, 'media', { mediaTypes: ['video', 'audio'] });
  await tick();
  const ask = events.find((e) => e.type === 'permission');
  assert.ok(ask, 'the panel is asked');
  assert.deepEqual(ask.ask.permissions, ['camera', 'microphone']);
  assert.equal(ask.ask.origin, 'https://example.com');
  assert.deepEqual(c.permissions.pending({}).asks.map((q) => q.id), [ask.ask.id]);
  assert.equal(c.answerPermission({ id: ask.ask.id, allow: true }).ok, true);
  assert.equal(await pending, true);
  assert.ok(events.some((e) => e.type === 'permission-done' && e.id === ask.ask.id && e.allow === true));
  assert.equal(settings.permissionOf('https://example.com', 'camera'), 'allow');
  assert.equal(settings.permissionOf('https://example.com', 'microphone'), 'allow');
  // Asked again: answered from memory, no new question; the check handler agrees.
  const before = events.filter((e) => e.type === 'permission').length;
  assert.equal(await askPage(fake, view, 'media', { mediaTypes: ['audio'] }), true);
  assert.equal(events.filter((e) => e.type === 'permission').length, before);
  assert.equal(view.opts.webPreferences.session.check(view.webContents, 'media', 'https://example.com', { mediaType: 'video' }), true);
  assert.equal(view.opts.webPreferences.session.check(view.webContents, 'geolocation', 'https://example.com', {}), false, 'not asked yet: no');
  assert.equal(view.opts.webPreferences.session.check(view.webContents, 'midi', 'https://example.com', {}), false);
  // A block is remembered too.
  const geo = askPage(fake, view, 'geolocation');
  await tick();
  const geoAsk = events.filter((e) => e.type === 'permission').at(-1);
  c.answerPermission({ id: geoAsk.ask.id, allow: false });
  assert.equal(await geo, false);
  assert.equal(await askPage(fake, view, 'geolocation'), false);
  assert.equal(c.answerPermission({ id: geoAsk.ask.id, allow: true }).code, 'not_found', 'an answered question cannot be answered again');
  assert.equal(c.answerPermission({ id: 'nope', allow: true }).code, 'bad_request');
  // Never-askable permissions are denied without a question.
  assert.equal(await askPage(fake, view, 'midiSysex'), false);
  assert.ok(security.some((s) => s.kind === 'browser_permission' && s.answer === 'allowed'));
  // Revoked in Settings: the site asks again.
  c.permissions.revoke({ origin: 'https://example.com', permission: 'microphone' });
  const mic = askPage(fake, view, 'media', { mediaTypes: ['audio'] });
  await tick();
  assert.equal(events.filter((e) => e.type === 'permission').at(-1).ask.permissions[0], 'microphone');
  c.shutdown();
  assert.equal(await mic, false, 'closing the app answers open questions with no');
});

test('permissions: never asked while automation drives the tab; automation taking over drops an open question', async () => {
  const { c, fake, events, settings, security } = permissionRig();
  const tab = (await c.newTab({ url: 'https://example.com/' })).tab;
  const view = fake.views[0];
  c._tabs.get(tab.id).automating = 1;
  assert.equal(await askPage(fake, view, 'notifications'), false);
  assert.equal(events.some((e) => e.type === 'permission'), false, 'no question while Jarvis drives the page');
  assert.ok(security.some((s) => s.kind === 'browser_permission' && s.answer === 'denied_automation'));
  assert.equal(settings.permissionOf('https://example.com', 'notifications'), null, 'and nothing is remembered');
  c._tabs.get(tab.id).automating = 0;
  const open = askPage(fake, view, 'clipboard-read');
  await tick();
  assert.equal(c.permissions.pending({}).asks.length, 1);
  c._emit('automation', { tabId: tab.id, active: true, action: 'click' });
  assert.equal(await open, false);
  assert.equal(c.permissions.pending({}).asks.length, 0);
  assert.equal(settings.permissionOf('https://example.com', 'clipboard-read'), null);
  // Closing the tab drops its question too.
  const again = askPage(fake, view, 'clipboard-read');
  await tick();
  c.closeTab({ tabId: tab.id });
  assert.equal(await again, false);
  c.shutdown();
});

test('permissions IPC: answer, pending, list, revoke; checked; wired in preload and types', async () => {
  const settings = createBrowserSettings({});
  const { c, fake } = makeBrowser({ settings });
  registerBrowser({ getController: () => c, settings, isLocked: () => false, getWindow: () => fake.win, log: quiet });
  const main = fake.win.webContents;
  await c.newTab({ url: 'https://example.com/' });
  const answer = askPage(fake, fake.views[0], 'geolocation');
  await tick();
  const [ask] = (await invoke('browser:permission-pending', {}, main)).asks;
  assert.equal(ask.origin, 'https://example.com');
  assert.equal((await invoke('browser:permission-answer', { id: ask.id, allow: 'yes' }, main)).code, 'bad_request');
  assert.equal((await invoke('browser:permission-answer', { id: ask.id, allow: true }, main)).ok, true);
  assert.equal(await answer, true);
  assert.deepEqual((await invoke('browser:permissions', {}, main)).permissions.map((p) => [p.origin, p.permission, p.allow]), [['https://example.com', 'geolocation', true]]);
  assert.equal((await invoke('browser:permission-revoke', { origin: 'file:///x' }, main)).code, 'bad_request');
  assert.equal((await invoke('browser:permission-revoke', { origin: 'https://example.com', permission: 'midi' }, main)).code, 'bad_request');
  assert.equal((await invoke('browser:permission-revoke', { origin: 'https://example.com' }, main)).removed, 1);
  assert.deepEqual((await invoke('browser:permissions', {}, main)).permissions, []);
  for (const ch of ['browser:permission-answer', 'browser:permission-pending', 'browser:permissions', 'browser:permission-revoke']) assert.ok(CHANNELS.includes(ch), ch);
  c.shutdown();
});

// ── suspension keeps in-page state ───────────────────────────────────────────

test('suspension: a busy page (focused field or unsent text) stays live; others keep their scroll and get it back', async () => {
  const pages = new Map(); // url -> what the page answers
  const scrolled = [];
  const isolatedFn = (code, wc) => {
    if (code.includes('function pageSuspendState')) return pages.get(wc.url) || { busy: false, reason: '', x: 0, y: 0 };
    if (code.includes('function pageScrollRestore')) { scrolled.push({ url: wc.url, opts: JSON.parse(code.slice(code.lastIndexOf('({') + 1, -1)) }); return { x: 0, y: 0 }; }
    return null;
  };
  const fake = fakeElectron({ isolated: isolatedFn });
  const clock = { t: 1_000_000 };
  const events = [];
  const warnings = [];
  const c = createBrowserController({ electron: fake.electron, getWindow: () => fake.win, lookup, log: { log() {}, warn: (m) => warnings.push(m) }, idGen: counterIds(), now: () => clock.t, sweepMs: 0 });
  c.on((e) => events.push(e));
  const typing = await c.newTab({ url: 'https://example.com/form' });
  const focused = await c.newTab({ url: 'https://example.com/search' });
  const reading = await c.newTab({ url: 'https://news.example/long' });
  const shownTab = await c.newTab({ url: 'https://example.com/shown' });
  c.setView({ rect: { x: 0, y: 0, width: 100, height: 100 } });
  pages.set('https://example.com/form', { busy: true, reason: 'unsent', x: 0, y: 0 });
  pages.set('https://example.com/search', { busy: true, reason: 'focused', x: 0, y: 0 });
  pages.set('https://news.example/long', { busy: false, reason: '', x: 0, y: 1800 });
  clock.t += 11 * 60 * 1000;
  const swept = await c.sweepIdle();
  assert.deepEqual(swept.suspended, [reading.tab.id]);
  assert.deepEqual(swept.kept.sort(), [typing.tab.id, focused.tab.id].sort());
  assert.equal(c.list({}).tabs.find((t) => t.id === typing.tab.id).live, true, 'typed text is not thrown away');
  assert.equal(c.list({}).tabs.find((t) => t.id === shownTab.tab.id).live, true);
  assert.ok(warnings.some((w) => /typed text not sent yet/.test(w)) && warnings.some((w) => /a field has the focus/.test(w)), 'a warning says why');
  assert.ok(!warnings.some((w) => /form|search/.test(w.replace(/example\.com/g, ''))), 'the warning names the site only');
  assert.ok(events.some((e) => e.type === 'tab-updated' && e.what === 'kept' && e.tab.id === typing.tab.id));
  // Back on screen: the page loads again and is scrolled to where it was.
  c.switchTab({ tabId: reading.tab.id });
  await tick();
  await tick();
  assert.deepEqual(scrolled, [{ url: 'https://news.example/long', opts: { x: 0, y: 1800 } }]);
  // Only once: a later navigation of that tab starts at the top.
  await c.navigate({ tabId: reading.tab.id, input: 'https://news.example/other' });
  assert.equal(scrolled.length, 1);
  c.shutdown();
});

test('suspension: the page check reports busy fields and scroll, never values', () => {
  const field = (o) => ({ tagName: 'INPUT', type: 'text', value: '', defaultValue: '', disabled: false, ...o });
  const run = (doc, scroll = { x: 0, y: 0 }) => JSON.parse(JSON.stringify(vm.runInNewContext(guards.pageScript(guards.pageSuspendState), { document: doc, scrollX: scroll.x, scrollY: scroll.y })));
  const body = { tagName: 'BODY' };
  const doc = (els, active = body) => ({ body, activeElement: active, querySelectorAll: () => els });
  assert.deepEqual(run(doc([field({ value: 'a', defaultValue: 'a' })]), { x: 0, y: 250 }), { busy: false, reason: '', x: 0, y: 250 });
  assert.deepEqual(run(doc([field({ value: 'secret words' })])), { busy: true, reason: 'unsent', x: 0, y: 0 });
  assert.equal(run(doc([], field({}))).reason, 'focused');
  assert.equal(run(doc([], { tagName: 'DIV', isContentEditable: true })).reason, 'focused');
  assert.equal(run(doc([], field({ type: 'checkbox' }))).busy, false, 'a focused checkbox is not a text field');
  assert.equal(run(doc([field({ type: 'checkbox', checked: true, defaultChecked: false })])).reason, 'unsent');
  assert.equal(run(doc([{ tagName: 'SELECT', type: 'select-one', options: [{ selected: true, defaultSelected: false }] }])).reason, 'unsent');
  assert.equal(run(doc([field({ type: 'hidden', value: 'x' })])).busy, false);
  assert.equal(JSON.stringify(run(doc([field({ value: 'secret words' })]))).includes('secret'), false);
});
