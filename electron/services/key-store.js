'use strict';
// ── Provider API keys — Lifetime (Custom API) ki keys disk par ──────────────
//
// Lifetime customer apni Gemini / OpenAI / OpenRouter / Groq keys app mein
// daalta hai. Ye un ka paisa hai: key chori ho jaye to bill UN ke naam par
// banta hai. Is liye disk par ye OS ke secure store (Electron safeStorage:
// Windows DPAPI, macOS Keychain, Linux libsecret/kwallet) se encrypted hain:
//
//     { "enc": "jarvis-dpapi-v1", "data": "<base64 safeStorage blob>" }
//
// (The mark keeps its old name so existing files still open.)
//
// Rules (security review E-11 / E-12):
//   1. Reading never throws — a missing or unreadable file is "no keys".
//      An old plain-text file is still READ (so nobody loses keys) and is
//      re-encrypted as soon as secure storage is available.
//   2. Fail closed: when secure storage is NOT available, anything holding a
//      secret (key / token / secret / password / pin / session fields) is
//      refused with an error (code `secure_storage_unavailable`) instead of
//      being written as plain text. Data with no secret in it (for example
//      auth.json's email + flags) may still be written plain.
//   3. No clobber: if the file exists but cannot be read or decrypted,
//      `writeKeys` aborts (code `key_file_unreadable`), keeps the file and
//      leaves a `.bak` copy, instead of rebuilding it from one field.
//   4. Writes are atomic (temp file in the same folder, then rename).
//   5. `saved` aur `value` alag hain: khali string ka matlab "user ne khana
//      khali kar ke Save dabaya" — us soorat mein environment variable wali
//      fallback NAHI chalti, warna mitai hui key wapas zinda ho jati.

const fs = require('fs');
const path = require('path');
const { pathKey } = require('../platform/paths');
const crypto = require('crypto');

const ENC_MARK = 'jarvis-dpapi-v1';

let safeStorage = null;
try {
  // Plain Node (tests) has no Electron API here: `require('electron')` is a path string.
  ({ safeStorage } = require('electron'));
} catch {
  safeStorage = null;
}

// Plain Node with no Electron at all (the unit tests of other services) has no secure store to
// fail closed against: there the file is written as plain JSON, as before. Inside Electron
// (the app, and also ELECTRON_RUN_AS_NODE) `process.versions.electron` is set, so this never applies.
let injected = false;
const plainNodeMode = () => !injected && !process.versions.electron;

// ── Async safeStorage (Electron 45: the sync calls are deprecated) ──────────
// `init(dir)` runs once at start-up: it asks whether encryption is available and decrypts every
// encrypted .json in the folder with `decryptStringAsync`, into a memory cache. After that the
// sync API below keeps working for every caller:
//   - reads come from the cache (the file's blob is compared, so a file changed or deleted by
//     someone else is noticed);
//   - writes update the cache at once and are encrypted + written to disk in the background
//     (`encryptStringAsync`), one after the other per file; `flush()` waits for them (on quit).
// Before `init` (and in tests with a sync fake) the old sync calls are used as before.
const cache = new Map(); // key(file) -> { data, blob }  (blob null while a write is pending)
const pending = new Map(); // key(file) -> Promise of the background write
const failed = new Set(); // key(file) whose newest background write failed (flush(file) says so)
let asyncReady = false;
let asyncAvailable = null;
let log = console;
let warnedSync = false;

const cacheKey = (filePath) => {
  const full = path.resolve(String(filePath));
  return pathKey(full);
};
const clone = (value) => JSON.parse(JSON.stringify(value));
const hasAsyncApi = () => typeof safeStorage?.encryptStringAsync === 'function' && typeof safeStorage?.decryptStringAsync === 'function';

/** Tests only: swap in a fake safeStorage ({ isEncryptionAvailable, encryptString, decryptString } and/or the *Async ones). */
function _setSafeStorageForTest(fake) {
  safeStorage = fake || null;
  injected = Boolean(fake);
  cache.clear(); pending.clear(); failed.clear(); asyncReady = false; asyncAvailable = null; warnedSync = false;
}

function encryptionAvailable() {
  if (asyncReady) return Boolean(asyncAvailable);
  try {
    return Boolean(safeStorage?.isEncryptionAvailable?.());
  } catch {
    return false;
  }
}

/**
 * Linux only: which secret store backs the encryption ('gnome_libsecret', 'kwallet6', ... or
 * 'basic_text' when the desktop has no keyring and Chromium falls back to a fixed password).
 * '' when it is not known (other systems, or before the app is ready).
 */
