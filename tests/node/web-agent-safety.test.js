'use strict';
// The web agent's ask-before-important-actions gate and page redaction (P3, logic ported from ERIX).
const test = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { WebAgent, pageScript, pageInspect, validateAction } = require('../../electron/services/web-agent');

function fakeEl({ tag = 'button', text = '', attrs = {}, form = null, parentText = '' } = {}) {
  return {
    tagName: tag.toUpperCase(),
    id: '',
    innerText: text,
    isConnected: true,
    isContentEditable: false,
    disabled: false,
    form,
    parentElement: parentText ? { innerText: parentText, parentElement: null } : null,
    getAttribute: (n) => (n in attrs ? attrs[n] : null),
    closest: () => null,
    scrollIntoView() {},
    focus() {},
    select() {},
    getBoundingClientRect: () => ({ left: 10, top: 10, width: 100, height: 20, right: 110, bottom: 30 }),
  };
}

function fakeForm(submitLabels, action = '') {
  const subs = submitLabels.map((t) => fakeEl({ text: t }));
  return { getAttribute: (n) => (n === 'action' ? action || null : null), action, id: '', querySelectorAll: () => subs };
}

function makePage({ refs, active = null, bodyText = '' }) {
  return (code) => {
    const window = { __jarvisRefs: refs };
    const ctx = vm.createContext({
      window, innerHeight: 900, innerWidth: 1280, CSS: { escape: (s) => s }, scrollY: 0,
      location: { href: 'https://shop.example/cart' },
      getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }),
      document: {
        title: 'Shop', body: { innerText: bodyText }, activeElement: active, documentElement: { scrollHeight: 3000 },
        querySelector: () => null, querySelectorAll: () => [],
      },
    });
    return vm.runInContext(code, ctx);
  };
}

function fakeElectron(run) {
  const inputs = [];
  const ses = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {}, setDisplayMediaRequestHandler() {},
    clearStorageData: async () => {}, clearCache: async () => {},
    webRequest: { onBeforeRequest() {}, onResponseStarted() {} },
  });
  class BrowserWindow {
    constructor() {
      this.destroyed = false;
      const wc = Object.assign(new EventEmitter(), {
        url: 'about:blank', inserted: '',
        isDestroyed: () => this.destroyed, isLoading: () => false, canGoBack: () => false,
        setAudioMuted() {}, setWindowOpenHandler() {},
        loadURL: async (u) => { wc.url = u; },
        getURL: () => wc.url, getTitle: () => 'Shop', stop() {},
        insertText(t) { wc.inserted += t; },
        sendInputEvent(e) { inputs.push(e); },
        executeJavaScriptInIsolatedWorld: async (_id, scripts) => run(scripts[0].code),
      });
      this.webContents = wc;
    }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; }
  }
  return { electron: { BrowserWindow, session: { fromPartition: () => ses } }, inputs };
}

const lookup = (host, _opts, cb) => cb(null, [{ address: '93.184.216.34', family: 4 }]);

async function agentWith(page, opts = {}) {
  const fake = fakeElectron(page);
  const security = [];
  const asked = [];
  const agent = new WebAgent({
    electron: fake.electron, lookup,
    onSecurity: (kind, fields) => security.push({ kind, ...fields }),
    ...('answer' in opts ? { askUser: async (q) => { asked.push(q); return opts.answer; } } : {}),
    getSettings: opts.settings ? () => opts.settings : undefined,
  });
  await agent.run('open', { url: 'https://shop.example/cart' });
  return { agent, fake, security, asked };
}

const clicks = (inputs) => inputs.filter((e) => e.type === 'mouseDown').length;

test('validate: approved passes through only as an explicit true', () => {
  assert.equal(validateAction('click', { index: 1, approved: true }).args.approved, true);
  assert.equal(validateAction('click', { index: 1, approved: 'yes' }).args.approved, false);
  assert.equal(validateAction('press', { key: 'enter' }).args.approved, false);
});

test('inspect: label, kind, context and look-alikes come back; nothing focused = none', () => {
  const refs = [fakeEl({ text: 'Delete', parentText: 'Holiday photo · Delete' }), fakeEl({ text: 'Delete' }), fakeEl({ tag: 'a', text: 'Home' })];
  const info = makePage({ refs })(pageScript(pageInspect, { index: 0 }));
  assert.equal(info.label, 'Delete');
  assert.equal(info.kind, 'button');
  assert.equal(info.context, 'Holiday photo · Delete');
  assert.deepEqual(info.others.map((o) => [o.index, o.label, o.kind]), [[1, 'Delete', 'button'], [2, 'Home', 'link']]);
  assert.deepEqual(makePage({ refs, active: null })(pageScript(pageInspect, { index: -1, focused: true })), { ok: true, none: true });
});

test('three look-alike Delete buttons: the user is asked, which one is named, approve clicks', async () => {
  const refs = [fakeEl({ text: 'Delete', parentText: 'Holiday photo · Delete' }), fakeEl({ text: 'Delete' }), fakeEl({ text: 'Delete' })];
  const { agent, fake, security, asked } = await agentWith(makePage({ refs }), { answer: true });
  const r = await agent.run('click', { index: 0 });
  assert.equal(r.ok, true);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].summary, 'Jarvis wants to click "Delete" on shop.example.');
  assert.match(asked[0].detail, /3 things on this page that look the same/);
  assert.match(asked[0].detail, /Holiday photo/);
  assert.equal(clicks(fake.inputs), 1);
  const risky = security.find((s) => s.kind === 'risky_action');
  assert.equal(risky.area, 'web');
  assert.equal(risky.outcome, 'approved');
  assert.equal(risky.ambiguous, true);
  agent.shutdown();
});

