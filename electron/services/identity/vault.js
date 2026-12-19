'use strict';
/**
 * Sealing of face and voice templates and PIN records (docs/MULTI_USER_IDENTITY_PLAN.md 5.2).
 *
 * Every profile has its own random 256-bit key. The keys live in one file written through the
 * app's key store, so the operating system's secret store protects them (DPAPI on Windows, the
 * keyring on Linux, the Keychain on macOS). What is in the database is AES-256-GCM under that key,
 * bound to the profile and to what it is (`aad`), so a row copied to another profile does not open.
 *
 * Removing a profile's key makes its rows unreadable, in backup copies of the database too.
 *
 * Where the secret store is not real protection (a Linux desktop with no keyring), nothing is
 * sealed and nothing is enrolled: `supported()` is false, as Face Lock does.
 *
 * The key file is in one of these states, and they are never mixed up:
 *   unread       not read yet (or the last read failed: it is read again at the next use)
 *   missing      there is no key file: a first key may be made
 *   ok           read
 *   unreadable   the file is there and did not open: nothing is written over it, no key is made
 *
 * A new key for a person (`beginRotation` .. `finishRotation`) is safe against a stop half-way:
 * the new key is written beside the old one first, then the rows are sealed again, then the old
 * key goes. A row opens with any key the person still has.
 */
const crypto = require('crypto');
const fs = require('fs');

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const FORMAT = 1;
/**
 * A key file that is there and does not open counts as lost for good (keysLost) only when it went
 * on failing, with no good read between, on at least this many reads spread over at least
 * DEFINITE_AFTER_MS. Reads inside one call, or one page refresh, never make it definite: a secret
 * store that is busy for a moment is not a loss. First values, not measured.
 */
const DEFINITE_AFTER_FAILED_READS = 2;
const DEFINITE_AFTER_MS = 60_000;

/** A clock that only goes forward, in ms: the process's own (a wall clock set back does not count). */
const steadyMs = () => Number(process.hrtime.bigint() / 1_000_000n);

function vaultError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

const toKey = (b64) => {
  const key = Buffer.from(String(b64 || ''), 'base64');
  return key.length === KEY_BYTES ? key : null;
};

/**
 * @param {object} o
 * @param {string} o.filePath                      the key file
 * @param {{readObject: Function, writeObject: Function, writeObjectDurable?: Function, flush?: Function, exists?: Function}} o.store
 *   key-store.js, or a fake. `writeObjectDurable(filePath, data)` (key-store.js, S02) resolves once
 *   the file is on disk and rejects coded otherwise: each write's own outcome. Without it,
 *   `flush(filePath)` says whether the newest background write of that file reached the disk.
 *   `exists(filePath)` lets a fake say whether its file is there.
 * @param {() => boolean} o.isProtected            true only when the secret store really protects
 * @param {() => number} [o.now]                   a forward-only clock in ms (tests); the process's own by default
 */
