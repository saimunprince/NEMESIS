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
//   6. Remediation S02, saved means written: `writeKeysDurable` / `writeObjectDurable` resolve
//      only once the file is on disk, and reject with a coded error (`encrypt_failed`,
//      `write_failed`, and the refusals above). On failure the earlier file stays as it was and
//      what is read afterwards is that earlier file, never the value that failed.
//   7. Remediation S01, no secret through a weak store: `protectedStorage()` combines Electron's
//      answer with the platform probe (`secretsStatus`). On Linux, Chromium's 'basic_text' store
//      (a fixed built-in password) and an unknown or empty backend do not count: a secret is
//      refused with code `secure_storage_unprotected` (owner decision, 15 Dec plan section 4.1:
//      refuse, keys are session-only; never a weaker file). Files written earlier through such a
//      store are still read, are listed by `status().weakFiles` so the user can be told to set up
//      a keyring and save again, and are encrypted again at the next good save (or at start-up
//      once a keyring answers).
//      Two refinements (independent check, 19 Dec): (a) a write through a weak store that adds or
//      changes no secret, compared with a file already on disk under the fixed password (or in
//      plain text), is let through: it exposes nothing new, so clearing one of two keys or changing
//      a setting that is not secret still works and a cleared key does not come back after a
//      restart; a file a keyring encrypted is never rewritten through a weak store. (b) A secret
//      whose new blob carries Chromium's fixed-password prefix ('v10') is refused even when the
//      backend name says keyring (the named keyring did not answer and Chromium fell back).

const fs = require('fs');
const path = require('path');
const { pathKey } = require('../platform/paths');
const platformLayer = require('../platform');
const { secretsStatus } = require('../platform/probes/secrets');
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
const pending = new Map(); // key(file) -> Promise of the background write (never rejects)
const failed = new Set(); // key(file) whose newest background write failed (flush(file) says so)
const locks = new Map(); // key(file) -> tail of the durable writes queued for that file (never rejects)
const weak = new Map(); // key(file) -> file name, read from a file a fixed-password store wrote (S01)
const sessionOnly = new Map(); // key(file) -> { name, data }: keys refused by a weak store, kept in memory only
let asyncReady = false;
let asyncAvailable = null;
let log = console;
let warnedSync = false;
let testOs = null; // tests act out a system; the app asks the platform layer

const cacheKey = (filePath) => {
  const full = path.resolve(String(filePath));
  return pathKey(full);
};
const clone = (value) => JSON.parse(JSON.stringify(value));
const hasAsyncApi = () => typeof safeStorage?.encryptStringAsync === 'function' && typeof safeStorage?.decryptStringAsync === 'function';

/**
 * Tests only: swap in a fake safeStorage ({ isEncryptionAvailable, encryptString, decryptString }
 * and/or the *Async ones, and getSelectedStorageBackend for Linux). `options.os` is the system the
 * test acts out ('windows' unless named, so a fake behaves the same on every CI runner).
 */
function _setSafeStorageForTest(fake, options = {}) {
  safeStorage = fake || null;
  injected = Boolean(fake);
  testOs = fake ? (options.os || 'windows') : null;
  cache.clear(); pending.clear(); failed.clear(); locks.clear(); weak.clear(); sessionOnly.clear();
  asyncReady = false; asyncAvailable = null; warnedSync = false; log = console;
}

function encryptionAvailable() {
  // The async answer, once init has it (also while init is still reading the files): the sync call is deprecated.
  if (asyncReady || asyncAvailable !== null) return Boolean(asyncAvailable);
  try {
    return Boolean(safeStorage?.isEncryptionAvailable?.());
  } catch {
    return false;
  }
}

function currentOs() {
  if (testOs) return testOs;
  try { return platformLayer.current().os; } catch { return 'unknown'; }
}

/**
 * S01: may a secret be written here? `{ available, backend, protected }`, the platform probe's
 * answer over this store's own encryptionAvailable() / storageBackend(). Asked again on every
 * write, so a store that goes away after start-up is noticed at the next save.
 */
function protectedStorage() {
  return secretsStatus({ os: currentOs(), encryptionAvailable, storageBackend });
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

/** The .json files in `dir`, and in its folders down to `depth` more levels (links are not followed). */
function jsonFiles(dir, depth) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isFile() && e.name.toLowerCase().endsWith('.json')) out.push(full);
    else if (depth > 0 && e.isDirectory()) out.push(...jsonFiles(full, depth - 1));
  }
  return out;
}

