'use strict';
/**
 * Chrome control (B9): Jarvis works in tabs of the user's OWN signed-in Chrome, the tabs they hand it,
 * on sites they allowed. The highest-risk feature in the app, so the rules come first:
 *
 * Mechanism. A small unpacked extension in the repo (extensions/jarvis-chrome) that the user loads once
 * (chrome://extensions → Developer mode → Load unpacked). It talks to this service over HTTP on
 * 127.0.0.1 only, with a per-install secret the user pastes into the extension once (the pairing code).
 * Not CDP: since Chrome 136 --remote-debugging-port is ignored on the default profile (the one where the
 * user is signed in), and a debugging port would hand every tab, cookie and password of the browser to
 * any program on the PC. The extension holds no broad rights: host access is asked from Chrome per site
 * when the user hands a tab, and it has no tabs / history / cookies / passwords permission.
 *
 * Rules enforced HERE (the extension enforces them again on its side):
 * - Off by default. Nothing listens until the user switches it on and pairs the extension.
 * - Only tabs the user handed over (from the extension's button), only on https sites in the user's
 *   allowlist (a site entry covers its subdomains). A tab that goes to any other site is let go at once
 *   and what it returned is thrown away.
 * - Every click / Enter / typing that may commit the user (submit, buy, pay, send, post, delete, sign in;
 *   web-safety.js riskOf, plus any click on a checkout / payment / sign-in address) asks on the approval
 *   banner, whatever the web-safety settings say and whatever the engine already asked. Several look-alike
 *   targets are named in the question (web-safety.js resolve). No banner = not done.
 * - Never types into password / payment / one-time-code fields (browser/guards.js classifyField, shared with the web agent, on what the
 *   page reports, re-checked by the extension), and never types text that looks like a card number,
 *   key, token or code (web-safety.js redactPageText finds one).
 * - Page text always goes through web-safety.js redaction (not switchable here). The engine wraps it as
 *   untrusted data (jarvis_voice/chrome.py).
 * - Locked or signed out (`isLocked`, main passes heldOrLocked): every tab is let go at once, nothing runs.
 * - Every action is written to the security log (recordRisk 'chrome': site + action kind + outcome, never
 *   page content or typed text).
 *
 * Channel (all POST, JSON, 127.0.0.1 only, Host must be 127.0.0.1:<port>, `Authorization: Bearer <secret>`,
 * Origin must be a chrome-extension:// origin, pinned to the first one that pairs):
 *   /hello    { version }                 → { ok, enabled, locked, sites }
 *   /poll     {}                          → { ok, command|null, tabs:[ids], locked }   (long poll)
 *   /result   { id, result }              → { ok }
 *   /hand     { tabId, url }              → { ok } | { ok:false, code, message }
 *   /navigated{ tabId, url }              → { ok } | { ok:false, code:'left_allowlist' }
 *   /release  { tabId, why }              → { ok }
 */
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { writeAtomic } = require('./atomic-write');
const webSafety = require('./web-safety');
const { checkOutsideUrl } = require('./outside-url');
const turnStops = require('./turn-stops');
const { classifyField } = require('./browser/guards');
const { recordRisk: defaultRecordRisk } = require('./security-log');

const SETTINGS_FILE = 'chrome-control.json';
const SECRET_FILE = 'chrome-control-secret.json';
const HOST = '127.0.0.1';
const MAX_SITES = 50;
const MAX_TABS = 3;
const POLL_WAIT_MS = 20000;
const STALE_MS = 60000;            // no poll for this long = the extension is gone
const COMMAND_TIMEOUT_MS = 20000;
const ASK_SECS = 90;
const MAX_BODY = 512 * 1024;
const MAX_TYPE_CHARS = 2000;
const MAX_URL_CHARS = 2000;
const LOCK_CHECK_MS = 1000;
const ACTIONS = ['tabs', 'read', 'click', 'type', 'press', 'scroll', 'open', 'release'];
const KEYS = { enter: 'Enter', tab: 'Tab', escape: 'Escape', esc: 'Escape' };
const SCROLL_DIRS = ['up', 'down', 'top', 'bottom'];
const PAGE_LIMITS = { maxText: 30000, maxLinks: 60, maxControls: 60 };

