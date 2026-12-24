'use strict';
// B9 Chrome control: the main-process service (electron/services/chrome-control.js) talking over its real
// 127.0.0.1 channel to the extension's real bridge.js, with a STAND-IN chrome API whose tabs are local jsdom
// pages running the extension's real page.js. No real Chrome, no real site.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { createChromeControl, normalizeSite, siteFor, commitUrl, validateAction } = require('../../electron/services/chrome-control');
const { createBridge, parseCode } = require('../../extensions/jarvis-chrome/bridge');

const EXT_DIR = path.join(__dirname, '..', '..', 'extensions', 'jarvis-chrome');
const PAGE_SRC = fs.readFileSync(path.join(EXT_DIR, 'page.js'), 'utf8');
const EXT_ID = 'abcdefghijklmnopabcdefghijklmnop';
const OTHER_ID = 'ponmlkjihgfedcbaponmlkjihgfedcba';

// ── Local test pages ──
const PAGES = {
  'https://shop.example/shop/items': `<title>Your basket</title><body>
    <p>Card on file 4111 1111 1111 1111 expires soon.</p>
    <a href="https://shop.example/orders">Order history</a>
    <form id="f" action="/search"><input id="q" name="q" aria-label="Search the shop"><button type="submit">Search</button></form>
    <button id="place">Place order</button>
    <label>Password <input id="pw" type="password"></label>
    <label>Card number <input id="cc" name="cardnumber"></label>
    <button class="del">Delete</button><button class="del">Delete</button>
  </body>`,
  'https://shop.example/account': `<title>Account</title><body><p>Hello</p><button id="save">Save notes</button>
    <form id="login" action="/session"><input id="user" name="user" aria-label="User name"><button type="submit">Sign in</button></form></body>`,
  'https://shop.example/checkout': `<title>Checkout</title><body><button id="next">Next</button></body>`,
  'https://evil.example/': `<title>Not allowed</title><body>secret stuff</body>`,
  'http://plain.example/': `<title>Plain</title><body>http</body>`,
};

function makeWindow(url) {
  const dom = new JSDOM(PAGES[url] || '<body>blank</body>', { url, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  w.Element.prototype.getBoundingClientRect = () => ({ left: 10, top: 10, width: 100, height: 20, right: 110, bottom: 30 });
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.scrollTo = () => {}; w.scrollBy = () => {};
  w.clicks = [];
  w.document.addEventListener('click', (e) => w.clicks.push(e.target.id || e.target.className || e.target.tagName), true);
  w.document.addEventListener('submit', (e) => { e.preventDefault(); w.clicks.push(`submit:${e.target.id}`); }, true);
  return w;
}

function fakeChrome({ granted = [] } = {}) {
  const store = (init = {}) => {
    const m = { ...init };
    return {
      get: async (keys) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter((k) => k in m).map((k) => [k, m[k]])),
      set: async (o) => { Object.assign(m, JSON.parse(JSON.stringify(o))); },
      remove: async (keys) => { for (const k of keys) delete m[k]; },
      _m: m,
    };
  };
  const tabs = new Map();
  const grants = new Set(granted);
  const badges = new Map();
  const originOf = (u) => { try { return `${new URL(u).origin}/*`; } catch { return ''; } };
  const chrome = {
    runtime: { id: EXT_ID },
    storage: { local: store(), session: store() },
    action: {
      setBadgeText: async ({ tabId, text }) => { badges.set(tabId, text); },
      setBadgeBackgroundColor: async () => {},
      setTitle: async () => {},
    },
    permissions: { contains: async ({ origins }) => origins.every((o) => grants.has(o)) },
    tabs: {
      get: async (id) => {
        const t = tabs.get(id);
        if (!t) throw new Error('No tab');
        // Without host access Chrome hides the address and title.
        const seen = grants.has(originOf(t.url));
        return { id, status: 'complete', url: seen ? t.url : undefined, title: seen ? t.win.document.title : undefined };
      },
      update: async (id, { url }) => { const t = tabs.get(id); t.url = url; t.win = makeWindow(url); },
    },
    scripting: {
      executeScript: async ({ target, files, func, args }) => {
        const t = tabs.get(target.tabId);
        if (!t || !grants.has(originOf(t.url))) throw new Error('Cannot access contents of the page');
        if (files) { t.win.eval(PAGE_SRC); return [{ result: undefined }]; }
        // The real func, evaluated inside the page's window (its globalThis = that window).
        const fn = t.win.eval(`(${func.toString()})`);
        return [{ result: JSON.parse(JSON.stringify(fn(...args))) }];
      },
    },
  };
  return {
    chrome,
    open(id, url) { tabs.set(id, { url, win: makeWindow(url) }); },
    win: (id) => tabs.get(id).win,
    navigateTo(id, url) { const t = tabs.get(id); t.url = url; t.win = makeWindow(url); },
    grant: (o) => grants.add(o),
    badges,
  };
}

/** The extension's fetch: a POST from chrome-extension://<id> to 127.0.0.1. */
function extFetch(id = EXT_ID, { host, origin } = {}) {
  return (url, init) => new Promise((resolve, reject) => {
    const u = new URL(url);
    const headers = { ...init.headers, Origin: origin || `chrome-extension://${id}` };
    if (host) headers.Host = host;
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method: init.method, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, json: async () => JSON.parse(text) });
      });
    });
    req.on('error', reject);
    req.end(init.body);
  });
}

