'use strict';
const test = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const {
  WebAgent, precheckUrl, checkUrl, classifyField, validateAction, pageScript, pageTarget, isInlineScheme, MAX_ACTIONS,
} = require('../../electron/services/web-agent');

// A fake dns.lookup: host -> list of addresses.
const fakeLookup = (table) => (host, _opts, cb) => {
  const addrs = table[host];
  if (!addrs) return cb(Object.assign(new Error('nf'), { code: 'ENOTFOUND' }));
  return cb(null, addrs.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })));
};

// ── URL policy ──────────────────────────────────────────────────────────────

test('precheck: only public http(s) URLs', () => {
  assert.equal(precheckUrl('https://example.com/a').ok, true);
  assert.equal(precheckUrl('http://example.com/').ok, true);
  for (const bad of ['file:///C:/Windows/win.ini', 'javascript:alert(1)', 'chrome://settings', 'ftp://example.com/', 'data:text/html,hi', '', 'not a url']) {
    assert.equal(precheckUrl(bad).ok, false, bad);
  }
  assert.equal(precheckUrl('https://user:pw@example.com/').code, 'credentials_refused');
  for (const local of ['http://localhost:3000/', 'http://printer.local/', 'http://db.internal/', 'http://intranet/', 'http://router.home.arpa/']) {
    assert.equal(precheckUrl(local).code, 'address_refused', local);
  }
  for (const ip of ['http://127.0.0.1/', 'http://10.1.2.3/', 'http://192.168.0.1/', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]/', 'http://[fe80::1]/', 'http://[::ffff:127.0.0.1]/', 'http://100.64.0.1/']) {
    assert.equal(precheckUrl(ip).code, 'address_refused', ip);
  }
  assert.equal(precheckUrl('http://8.8.8.8/').ok, true);
  assert.equal(precheckUrl(`https://example.com/${'a'.repeat(5000)}`).code, 'invalid_url');
});

test('checkUrl resolves DNS and refuses private answers (any address)', async () => {
  const lookup = fakeLookup({
    'example.com': ['93.184.216.34'],
    'evil.example': ['93.184.216.34', '127.0.0.1'],
    'meta.example': ['169.254.169.254'],
    'v6.example': ['fd00::1'],
  });
  assert.equal((await checkUrl('https://example.com/', { lookup })).ok, true);
  assert.equal((await checkUrl('https://evil.example/', { lookup })).code, 'address_refused');
  assert.equal((await checkUrl('https://meta.example/', { lookup })).code, 'address_refused');
  assert.equal((await checkUrl('https://v6.example/', { lookup })).code, 'address_refused');
  assert.equal((await checkUrl('https://nowhere.example/', { lookup })).code, 'dns_failed');
});

test('checkUrl caches definite answers only', async () => {
  let calls = 0;
  const table = { 'a.example': ['93.184.216.34'] };
  const lookup = (host, opts, cb) => { calls += 1; fakeLookup(table)(host, opts, cb); };
  const cache = new Map();
  await checkUrl('https://a.example/1', { lookup, cache });
  await checkUrl('https://a.example/2', { lookup, cache });
  assert.equal(calls, 1);
  await checkUrl('https://b.example/', { lookup, cache });
  await checkUrl('https://b.example/', { lookup, cache });
  assert.equal(calls, 3, 'DNS failures are not cached');
});

test('inline schemes skip the address check', () => {
  assert.equal(isInlineScheme('data:image/png;base64,xx'), true);
  assert.equal(isInlineScheme('blob:https://example.com/uuid'), true);
  assert.equal(isInlineScheme('https://example.com/'), false);
});

// ── Field classifier ────────────────────────────────────────────────────────

