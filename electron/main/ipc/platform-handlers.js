'use strict';
// `platform:capabilities`: what this machine can do with the code in the repository, why, and
// what would fix what it cannot (electron/platform/capabilities.js). The page sends nothing.
// It reads facts only: no secret, no file content, nothing about the user.
const { ipcMain } = require('electron');

function registerPlatformHandlers({
  liveCapabilities = () => require('../../platform/live').liveCapabilities(),
} = {}) {
  ipcMain.handle('platform:capabilities', async () => {
    try {
      return { ok: true, ...liveCapabilities() };
    } catch (err) {
      return { ok: false, message: err?.message || String(err) };
    }
  });
}

module.exports = { registerPlatformHandlers };
