'use strict';
/**
 * Local-only mode (remediation plan L01), main process side. One switch, off by default
 * (Settings > Safety > Local-only mode), saved in `<userData>/local-only.json` (not a secret).
 *
 * With it on:
 *   - the voice engine gets `local_only: true` in every config (voice-beta), and keeps the brain,
 *     speech, connectors and web tools local itself (jarvis-voice/jarvis_voice/local_only.py);
 *   - main's own services may only reach this PC and the local network: Node's fetch, http(s).request
 *     / get, Electron's net.fetch / net.request, and the app page's requests (main.js
 *     setupSession → `refuses`) are refused for any other host, with `code: 'local_only_refused'`.
 *     Sign-in, account sync, update checks, the news and weather cards, mail, phone notifications
 *     and web search therefore fail while it is on — the Settings text says so;
 *   - the memory's embeddings refuse a server outside the network (memory/embeddings.js).
 *
 * "Local" = loopback, the private IPv4 ranges, link-local, IPv6 unique-local; names: localhost,
 * *.localhost, *.local, *.lan, *.home.arpa, *.internal, single-label names, and the user's own server
 * names (`allowNames`, e.g. their Ollama host). For http(s).request to a name, the address it resolves
 * to is checked too (a guarded `lookup`). Node's fetch cannot be given a lookup: it is checked by
 * name only, and a redirect is not followed while the mode is on (`redirect: 'error'` unless the
 * caller asked for 'manual'), so a local server cannot bounce a request outside.
 *
 * Limits: other Electron sessions (the web agent's and the page-capture partition) keep their own
 * request filters; the engine refuses the tools that drive them. Child processes (the engine, the
 * Claude Code CLI) are not covered here; the engine has its own guard.
 */

const fs = require('fs');
const path = require('path');
const dns = require('dns');
const net = require('net');
const http = require('http');
const https = require('https');
const { URL, urlToHttpOptions } = require('url');

const FILE_NAME = 'local-only.json';
const CODE = 'local_only_refused';
const LOCAL_SUFFIXES = ['.localhost', '.local', '.lan', '.home.arpa', '.internal'];
const NAME = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)*$/;
// Schemes that never leave the PC by themselves.
const LOCAL_SCHEMES = new Set(['file:', 'data:', 'blob:', 'about:', 'chrome:', 'devtools:', 'chrome-extension:', 'jarvis-media:']);
const NETWORK_SCHEMES = new Set(['http:', 'https:', 'ws:', 'wss:', 'ftp:']);

const state = { on: false, file: '', names: new Set(), refused: 0, log: console };
const listeners = new Set();
let installed = null;

// ── local or not ────────────────────────────────────────────────────────────

function ipv4Local(ip) {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  return p[0] === 127 || p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168)
    || (p[0] === 169 && p[1] === 254) || (p[0] === 0 && p[1] === 0 && p[2] === 0 && p[3] === 0);
}

function ipv6Local(ip) {
  const text = ip.toLowerCase().split('%')[0];
  if (text === '::1' || text === '::') return true;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (mapped) return ipv4Local(mapped[1]);
  const first = text.split(':')[0];
  if (!first) return false;
  const word = parseInt(first.padStart(4, '0'), 16);
  if (!Number.isFinite(word)) return false;
  return (word & 0xffc0) === 0xfe80 || (word & 0xfe00) === 0xfc00; // fe80::/10 link-local, fc00::/7 unique-local
}

/** An IP address on this PC or its local network. A name is not an address: false. */
function isLocalIp(value) {
  const text = String(value ?? '').trim().replace(/^\[|\]$/g, '');
  const kind = net.isIP(text.split('%')[0]);
  if (kind === 4) return ipv4Local(text);
  if (kind === 6) return ipv6Local(text);
  return false;
}

/** A host (name or address) Local-only mode may reach. */
function isLocalHost(host, extra = state.names) {
  const name = String(host ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!name) return false;
  if (net.isIP(name.split('%')[0])) return isLocalIp(name);
  // A numeric host ('134744072', '0x08080808', '010.0.0.1') is the IPv4 address URL parsers and
  // getaddrinfo read it as, never a single-label name.
  if (/^(?:0x[0-9a-f]*|\d+)$/.test(name.split('.').pop())) {
    try { return isLocalIp(new URL(`http://${name}/`).hostname); } catch { return false; }
  }
  if (!NAME.test(name)) return false;
  if (name === 'localhost' || LOCAL_SUFFIXES.some((suffix) => name.endsWith(suffix)) || !name.includes('.')) return true;
  return extra instanceof Set ? extra.has(name) : Array.isArray(extra) && extra.map((n) => String(n).toLowerCase()).includes(name);
}

/** A URL Local-only mode lets through: a local scheme, or a network scheme to a local host. */
function isLocalUrl(value) {
  let url;
  try { url = value instanceof URL ? value : new URL(String(value)); } catch { return false; }
  if (LOCAL_SCHEMES.has(url.protocol)) return true;
  if (!NETWORK_SCHEMES.has(url.protocol)) return true; // app-internal schemes (custom protocols) stay on the PC
  return isLocalHost(url.hostname);
}