test('password, payment and code fields are sensitive', () => {
  assert.equal(classifyField({ tag: 'input', type: 'password' }), 'password');
  assert.equal(classifyField({ tag: 'input', type: 'PASSWORD' }), 'password');
  assert.equal(classifyField({ tag: 'input', type: 'text', autocomplete: 'current-password' }), 'password');
  assert.equal(classifyField({ tag: 'input', type: 'text', name: 'user_passwd' }), 'password');
  assert.equal(classifyField({ tag: 'input', type: 'tel', autocomplete: 'cc-number' }), 'payment');
  assert.equal(classifyField({ tag: 'input', autocomplete: 'billing cc-csc' }), 'payment');
  assert.equal(classifyField({ tag: 'select', autocomplete: 'cc-exp-month' }), 'payment');
  assert.equal(classifyField({ tag: 'input', label: 'Card number' }), 'payment');
  assert.equal(classifyField({ tag: 'input', id: 'cvv' }), 'payment');
  assert.equal(classifyField({ tag: 'input', placeholder: 'Security code' }), 'payment');
  assert.equal(classifyField({ tag: 'input', name: 'iban' }), 'payment');
  assert.equal(classifyField({ tag: 'input', autocomplete: 'one-time-code' }), 'code');
  assert.equal(classifyField({ tag: 'input', label: 'Enter the verification code' }), 'code');
  assert.equal(classifyField({ tag: 'input', name: 'otp' }), 'code');
});

test('ordinary fields are not sensitive', () => {
  assert.equal(classifyField({ tag: 'input', type: 'search', name: 'q', label: 'Search' }), '');
  assert.equal(classifyField({ tag: 'input', type: 'email', autocomplete: 'email' }), '');
  assert.equal(classifyField({ tag: 'textarea', label: 'Message' }), '');
  assert.equal(classifyField({ tag: 'input', label: 'PIN code (postal)' }), '');
  assert.equal(classifyField({ tag: 'input', label: 'City' }), '');
  assert.equal(classifyField(null), '');
});

// ── Action validation ───────────────────────────────────────────────────────

test('action validation', () => {
  assert.equal(validateAction('explode', {}).code, 'bad_action');
  assert.equal(validateAction('open', {}).code, 'bad_request');
  assert.deepEqual(validateAction('open', { url: ' https://example.com ' }).args, { url: 'https://example.com' });
  assert.equal(validateAction('click', { index: -1 }).ok, false);
  assert.equal(validateAction('click', { index: 1.5 }).ok, false);
  assert.equal(validateAction('click', { index: '3' }).args.index, 3);
  assert.equal(validateAction('type', { index: 1 }).ok, false);
  assert.equal(validateAction('type', { index: 1, text: 'x'.repeat(2001) }).ok, false);
  assert.equal(validateAction('type', { index: 1, text: 'a\u0000b' }).ok, false);
  assert.equal(validateAction('type', { index: 1, text: 'hello\nworld' }).ok, true);
  assert.equal(validateAction('press', { key: 'enter' }).args.key, 'Enter');
  assert.equal(validateAction('press', { key: 'Esc' }).args.key, 'Escape');
  assert.equal(validateAction('press', { key: 'Ctrl+A' }).ok, false);
  assert.equal(validateAction('press', { key: 'F5' }).ok, false);
  assert.equal(validateAction('scroll', {}).args.direction, 'down');
  assert.equal(validateAction('scroll', { direction: 'left' }).ok, false);
  assert.equal(validateAction('read', 'junk').ok, true);
});

// ── The isolated-world script, run in a fake DOM ────────────────────────────

function fakeElement({ tag = 'input', attrs = {}, id = '', label = '' } = {}) {
  return {
    tagName: tag.toUpperCase(),
    id,
    isConnected: true,
    isContentEditable: false,
    focused: false,
    getAttribute: (n) => (n in attrs ? attrs[n] : null),
    closest: (sel) => (sel === 'label' && label ? { innerText: label } : null),
    scrollIntoView() {},
    focus() { this.focused = true; },
    select() { this.selected = true; },
    getBoundingClientRect: () => ({ left: 10, top: 10, width: 100, height: 20, right: 110, bottom: 30 }),
  };
}

