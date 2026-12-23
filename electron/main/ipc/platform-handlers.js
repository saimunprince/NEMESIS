'use strict';
// `platform:capabilities`: what this machine can do with the code in the repository, why, and
// what would fix what it cannot (electron/platform/capabilities.js). The page sends nothing.
// It reads facts only: no secret, no file content, nothing about the user.
//
// The system's privacy permissions (electron/platform/permissions.js; macOS only, elsewhere the
// answer says they do not apply):
//   `platform:permissions`          the state of each one, read without a prompt
//   `platform:permission-request`   ask the system for one, by its fixed id; the user's own press
//   `platform:permission-settings`  open the system's settings page for one, by its fixed id
// The page can only name an id from the fixed list; nothing it sends reaches a prompt or a URL.
const { ipcMain } = require('electron');

const PLAIN_ID = /^[A-Za-z]{1,40}$/;

/** `{ id }` from the page, or '' when it is not a short plain word. */
function idOf(arg) {
  const id = arg && typeof arg === 'object' ? arg.id : '';
  return typeof id === 'string' && PLAIN_ID.test(id) ? id : '';
}

/** A contract result as the page reads it: { ok, ...result } or { ok: false, code, message }. */
function forPage(r) {
  if (r && r.success) return { ok: true, ...(r.result || {}) };
  return { ok: false, code: r?.errorCode || 'PLATFORM_RESTRICTION', message: r?.errorMessage || 'The permission could not be read.' };
}

function registerPlatformHandlers({
  liveCapabilities = () => require('../../platform/live').liveCapabilities(),
  permissions = () => require('../../platform/permissions').livePermissions(),
} = {}) {
  ipcMain.handle('platform:capabilities', async () => {
    try {
      return { ok: true, ...liveCapabilities() };
    } catch (err) {
      return { ok: false, message: err?.message || String(err) };
    }
  });

  ipcMain.handle('platform:permissions', async () => {
    try {
      return forPage(permissions().status());
    } catch (err) {
      return { ok: false, code: 'PLATFORM_RESTRICTION', message: err?.message || String(err) };
    }
  });

  ipcMain.handle('platform:permission-request', async (_event, arg) => {
    try {
      return forPage(await permissions().request(idOf(arg)));
    } catch (err) {
      return { ok: false, code: 'PLATFORM_RESTRICTION', message: err?.message || String(err) };
    }
  });

  ipcMain.handle('platform:permission-settings', async (_event, arg) => {
    try {
      return forPage(await permissions().openSettings(idOf(arg)));
    } catch (err) {
      return { ok: false, code: 'PLATFORM_RESTRICTION', message: err?.message || String(err) };
    }
  });
}

module.exports = { registerPlatformHandlers, idOf, forPage };
