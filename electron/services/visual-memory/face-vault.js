'use strict';
/**
 * Encryption at rest for the face numbers in `<appData>/Jarvis/Faces/<account>.json`
 * (visual-memory/faces.js). Electron safeStorage (Windows DPAPI, macOS Keychain, Linux
 * libsecret / kwallet), under the same rule as Face Lock and the saved keys:
 *
 *   - Saving is refused when the store is not protected: safeStorage not available, or on Linux
 *     Chromium's 'basic_text' store (a fixed built-in password) or an unknown backend. The answer
 *     comes from key-store's `protectedStorage()` (the platform probe), the one Face Lock uses.
 *     A new Linux blob with that store's 'v10' prefix (the named keyring did not answer) is refused
 *     too. There is no plain-text fallback: the face is then not kept.
 *   - On disk: `{ "enc": "jarvis-faces-v1", "data": "<base64 safeStorage blob>" }`.
 *   - Only the async safeStorage calls (the sync ones are deprecated in Electron 45).
 */

const platformLayer = require('../../platform');

const ENC_MARK = 'jarvis-faces-v1';
const WEAK_PREFIX = 'v10';

function vaultError(code) {
  const err = new Error(code === 'secure_storage_unprotected'
    ? 'This PC has no protected secret store (keyring), so face numbers are not saved.'
    : 'Secure storage is not available, so face numbers are not saved.');
  err.code = code;
  return err;
}

/**
 * @param {{ safeStorage?: object|null, protectedStorage?: () => { available: boolean, protected: boolean },
 *   os?: string }} [opts] all three for tests; by default Electron's safeStorage, key-store's
 *   protectedStorage() and the platform layer's answer.
 */
function createFaceVault({ safeStorage, protectedStorage, os } = {}) {
  const store = () => {
    if (safeStorage !== undefined) return safeStorage;
    try { return require('electron').safeStorage || null; } catch { return null; }
  };
  const system = () => {
    if (os) return os;
    try { return platformLayer.current().os; } catch { return 'unknown'; }
  };
  const probe = () => {
    if (protectedStorage) return protectedStorage();
    return require('../key-store').protectedStorage();
  };

  /** `{ ok: true }` when a face may be written here, else `{ ok: false, code }`. */
  function check() {
    const s = store();
    if (!s || typeof s.encryptStringAsync !== 'function') return { ok: false, code: 'secure_storage_unavailable' };
    let status;
    try { status = probe(); } catch { status = { available: false, protected: false }; }
    if (status && status.protected) return { ok: true };
    return { ok: false, code: status && status.available ? 'secure_storage_unprotected' : 'secure_storage_unavailable' };
  }

  /** Text → the envelope (a string to write). Rejects with a coded error instead of ever giving plain text. */
  async function seal(text) {
    const allowed = check();
    if (!allowed.ok) throw vaultError(allowed.code);
    let blob;
    try { blob = await store().encryptStringAsync(String(text)); } catch { throw vaultError('secure_storage_unavailable'); }
    if (!Buffer.isBuffer(blob) || blob.length === 0) throw vaultError('secure_storage_unavailable');
    if (system() === 'linux' && blob.subarray(0, 3).toString('latin1') === WEAK_PREFIX) throw vaultError('secure_storage_unprotected');
    return JSON.stringify({ enc: ENC_MARK, data: blob.toString('base64') });
  }

  const isSealed = (parsed) => Boolean(parsed && typeof parsed === 'object' && parsed.enc === ENC_MARK && typeof parsed.data === 'string');

  /** The envelope (parsed) → text. Rejects when it cannot be opened (another user, another PC, damaged). */
  async function open(parsed) {
    if (!isSealed(parsed)) throw new Error('not sealed');
    const s = store();
    if (!s || typeof s.decryptStringAsync !== 'function') throw vaultError('secure_storage_unavailable');
    const out = await s.decryptStringAsync(Buffer.from(parsed.data, 'base64'));
    const text = typeof out === 'string' ? out : out && out.result;
    if (typeof text !== 'string') throw new Error('not opened');
    return text;
  }

  return { check, seal, open, isSealed };
}

module.exports = { createFaceVault, ENC_MARK };