test('declined (or no answer): not clicked, the model is told not to retry', async () => {
  const refs = [fakeEl({ text: 'Place order' })];
  const { agent, fake, security } = await agentWith(makePage({ refs }), { answer: false });
  const r = await agent.run('click', { index: 0 });
  assert.equal(r.code, 'declined');
  assert.equal(clicks(fake.inputs), 0);
  assert.equal(security.find((s) => s.kind === 'risky_action').outcome, 'declined');
  agent.shutdown();
});

test("the engine's own yes counts, unless the target is ambiguous", async () => {
  const one = await agentWith(makePage({ refs: [fakeEl({ text: 'Buy now' })] }), { answer: false });
  assert.equal((await one.agent.run('click', { index: 0, approved: true })).ok, true);
  assert.equal(one.asked.length, 0);
  assert.equal(one.security.find((s) => s.kind === 'risky_action').outcome, 'approved_by_user_in_engine');
  one.agent.shutdown();

  const two = await agentWith(makePage({ refs: [fakeEl({ text: 'Buy now' }), fakeEl({ text: 'Buy now' })] }), { answer: false });
  assert.equal((await two.agent.run('click', { index: 1, approved: true })).code, 'declined');
  assert.equal(two.asked.length, 1);
  two.agent.shutdown();
});

test('no banner wired: a committing click is refused, an ordinary one runs', async () => {
  const refs = [fakeEl({ text: 'Submit' }), fakeEl({ tag: 'a', text: 'Next page' })];
  const { agent, fake } = await agentWith(makePage({ refs }));
  assert.equal((await agent.run('click', { index: 0 })).code, 'needs_user');
  assert.equal((await agent.run('click', { index: 1 })).ok, true);
  assert.equal(clicks(fake.inputs), 1);
  agent.shutdown();
});

test('setting off: no question (the engine still asks for buy / pay / send on its side)', async () => {
  const refs = [fakeEl({ text: 'Delete' }), fakeEl({ text: 'Delete' })];
  const { agent, asked } = await agentWith(makePage({ refs }), { answer: false, settings: { askBeforeImportant: false, redactPageText: true } });
  assert.equal((await agent.run('click', { index: 0 })).ok, true);
  assert.equal(asked.length, 0);
  agent.shutdown();
});

test('Enter in a form whose button pays is asked about; Enter in a search box is not', async () => {
  const payField = fakeEl({ tag: 'input', attrs: { type: 'text', name: 'holder' }, form: fakeForm(['Pay now']) });
  const pay = await agentWith(makePage({ refs: [payField], active: payField }), { answer: false });
  assert.equal((await pay.agent.run('press', { key: 'enter' })).code, 'declined');
  assert.match(pay.asked[0].summary, /press Enter on/);
  pay.agent.shutdown();

  const search = fakeEl({ tag: 'input', attrs: { type: 'search', name: 'q' }, form: fakeForm(['Search']) });
  const s = await agentWith(makePage({ refs: [search], active: search }), { answer: false });
  assert.equal((await s.agent.run('press', { key: 'enter' })).ok, true);
  assert.equal(s.asked.length, 0);
  assert.equal((await s.agent.run('press', { key: 'tab' })).ok, true);
  s.agent.shutdown();
});

test('typing into a confirm-delete box is asked about, with the text shown; a search box is not', async () => {
  const confirm = fakeEl({ tag: 'input', attrs: { type: 'text', 'aria-label': 'Type DELETE to confirm' } });
  const a = await agentWith(makePage({ refs: [confirm] }), { answer: true });
  assert.equal((await a.agent.run('type', { index: 0, text: 'DELETE' })).ok, true);
  assert.match(a.asked[0].detail, /Text to type: DELETE/);
  a.agent.shutdown();

  const q = fakeEl({ tag: 'input', attrs: { type: 'search', 'aria-label': 'Search' } });
  const b = await agentWith(makePage({ refs: [q] }), { answer: false });
  assert.equal((await b.agent.run('type', { index: 0, text: 'phones' })).ok, true);
  assert.equal(b.asked.length, 0);
  b.agent.shutdown();
});

test('a stale index is refused before anything is asked', async () => {
  const { agent, asked } = await agentWith(makePage({ refs: [] }), { answer: true });
  assert.equal((await agent.run('click', { index: 4 })).code, 'stale_index');
  assert.equal(asked.length, 0);
  agent.shutdown();
});

test('read: card numbers, tokens and codes are hidden from the model, with the count; setting off keeps them', async () => {
  const body = 'Saved card 4111 1111 1111 1111. Your verification code is 482913. Order 123456.';
  const on = await agentWith(makePage({ refs: [], bodyText: body }), { answer: true });
  const r = await on.agent.run('read', {});
  assert.equal(r.ok, true);
  assert.ok(!r.text.includes('4111 1111'));
  assert.ok(!r.text.includes('482913'));
  assert.ok(r.text.includes('Order 123456'));
  assert.equal(r.redacted, 2);
  on.agent.shutdown();

  const off = await agentWith(makePage({ refs: [], bodyText: body }), { answer: true, settings: { askBeforeImportant: true, redactPageText: false } });
  const raw = await off.agent.run('read', {});
  assert.ok(raw.text.includes('4111 1111 1111 1111'));
  assert.equal(raw.redacted, undefined);
  off.agent.shutdown();
});