/** Start-up: async availability check + decrypt every encrypted .json in `dir` into the cache. */
async function init(dir, options = {}) {
  if (options.log) log = options.log;
  if (!safeStorage || !hasAsyncApi() || typeof safeStorage.isAsyncEncryptionAvailable !== 'function') return { ok: false, reason: 'no_async_api' };
  try { asyncAvailable = Boolean(await safeStorage.isAsyncEncryptionAvailable()); } catch { asyncAvailable = false; }
  // `options.subdirs`: folders under `dir` that also hold key files (People keeps one per user in
  // identity/<user>/), read here too, two levels deep, so their first read needs no deprecated sync call.
  const files = jsonFiles(dir, 0);
  for (const sub of options.subdirs || []) files.push(...jsonFiles(path.join(dir, String(sub)), 2));
  let loaded = 0;
  for (const file of files) {
    let parsed;
    try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
    if (!parsed || parsed.enc !== ENC_MARK || typeof parsed.data !== 'string' || !asyncAvailable) continue;
    try {
      const out = await safeStorage.decryptStringAsync(Buffer.from(parsed.data, 'base64'));
      const data = JSON.parse(typeof out === 'string' ? out : out?.result);
      if (!data || typeof data !== 'object') continue;
      cache.set(cacheKey(file), { data, blob: parsed.data });
      loaded += 1;
      const wasWeak = noteWeak(file, parsed.data, data);
      // Key rotated, or (S01) written by a fixed-password store and a keyring answers now: write it again.
      if ((out && out.shouldReEncrypt) || (wasWeak && protectedStorage().protected)) persist(file, data);
    } catch { /* left for readState to report as unreadable */ }
  }
  asyncReady = true;
  // Linux: which backend Electron chose decides whether secrets may be saved (S01); say it once.
  if (currentOs() === 'linux') {
    const s = protectedStorage();
    log.log?.(`[KeyStore] secret store: ${s.backend || 'none reported'}, ${s.protected ? 'protected' : 'NOT protected (secrets are refused)'}`);
  }
  if (weak.size && !protectedStorage().protected) {
    log.warn?.(`[KeyStore] ${weak.size} key file(s) were written without a keyring (${storageBackend() || 'unknown'} store): they still open, but set up a keyring, restart Jarvis and save the keys again`);
  }
  return { ok: true, available: asyncAvailable, loaded };
}

function storeError(code, message, cause) {
  const err = new Error(message);
  err.code = code;
  if (cause) err.cause = cause;
  return err;
}

const WEAK_BLOB_TEXT = 'The keyring did not answer (Chromium fell back to its fixed built-in password), so the secret was not written to disk. Make sure the keyring (GNOME Keyring or KWallet) is running and unlocked, restart Jarvis and save again.';
const UNPROTECTED_TEXT = 'This PC has no protected key store (no keyring answers, so Chromium would use its fixed built-in password), so the secret was not written to disk. Set up a keyring (GNOME Keyring or KWallet), restart Jarvis and save again.';
const UNAVAILABLE_TEXT = 'Secure storage is not available on this computer, so the key was not saved (it would have been stored as plain text).';

/**
 * Null when `data` may be written now; otherwise the coded error to throw. Data with no secret
 * keeps the old rules (encrypted when possible, else plain). Through a weak store, a write that
 * adds or changes no secret against the file already exposed on disk is let through (S01 (a)).
 */
function refusalFor(data, filePath) {
  if (plainNodeMode() || !holdsSecret(data)) return null;
  const s = protectedStorage();
  if (!s.available) return storeError('secure_storage_unavailable', UNAVAILABLE_TEXT);
  if (!s.protected && !addsNoSecret(filePath, data)) return storeError('secure_storage_unprotected', UNPROTECTED_TEXT);
  return null;
}

/** S01 (b): the new blob came from Chromium's fixed-password fallback although a keyring is named. */
function weakBlobRefusal(filePath, blob, data) {
  if (plainNodeMode() || currentOs() !== 'linux' || blobPrefix(blob) !== WEAK_PREFIX || !holdsSecret(data)) return null;
  if (addsNoSecret(filePath, data)) return null;
  return storeError('secure_storage_unprotected', WEAK_BLOB_TEXT);
}