function createVault({ filePath, store, isProtected, now = steadyMs }) {
  /** profile id → keys, newest first. null while not read, or after a read that failed. */
  let keys = null;
  /** The keys as they are known to be on the disk: what memory goes back to when a write fails. */
  let confirmed = null;
  let status = 'unread';
  let reason = '';
  let failedReads = 0;
  /** When the failing reads began (no good read since); null while reads go well. */
  let firstFailAt = null;
  let lastFailAt = null;
  /** The newest write's outcome, when the store writes in the background: Promise<boolean>. */
  let lastWrite = null;
  /** The key store's code for the newest write that failed ('' once a write reached the disk). */
  let lastWriteError = '';

  const clone = (map) => new Map([...map].map(([id, list]) => [id, [...list]]));
  const clock = () => { try { const v = Number(now()); return Number.isFinite(v) ? v : 0; } catch { return 0; } };

  const supported = () => { try { return isProtected() === true; } catch { return false; } };

  function fileThere() {
    try {
      if (typeof store.exists === 'function') return Boolean(store.exists(filePath));
      return fs.existsSync(filePath) && fs.statSync(filePath).size > 0;
    } catch { return false; }
  }

  function load() {
    if (keys) return keys;
    let raw;
    try {
      raw = store.readObject(filePath);
    } catch (err) {
      raw = undefined;
      reason = err?.code || 'read_failed';
    }
    if (raw && typeof raw === 'object') {
      const next = new Map();
      const saved = raw.keys && typeof raw.keys === 'object' ? raw.keys : {};
      const previous = raw.previous && typeof raw.previous === 'object' ? raw.previous : {};
      for (const [id, b64] of Object.entries(saved)) {
        const list = [toKey(b64), ...(Array.isArray(previous[id]) ? previous[id].map(toKey) : [])].filter(Boolean);
        if (list.length) next.set(id, list);
      }
      keys = next; confirmed = clone(next); status = 'ok'; reason = ''; failedReads = 0; firstFailAt = null; lastFailAt = null;
      return keys;
    }
    if (raw === null && !fileThere()) {
      keys = new Map(); confirmed = new Map(); status = 'missing'; reason = ''; failedReads = 0; firstFailAt = null; lastFailAt = null;
      return keys;
    }
    // The file is there and did not open (or the read itself failed): nothing is kept from this
    // read, so the next use reads again; nothing is written over it.
    keys = null;
    status = 'unreadable';
    if (!reason) reason = supported() ? 'unreadable' : 'not_protected';
    failedReads += 1;
    const at = clock();
    if (firstFailAt === null) firstFailAt = at;
    lastFailAt = at;
    return null;
  }

  function need() {
    const all = load();
    if (!all) throw vaultError('keys_unreadable', 'The key file is there but could not be read, so nothing sealed can be opened and nothing new is sealed.');
    return all;
  }

  /**
   * Writes `next` as the key file; memory changes only when the write did not throw. Where the
   * store writes in the background, a write that then fails puts memory back to the keys known
   * to be on the disk (unless a newer write came since), so nothing is sealed under a key that
   * would not be there after a restart.
   */
  function save(next) {
    if (status === 'unreadable' || !keys) throw vaultError('keys_unreadable', 'The key file could not be read; it is not written over.');
    const out = {};
    const previous = {};
    for (const [id, list] of next) {
      out[id] = list[0].toString('base64');
      if (list.length > 1) previous[id] = list.slice(1).map((k) => k.toString('base64'));
    }
    const record = { version: FORMAT, keys: out, previous, updatedAt: Date.now() };
    // Remediation S02: with the key store's durable write, this write's own outcome (on disk or a
    // coded error) decides; it is queued after the earlier writes of the file, so the order holds.
    // The refusals the old call threw at once (no protected store) come back here as false.
    const durable = typeof store.writeObjectDurable === 'function';
    let outcome = null;
    if (durable) {
      outcome = Promise.resolve().then(() => store.writeObjectDurable(filePath, record)).then(() => true, (err) => {
        lastWriteError = err?.code || 'write_failed';
        return false;
      });
    } else {
      store.writeObject(filePath, record);
    }
    keys = next;
    status = 'ok';
    if (!durable && typeof store.flush !== 'function') { confirmed = clone(next); lastWrite = null; return; }
    const mine = next;
    lastWrite = (outcome || Promise.resolve().then(() => store.flush(filePath)).then((v) => v !== false, () => false))
      .then((ok) => {
        if (ok) lastWriteError = '';
        if (ok) confirmed = clone(mine);
        else if (keys === mine && confirmed) keys = clone(confirmed);
        return ok;
      });
  }

  const copy = () => new Map([...need()].map(([id, list]) => [id, [...list]]));

  function keysOf(profileId, { create = false } = {}) {
    if (!supported()) throw vaultError('secure_storage_unavailable', 'This computer has no protected secret store, so face and voice data is not kept.');
    let list = need().get(profileId);
    if (!list && create) {
      const next = copy();
      next.set(profileId, [crypto.randomBytes(KEY_BYTES)]);
      save(next);
      list = keys.get(profileId);
    }
    if (!list || !list.length) throw vaultError('no_key', 'This profile has no key: its sealed data cannot be read.');
    return list;
  }

  /** `bytes` sealed for `profileId` under its newest key; `aad` says what it is ('face', 'voice', 'pin'). */
  function seal(profileId, aad, bytes) {
    const key = keysOf(profileId, { create: true })[0];
    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(`${profileId}|${aad}`, 'utf8'));
    const body = Buffer.concat([cipher.update(Buffer.from(bytes)), cipher.final()]);
    return Buffer.concat([Buffer.from([FORMAT]), iv, cipher.getAuthTag(), body]);
  }

  function openWith(key, profileId, aad, buf) {
    const iv = buf.subarray(1, 1 + IV_BYTES);
    const tag = buf.subarray(1 + IV_BYTES, 1 + IV_BYTES + TAG_BYTES);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(`${profileId}|${aad}`, 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(buf.subarray(1 + IV_BYTES + TAG_BYTES)), decipher.final()]);
  }

  /** Opens with any key the person still has (newest first). */
  function open(profileId, aad, sealed) {
    const buf = Buffer.from(sealed);
    if (buf.length < 1 + IV_BYTES + TAG_BYTES || buf[0] !== FORMAT) throw vaultError('bad_seal', 'Sealed data has an unknown format.');
    let last = null;
    for (const key of keysOf(profileId)) {
      try { return openWith(key, profileId, aad, buf); } catch (err) { last = err; }
    }
    throw last || vaultError('no_key', 'No key opens this.');
  }

  /** Forget a profile's keys: everything sealed for it is gone for good. */
  function dropKey(profileId) {
    if (!need().has(profileId)) return false;
    const next = copy();
    next.delete(profileId);
    save(next);
    return true;
  }

  /**
   * Step 1 of a new key: the new key is written beside the old ones, last, so nothing is sealed
   * under it yet. Only once it is on the disk does it move to the front (seal uses it from then
   * on). Gives the write's outcome (a promise of true or false), or null when the store wrote at once.
   */
  function beginRotation(profileId) {
    const fresh = crypto.randomBytes(KEY_BYTES);
    const next = copy();
    next.set(profileId, [...(next.get(profileId) || []), fresh]);
    save(next);
    const promote = () => {
      const list = keys && keys.get(profileId);
      if (!list || !list.includes(fresh)) return false;
      keys.set(profileId, [fresh, ...list.filter((k) => k !== fresh)]);
      return true;
    };
    if (!lastWrite) { promote(); return null; }
    return lastWrite.then((ok) => ok && promote());
  }

  /** Step 3 of a new key: only the newest stays. Call after every row was sealed again under it. */
  function finishRotation(profileId) {
    const list = need().get(profileId);
    if (!list || list.length < 2) return lastWrite;
    const next = copy();
    next.set(profileId, [list[0]]);
    save(next);
    return lastWrite;
  }

  /**
   * Every key goes: an empty key file is written. Only for "start again" after the keys were lost
   * (service.resetAll); the one place a file that did not open is replaced. A key file that is
   * there is first kept aside as `<file>.lost-<time>` (best effort), so a loss that was only a
   * passing fault of the secret store can still be looked into.
   */
  function destroy() {
    const aside = `${filePath}.lost-${Date.now()}`;
    try {
      if (typeof store.rename === 'function') store.rename(filePath, aside);
      else if (typeof store.remove === 'function') store.remove(filePath);
      else if (fs.existsSync(filePath)) fs.copyFileSync(filePath, aside);
    } catch { /* written over below */ }
    keys = new Map(); confirmed = new Map(); status = 'missing'; reason = ''; failedReads = 0; firstFailAt = null; lastFailAt = null;
    save(new Map());
    return lastWrite;
  }

  const hasKey = (profileId) => {
    const all = load();
    return Boolean(all && all.has(profileId));
  };

  /** What is known about the key file now; reads it when it was not read (or failed last time). */
  function state() {
    load();
    const spread = firstFailAt === null || lastFailAt === null ? 0 : lastFailAt - firstFailAt;
    return {
      status,
      reason,
      failedReads,
      definiteFailure: status === 'unreadable' && reason !== 'not_protected'
        && failedReads >= DEFINITE_AFTER_FAILED_READS && spread >= DEFINITE_AFTER_MS,
    };
  }

  /** The newest write reached the disk: true, false, or a promise of one (a background write). */
  const written = () => lastWrite || Promise.resolve(true);
  /** Why the newest failed write failed (the key store's code), '' when none failed. */
  const writeError = () => lastWriteError;

  return { supported, seal, open, dropKey, hasKey, beginRotation, finishRotation, destroy, state, written, writeError };
}

/** A unit-length vector as bytes (float32, little endian), and back. */
function vectorToBytes(vector) {
  const buf = Buffer.alloc(vector.length * 4);
  for (let i = 0; i < vector.length; i += 1) buf.writeFloatLE(vector[i], i * 4);
  return buf;
}
function bytesToVector(bytes) {
  const buf = Buffer.from(bytes);
  const out = new Array(Math.floor(buf.length / 4));
  for (let i = 0; i < out.length; i += 1) out[i] = buf.readFloatLE(i * 4);
  return out;
}

module.exports = { createVault, vectorToBytes, bytesToVector, KEY_BYTES, DEFINITE_AFTER_FAILED_READS, DEFINITE_AFTER_MS };
