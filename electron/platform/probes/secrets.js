'use strict';
// What protects saved secrets (API keys, face numbers) on this machine.
// safeStorage.isEncryptionAvailable() alone is not enough on Linux: with no keyring Chromium
// falls back to 'basic_text', a fixed built-in password, which it still reports as "available".

const UNPROTECTED = new Set(['basic_text', 'unknown', '']);

/** { available, backend, protected } from injected encryptionAvailable() / storageBackend(). */
function secretsStatus({ os, encryptionAvailable, storageBackend }) {
  let available = false;
  try { available = Boolean(encryptionAvailable()); } catch { available = false; }
  let backend = '';
  if (os === 'windows') backend = 'dpapi';
  else if (os === 'macos') backend = 'keychain';
  else if (os === 'linux') {
    try { backend = String(storageBackend?.() || ''); } catch { backend = ''; }
  }
  const isProtected = available && (os === 'windows' || os === 'macos' || (os === 'linux' && !UNPROTECTED.has(backend)));
  return { available, backend, protected: isProtected };
}

module.exports = { secretsStatus };