// ── the switch ──────────────────────────────────────────────────────────────

const enabled = () => state.on;

/** True when the mode is on and this URL would leave the PC / network. */
function refuses(url) {
  return state.on && !isLocalUrl(url);
}

function refusalError(host) {
  const err = new Error(`Local-only mode is on: ${host || 'this address'} is not on this PC or its local network, so it was not contacted.`);
  err.code = CODE;
  err.cause = { code: CODE };
  return err;
}

function noteRefused(where, host) {
  state.refused += 1;
  try { state.log.warn?.(`[LocalOnly] refused ${where} to ${String(host || '').slice(0, 80)}`); } catch { /* log gone */ }
}

function load(userDataDir) {
  state.file = userDataDir ? path.join(userDataDir, FILE_NAME) : '';
  state.on = false;
  if (!state.file) return state.on;
  try {
    const raw = JSON.parse(fs.readFileSync(state.file, 'utf8'));
    state.on = raw && raw.on === true;
  } catch { /* first run, or an unreadable file: off */ }
  return state.on;
}

/** Turn the mode on or off and remember it. Throws when the file cannot be written (nothing changes then). */
function set(on) {
  const next = on === true;
  if (state.file) {
    fs.mkdirSync(path.dirname(state.file), { recursive: true });
    const tmp = `${state.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ on: next, updatedAt: Date.now() }));
    fs.renameSync(tmp, state.file);
  }
  const changed = next !== state.on;
  state.on = next;
  if (changed) {
    try { state.log.log?.(`[LocalOnly] Local-only mode ${next ? 'on' : 'off'}`); } catch { /* log gone */ }
    for (const fn of listeners) { try { fn(next); } catch { /* a listener must not stop the switch */ } }
  }
  return state.on;
}

function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

/** The user's own server names (from their settings) that count as local, e.g. their Ollama host. */
function allowNames(names) {
  state.names = new Set((names || []).map((n) => String(n || '').trim().toLowerCase()).filter((n) => n && !net.isIP(n)));
}

function hostFromUrl(value) {
  try { return new URL(String(value)).hostname; } catch { return ''; }
}

// ── guards ──────────────────────────────────────────────────────────────────

/** fetch(input, init) that refuses non-local URLs while the mode is on, and follows no redirect then. */
function guardFetch(fetchImpl) {
  if (typeof fetchImpl !== 'function' || fetchImpl.localOnlyGuard) return fetchImpl;
  const guarded = function localOnlyFetch(input, init) {
    if (!state.on) return fetchImpl.call(this, input, init);
    const url = typeof input === 'string' || input instanceof URL ? String(input) : String(input?.url ?? '');
    if (!isLocalUrl(url)) {
      noteRefused('fetch', hostFromUrl(url) || url.slice(0, 60));
      return Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: refusalError(hostFromUrl(url)), code: CODE }));
    }
    const asked = init?.redirect ?? (typeof input === 'object' && input && 'redirect' in input ? input.redirect : undefined);
    const options = asked === 'manual' || asked === 'error' ? init : { ...(init || {}), redirect: 'error' };
    return fetchImpl.call(this, input, options);
  };
  guarded.localOnlyGuard = true;
  return guarded;
}

/** A socket that fails at once with the refusal (http(s).request then emits 'error' as for any network failure). */
function failingConnection(host) {
  return () => {
    const socket = new net.Socket();
    process.nextTick(() => socket.destroy(refusalError(host)));
    return socket;
  };
}

/** dns.lookup that refuses a name resolving outside the network. */
function guardedLookup(original) {
  return function localOnlyLookup(hostname, options, callback) {
    const cb = typeof options === 'function' ? options : callback;
    const opts = typeof options === 'function' ? {} : (typeof options === 'number' ? { family: options } : options || {});
    const lookup = typeof original === 'function' ? original : dns.lookup;
    lookup(hostname, opts, (err, address, family) => {
      if (err) return cb(err, address, family);
      const all = Array.isArray(address) ? address.map((a) => a.address) : [address];
      if (state.on && !all.every((a) => isLocalIp(a))) {
        noteRefused('lookup', `${hostname} (${all.join(', ')})`);
        return cb(refusalError(hostname));
      }
      return cb(null, address, family);
    });
  };
}

/** The (url, options, callback) forms of http.request / http.get, read into one options object. */
function requestOptions(args) {
  let [first, second, third] = args;
  let options = {};
  let callback;
  if (typeof first === 'string' || first instanceof URL) {
    try { options = urlToHttpOptions(new URL(String(first))); } catch { options = {}; }
    if (typeof second === 'function') callback = second;
    else { options = { ...options, ...(second || {}) }; callback = third; }
  } else {
    options = { ...(first || {}) };
    callback = second;
  }
  return { options, callback };
}

function guardRequest(original, protocol) {
  if (typeof original !== 'function' || original.localOnlyGuard) return original;
  const guarded = function localOnlyRequest(...args) {
    if (!state.on) return original.apply(this, args);
    const { options, callback } = requestOptions(args);
    if (options.socketPath) return original.apply(this, args);
    let host = String(options.hostname || options.host || 'localhost').replace(/^\[|\]$/g, '');
    if (!net.isIP(host) && /^[^:]+:\d+$/.test(host)) host = host.replace(/:\d+$/, ''); // "name:port" in `host`
    if (!isLocalHost(host)) {
      noteRefused(`${protocol} request`, host);
      const refused = { ...options, agent: undefined, createConnection: failingConnection(host) };
      return callback ? original.call(this, refused, callback) : original.call(this, refused);
    }
    if (net.isIP(host)) return original.apply(this, args);
    const checked = { ...options, lookup: guardedLookup(options.lookup) };
    return callback ? original.call(this, checked, callback) : original.call(this, checked);
  };
  guarded.localOnlyGuard = true;
  return guarded;
}

function patch(target, key, wrap) {
  if (!target) return false;
  try {
    const current = target[key];
    if (typeof current !== 'function' || current.localOnlyGuard) return false;
    const wrapped = wrap(current);
    try { target[key] = wrapped; } catch { /* read-only: defineProperty below */ }
    if (target[key] !== wrapped) Object.defineProperty(target, key, { value: wrapped, configurable: true, writable: true });
    return target[key] === wrapped ? current : false;
  } catch { return false; }
}

/**
 * Load the switch and put the guards in place (once). Call early in main, before services start.
 * @param {{ userDataDir?: string, electronNet?: object, ipcMain?: object, log?: object }} o
 */
function install({ userDataDir, electronNet, ipcMain, log } = {}) {
  if (log) state.log = log;
  load(userDataDir);
  if (!installed) {
    const originals = [];
    const keep = (target, key, wrap) => { const previous = patch(target, key, wrap); if (previous) originals.push([target, key, previous]); return Boolean(previous); };
    keep(globalThis, 'fetch', guardFetch);
    keep(http, 'request', (fn) => guardRequest(fn, 'http'));
    keep(http, 'get', (fn) => guardRequest(fn, 'http'));
    keep(https, 'request', (fn) => guardRequest(fn, 'https'));
    keep(https, 'get', (fn) => guardRequest(fn, 'https'));
    const netGuarded = keep(electronNet, 'fetch', guardFetch);
    keep(electronNet, 'request', (fn) => {
      const guarded = function localOnlyNetRequest(options, ...rest) {
        const url = typeof options === 'string' ? options : options?.url || `${options?.protocol || 'https:'}//${options?.hostname || options?.host || ''}`;
        if (refuses(url)) { noteRefused('net.request', hostFromUrl(url)); throw refusalError(hostFromUrl(url)); }
        return fn.call(this, options, ...rest);
      };
      guarded.localOnlyGuard = true;
      return guarded;
    });
    if (electronNet && !netGuarded) {
      // The app page's session filter (main.js setupSession) still covers net.fetch: it uses the default session.
      try { state.log.warn?.('[LocalOnly] net.fetch could not be wrapped; the default session filter covers it'); } catch { /* log gone */ }
    }
    installed = { originals };
  }
  if (ipcMain) registerIpc({ ipcMain });
  try { state.log.log?.(`[LocalOnly] Local-only mode ${state.on ? 'on' : 'off'}`); } catch { /* log gone */ }
  return { enabled, refuses };
}

