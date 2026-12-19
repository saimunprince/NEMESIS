'use strict';
/**
 * Settings > AI keys: what the key store can promise right now (remediation S01).
 *
 *   keys:store-status → { ok: true, available, protected, backend, weakFiles, sessionOnlyFiles }
 *                     | { ok: false, code: 'failed' }
 *
 * Names only (electron/services/key-store.js `status()`): which files hold a secret written
 * without a keyring, and which keys live in memory only until Jarvis closes. Never a value.
 */
const { ipcMain: electronIpcMain } = require('electron');

const NAME = /^[A-Za-z0-9._-]{1,120}$/;
const names = (v) => (Array.isArray(v) ? v.filter((n) => typeof n === 'string' && NAME.test(n)).slice(0, 50) : []);

/** The page's answer from keyStore.status(): only the fields named above, file names checked. */
function storeStatus(keyStore) {
  try {
    const s = keyStore.status();
    return {
      ok: true,
      available: s?.available === true,
      protected: s?.protected === true,
      backend: typeof s?.backend === 'string' ? s.backend.slice(0, 60) : '',
      weakFiles: names(s?.weakFiles),
      sessionOnlyFiles: names(s?.sessionOnlyFiles),
    };
  } catch {
    return { ok: false, code: 'failed' };
  }
}

function registerKeyStoreStatus({ keyStore = require('../../services/key-store'), ipcMain = electronIpcMain } = {}) {
  ipcMain.handle('keys:store-status', () => storeStatus(keyStore));
}

module.exports = { registerKeyStoreStatus, storeStatus };
