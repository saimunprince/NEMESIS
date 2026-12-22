const { shell } = require('electron');
const { ValidationError, objectArg, clip } = require('./validate');

// Nayi yaadash (ek folder, Claude Code wala tareeqa) ke IPC handlers.
//
// Memory page renderer se isi darwaze se aata hai. Sab aakhir mein ek hi
// FileMemoryService tak pohnchte hain, is liye likhne wala hamesha ek rehta hai.
//
// Har jawab ek object hai aur koi handler throw nahi karta: yaadash band ho ya
// user sign in na ho to `{ ok:false, enabled:false, reason }`.

const str = clip;

function registerFileMemoryHandlers({ getFileMemoryService }) {
  const { ipcMain } = require('electron');

  const service = () => (typeof getFileMemoryService === 'function' ? getFileMemoryService() : null);

  const call = (fn) => async (_event, payload) => {
    const svc = service();
    if (!svc) return { ok: false, enabled: false, reason: 'not_initialised' };
    try {
      return await fn(svc, objectArg(payload, { depth: 2 }));
    } catch (err) {
      if (err instanceof ValidationError) {
        return { ok: false, reason: 'bad_input', text: `Error: invalid input (${err.field}: ${err.code}).` };
      }
      return { ok: false, reason: 'error', text: String(err && err.message ? err.message : err).slice(0, 200) };
    }
  };

  // Memory page.
  ipcMain.handle('file-memory:list', call((svc) => svc.list()));
  ipcMain.handle('file-memory:read', call((svc, p) => svc.read(str(p.path, 512))));
  ipcMain.handle('file-memory:save', call((svc, p) => svc.save(str(p.path, 512), str(p.text, 64 * 1024))));
  ipcMain.handle('file-memory:delete', call((svc, p) => svc.remove(str(p.path, 512))));
  ipcMain.handle('file-memory:open-folder', call(async (svc) => {
    const dir = svc.folder();
    if (!dir) return { ok: false, reason: 'signed_out' };
    const error = await shell.openPath(dir);
    return error ? { ok: false, reason: 'open_failed', text: error } : { ok: true };
  }));
}

module.exports = { registerFileMemoryHandlers };