function runInFakePage(code, refs) {
  const window = { __jarvisRefs: refs };
  const ctx = vm.createContext({
    window, innerHeight: 900, innerWidth: 1280, CSS: { escape: (s) => s },
    document: { querySelector: () => null, documentElement: { scrollHeight: 3000 } },
    scrollY: 0,
  });
  ctx.scrollBy = (_x, y) => { ctx.scrollY += y; };
  ctx.scrollTo = (_x, y) => { ctx.scrollY = y; };
  return vm.runInContext(code, ctx);
}

test('page script refuses to focus a password field and reports it', () => {
  const pw = fakeElement({ attrs: { type: 'password' } });
  const card = fakeElement({ attrs: { type: 'text', autocomplete: 'cc-number' } });
  const search = fakeElement({ attrs: { type: 'search', name: 'q' } });
  const r1 = runInFakePage(pageScript(pageTarget, { index: 0, focus: true, text: 'x' }), [pw, card, search]);
  assert.equal(r1.sensitive, 'password');
  assert.equal(pw.focused, false);
  const r2 = runInFakePage(pageScript(pageTarget, { index: 1, focus: true, text: 'x' }), [pw, card, search]);
  assert.equal(r2.sensitive, 'payment');
  assert.equal(card.focused, false);
  const r3 = runInFakePage(pageScript(pageTarget, { index: 2, focus: true, text: 'x' }), [pw, card, search]);
  assert.equal(r3.sensitive, '');
  assert.equal(r3.editable, true);
  assert.equal(search.focused, true);
  const gone = runInFakePage(pageScript(pageTarget, { index: 7 }), [pw]);
  assert.equal(gone.code, 'stale_index');
});

test('page script does not embed page strings: only JSON options', () => {
  const code = pageScript(pageTarget, { index: 0, text: '"); require("child_process") //' });
  // The text is a JSON string literal argument, not code.
  assert.ok(code.includes(JSON.stringify('"); require("child_process") //')));
  assert.ok(code.includes('function classifyField'));
});

// ── The service with a fake Electron ────────────────────────────────────────

function fakeElectron(pageRefs) {
  const created = [];
  const ses = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler(fn) { this.perm = fn; },
    setPermissionCheckHandler(fn) { this.check = fn; },
    setDevicePermissionHandler() {},
    setDisplayMediaRequestHandler() {},
    clearStorageData: async () => {},
    clearCache: async () => {},
    webRequest: { onBeforeRequest(fn) { ses.before = fn; }, onResponseStarted(fn) { ses.started = fn; } },
  });
  class BrowserWindow {
    constructor(opts) {
      this.opts = opts;
      this.destroyed = false;
      const wc = Object.assign(new EventEmitter(), {
        url: 'about:blank',
        inserted: '',
        isDestroyed: () => this.destroyed,
        isLoading: () => false,
        canGoBack: () => false,
        setAudioMuted() {},
        setWindowOpenHandler(fn) { wc.openHandler = fn; },
        loadURL: async (u) => { wc.url = u; },
        getURL: () => wc.url,
        getTitle: () => 'Example',
        stop() {},
        insertText(t) { wc.inserted += t; },
        sendInputEvent() {},
        executeJavaScriptInIsolatedWorld: async (_id, scripts) => runInFakePage(scripts[0].code, pageRefs),
      });
      this.webContents = wc;
      created.push(this);
    }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; }
  }
  return { electron: { BrowserWindow, session: { fromPartition: (p) => { ses.partition = p; return ses; } } }, created, ses };
}

const publicLookup = fakeLookup({ 'example.com': ['93.184.216.34'], 'intranet.example': ['10.0.0.5'] });