async function setup({ ask = async () => true, noBanner = false, granted = ['https://shop.example/*'] } = {}) {
  const risks = [];
  const questions = [];
  const events = [];
  let lockedNow = false;
  const control = createChromeControl({
    isLocked: () => lockedNow,
    askUser: noBanner ? undefined : async (q) => { questions.push(q); return ask(q); },
    emit: (e) => events.push(e),
    recordRisk: (area, fields) => risks.push({ area, ...fields }),
    pollWaitMs: 150,
    commandTimeoutMs: 4000,
    lockCheckMs: 50,
    log: { warn() {} },
  });
  const fake = fakeChrome({ granted });
  const bridge = createBridge({ chrome: fake.chrome, fetchImpl: extFetch(), retryMs: 50 });
  const done = async () => { bridge.stop(); await control.shutdown(); };
  return { control, fake, bridge, risks, questions, events, lock: (v) => { lockedNow = v; }, done };
}

async function pairAndHand(t, { site = 'shop.example', url = 'https://shop.example/shop/items', tabId = 7 } = {}) {
  await t.control.setEnabled(true);
  t.control.addSite(site);
  const p = await t.control.pair();
  assert.equal(p.ok, true, JSON.stringify(p));
  const r = await t.bridge.pair(p.code);
  assert.equal(r.ok, true, JSON.stringify(r));
  t.fake.open(tabId, url);
  const h = await t.bridge.hand(tabId, url);
  return { code: p.code, hand: h };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await wait(20); }
  return false;
}

// ── Pure parts ──

test('sites: normalised host names, https only, subdomains covered, no IPs or junk', () => {
  assert.equal(normalizeSite('https://www.Amazon.com/orders?x=1'), 'amazon.com');
  assert.equal(normalizeSite('mail.google.com'), 'mail.google.com');
  for (const bad of ['', 'localhost', 'com', '127.0.0.1', 'https://a.com:8443', 'ftp://a.com', 'https://u:p@a.com', '*.a.com']) assert.equal(normalizeSite(bad), '', bad);
  assert.equal(siteFor('https://smile.amazon.com/x', ['amazon.com']), 'amazon.com');
  assert.equal(siteFor('https://notamazon.com/', ['amazon.com']), '');
  assert.equal(siteFor('http://amazon.com/', ['amazon.com']), '', 'plain http never matches');
  assert.equal(commitUrl('https://shop.example/checkout'), true);
  assert.equal(commitUrl('https://shop.example/account/login?next=/'), true);
  assert.equal(commitUrl('https://shop.example/orders'), false);
  assert.equal(validateAction('click', { index: 'x' }).ok, false);
  assert.equal(validateAction('type', { index: 1, text: 'a\u0007' }).ok, false);
  assert.equal(validateAction('format_disk', {}).ok, false);
  assert.deepEqual(parseCode('JARVIS-4567-abcdefghijklmnopqrstuvwx'), { port: 4567, secret: 'abcdefghijklmnopqrstuvwx' });
  assert.equal(parseCode('JARVIS-99999999-x'), null);
});