// Addresses where any click or Enter may commit the user (cart, checkout, payment, sign-in / sign-up).
const COMMIT_URL = /(?:^|[/._?=&#-])(?:checkout|check-out|cart|basket|payments?|pay|billing|purchase|place-?order|subscribe|subscription|signup|sign-up|sign_up|signin|sign-in|sign_in|login|log-in|register|registration|create-?account|transfer|send-?money|donate|delete|close-?account)(?:$|[/._?=&#-])/i;

const refuse = (code, message) => ({ ok: false, code, message });
const oneLine = (v, n = 200) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);

// ── Sites (pure) ─────────────────────────────────────────────────────────────

/**
 * An allowlist entry from what the user typed ("amazon.com", "https://www.amazon.com/orders").
 * Returns the bare lower-case host, or '' when it is not a usable site.
 */
function normalizeSite(raw) {
  let text = String(raw == null ? '' : raw).trim().toLowerCase();
  if (!text || text.length > 300 || /[\\\s]/.test(text)) return '';   // a backslash reads as a slash: never a disguised name
  if (!/^[a-z][a-z0-9+.-]*:\/\//.test(text)) text = `https://${text}`;
  let u;
  try { u = new URL(text); } catch { return ''; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
  if (u.username || u.password || u.port) return '';
  const host = u.hostname.replace(/\.$/, '').replace(/^www\./, '');
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return '';           // a dotted name; no IPs in brackets, no wildcards
  if (/^\d+(\.\d+){3}$/.test(host)) return '';                         // no bare IP addresses
  if (host.split('.').some((p) => !p || p.startsWith('-') || p.endsWith('-'))) return '';
  return host;
}

/** The allowlist entry that covers this page address, or '' (https only; an entry covers its subdomains). */
function siteFor(url, sites) {
  // outside-url.js reads the address (round 4): https only, no credentials, backslash, hidden
  // characters or disguised host. Another port is another service, and the list holds no ports.
  const checked = checkOutsideUrl(url);
  if (!checked.ok) return '';
  let u;
  try { u = new URL(checked.href); } catch { return ''; }
  if (u.port) return '';
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  return (Array.isArray(sites) ? sites : []).find((s) => host === s || host.endsWith(`.${s}`)) || '';
}

function hostOf(url) {
  try { return new URL(String(url || '')).hostname.toLowerCase().slice(0, 200); } catch { return ''; }
}

/** Address that looks like a cart, checkout, payment, sign-in or account page. */
function commitUrl(url) {
  let u;
  try { u = new URL(String(url || '')); } catch { return false; }
  return COMMIT_URL.test(`${u.pathname}${u.search}${u.hash}`);
}

// ── Action validation (pure) ─────────────────────────────────────────────────

function asInt(value, max = 10000) {
  const n = typeof value === 'string' && /^\s*\d+\s*$/.test(value) ? Number(value) : value;
  return Number.isInteger(n) && n >= 0 && n < max ? n : null;
}

function validateAction(action, args) {
  const name = String(action || '').toLowerCase();
  const a = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  if (!ACTIONS.includes(name)) return refuse('bad_action', `Unknown Chrome action. Use one of: ${ACTIONS.join(', ')}.`);
  const out = {};
  if (a.tab !== undefined && a.tab !== null && a.tab !== '') {
    const tab = asInt(a.tab, 2 ** 31);
    if (tab === null) return refuse('bad_request', 'tab must be a tab number from chrome_tabs.');
    out.tab = tab;
  }
  switch (name) {
    case 'click':
    case 'type': {
      const index = asInt(a.index);
      if (index === null) return refuse('bad_request', 'index must be a number from the last chrome_read.');
      out.index = index;
      if (name === 'type') {
        if (typeof a.text !== 'string') return refuse('bad_request', 'text is required.');
        if (a.text.length > MAX_TYPE_CHARS) return refuse('bad_request', `text is longer than ${MAX_TYPE_CHARS} characters.`);
        if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(a.text)) return refuse('bad_request', 'text has control characters.');
        out.text = a.text;
      }
      break;
    }
    case 'press': {
      const key = KEYS[String(a.key ?? '').trim().toLowerCase()];
      if (!key) return refuse('bad_request', 'key must be Enter, Tab or Escape.');
      out.key = key;
      break;
    }
    case 'scroll': {
      const dir = String(a.direction ?? 'down').trim().toLowerCase();
      if (!SCROLL_DIRS.includes(dir)) return refuse('bad_request', 'direction must be up, down, top or bottom.');
      out.direction = dir;
      break;
    }
    case 'open': {
      const url = String(a.url ?? '').trim();
      if (!url || url.length > MAX_URL_CHARS) return refuse('bad_request', 'url is required.');
      // What is checked against the allowed sites and what Chrome is told to open are one text:
      // the address as outside-url.js read it, never the text the brain wrote.
      const checked = checkOutsideUrl(url);
      if (!checked.ok) return refuse('bad_request', 'url must be a plain https address.');
      out.url = checked.href;
      break;
    }
    default:
      break;
  }
  return { ok: true, action: name, args: out };
}

// ── Settings (userData/chrome-control.json; the secret in key-store, encrypted) ──

function createSettings({ userDataDir, keyStore, fsImpl = fs }) {
  const file = userDataDir ? path.join(String(userDataDir), SETTINGS_FILE) : null;
  const secretFile = userDataDir ? path.join(String(userDataDir), SECRET_FILE) : null;
  let cache = null;
  let memorySecret = null; // tests without a folder
  const read = () => {
    if (cache) return cache;
    let saved = {};
    if (file) { try { saved = JSON.parse(fsImpl.readFileSync(file, 'utf8')) || {}; } catch { saved = {}; } }
    const sites = Array.isArray(saved.sites) ? [...new Set(saved.sites.map(normalizeSite).filter(Boolean))].slice(0, MAX_SITES) : [];
    cache = {
      enabled: saved.enabled === true,
      sites,
      port: asInt(saved.port, 65536) || 0,
      origin: typeof saved.origin === 'string' && /^chrome-extension:\/\/[a-p]{32}$/.test(saved.origin) ? saved.origin : '',
    };
    return cache;
  };
  const write = (next) => {
    if (file) {
      fsImpl.mkdirSync(path.dirname(file), { recursive: true });
      require('./set-aside').setAsideUnlessJson(file, { fs: fsImpl, label: 'Chrome' });
      writeAtomic(file, JSON.stringify(next), { fs: fsImpl });
    }
    cache = next;
  };
  return {
    get: () => ({ ...read(), sites: [...read().sites] }),
    patch(p) { write({ ...read(), ...p }); return this.get(); },
    secret() {
      if (!secretFile) return memorySecret;
      try { return keyStore.readKey(secretFile, ['secret']).value || null; } catch { return null; }
    },
    /** Resolves once the secret is on disk (remediation S02: the pairing code shown must work). */
    async setSecret(value) {
      if (!secretFile) { memorySecret = value || null; return; }
      if (typeof keyStore.writeKeysDurable === 'function') await keyStore.writeKeysDurable(secretFile, { secret: value || '' });
      else keyStore.writeKeys(secretFile, { secret: value || '' });
    },
  };
}

// ── The service ──────────────────────────────────────────────────────────────

/**
 * @param {object} o
 * @param {string} [o.userDataDir]
 * @param {() => boolean} o.isLocked           Face Lock or signed out (main: heldOrLocked)
 * @param {(q:{summary,detail,timeoutSecs}) => Promise<boolean>} [o.askUser]  the approval banner
 * @param {(event:object) => void} [o.emit]   'chrome:event' to the main window
 * @param {(area:string, fields:object) => void} [o.recordRisk]
 */
function createChromeControl({
  userDataDir, isLocked, askUser, emit, recordRisk = defaultRecordRisk, keyStore = require('./key-store'),
  fsImpl = fs, now = Date.now, log = console,
  pollWaitMs = POLL_WAIT_MS, staleMs = STALE_MS, commandTimeoutMs = COMMAND_TIMEOUT_MS, lockCheckMs = LOCK_CHECK_MS,
} = {}) {
  const settings = createSettings({ userDataDir, keyStore, fsImpl });
  const locked = () => { try { return Boolean(isLocked?.()); } catch { return true; } };
  const risk = (fields) => { try { recordRisk?.('chrome', fields); } catch { /* never break control */ } };

  let server = null;
  let listening = 0;          // the port actually bound
  let problem = '';           // port_busy | secure_storage_unavailable | ''
  let lastSeen = 0;
  let version = '';
  const tabs = new Map();     // tabId -> { site, url }
  let order = [];             // tab ids, most recently handed last
  const queue = [];           // commands waiting for the extension
  const waiting = new Map();  // command id -> { resolve, timer }
  let poller = null;          // { resolve, timer } of the open long poll
  let lockTimer = null;
  let staleTimer = null;
  let runQueue = Promise.resolve();
  let closed = false;

  const connected = () => Boolean(server && lastSeen && now() - lastSeen < staleMs);

  function status() {
    const s = settings.get();
    const isLockedNow = locked();
    return {
      ok: true,
      enabled: s.enabled,
      locked: isLockedNow,
      paired: Boolean(settings.secret()),
      connected: connected(),
      extensionVersion: connected() ? version : '',
      port: listening || s.port || 0,
      sites: isLockedNow ? [] : s.sites,
      tabs: isLockedNow ? [] : order.map((id) => ({ id, site: tabs.get(id)?.site || '' })),
      problem,
      limits: { sites: MAX_SITES, tabs: MAX_TABS },
    };
  }

  function changed() {
    try { emit?.({ type: 'changed', status: status() }); } catch { /* window gone */ }
  }

  // ── Tabs ──

  function release(tabId, why) {
    if (!tabs.has(tabId)) return false;
    const t = tabs.get(tabId);
    tabs.delete(tabId);
    order = order.filter((id) => id !== tabId);
    risk({ what: 'release', site: t.site, outcome: oneLine(why, 30) || 'released' });
    if (!tabs.size) stopLockWatch();
    wakePoller();
    changed();
    return true;
  }

  function releaseAll(why) {
    const ids = [...order];
    for (const id of ids) {
      const t = tabs.get(id);
      tabs.delete(id);
      risk({ what: 'release', site: t?.site || '', outcome: oneLine(why, 30) || 'released' });
    }
    order = [];
    stopLockWatch();
    // Commands still waiting for the extension end now.
    for (const cmd of queue.splice(0)) settle(cmd.id, refuse('stopped', 'Chrome control was stopped.'));
    wakePoller();
    if (ids.length) changed();
    return ids.length;
  }

  function startLockWatch() {
    if (lockTimer) return;
    lockTimer = setInterval(() => {
      if (locked()) releaseAll('locked');
      else if (tabs.size && !connected()) releaseAll('extension_gone');
    }, lockCheckMs);
    lockTimer.unref?.();
  }

  function stopLockWatch() {
    if (lockTimer) clearInterval(lockTimer);
    lockTimer = null;
  }

  // ── Commands to the extension ──

  function wakePoller() {
    if (!poller) return;
    const p = poller;
    poller = null;
    clearTimeout(p.timer);
    p.resolve(queue.shift() || null);
  }

  function settle(id, result) {
    const w = waiting.get(id);
    if (!w) return false;
    waiting.delete(id);
    clearTimeout(w.timer);
    w.resolve(result);
    return true;
  }

  /** One command to the extension; resolves with its result (never rejects). */
  function send(op, tabId, opts) {
    return new Promise((resolve) => {
      const id = crypto.randomBytes(8).toString('hex');
      const timer = setTimeout(() => {
        const i = queue.findIndex((c) => c.id === id);
        if (i >= 0) queue.splice(i, 1);
        settle(id, refuse('timeout', 'Chrome did not answer in time. The tab may be busy or the extension stopped.'));
      }, commandTimeoutMs);
      timer.unref?.();
      waiting.set(id, { resolve, timer });
      queue.push({ id, op, tabId, opts: opts || {} });
      wakePoller();
    });
  }

  // ── The HTTP channel ──

  function json(res, code, body) {
    const text = JSON.stringify(body);
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(text);
  }

  function readBody(req) {
    return new Promise((resolve) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) { resolve(null); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        try {
          const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
          resolve(v && typeof v === 'object' && !Array.isArray(v) ? v : null);
        } catch { resolve(null); }
      });
      req.on('error', () => resolve(null));
    });
  }

  const sameSecret = (given, secret) => {
    if (typeof given !== 'string' || !secret) return false;
    const a = crypto.createHash('sha256').update(given).digest();
    const b = crypto.createHash('sha256').update(secret).digest();
    return crypto.timingSafeEqual(a, b);
  };

  /** null = the caller is the paired extension; otherwise [status, body] to refuse with. */
  function authorize(req) {
    const remote = String(req.socket?.remoteAddress || '');
    if (!/^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(remote)) return [403, refuse('forbidden', 'Local only.')];
    if (req.method !== 'POST') return [405, refuse('method', 'POST only.')];
    if (String(req.headers.host || '') !== `${HOST}:${listening}`) return [403, refuse('forbidden', 'Wrong host.')];
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) return [415, refuse('bad_request', 'JSON only.')];
    const origin = String(req.headers.origin || '');
    if (!/^chrome-extension:\/\/[a-p]{32}$/.test(origin)) return [403, refuse('forbidden', 'Only the Jarvis extension may connect.')];
    const auth = /^Bearer\s+(\S+)$/.exec(String(req.headers.authorization || ''));
    if (!auth || !sameSecret(auth[1], settings.secret())) return [401, refuse('not_paired', 'The pairing code is wrong or old. Make a new one in Jarvis.')];
    const pinned = settings.get().origin;
    if (pinned && pinned !== origin) return [403, refuse('other_extension', 'Jarvis is paired with another copy of the extension. Make a new pairing code in Jarvis.')];
    if (!pinned) settings.patch({ origin });
    return null;
  }

  async function handle(req, res) {
    const denied = authorize(req);
    if (denied) return json(res, denied[0], denied[1]);
    const body = await readBody(req);
    if (!body) return json(res, 400, refuse('bad_request', 'Bad JSON.'));
    const wasConnected = connected();
    lastSeen = now();
    if (!wasConnected) changed();
    const route = String(req.url || '').split('?')[0];
    const s = settings.get();
    const lockedNow = locked();
    if (lockedNow && tabs.size) releaseAll('locked');

    if (route === '/hello') {
      version = oneLine(body.version, 20);
      changed();
      return json(res, 200, { ok: true, enabled: s.enabled, locked: lockedNow, sites: lockedNow ? [] : s.sites });
    }
    if (route === '/poll') {
      if (poller) { const old = poller; poller = null; clearTimeout(old.timer); old.resolve(null); }
      // Locked: the queue is empty (releaseAll cleared it, run() refuses), so this only waits.
      const cmd = queue.shift() || await new Promise((resolve) => {
        const timer = setTimeout(() => { if (poller && poller.resolve === resolve) poller = null; resolve(null); }, pollWaitMs);
        timer.unref?.();
        poller = { resolve, timer };
      });
      lastSeen = now();
      return json(res, 200, { ok: true, command: cmd, tabs: [...order], locked: locked(), enabled: settings.get().enabled });
    }
    if (route === '/result') {
      const id = oneLine(body.id, 40);
      const result = body.result && typeof body.result === 'object' && !Array.isArray(body.result) ? body.result : refuse('bad_result', 'No result.');
      return json(res, 200, { ok: true, delivered: settle(id, result) });
    }
    const tabId = asInt(body.tabId, 2 ** 31);
    if (tabId === null) return json(res, 400, refuse('bad_request', 'tabId is required.'));
    if (route === '/hand') {
      const site = siteFor(body.url, s.sites);
      const host = hostOf(body.url);
      const no = (code, message) => { risk({ what: 'hand', site: site || host, outcome: `refused_${code}` }); return json(res, 200, refuse(code, message)); };
      if (!s.enabled) return no('off', 'Chrome control is switched off in Jarvis (Settings → Safety).');
      if (lockedNow) return no('locked', 'Jarvis is locked. Unlock it first.');
      if (!site) return no('not_allowed', `${host || 'This page'} is not on your allowed sites. Add it in Jarvis (Settings → Safety → Chrome control) first. Only https sites can be added.`);
      if (!tabs.has(tabId) && tabs.size >= MAX_TABS) return no('too_many', `Jarvis can use at most ${MAX_TABS} tabs at once. Stop one first.`);
      tabs.set(tabId, { site, url: oneLine(body.url, MAX_URL_CHARS) });
      order = [...order.filter((id) => id !== tabId), tabId];
      risk({ what: 'hand', site, outcome: 'allowed' });
      startLockWatch();
      changed();
      return json(res, 200, { ok: true, site });
    }
    if (route === '/navigated') {
      if (!tabs.has(tabId)) return json(res, 200, refuse('not_handed', 'Jarvis is not using this tab.'));
      const site = siteFor(body.url, s.sites);
      if (!site) { release(tabId, 'left_allowlist'); return json(res, 200, refuse('left_allowlist', 'The tab left your allowed sites, so Jarvis let it go.')); }
      const t = tabs.get(tabId);
      tabs.set(tabId, { ...t, site, url: oneLine(body.url, MAX_URL_CHARS) });
      if (site !== t.site) changed();
      return json(res, 200, { ok: true, site });
    }
    if (route === '/release') {
      release(tabId, oneLine(body.why, 30) || 'user');
      return json(res, 200, { ok: true });
    }
    return json(res, 404, refuse('not_found', 'Unknown route.'));
  }

  function startServer() {
    if (server || closed) return Promise.resolve(status());
    const s = settings.get();
    if (!s.enabled || !settings.secret()) return Promise.resolve(status());
    return new Promise((resolve) => {
      const srv = http.createServer((req, res) => {
        handle(req, res).catch((err) => {
          log.warn?.('[ChromeControl] request failed:', err?.message || err);
          try { json(res, 500, refuse('failed', 'Failed.')); } catch { /* gone */ }
        });
      });
      srv.requestTimeout = pollWaitMs + 15000;
      srv.headersTimeout = 10000;
      srv.on('error', (err) => {
        problem = err?.code === 'EADDRINUSE' ? 'port_busy' : 'listen_failed';
        log.warn?.('[ChromeControl] could not listen:', err?.code || err?.message);
        server = null;
        changed();
        resolve(status());
      });
      srv.listen(s.port || 0, HOST, () => {
        server = srv;
        listening = srv.address().port;
        problem = '';
        if (listening !== s.port) settings.patch({ port: listening });
        staleTimer = setInterval(() => { if (lastSeen && !connected()) { lastSeen = 0; releaseAll('extension_gone'); changed(); } }, Math.min(staleMs, 15000));
        staleTimer.unref?.();
        changed();
        resolve(status());
      });
    });
  }

  function stopServer() {
    releaseAll('off');
    if (poller) { const p = poller; poller = null; clearTimeout(p.timer); p.resolve(null); }
    clearInterval(staleTimer);
    staleTimer = null;
    lastSeen = 0;
    const srv = server;
    server = null;
    listening = 0;
    if (!srv) return Promise.resolve();
    return new Promise((resolve) => {
      srv.close(() => resolve());
      try { srv.closeAllConnections?.(); } catch { /* old node */ }
    });
  }

  // ── Settings actions (IPC) ──

  async function setEnabled(on) {
    if (locked()) return refuse('locked', 'Jarvis is locked.');
    settings.patch({ enabled: Boolean(on) });
    risk({ what: on ? 'switched_on' : 'switched_off', site: '', outcome: 'ok' });
    if (on) await startServer(); else await stopServer();
    changed();
    return status();
  }

  function addSite(raw) {
    if (locked()) return refuse('locked', 'Jarvis is locked.');
    const site = normalizeSite(raw);
    if (!site) return refuse('bad_site', 'That is not a website name. Type it like example.com.');
    const s = settings.get();
    if (s.sites.includes(site)) return refuse('exists', 'That site is already on the list.');
    if (s.sites.length >= MAX_SITES) return refuse('too_many', `Up to ${MAX_SITES} sites.`);
    settings.patch({ sites: [...s.sites, site] });
    risk({ what: 'site_added', site, outcome: 'ok' });
    changed();
    return status();
  }

  function removeSite(raw) {
    if (locked()) return refuse('locked', 'Jarvis is locked.');
    const site = normalizeSite(raw);
    const s = settings.get();
    if (!site || !s.sites.includes(site)) return refuse('unknown_site', 'That site is not on the list.');
    const sites = s.sites.filter((x) => x !== site);
    settings.patch({ sites });
    for (const id of [...order]) if (!siteFor(tabs.get(id)?.url, sites)) release(id, 'site_removed');
    risk({ what: 'site_removed', site, outcome: 'ok' });
    changed();
    return status();
  }

  /** A new secret (and a new port when the old one was busy): the old pairing stops working. Shown once. */
  async function pair() {
    if (locked()) return refuse('locked', 'Jarvis is locked.');
    if (!settings.get().enabled) return refuse('off', 'Switch Chrome control on first.');
    const secret = crypto.randomBytes(24).toString('base64url');
    try { await settings.setSecret(secret); } catch (err) {
      // A weak Linux store (S01) shows the same "cannot store it safely" text as no store at all.
      problem = err?.code === 'secure_storage_unavailable' || err?.code === 'secure_storage_unprotected' ? 'secure_storage_unavailable' : 'not_saved';
      changed();
      return refuse(problem, 'The pairing code could not be stored safely on this PC.');
    }
    settings.patch({ origin: '', ...(problem === 'port_busy' ? { port: 0 } : null) });
    await stopServer();
    await startServer();
    risk({ what: 'paired', site: '', outcome: server ? 'ok' : 'not_listening' });
    if (!server) return refuse(problem || 'listen_failed', 'Jarvis could not open its local connection for Chrome.');
    return { ok: true, code: `JARVIS-${listening}-${secret}`, status: status() };
  }

  async function unpair() {
    if (locked()) return refuse('locked', 'Jarvis is locked.');
    // S02: the old pairing code must be gone from disk too, or it would work again after a restart.
    // The connection stops either way; when the code could not be cleared, the answer says so.
    let notCleared = '';
    try { await settings.setSecret(''); } catch (err) { notCleared = err?.code || 'write_failed'; }
    settings.patch({ origin: '' });
    await stopServer();
    risk({ what: 'unpaired', site: '', outcome: notCleared ? 'not_saved' : 'ok' });
    changed();
    if (notCleared) {
      log.warn?.(`[Chrome] the pairing code was not cleared from disk (${notCleared})`);
      return refuse('not_saved', 'Chrome control stopped, but the old pairing code could not be cleared from disk. Try again.');
    }
    return status();
  }

  function stop(why = 'user_in_jarvis') {
    releaseAll(why);
    return status();
  }

  /**
   * The app's emergency stop (emergency-stop.js 'chrome'): every handed tab is let go, and commands
   * already delivered to the extension but not yet answered end now as 'stopped'. Never throws.
   */
  function emergencyStop() {
    const released = releaseAll('emergency_stop');
    let cancelled = 0;
    for (const id of [...waiting.keys()]) if (settle(id, refuse('stopped', 'Chrome control was stopped by the emergency stop.'))) cancelled += 1;
    return { ok: true, released, cancelled };
  }

  // ── Actions for the brain (engine chrome_* tools via voice-beta-manager) ──

  /** Runs one action. Never throws; one at a time. */
  function run(action, args) {
    // A job of a turn the user stopped while it waited here does not start (turn-stops.js).
    const job = runQueue.then(() => (turnStops.currentStopped() ? refuse('stopped', turnStops.STOPPED_TEXT) : runOne(action, args)));
    runQueue = job.catch(() => {});
    return job;
  }

  function pickTab(want) {
    if (want !== undefined) return tabs.has(want) ? want : null;
    return order.length ? order[order.length - 1] : null;
  }

  async function runOne(action, rawArgs) {
    const v = validateAction(action, rawArgs);
    if (!v.ok) return v;
    const s = settings.get();
    if (!s.enabled) return refuse('off', 'Chrome control is switched off. The user can switch it on in Settings → Safety → Chrome control.');
    if (locked()) { releaseAll('locked'); return refuse('locked', 'Jarvis is locked, so it cannot use Chrome now.'); }
    if (!connected()) return refuse('not_connected', 'The Jarvis extension in Chrome is not connected. Ask the user to open Chrome (the extension must be loaded and paired).');
    if (v.action === 'tabs') {
      return { ok: true, tabs: order.map((id) => ({ tab: id, site: tabs.get(id).site })) };
    }
    const tabId = pickTab(v.args.tab);
    if (tabId === null) {
      return refuse('no_tab', v.args.tab !== undefined ? 'That tab is not handed to Jarvis. Use chrome_tabs.'
        : 'The user has not handed you a Chrome tab. Ask them to open the page in Chrome, click the Jarvis extension button and choose "Let Jarvis use this tab".');
    }
    const tab = tabs.get(tabId);
    const site = tab.site;
    const log1 = (outcome, extra) => risk({ what: v.action, site, outcome, ...(extra || null) });
    if (v.action === 'release') {
      release(tabId, 'brain');
      return { ok: true, released: tabId };
    }
    if (!siteFor(tab.url, s.sites)) { release(tabId, 'left_allowlist'); log1('refused_not_allowed'); return refuse('not_allowed', 'That tab is no longer on an allowed site, so Jarvis let it go.'); }

    // After any reply: still unlocked, still handed, still on an allowed site? Else the reply is thrown away.
    const after = (res) => {
      if (locked()) { releaseAll('locked'); return refuse('locked', 'Jarvis was locked, so it stopped.'); }
      if (!tabs.has(tabId)) return refuse('stopped', 'The user took the tab back (Stop). Do not continue in Chrome.');
      if (res && typeof res === 'object' && typeof res.url === 'string' && res.url) {
        const now2 = siteFor(res.url, settings.get().sites);
        if (!now2) { release(tabId, 'left_allowlist'); return refuse('left_allowlist', 'The tab went to a site that is not allowed, so Jarvis let it go. What it showed was not read.'); }
        tabs.set(tabId, { site: now2, url: oneLine(res.url, MAX_URL_CHARS) });
      }
      return null;
    };

    let res;
    if (v.action === 'read') {
      res = await send('snapshot', tabId, PAGE_LIMITS);
      const stop = after(res);
      if (stop) { log1('stopped'); return stop; }
      if (!res?.ok) { log1('failed'); return refuse(res?.code || 'read_failed', oneLine(res?.message, 300) || 'The page could not be read.'); }
      // Always redacted here, whatever the web-safety settings say.
      const snap = webSafety.redactSnapshot({ url: res.url, title: res.title, text: String(res.text || '').slice(0, PAGE_LIMITS.maxText), links: res.links, controls: res.controls });
      log1('ok');
      return { ok: true, tab: tabId, site, ...snap, truncated: res.truncated === true, links: (snap.links || []).slice(0, PAGE_LIMITS.maxLinks), controls: (snap.controls || []).slice(0, PAGE_LIMITS.maxControls) };
    }
    if (v.action === 'scroll') {
      res = await send('scroll', tabId, { direction: v.args.direction });
      const stop = after(res);
      if (stop) { log1('stopped'); return stop; }
      log1(res?.ok ? 'ok' : 'failed');
      return res?.ok ? { ok: true, tab: tabId, y: Number(res.y) || 0, max: Number(res.max) || 0 } : refuse(res?.code || 'scroll_failed', oneLine(res?.message, 300) || 'Could not scroll.');
    }
    if (v.action === 'open') {
      const target = siteFor(v.args.url, s.sites);
      if (!target) { log1('refused_not_allowed', { target: hostOf(v.args.url) }); return refuse('not_allowed', 'Only https pages on the user\'s allowed sites can be opened in their Chrome.'); }
      const r = webSafety.riskOf('click', { formAction: v.args.url });
      if (r.level === 'dangerous' || commitUrl(v.args.url)) {
        const ok = await ask({ verb: 'open', label: new URL(v.args.url).pathname.slice(0, 80), site, word: r.word, kind: 'link' });
        if (!ok.yes) { log1(ok.outcome); return ok.refusal; }
        const stop0 = after(null);
        if (stop0) { log1('stopped'); return stop0; }
      }
      res = await send('navigate', tabId, { url: v.args.url });
      const stop = after(res);
      if (stop) { log1('stopped'); return stop; }
      log1(res?.ok ? 'ok' : 'failed');
      return res?.ok ? { ok: true, tab: tabId, url: res.url, title: oneLine(res.title, 300) } : refuse(res?.code || 'open_failed', oneLine(res?.message, 300) || 'The page did not open.');
    }

    // click / type / press: look first, decide, maybe ask, then act.
    const isEnter = v.action === 'press' && v.args.key === 'Enter';
    let info = null;
    if (v.action !== 'press' || isEnter) {
      info = await send('inspect', tabId, v.action === 'press' ? { focused: true } : { index: v.args.index });
      const stop = after(info);
      if (stop) { log1('stopped'); return stop; }
      if (!info?.ok) { log1('failed'); return refuse(info?.code || 'check_failed', oneLine(info?.message, 300) || 'Could not check that element. Read the page again.'); }
    }
    if (v.action === 'type') {
      const f = info.field && typeof info.field === 'object' ? info.field : {};
      const sensitive = classifyField({ tag: f.tag, type: f.type, autocomplete: f.autocomplete, name: f.name, id: f.id, label: f.label || info.label, placeholder: f.placeholder }) || (typeof info.sensitive === 'string' ? info.sensitive : '');
      if (sensitive) { log1(`refused_${sensitive}_field`); return refuse('sensitive_field', 'That is a password, payment or verification-code field. Jarvis never types those: ask the user to fill it in themselves.'); }
      if (webSafety.redactPageText(v.args.text).count > 0) { log1('refused_secret_text'); return refuse('secret_text', 'That text looks like a card number, password, key or code. Jarvis never types those: ask the user to enter it themselves.'); }
      if (info.editable === false) { log1('failed'); return refuse('not_editable', 'That element is not a text field.'); }
    }
    let dangerous = false;
    let r = { level: 'safe', word: '' };
    if (info && !info.none) {
      r = webSafety.riskOf(v.action, { ...info, key: v.args.key });
      dangerous = r.level === 'dangerous';
    }
    // On a checkout / payment / sign-in address every click and every Enter may commit.
    if (!dangerous && (v.action === 'click' || isEnter) && commitUrl(tab.url)) { dangerous = true; r = { ...r, word: r.word || 'confirm' }; }
    if (dangerous) {
      let ambiguity = null;
      if (v.action !== 'press' && info.label) {
        const self = { label: info.label, kind: info.kind, visible: true, enabled: true };
        const others = Array.isArray(info.others) ? info.others.slice(0, 300) : [];
        const amb = webSafety.resolve(info.label, [self, ...others], { want: v.action === 'type' ? webSafety.WANT_TYPE : webSafety.WANT_CLICK, consequence: webSafety.CONSEQUENTIAL });
        if (amb.needsUser) ambiguity = { tied: amb.tied, options: amb.candidates.map((c) => c.el.label || '') };
      }
      const ok = await ask({ verb: v.action, info, site, word: r.word, typed: v.args.text, ambiguity });
      if (!ok.yes) { log1(ok.outcome, { ambiguous: Boolean(ambiguity) }); return ok.refusal; }
      const stop = after(null);
      if (stop) { log1('stopped'); return stop; }
    }
    const opts = v.action === 'press' ? { key: v.args.key } : v.action === 'type' ? { index: v.args.index, text: v.args.text } : { index: v.args.index };
    res = await send(v.action, tabId, opts);
    const stop = after(res);
    if (stop) { log1('stopped'); return stop; }
    const outcome = res?.ok ? (dangerous ? 'approved_done' : 'ok') : 'failed';
    log1(outcome);
    if (!res?.ok) return refuse(res?.code || `${v.action}_failed`, oneLine(res?.message, 300) || 'That did not work.');
    if (v.action === 'type') return { ok: true, tab: tabId, typed: v.args.text.length };
    return { ok: true, tab: tabId, url: oneLine(res.url, MAX_URL_CHARS), title: oneLine(res.title, 300) };
  }

  /** The approval banner. { yes } or { yes:false, outcome, refusal }. */
  async function ask({ verb, info, label, site, word, typed, ambiguity, kind }) {
    const no = (outcome, message) => ({ yes: false, outcome, refusal: refuse(outcome === 'declined' ? 'declined' : 'needs_user', message) });
    if (typeof askUser !== 'function') {
      return no('refused_no_banner', 'This would commit the user (submit, buy, pay, send, post, delete or sign in) and there is no way to ask them on screen right now. It was not done. Tell the user what you were about to do and let them do it themselves.');
    }
    const action = verb === 'open' ? 'click' : verb;
    const target = info ? { ...info, typed: verb === 'type' ? typed : '' } : { label, kind };
    const q = webSafety.approvalText({ action, target, host: `${site} (your own Chrome, signed in)`, risk: { word }, ambiguity });
    const summary = verb === 'open' ? `Jarvis wants to open "${oneLine(label, 80)}" on ${site} in your own Chrome.` : q.summary;
    let yes = false;
    try { yes = (await askUser({ summary, detail: q.detail, timeoutSecs: ASK_SECS })) === true; } catch { yes = false; }
    if (yes) return { yes: true };
    return no('declined', 'The user was asked on screen before this step in their own Chrome (it may submit, buy, pay, send, post, delete or sign in) and said no or did not answer. It was not done. Do not try it again or another way; tell them briefly that you stopped before that step.');
  }

  return {
    start: () => startServer(),
    status,
    setEnabled,
    addSite,
    removeSite,
    pair,
    unpair,
    stop,
    emergencyStop,
    run,
    /** Main: lock / sign-out hold. */
    onLocked: () => releaseAll('locked'),
    async shutdown() { closed = true; await stopServer(); stopLockWatch(); },
    // tests
    _port: () => listening,
  };
}

module.exports = {
  createChromeControl,
  normalizeSite,
  siteFor,
  commitUrl,
  validateAction,
  ACTIONS,
  MAX_SITES,
  MAX_TABS,
  ASK_SECS,
};