test('service: no session, private URL, window locked down', async () => {
  const fake = fakeElectron([]);
  const agent = new WebAgent({ electron: fake.electron, lookup: publicLookup });
  assert.equal((await agent.run('read', {})).code, 'no_session');
  assert.equal((await agent.run('open', { url: 'https://intranet.example/' })).code, 'address_refused');
  assert.equal(fake.created.length, 0, 'no window for a refused URL');
  const ok = await agent.run('open', { url: 'https://example.com/' });
  assert.equal(ok.ok, true);
  const prefs = fake.created[0].opts.webPreferences;
  assert.equal(prefs.contextIsolation, true);
  assert.equal(prefs.sandbox, true);
  assert.equal(prefs.nodeIntegration, false);
  assert.equal(prefs.webSecurity, true);
  assert.equal(prefs.preload, undefined);
  assert.equal(fake.ses.partition.startsWith('persist:'), false);
  assert.equal(fake.created[0].opts.show, false);
  // Permissions denied, window.open denied, downloads cancelled.
  let granted = null;
  fake.ses.perm(null, 'media', (v) => { granted = v; });
  assert.equal(granted, false);
  assert.equal(fake.ses.check(), false);
  assert.deepEqual(fake.created[0].webContents.openHandler({ url: 'https://example.com/' }), { action: 'deny' });
  let cancelled = false; let prevented = false;
  fake.ses.emit('will-download', { preventDefault: () => { prevented = true; } }, { cancel: () => { cancelled = true; } });
  assert.ok(cancelled && prevented);
  // Sub-resource requests to private ranges are cancelled; public and data: pass.
  const ask = (url) => new Promise((resolve) => fake.ses.before({ url }, resolve));
  assert.deepEqual(await ask('http://192.168.1.1/x.png'), { cancel: true });
  assert.deepEqual(await ask('https://intranet.example/api'), { cancel: true });
  assert.deepEqual(await ask('ws://localhost:9000/'), { cancel: true });
  assert.deepEqual(await ask('https://example.com/app.js'), {});
  assert.deepEqual(await ask('data:image/png;base64,AA=='), {});
  // Navigation guards.
  let stopped = false;
  fake.created[0].webContents.emit('will-navigate', { url: 'http://127.0.0.1:8080/', preventDefault: () => { stopped = true; } });
  assert.equal(stopped, true);
  stopped = false;
  fake.created[0].webContents.emit('will-redirect', { url: 'file:///etc/passwd', preventDefault: () => { stopped = true; } });
  assert.equal(stopped, true);
  agent.shutdown();
  assert.equal(fake.created[0].destroyed, true);
  assert.equal((await agent.run('open', { url: 'https://example.com/' })).code, 'closed');
});

test('service: typing into a password field is refused, a search box works', async () => {
  const refs = [fakeElement({ attrs: { type: 'password' } }), fakeElement({ attrs: { type: 'search', name: 'q' } })];
  const fake = fakeElectron(refs);
  const agent = new WebAgent({ electron: fake.electron, lookup: publicLookup });
  await agent.run('open', { url: 'https://example.com/' });
  const refused = await agent.run('type', { index: 0, text: 'hunter2' });
  assert.equal(refused.code, 'sensitive_field');
  assert.equal(fake.created[0].webContents.inserted, '');
  const typed = await agent.run('type', { index: 1, text: 'weather dhaka' });
  assert.equal(typed.ok, true);
  assert.equal(fake.created[0].webContents.inserted, 'weather dhaka');
  agent.shutdown();
});

test('service: action cap per session, reset by close', async () => {
  const fake = fakeElectron([]);
  const agent = new WebAgent({ electron: fake.electron, lookup: publicLookup, maxActions: 3 });
  assert.equal((await agent.run('open', { url: 'https://example.com/' })).ok, true);
  assert.equal((await agent.run('back', {})).code, 'no_history');
  assert.deepEqual(await agent.run('scroll', { direction: 'down' }), { ok: true, y: 720, max: 2100 });
  assert.equal((await agent.run('back', {})).code, 'action_limit');
  assert.equal((await agent.run('close', {})).closed, true);
  assert.equal((await agent.run('open', { url: 'https://example.com/' })).ok, true);
  agent.shutdown();
  assert.equal(MAX_ACTIONS, 60);
});

test('service: idle auto-close', async () => {
  const fake = fakeElectron([]);
  const agent = new WebAgent({ electron: fake.electron, lookup: publicLookup, idleMs: 30 });
  await agent.run('open', { url: 'https://example.com/' });
  assert.equal(agent.status().open, true);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(agent.status().open, false);
  assert.equal(fake.created[0].destroyed, true);
});

