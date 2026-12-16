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
 */
const crypto = require('crypto');

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const FORMAT = 1;

function vaultError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/**
 * @param {object} o
 * @param {string} o.filePath                      the key file
 * @param {{readObject: Function, writeObject: Function}} o.store   key-store.js, or a fake
 * @param {() => boolean} o.isProtected            true only when the secret store really protects
 */
function createVault({ filePath, store, isProtected }) {
  let keys = null;

  function load() {
    if (keys) return keys;
    keys = new Map();
    let raw = null;
    try { raw = store.readObject(filePath); } catch { raw = null; }
    const saved = raw && typeof raw === 'object' && raw.keys && typeof raw.keys === 'object' ? raw.keys : {};
    for (const [id, b64] of Object.entries(saved)) {
      const key = Buffer.from(String(b64), 'base64');
      if (key.length === KEY_BYTES) keys.set(id, key);
    }
    return keys;
  }

  function save() {
    const out = {};
    for (const [id, key] of load()) out[id] = key.toString('base64');
    store.writeObject(filePath, { version: FORMAT, keys: out, updatedAt: Date.now() });
  }

  const supported = () => { try { return isProtected() === true; } catch { return false; } };

  function keyFor(profileId, { create = false } = {}) {
    if (!supported()) throw vaultError('secure_storage_unavailable', 'This computer has no protected secret store, so face and voice data is not kept.');
    const all = load();
    let key = all.get(profileId);
    if (!key && create) {
      key = crypto.randomBytes(KEY_BYTES);
      all.set(profileId, key);
      save();
    }
    if (!key) throw vaultError('no_key', 'This profile has no key: its sealed data cannot be read.');
    return key;
  }

  /** `bytes` sealed for `profileId`; `aad` says what it is ('face', 'voice', 'pin'). */
  function seal(profileId, aad, bytes) {
    const key = keyFor(profileId, { create: true });
    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(`${profileId}|${aad}`, 'utf8'));
    const body = Buffer.concat([cipher.update(Buffer.from(bytes)), cipher.final()]);
    return Buffer.concat([Buffer.from([FORMAT]), iv, cipher.getAuthTag(), body]);
  }

  function open(profileId, aad, sealed) {
    const buf = Buffer.from(sealed);
    if (buf.length < 1 + IV_BYTES + TAG_BYTES || buf[0] !== FORMAT) throw vaultError('bad_seal', 'Sealed data has an unknown format.');
    const key = keyFor(profileId);
    const iv = buf.subarray(1, 1 + IV_BYTES);
    const tag = buf.subarray(1 + IV_BYTES, 1 + IV_BYTES + TAG_BYTES);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(`${profileId}|${aad}`, 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(buf.subarray(1 + IV_BYTES + TAG_BYTES)), decipher.final()]);
  }

  /** Forget a profile's key: everything sealed for it is gone for good. */
  function dropKey(profileId) {
    const all = load();
    if (!all.delete(profileId)) return false;
    save();
    return true;
  }

  const hasKey = (profileId) => load().has(profileId);

  return { supported, seal, open, dropKey, hasKey };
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

module.exports = { createVault, vectorToBytes, bytesToVector, KEY_BYTES };