test('off by default: nothing listens, the brain is refused, pairing needs it on', async () => {
  const t = await setup();
  try {
    const s = t.control.status();
    assert.equal(s.enabled, false);
    assert.equal(s.connected, false);
    assert.equal(t.control._port(), 0, 'no port open');
    assert.equal((await t.control.run('read', {})).code, 'off');
    assert.equal((await t.control.pair()).code, 'off');
  } finally { await t.done(); }
});

test('channel: only the paired extension, with the secret, from 127.0.0.1 with the right Host', async () => {
  const t = await setup();
  try {
    await t.control.setEnabled(true);
    const p = await t.control.pair();
    const port = t.control._port();
    assert.ok(port > 0);
    assert.match(p.code, /^JARVIS-\d+-[A-Za-z0-9_-]{20,}$/);
    const secret = p.code.split('-').slice(2).join('-');
    const call = (opts, auth = secret) => extFetch(opts.id || EXT_ID, opts)(`http://127.0.0.1:${port}/hello`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${auth}` } : null) }, body: '{}',
    }).then(async (r) => ({ status: r.status, body: await r.json() }));
    assert.equal((await call({}, null)).status, 401, 'no secret');
    assert.equal((await call({}, 'wrong-secret-wrong-secret')).status, 401, 'wrong secret');
    assert.equal((await call({ origin: 'https://evil.example' })).status, 403, 'a web page');
    assert.equal((await call({ host: `localhost:${port}` })).status, 403, 'DNS-rebinding style Host');
    assert.equal((await call({})).status, 200, 'the extension');
    assert.equal((await call({ id: OTHER_ID })).status, 403, 'a second extension after the first one pinned the pairing');
    // A new code: the old one stops working, and another copy may pair.
    const p2 = await t.control.pair();
    const secret2 = p2.code.split('-').slice(2).join('-');
    const port2 = t.control._port();
    const r = await extFetch(OTHER_ID)(`http://127.0.0.1:${port2}/hello`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` }, body: '{}' });
    assert.equal(r.status, 401);
    const r2 = await extFetch(OTHER_ID)(`http://127.0.0.1:${port2}/hello`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret2}` }, body: '{}' });
    assert.equal(r2.status, 200);
  } finally { await t.done(); }
});

test('handing a tab: only allowlisted https sites Chrome granted; others refused; tab marked with badge + in-page bar', async () => {
  const t = await setup({ granted: ['https://shop.example/*', 'https://evil.example/*'] });
  try {
    const { hand } = await pairAndHand(t);
    assert.equal(hand.ok, true, JSON.stringify(hand));
    assert.equal(t.fake.badges.get(7), 'ON');
    assert.ok(t.fake.win(7).document.querySelector('jarvis-control-banner'), 'visible bar inside the page');
    const st = t.control.status();
    assert.deepEqual(st.tabs, [{ id: 7, site: 'shop.example' }]);
    assert.equal(st.connected, true);
    assert.ok(t.events.some((e) => e.type === 'changed' && e.status.tabs.length === 1), 'the flag is told');
    t.fake.open(8, 'https://evil.example/');
    const no = await t.bridge.hand(8, 'https://evil.example/');
    assert.equal(no.ok, false);
    assert.equal(no.code, 'not_allowed');
    t.fake.open(9, 'http://plain.example/');
    assert.equal((await t.bridge.hand(9, 'http://plain.example/')).ok, false);
    assert.ok(t.risks.some((r) => r.what === 'hand' && r.outcome === 'refused_not_allowed' && r.site === 'evil.example'));
  } finally { await t.done(); }
});

test('read: page text redacted, links and controls numbered, password / card fields marked; logged without content', async () => {
  const t = await setup();
  try {
    await pairAndHand(t);
    const r = await t.control.run('read', {});
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.site, 'shop.example');
    assert.doesNotMatch(r.text, /4111 1111 1111 1111/);
    assert.ok(r.redacted >= 1);
    assert.ok(r.links.some((l) => l.text === 'Order history'));
    const pw = r.controls.find((c) => c.blocked === 'password');
    assert.ok(pw, 'password field flagged');
    assert.ok(r.controls.find((c) => c.blocked === 'payment'), 'card field flagged');
    assert.ok(!r.controls.some((c) => /Jarvis is controlling/.test(c.label)), 'our own bar is not part of the page');
    const logged = t.risks.filter((x) => x.what === 'read');
    assert.equal(logged.length, 1);
    assert.deepEqual(Object.keys(logged[0]).sort(), ['area', 'outcome', 'site', 'what']);
    assert.doesNotMatch(JSON.stringify(t.risks), /4111|Card on file|basket/i);
  } finally { await t.done(); }
});

test('click: a plain button runs without asking; "Place order" asks every time, regardless of settings; no = not clicked', async () => {
  let answer = false;
  const t = await setup({ ask: async () => answer });
  try {
    await pairAndHand(t);
    const r = await t.control.run('read', {});
    const idx = (label) => r.controls.find((c) => c.label === label).index;
    const link = r.links.find((l) => l.text === 'Order history').index;
    // Order history is a plain link (and would leave the page): no question.
    const search = idx('Search');
    const ok = await t.control.run('click', { index: search });
    assert.equal(ok.ok, true, JSON.stringify(ok));
    assert.equal(t.questions.length, 0, 'a search button does not ask');
    await t.control.run('read', {});
    const no = await t.control.run('click', { index: idx('Place order') });
    assert.equal(no.code, 'declined');
    assert.equal(t.questions.length, 1);
    assert.match(t.questions[0].summary, /Place order/);
    assert.match(t.questions[0].summary, /your own Chrome/);
    assert.ok(!t.fake.win(7).clicks.includes('place'), 'declined = not clicked');
    // The engine cannot pre-approve it.
    answer = false;
    const again = await t.control.run('click', { index: idx('Place order'), approved: true });
    assert.equal(again.code, 'declined');
    answer = true;
    const yes = await t.control.run('click', { index: idx('Place order') });
    assert.equal(yes.ok, true);
    assert.ok(t.fake.win(7).clicks.includes('place'));
    assert.ok(t.risks.some((x) => x.what === 'click' && x.outcome === 'approved_done'));
    assert.ok(t.risks.some((x) => x.what === 'click' && x.outcome === 'declined'));
    assert.ok(link >= 0);
  } finally { await t.done(); }
});

test('ambiguity: two look-alike "Delete" buttons are named in the question', async () => {
  const t = await setup({ ask: async () => false });
  try {
    await pairAndHand(t);
    const r = await t.control.run('read', {});
    const del = r.controls.find((c) => c.label === 'Delete').index;
    await t.control.run('click', { index: del });
    assert.equal(t.questions.length, 1);
    assert.match(t.questions[0].detail, /There are 2 things on this page that look the same/);
  } finally { await t.done(); }
});

test('typing: never into password / card fields, never card numbers or codes; ordinary text works', async () => {
  const t = await setup();
  try {
    await pairAndHand(t);
    const r = await t.control.run('read', {});
    const pw = r.controls.find((c) => c.blocked === 'password').index;
    const cc = r.controls.find((c) => c.blocked === 'payment').index;
    const q = r.controls.find((c) => c.label === 'Search the shop').index;
    assert.equal((await t.control.run('type', { index: pw, text: 'hunter2' })).code, 'sensitive_field');
    assert.equal((await t.control.run('type', { index: cc, text: 'x' })).code, 'sensitive_field');
    assert.equal((await t.control.run('type', { index: q, text: '4111 1111 1111 1111' })).code, 'secret_text');
    assert.equal(t.fake.win(7).document.getElementById('pw').value, '');
    const ok = await t.control.run('type', { index: q, text: 'usb cable' });
    assert.equal(ok.ok, true, JSON.stringify(ok));
    assert.equal(t.fake.win(7).document.getElementById('q').value, 'usb cable');
    assert.doesNotMatch(JSON.stringify(t.risks), /usb cable|hunter2|4111/);
    assert.ok(t.risks.some((x) => x.what === 'type' && x.outcome === 'refused_password_field'));
  } finally { await t.done(); }
});

test('Enter: a search form submits without asking; a sign-in form asks', async () => {
  const t = await setup({ ask: async () => false });
  try {
    await pairAndHand(t);
    let r = await t.control.run('read', {});
    await t.control.run('type', { index: r.controls.find((c) => c.label === 'Search the shop').index, text: 'cable' });
    const ok = await t.control.run('press', { key: 'Enter' });
    assert.equal(ok.ok, true, JSON.stringify(ok));
    assert.equal(t.questions.length, 0);
    assert.ok(t.fake.win(7).clicks.includes('submit:f'));
    // Sign-in form on another allowed page.
    const open = await t.control.run('open', { url: 'https://shop.example/account' });
    assert.equal(open.ok, true, JSON.stringify(open));
    r = await t.control.run('read', {});
    await t.control.run('type', { index: r.controls.find((c) => c.label === 'User name').index, text: 'me' });
    const no = await t.control.run('press', { key: 'Enter' });
    assert.equal(no.code, 'declined');
    assert.equal(t.questions.length, 1);
    assert.ok(!t.fake.win(7).clicks.includes('submit:login'));
  } finally { await t.done(); }
});

test('checkout address: every click asks, even on a harmless-looking "Next"', async () => {
  const t = await setup({ ask: async () => false });
  try {
    await pairAndHand(t, { url: 'https://shop.example/checkout' });
    const r = await t.control.run('read', {});
    const no = await t.control.run('click', { index: r.controls.find((c) => c.label === 'Next').index });
    assert.equal(no.code, 'declined');
    assert.equal(t.questions.length, 1);
  } finally { await t.done(); }
});

test('no approval banner = nothing that commits is done', async () => {
  const t = await setup({ noBanner: true });
  try {
    await pairAndHand(t);
    const r = await t.control.run('read', {});
    const res = await t.control.run('click', { index: r.controls.find((c) => c.label === 'Place order').index });
    assert.equal(res.code, 'needs_user');
    assert.ok(!t.fake.win(7).clicks.includes('place'));
  } finally { await t.done(); }
});

test('leaving the allowlist: open is refused, a tab that went elsewhere is let go and its content dropped', async () => {
  const t = await setup({ granted: ['https://shop.example/*', 'https://evil.example/*'] });
  try {
    await pairAndHand(t);
    assert.equal((await t.control.run('open', { url: 'https://evil.example/' })).code, 'not_allowed');
    t.fake.navigateTo(7, 'https://evil.example/');
    const r = await t.control.run('read', {});
    assert.equal(r.ok, false);
    assert.equal(r.code, 'left_allowlist');
    assert.doesNotMatch(JSON.stringify(r), /secret stuff/);
    assert.deepEqual(t.control.status().tabs, []);
    assert.equal((await t.control.run('read', {})).code, 'no_tab');
  } finally { await t.done(); }
});

test('removing a site lets its tabs go', async () => {
  const t = await setup();
  try {
    await pairAndHand(t);
    t.control.removeSite('shop.example');
    assert.deepEqual(t.control.status().tabs, []);
    assert.ok(await until(() => t.bridge.handed().length === 0), 'the extension follows');
  } finally { await t.done(); }
});

test('lock / sign-in hold: tabs let go at once, nothing runs, the extension takes its marker down', async () => {
  const t = await setup();
  try {
    await pairAndHand(t);
    assert.equal(t.bridge.handed().length, 1);
    t.lock(true);
    assert.ok(await until(() => t.control.status().tabs.length === 0), 'released by the lock watch');
    assert.equal((await t.control.run('read', {})).code, 'locked');
    assert.ok(await until(() => t.bridge.handed().length === 0), 'extension reconciled');
    assert.equal(t.fake.badges.get(7), '');
    assert.equal(t.fake.win(7).document.querySelector('jarvis-control-banner'), null);
    assert.ok(t.risks.some((x) => x.what === 'release' && x.outcome === 'locked'));
    // Handing again while locked is refused.
    const h = await t.bridge.hand(7, 'https://shop.example/shop/items');
    assert.equal(h.code, 'locked');
  } finally { await t.done(); }
});

test('Stop from Jarvis and Stop from the tab', async () => {
  const t = await setup();
  try {
    await pairAndHand(t);
    t.control.stop();
    assert.deepEqual(t.control.status().tabs, []);
    assert.ok(await until(() => t.bridge.handed().length === 0));
    // Hand again, then the in-page Stop bar (it posts 'stop-from-page' from the tab).
    await t.bridge.hand(7, 'https://shop.example/shop/items');
    assert.equal(t.control.status().tabs.length, 1);
    const answer = await t.bridge.onMessage({ type: 'stop-from-page' }, { id: EXT_ID, tab: { id: 7 } });
    assert.equal(answer.ok, true);
    assert.deepEqual(t.control.status().tabs, []);
    assert.ok(t.risks.some((x) => x.what === 'release' && x.outcome === 'user_in_tab'));
    // Messages from a tab may only stop; never hand.
    const forged = await t.bridge.onMessage({ type: 'hand', tabId: 7, url: 'https://shop.example/shop/items' }, { id: EXT_ID, tab: { id: 7 } });
    assert.equal(forged.ok, false);
    assert.deepEqual(t.control.status().tabs, []);
  } finally { await t.done(); }
});

test('switching off closes the channel and lets every tab go', async () => {
  const t = await setup();
  try {
    await pairAndHand(t);
    const port = t.control._port();
    await t.control.setEnabled(false);
    assert.equal(t.control._port(), 0);
    assert.deepEqual(t.control.status().tabs, []);
    await assert.rejects(extFetch()(`http://127.0.0.1:${port}/hello`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }));
  } finally { await t.done(); }
});

test('emergency stop (BL-04): every handed tab is let go, waiting commands end, logged as emergency_stop', async () => {
  const t = await setup();
  try {
    await pairAndHand(t);
    assert.equal(t.control.status().tabs.length, 1);
    const answer = t.control.emergencyStop('shortcut');
    assert.equal(answer.ok, true);
    assert.equal(answer.released, 1);
    assert.deepEqual(t.control.status().tabs, []);
    assert.ok(t.risks.some((x) => x.what === 'release' && x.outcome === 'emergency_stop'));
    assert.ok(await until(() => t.bridge.handed().length === 0));
    // Nothing to release: still a clean answer.
    assert.deepEqual(t.control.emergencyStop('shortcut'), { ok: true, released: 0, cancelled: 0 });
    // After the stop the brain cannot act on the old tab.
    const r = await t.control.run('read', {});
    assert.equal(r.ok, false);
  } finally { await t.done(); }
});