test('service: per-action timeout', async () => {
  const fake = fakeElectron([]);
  const agent = new WebAgent({ electron: fake.electron, lookup: publicLookup, openTimeoutMs: 40 });
  const { BrowserWindow } = fake.electron;
  fake.electron.BrowserWindow = class extends BrowserWindow {
    constructor(o) { super(o); this.webContents.loadURL = () => new Promise(() => {}); }
  };
  const r = await agent.run('open', { url: 'https://example.com/' });
  assert.equal(r.code, 'timeout');
  agent.shutdown();
});

test('service: a response from a private address closes the session', async () => {
  const fake = fakeElectron([]);
  const agent = new WebAgent({ electron: fake.electron, lookup: publicLookup });
  await agent.run('open', { url: 'https://example.com/' });
  fake.ses.started({ url: 'https://example.com/x', ip: '127.0.0.1' });
  await new Promise((r) => setImmediate(r));
  assert.equal(agent.status().open, false);
});

test('read snapshot indexes links and controls and marks password fields', () => {
  const { pageSnapshot } = require('../../electron/services/web-agent');
  const link = Object.assign(fakeElement({ tag: 'a' }), { href: 'https://example.com/next', innerText: 'Next page', title: '' });
  const jsLink = Object.assign(fakeElement({ tag: 'a' }), { href: 'javascript:void(0)', innerText: 'Bad' });
  const pw = fakeElement({ attrs: { type: 'password', name: 'pass' }, label: 'Password' });
  const q = fakeElement({ attrs: { type: 'search', name: 'q', placeholder: 'Search' } });
  const btn = Object.assign(fakeElement({ tag: 'button' }), { innerText: 'Go' });
  const window = {};
  const ctx = vm.createContext({
    window,
    location: { href: 'https://example.com/' },
    getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }),
    CSS: { escape: (s) => s },
    document: {
      title: 'Example  page',
      body: { innerText: 'Hello\n\n\n\nworld' },
      querySelector: () => null,
      querySelectorAll: (sel) => (sel === 'a[href]' ? [link, jsLink] : [pw, q, btn]),
    },
  });
  const snap = vm.runInContext(pageScript(pageSnapshot, { maxText: 100, maxLinks: 60, maxControls: 60 }), ctx);
  assert.equal(snap.title, 'Example page');
  assert.equal(snap.text, 'Hello\n\nworld');
  assert.deepEqual(snap.links.map((l) => [l.index, l.text]), [[0, 'Next page']]);
  assert.deepEqual(snap.controls.map((c) => [c.index, c.kind, c.blocked || '']), [[1, 'field', 'password'], [2, 'field', ''], [3, 'button', '']]);
  assert.equal(window.__jarvisRefs.length, 4, 'refs kept in the isolated world, not in the DOM');
});

test('voice manager runs engine browser events and posts the result back', async () => {
  const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');
  const os = require('node:os');
  const calls = [];
  const webAgent = { run: async (action, args) => ({ ok: true, action, args }), close() {} };
  const mgr = new VoiceBetaManager({ userDataDir: os.tmpdir(), webAgent });
  mgr._request = async (method, route, body) => { calls.push([method, route, body]); return { status: 200, data: { ok: true } }; };
  await mgr._onBrowser({ event: 'browser', id: 'abc123', action: 'open', args: { url: 'https://example.com/' } });
  assert.deepEqual(calls[0], ['POST', '/browser/result', { id: 'abc123', result: { ok: true, action: 'open', args: { url: 'https://example.com/' } } }]);
  await mgr._onBrowser({ event: 'browser', id: '../bad id', action: 'open', args: {} });
  assert.equal(calls.length, 1, 'bad ids are dropped');
  const bare = new VoiceBetaManager({ userDataDir: os.tmpdir() });
  const bareCalls = [];
  bare._request = async (m, r, b) => { bareCalls.push(b); return { status: 200, data: {} }; };
  await bare._onBrowser({ id: 'x1', action: 'read', args: {} });
  assert.equal(bareCalls[0].result.code, 'unavailable');
});
