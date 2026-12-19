'use strict';
/**
 * Remediation S02 for the services that keep a secret through the key store (connectors, mail and
 * calendar, smart home): "saved" means the file is on disk.
 *
 *   await saveObject(keyStore, file, data[, { ifUnreadable }])
 *     → { ok: true[, replacedUnreadable: true] } | { ok: false, code, message }
 *
 * Uses keyStore.writeObjectDurable (resolves once the file is written, rejects coded). A store
 * without it (an older key store, a test fake) gets the old writeObject, then flush(file) when the
 * store has one, so the answer is still about the disk where the store can tell.
 *
 * A file that is there but cannot be read (another keyring, a reset keyring, a broken file): the
 * services read it as empty, so a write built from that read would drop what the file held (an
 * other connector's token, the smart-home address). Before writing, saveObject checks: when the
 * file is there and the key store cannot open it, a copy is kept as `<file>.bak` and
 *   ifUnreadable: 'refuse' (the default)  nothing is written: `key_file_unreadable`
 *   ifUnreadable: 'replace'               for a write that is the user's whole new value and keeps
 *                                         nothing from the old file (a new Home Assistant address
 *                                         with its token, Forget, a new mail client): it is
 *                                         written, and the answer says `replacedUnreadable: true`
 * This is the same rule as the key store's own writeKeys for the AI keys (its `mergedKeys`).
 *
 * The codes the pages are given (one short list, so every page can say each in English and Bangla):
 *   secure_storage_unavailable  no encryption at all on this PC
 *   secure_storage_unprotected  a weak store (Linux with no keyring): secrets are refused (S01)
 *   key_file_unreadable         the file there could not be read, so it was not written over
 *                               (a copy is at <file>.bak)
 *   write_failed                encryption or the disk write failed (the key store's encrypt_failed
 *                               and write_failed both); the earlier file stays as it was
 * `message` is the key store's own English sentence (file name and reason), for the log and for a
 * page that has no string of its own for the code.
 */
const fs = require('fs');
const path = require('path');

const STORE_CODES = ['secure_storage_unavailable', 'secure_storage_unprotected', 'key_file_unreadable', 'write_failed'];

const MESSAGES = {
  secure_storage_unavailable: 'Secure storage is not available on this PC, so nothing was saved.',
  secure_storage_unprotected: 'This PC has no protected key store (no keyring answers), so the secret was not written to disk. Set up a keyring (GNOME Keyring or KWallet), restart Jarvis and save again.',
  key_file_unreadable: 'The saved file could not be read, so it was left as it is and nothing was saved.',
  write_failed: 'It could not be written to disk, so nothing was saved. The earlier settings stay.',
};

/** The page's code for a key-store error (see the list above). */
function storeCode(err) {
  const code = err && typeof err.code === 'string' ? err.code : '';
  if (code === 'secure_storage_unavailable' || code === 'secure_storage_unprotected' || code === 'key_file_unreadable') return code;
  return 'write_failed';
}

/** `{ ok:false, code, message }` for a key-store error. */
function storeFailure(err) {
  const code = storeCode(err);
  const own = err && typeof err.message === 'string' && err.code ? err.message : '';
  return { ok: false, code, message: own || MESSAGES[code] };
}

/**
 * True when `file` is on disk with content and the key store cannot open it (readObject gives
 * nothing or throws). A missing or empty file, or a store without readObject (a test fake), is
 * not "unreadable". Keys this run holds in memory only (S01) read as fine through readObject.
 */
function unreadableThere(keyStore, file) {
  if (typeof keyStore?.readObject !== 'function') return false;
  let raw;
  try {
    if (!fs.existsSync(file)) return false;
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return true;
  }
  if (!raw.trim()) return false;
  try {
    const data = keyStore.readObject(file);
    return !data || typeof data !== 'object';
  } catch {
    return true;
  }
}

function keepCopy(file) {
  try { fs.copyFileSync(file, `${file}.bak`); return true; } catch { return false; }
}

/**
 * Writes `data` to `file` through the key store and resolves once it is on disk:
 * `{ ok: true }`, or `{ ok: false, code, message }` (never throws). On failure the earlier file
 * stays as it was (the key store's atomic write). See the header for `ifUnreadable`.
 */
async function saveObject(keyStore, file, data, { ifUnreadable = 'refuse' } = {}) {
  let replacedUnreadable = false;
  if (unreadableThere(keyStore, file)) {
    const copied = keepCopy(file);
    const name = path.basename(String(file));
    if (ifUnreadable !== 'replace') {
      return {
        ok: false,
        code: 'key_file_unreadable',
        message: `The saved file ${name} could not be read (it may have been saved under another keyring), so it was left as it is and nothing was saved.${copied ? ` A copy is at ${name}.bak.` : ''}`,
      };
    }
    // Only when the copy is there: the old bytes are never lost.
    if (!copied) return { ok: false, code: 'key_file_unreadable', message: `The saved file ${name} could not be read and no copy of it could be kept, so it was left as it is and nothing was saved.` };
    replacedUnreadable = true;
  }
  try {
    if (typeof keyStore?.writeObjectDurable === 'function') {
      await keyStore.writeObjectDurable(file, data);
    } else {
      keyStore.writeObject(file, data);
      if (typeof keyStore.flush === 'function' && (await keyStore.flush(file)) === false) return storeFailure(null);
    }
    return replacedUnreadable ? { ok: true, replacedUnreadable: true } : { ok: true };
  } catch (err) {
    return storeFailure(err);
  }
}

module.exports = { saveObject, storeCode, storeFailure, unreadableThere, STORE_CODES, MESSAGES };