/** Undo `install` (tests). */
function uninstall() {
  if (!installed) return;
  for (const [target, key, previous] of installed.originals.reverse()) {
    try { Object.defineProperty(target, key, { value: previous, configurable: true, writable: true }); } catch { /* leave it */ }
  }
  installed = null;
}

// ── IPC ─────────────────────────────────────────────────────────────────────

function status() {
  return { ok: true, on: state.on };
}

/**
 *   local-only:get  → { ok, on }
 *   local-only:set  { on: boolean } → { ok, on } | { ok:false, code, message }
 * Applies from the next conversation (the engine gets the switch with each config).
 */
function registerIpc({ ipcMain, isLocked } = {}) {
  if (!ipcMain || registerIpc.done) return;
  registerIpc.done = true;
  ipcMain.handle('local-only:get', () => status());
  ipcMain.handle('local-only:set', (_event, raw) => {
    if (!raw || typeof raw !== 'object' || typeof raw.on !== 'boolean') return { ok: false, code: 'bad_request', message: 'on: true or false' };
    let locked = false;
    try { locked = Boolean(isLocked?.()); } catch { locked = true; }
    if (locked) return { ok: false, code: 'locked', message: 'Jarvis is locked.' };
    try { set(raw.on); } catch (err) { return { ok: false, code: 'save_failed', message: String(err?.message || err).slice(0, 200) }; }
    return status();
  });
}

function stats() { return { on: state.on, refused: state.refused, names: [...state.names] }; }

module.exports = {
  CODE, FILE_NAME,
  isLocalIp, isLocalHost, isLocalUrl,
  enabled, refuses, refusalError, noteRefused, load, set, onChange, allowNames,
  guardFetch, guardRequest, guardedLookup, install, uninstall, registerIpc, status, stats,
};
