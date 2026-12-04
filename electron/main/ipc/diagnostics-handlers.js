const { ipcMain, dialog, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const diagnostics = require('../../services/diagnostics');

// Settings → "Export diagnostics". The page sends nothing but a click: main asks the user
// where to save (dialog.showSaveDialog), collects the bundle (services/diagnostics.js, every
// secret redacted) and writes one .json or .txt file there. Answers
// { ok: true, path, bytes } | { ok: false, code: 'canceled' | 'busy' | 'failed', message? }.
//
// `getSources()` (main.js) returns what buildBundle() needs; it is a getter because the
// services do not exist yet when the handlers are registered.
function registerDiagnosticsHandlers({ getSources, getWindow, getDownloadsDir }) {
  let busy = false;
  ipcMain.handle('diagnostics:export', async (event) => {
    if (busy) return { ok: false, code: 'busy' };
    busy = true;
    try {
      const parent = BrowserWindow.fromWebContents(event.sender) || getWindow?.() || undefined;
      const dir = (() => { try { return getDownloadsDir?.() || ''; } catch { return ''; } })();
      const picked = await dialog.showSaveDialog(parent, {
        title: 'Export diagnostics',
        defaultPath: path.join(dir, diagnostics.defaultFileName(new Date(), 'json')),
        filters: [{ name: 'Diagnostics (JSON)', extensions: ['json'] }, { name: 'Diagnostics (text)', extensions: ['txt'] }],
        properties: ['createDirectory', 'showOverwriteConfirmation'],
      });
      if (picked.canceled || !picked.filePath) return { ok: false, code: 'canceled' };
      const sources = await getSources();
      const bundle = await diagnostics.buildBundle(sources);
      const text = diagnostics.renderBundle(bundle, { format: diagnostics.formatFor(picked.filePath), home: sources.home, knownSecrets: sources.knownSecrets });
      await fs.promises.writeFile(picked.filePath, text, 'utf8');
      return { ok: true, path: picked.filePath, bytes: Buffer.byteLength(text) };
    } catch (err) {
      console.warn('[Diagnostics] export failed:', err?.message || err);
      return { ok: false, code: 'failed', message: String(err?.message || err).slice(0, 200) };
    } finally {
      busy = false;
    }
  });
}

module.exports = { registerDiagnosticsHandlers };