function storageBackend() {
  try {
    return String(safeStorage?.getSelectedStorageBackend?.() || '');
  } catch {
    return '';
  }
}

function syncDecrypt(blob) {
  if (asyncReady && !warnedSync) { warnedSync = true; log.warn?.('[KeyStore] a key file changed outside the app; read with the old sync call'); }
  return JSON.parse(safeStorage.decryptString(Buffer.from(blob, 'base64')));
}

/** Start-up: async availability check + decrypt every encrypted .json in `dir` into the cache. */
async function init(dir, options = {}) {
  if (options.log) log = options.log;
  if (!safeStorage || !hasAsyncApi() || typeof safeStorage.isAsyncEncryptionAvailable !== 'function') return { ok: false, reason: 'no_async_api' };
  try { asyncAvailable = Boolean(await safeStorage.isAsyncEncryptionAvailable()); } catch { asyncAvailable = false; }
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.toLowerCase().endsWith('.json')); } catch { /* no folder yet */ }
  let loaded = 0;
  for (const name of names) {
    const file = path.join(dir, name);
    let parsed;
    try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
    if (!parsed || parsed.enc !== ENC_MARK || typeof parsed.data !== 'string' || !asyncAvailable) continue;
    try {
      const out = await safeStorage.decryptStringAsync(Buffer.from(parsed.data, 'base64'));
      const data = JSON.parse(typeof out === 'string' ? out : out?.result);
      if (!data || typeof data !== 'object') continue;
      cache.set(cacheKey(file), { data, blob: parsed.data });
      loaded += 1;
      if (out && out.shouldReEncrypt) persist(file, data); // key rotated: write it again
    } catch { /* left for readState to report as unreadable */ }
  }
  asyncReady = true;
  return { ok: true, available: asyncAvailable, loaded };
}

function persist(filePath, data) {
  const k = cacheKey(filePath);
  const entry = { data: clone(data), blob: null };
  cache.set(k, entry);
  const json = JSON.stringify(data, null, 2);
  const run = (pending.get(k) || Promise.resolve())
    .then(async () => {
      const blob = (await safeStorage.encryptStringAsync(json)).toString('base64');
      atomicWrite(filePath, JSON.stringify({ enc: ENC_MARK, data: blob }));
      if (cache.get(k) === entry) entry.blob = blob;
      failed.delete(k);
    })
    .catch((err) => {
      log.error?.('[KeyStore] could not save', path.basename(filePath), err?.message || err);
      // The disk still holds the old file: the cache must not pretend otherwise (readState reads the file again).
      if (cache.get(k) === entry) cache.delete(k);
      failed.add(k);
    })
    .finally(() => { if (pending.get(k) === run) pending.delete(k); });
  pending.set(k, run);
}

/**
 * Waits for background writes (call before quitting). With `filePath`: false when that file's
 * newest write failed (the save IPC handlers report it), else true.
 */
async function flush(filePath) {
  while (pending.size) await Promise.allSettled([...pending.values()]);
  return filePath === undefined ? undefined : !failed.has(cacheKey(filePath));
}

function storeError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

const SECRET_FIELD = /key|token|secret|passw|pin|session|credential|auth(?!enticatedAt)/i;

/**
 * True when the object holds a non-empty value under a secret-looking field (any depth;
 * everything inside a secret-named object, e.g. `keys: { gemini }`, counts as secret).
 */
function holdsSecret(value, depth = 0, inSecret = false) {
  if (!value || typeof value !== 'object') return false;
  if (depth > 8) return true; // too deep to tell: treat as secret (fail closed)
  for (const [k, v] of Object.entries(value)) {
    const secret = inSecret || SECRET_FIELD.test(k);
    if (v && typeof v === 'object') { if (holdsSecret(v, depth + 1, secret)) return true; continue; }
    if (v === undefined || v === null || v === '' || v === false) continue;
    if (secret) return true;
  }
  return false;
}

/**
 * Reads the file and says what happened:
 *   { status: 'missing' } | { status: 'ok', data, plain } | { status: 'unreadable', reason }
 */
