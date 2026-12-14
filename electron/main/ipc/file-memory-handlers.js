const { BrowserWindow, shell } = require('electron');
const { ValidationError, objectArg, clip } = require('./validate');

// Nayi yaadash (ek folder, Claude Code wala tareeqa) ke IPC handlers.
//
// Classic voice, New voice (Beta) aur Memory page — teeno renderer se isi
// darwaze se aate hain. Sab aakhir mein ek hi FileMemoryService tak pohnchte
// hain, is liye likhne wala hamesha ek rehta hai.
//
// Har jawab ek object hai aur koi handler throw nahi karta: yaadash band ho ya
// user sign in na ho to `{ ok:false, enabled:false, reason }`.

function broadcast(channel, payload) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    try { win.webContents.send(channel, payload); } catch { /* window band ho rahi hai */ }
  }
}

const str = clip;

function registerFileMemoryHandlers({ getFileMemoryService }) {
  const { ipcMain } = require('electron');
  let wired = null;

  const service = () => {
    const svc = typeof getFileMemoryService === 'function' ? getFileMemoryService() : null;
    if (svc && wired !== svc) {
      wired = svc;
      svc.on('changed', (info) => broadcast('file-memory:changed', info || {}));
    }
    return svc;
  };

  const call = (fn) => async (_event, payload) => {
    const svc = service();
    if (!svc) return { ok: false, enabled: false, reason: 'not_initialised' };
    try {
      return await fn(svc, objectArg(payload, { depth: 2 }));
    } catch (err) {
      if (err instanceof ValidationError) {
        const text = err.field === 'pattern'
          ? 'Error: that search pattern is too complex. Use a simpler one (no nested repeats like (a+)+).'
          : `Error: invalid input (${err.field}: ${err.code}).`;
        return { ok: false, reason: 'bad_input', text };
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