const WEAK_PREFIX = 'v10'; // Chromium's fixed-password blobs on Linux (keyring blobs: 'v11')
function blobPrefix(blob) {
  try { return Buffer.from(String(blob), 'base64').subarray(0, 3).toString('latin1'); } catch { return ''; }
}

/**
 * The non-empty secret values of `value` by path (same rules as holdsSecret), or null when it is
 * too deep to tell.
 */
function secretLeaves(value, depth = 0, inSecret = false, at = [], out = new Map()) {
  if (!value || typeof value !== 'object') return out;
  if (depth > 8) return null;
  for (const [k, v] of Object.entries(value)) {
    const secret = inSecret || SECRET_FIELD.test(k);
    const here = [...at, k];
    if (v && typeof v === 'object') { if (secretLeaves(v, depth + 1, secret, here, out) === null) return null; continue; }
    if (v === undefined || v === null || v === '' || v === false) continue;
    if (secret) out.set(JSON.stringify(here), v);
  }
  return out;
}

/**
 * The object on disk now when it is already exposed: plain text, or an envelope whose blob has the
 * fixed-password prefix. Null otherwise (missing, unreadable, or encrypted by a keyring, which a
 * weak store must never rewrite). Session-only and pending copies are not looked at.
 */
function exposedOnDisk(filePath) {
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch { return null; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (parsed.enc !== ENC_MARK) return parsed;
  if (typeof parsed.data !== 'string' || blobPrefix(parsed.data) !== WEAK_PREFIX) return null;
  const hit = cache.get(cacheKey(filePath));
  if (hit && hit.blob === parsed.data) return hit.data;
  try {
    const data = JSON.parse(safeStorage.decryptString(Buffer.from(parsed.data, 'base64')));
    return data && typeof data === 'object' ? data : null;
  } catch { return null; }
}

/**
 * S01 (a): true when every secret in `data` is already in the exposed file on disk, at the same
 * place with the same value, so writing it through a weak store exposes nothing new (it keeps
 * or removes secrets, or changes fields that are not secret).
 */
function addsNoSecret(filePath, data) {
  if (!filePath) return false;
  const disk = exposedOnDisk(filePath);
  if (!disk) return false;
  const next = secretLeaves(data);
  const before = secretLeaves(disk);
  if (!next || !before) return false;
  for (const [at, v] of next) if (!before.has(at) || before.get(at) !== v) return false;
  return true;
}

/**
 * S01: true when this envelope was written by a fixed-password store. On Linux, everything the
 * current store opens is weak when the store itself is weak; with a keyring, Chromium marks
 * blobs of its fixed-password fallback with the prefix 'v10' (keyring blobs: 'v11'). The prefix is
 * a Chromium detail: if it ever changes, such a file is simply encrypted again at the next save.
 */
function isWeakBlob(blob) {
  if (currentOs() !== 'linux') return false;
  if (!protectedStorage().protected) return true;
  return blobPrefix(blob) === WEAK_PREFIX;
}
/** Only files holding a secret are listed: data with no secret may still go through a weak store. */
function noteWeak(filePath, blob, data) {
  const k = cacheKey(filePath);
  if (holdsSecret(data) && isWeakBlob(blob)) { weak.set(k, path.basename(filePath)); return true; }
  weak.delete(k);
  return false;
}

/**
 * Encrypts and writes in the background, one write after the other per file. Returns the
 * promise of this write: it resolves once the file is on disk and rejects with a coded error
 * (`encrypt_failed`, `write_failed`, or a refusal). Callers that do not await it (writeObject)
 * still get the failure logged and noted for flush(file).
 */
function persist(filePath, data) {
  const refusal = refusalFor(data, filePath);
  if (refusal) { const no = Promise.reject(refusal); no.catch(() => {}); return no; }
  const k = cacheKey(filePath);
  const entry = { data: clone(data), blob: null };
  cache.set(k, entry);
  const json = JSON.stringify(data, null, 2);
  const write = (pending.get(k) || Promise.resolve()).then(async () => {
    let blob;
    try {
      blob = (await safeStorage.encryptStringAsync(json)).toString('base64');
    } catch (err) {
      throw storeError('encrypt_failed', `The secure store could not encrypt ${path.basename(filePath)} (${err?.message || err}), so nothing was saved.`, err);
    }
    const weakBlob = weakBlobRefusal(filePath, blob, data);
    if (weakBlob) throw weakBlob;
    try {
      atomicWrite(filePath, JSON.stringify({ enc: ENC_MARK, data: blob }));
    } catch (err) {
      throw storeError('write_failed', `${path.basename(filePath)} could not be written to disk (${err?.code || err?.message || err}), so nothing was saved.`, err);
    }
    if (cache.get(k) === entry) entry.blob = blob;
    failed.delete(k);
    noteWeak(filePath, blob, data);
    sessionOnly.delete(k);
  });
  const settled = write
    .catch((err) => {
      log.error?.('[KeyStore] could not save', path.basename(filePath), err?.message || err);
      // The disk still holds the old file: the cache must not pretend otherwise (readState reads the file again).
      if (cache.get(k) === entry) cache.delete(k);
      failed.add(k);
    })
    .finally(() => { if (pending.get(k) === settled) pending.delete(k); });
  pending.set(k, settled);
  write.catch(() => {}); // handled above; a caller that awaits `write` still sees the rejection
  return write;
}

/**
 * Waits for background and durable writes (call before quitting). With `filePath`: false when
 * that file's newest write failed (the save IPC handlers report it), else true.
 */
async function flush(filePath) {
  while (pending.size || locks.size) await Promise.allSettled([...pending.values(), ...locks.values()]);
  return filePath === undefined ? undefined : !failed.has(cacheKey(filePath));
}

/** Runs `fn` after every durable write queued earlier for the same file (S02: no interleaving). */
function withFileLock(filePath, fn) {
  const k = cacheKey(filePath);
  const run = (locks.get(k) || Promise.resolve()).then(fn);
  const tail = run.then(() => {}, () => {});
  locks.set(k, tail);
  tail.then(() => { if (locks.get(k) === tail) locks.delete(k); });
  return run;
}

/** Waits until no background write of this file is still running. */
async function settledWrites(filePath) {
  const k = cacheKey(filePath);
  while (pending.has(k)) await pending.get(k);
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
 *   { status: 'missing' } | { status: 'ok', data, plain, sessionOnly? } | { status: 'unreadable', reason }
 */
function readState(filePath) {
  const k = cacheKey(filePath);
  // S01: keys a weak store refused for this file are kept in memory for this run only.
  const held = sessionOnly.get(k);
  if (held) return { status: 'ok', data: clone(held.data), plain: false, sessionOnly: true };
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
      noteWeak(filePath, parsed.data, data);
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
  // Old plain-text file: encrypt it in place now that we can (best effort; a weak store refuses a secret).
  if (state.plain && encryptionAvailable()) {
    try { writeObject(filePath, state.data); } catch { /* next time */ }
  }
  return state.data;
}

/**
 * What the key store can promise right now, for the self-check and the page (names only, never a
 * value): { available, protected, backend, weakFiles, sessionOnlyFiles }.
 */
function status() {
  const s = protectedStorage();
  return {
    available: s.available,
    protected: s.protected,
    backend: s.backend,
    weakFiles: [...weak.values()].sort(),
    sessionOnlyFiles: [...sessionOnly.values()].map((v) => v.name).sort(),
  };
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
 * Writes the object encrypted. An object holding a secret is refused (throws) without secure
 * storage (`secure_storage_unavailable`) or through a weak store (`secure_storage_unprotected`);
 * one with no secret is written encrypted when possible, else plain.
 * In async mode the write finishes in the background: use writeObjectDurable to know it did.
 */
function writeObject(filePath, data) {
  const json = JSON.stringify(data, null, 2);
  const refusal = refusalFor(JSON.parse(json), filePath);
  if (refusal) throw refusal;
  if (encryptionAvailable()) {
    if (asyncReady && hasAsyncApi()) { persist(filePath, JSON.parse(json)); return; }
    const blob = safeStorage.encryptString(json).toString('base64');
    const weakBlob = weakBlobRefusal(filePath, blob, data);
    if (weakBlob) throw weakBlob;
    atomicWrite(filePath, JSON.stringify({ enc: ENC_MARK, data: blob }));
    noteWeak(filePath, blob, data);
    sessionOnly.delete(cacheKey(filePath));
    return;
  }
  atomicWrite(filePath, json);
}

/** The write itself for the durable API: resolves once the file is on disk, rejects coded. */
async function writeObjectNow(filePath, data) {
  const json = JSON.stringify(data, null, 2);
  const value = JSON.parse(json);
  const refusal = refusalFor(value, filePath);
  if (refusal) throw refusal;
  if (encryptionAvailable()) {
    if (asyncReady && hasAsyncApi()) { await persist(filePath, value); return true; }
    let blob;
    try { blob = safeStorage.encryptString(json).toString('base64'); } catch (err) {
      throw storeError('encrypt_failed', `The secure store could not encrypt ${path.basename(filePath)} (${err?.message || err}), so nothing was saved.`, err);
    }
    const weakBlob = weakBlobRefusal(filePath, blob, value);
    if (weakBlob) throw weakBlob;
    try { atomicWrite(filePath, JSON.stringify({ enc: ENC_MARK, data: blob })); } catch (err) {
      throw storeError('write_failed', `${path.basename(filePath)} could not be written to disk (${err?.code || err?.message || err}), so nothing was saved.`, err);
    }
    noteWeak(filePath, blob, value);
    sessionOnly.delete(cacheKey(filePath));
    return true;
  }
  try { atomicWrite(filePath, json); } catch (err) {
    throw storeError('write_failed', `${path.basename(filePath)} could not be written to disk (${err?.code || err?.message || err}), so nothing was saved.`, err);
  }
  return true;
}

/**
 * S02: like writeObject, but resolves (true) only once the file is on disk and rejects with a
 * coded error (`secure_storage_unavailable`, `secure_storage_unprotected`, `encrypt_failed`,
 * `write_failed`). On failure the earlier file stays and later reads return it.
 */
function writeObjectDurable(filePath, data) {
  return withFileLock(filePath, async () => {
    await settledWrites(filePath);
    return writeObjectNow(filePath, data);
  });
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
 * In async mode (after init) `true` means "accepted", not "on disk": the write finishes in the
 * background. A caller that tells the user "saved" uses writeKeysDurable, or awaits flush(file).
 */
function writeKeys(filePath, fields) {
  writeObject(filePath, mergedKeys(filePath, fields));
  return true;
}

/** The file's object with `fields` set; throws instead of starting from a file it cannot read. */
function mergedKeys(filePath, fields) {
  if (!encryptionAvailable() && !plainNodeMode()) throw storeError('secure_storage_unavailable', UNAVAILABLE_TEXT);
  const state = readState(filePath);
  if (state.status === 'unreadable') {
    try { fs.copyFileSync(filePath, `${filePath}.bak`); } catch { /* keep going: the original stays as it is */ }
    throw storeError('key_file_unreadable', `The saved key file could not be read (${state.reason}), so it was left as it is and nothing was saved. A copy is at ${path.basename(filePath)}.bak.`);
  }
  const current = state.status === 'ok' ? state.data : {};
  const next = { ...current, updatedAt: Date.now() };
  for (const [k, v] of Object.entries(fields)) next[k] = String(v ?? '').trim();
  return next;
}

/**
 * S02: writeKeys that resolves (true) only once the file is on disk, and rejects with a coded
 * error otherwise; the earlier file and value stay. Saves to one file run one after the other,
 * each starting from what is on disk, so a failed save never rides along with a later one.
 *
 * `sessionOnlyWhenUnprotected` (S01, provider keys from Settings): when a weak store refuses, the
 * keys are kept in memory for this run (readKey returns them, nothing touches the disk) and the
 * error carries `sessionOnly: true` so the page can say the key lasts until Jarvis closes.
 */
function writeKeysDurable(filePath, fields, { sessionOnlyWhenUnprotected = false } = {}) {
  return withFileLock(filePath, async () => {
    await settledWrites(filePath);
    const next = mergedKeys(filePath, fields);
    try {
      return await writeObjectNow(filePath, next);
    } catch (err) {
      if (err?.code === 'secure_storage_unprotected' && sessionOnlyWhenUnprotected) {
        sessionOnly.set(cacheKey(filePath), { name: path.basename(filePath), data: clone(next) });
        err.sessionOnly = true;
      }
      throw err;
    }
  });
}

module.exports = {
  init, flush, readKey, writeKeys, writeKeysDurable, readObject, writeObject, writeObjectDurable,
  encryptionAvailable, storageBackend, protectedStorage, status, holdsSecret, ENC_MARK, _setSafeStorageForTest,
};