function readState(filePath) {
  const k = cacheKey(filePath);
  if (asyncReady && pending.has(k) && cache.has(k)) return { status: 'ok', data: clone(cache.get(k).data), plain: false };
  let raw;
  try {
    if (!fs.existsSync(filePath)) { cache.delete(k); return { status: 'missing' }; }
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    return { status: 'unreadable', reason: err?.code || 'read_failed' };
  }
  if (!raw.trim()) return { status: 'missing' };
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return { status: 'unreadable', reason: 'bad_json' }; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { status: 'unreadable', reason: 'bad_shape' };
  if (parsed.enc === ENC_MARK && typeof parsed.data === 'string') {
    if (!encryptionAvailable()) return { status: 'unreadable', reason: 'secure_storage_unavailable' };
    const hit = cache.get(k);
    if (asyncReady && hit && hit.blob === parsed.data) return { status: 'ok', data: clone(hit.data), plain: false };
    try {
      const data = syncDecrypt(parsed.data);
      if (asyncReady && data && typeof data === 'object') cache.set(k, { data: clone(data), blob: parsed.data });
      if (!data || typeof data !== 'object') return { status: 'unreadable', reason: 'bad_shape' };
      return { status: 'ok', data, plain: false };
    } catch {
      return { status: 'unreadable', reason: 'decrypt_failed' };
    }
  }
  return { status: 'ok', data: parsed, plain: true };
}

/** Poori file ka object — decrypt kar ke. Na mile / na khule to `null`. */
function readObject(filePath) {
  const state = readState(filePath);
  if (state.status !== 'ok') return null;
  // Old plain-text file: encrypt it in place now that we can (best effort).
  if (state.plain && encryptionAvailable()) {
    try { writeObject(filePath, state.data); } catch { /* next time */ }
  }
  return state.data;
}

function atomicWrite(filePath, text) {
  const dir = path.dirname(filePath);
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  try {
    fs.renameSync(tmp, filePath);
  } catch (err) {
    // Windows can refuse a rename over a file another process has open; fall back to a copy.
    try { fs.copyFileSync(tmp, filePath); } finally { try { fs.unlinkSync(tmp); } catch { /* gone */ } }
    if (!fs.existsSync(filePath)) throw err;
  }
}

/**
 * Writes the object encrypted. Without secure storage, an object holding a secret is refused
 * (throws, code `secure_storage_unavailable`); one with no secret is written plain.
 */
function writeObject(filePath, data) {
  const json = JSON.stringify(data, null, 2);
  if (encryptionAvailable()) {
    if (asyncReady && hasAsyncApi()) { persist(filePath, JSON.parse(json)); return; }
    const blob = safeStorage.encryptString(json).toString('base64');
    atomicWrite(filePath, JSON.stringify({ enc: ENC_MARK, data: blob }));
    return;
  }
  if (!plainNodeMode() && holdsSecret(JSON.parse(json))) {
    throw storeError('secure_storage_unavailable', 'Secure storage is not available on this computer, so the key was not saved (it would have been stored as plain text).');
  }
  atomicWrite(filePath, json);
}

/**
 * `{ saved, value }` — `fields` mein se pehla jo file mein mojood ho.
 * `saved: true` + `value: null` = user ne jaan bujh kar khali kiya.
 */
function readKey(filePath, fields) {
  const data = readObject(filePath);
  if (!data) return { saved: false, value: null };
  for (const field of fields) {
    if (!Object.prototype.hasOwnProperty.call(data, field)) continue;
    const value = data[field];
    return { saved: true, value: typeof value === 'string' && value.trim() ? value.trim() : null };
  }
  return { saved: false, value: null };
}

/**
 * Kuch fields likho, baqi file waisi rahe (jaise primary + backup Gemini key).
 * Returns true; throws (code `secure_storage_unavailable` / `key_file_unreadable`) instead of
 * writing plain text or overwriting a file it could not read.
 */
function writeKeys(filePath, fields) {
  if (!encryptionAvailable() && !plainNodeMode()) {
    throw storeError('secure_storage_unavailable', 'Secure storage is not available on this computer, so the key was not saved (it would have been stored as plain text).');
  }
  const state = readState(filePath);
  if (state.status === 'unreadable') {
    try { fs.copyFileSync(filePath, `${filePath}.bak`); } catch { /* keep going: the original stays as it is */ }
    throw storeError('key_file_unreadable', `The saved key file could not be read (${state.reason}), so it was left as it is and nothing was saved. A copy is at ${path.basename(filePath)}.bak.`);
  }
  const current = state.status === 'ok' ? state.data : {};
  const next = { ...current, updatedAt: Date.now() };
  for (const [k, v] of Object.entries(fields)) next[k] = String(v ?? '').trim();
  writeObject(filePath, next);
  return true;
}

module.exports = { init, flush, readKey, writeKeys, readObject, writeObject, encryptionAvailable, storageBackend, holdsSecret, ENC_MARK, _setSafeStorageForTest };
