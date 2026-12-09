'use strict';
/**
 * Word / Excel / PowerPoint files Jarvis made (electron/services/doc-files.js): the chat's file card.
 *
 *   docs:open    { path }  → { ok } | { ok:false, code }          opens it in its own program
 *   docs:reveal  { path }  → { ok } | { ok:false, code }          shows it selected in Explorer
 *   docs:stat    { path }  → { ok, exists, size } | { ok:false, code }
 *   docs:preview { path }  → { ok, dataUrl } | { ok:false, code }   a picture Jarvis made (B6), for the card
 *   docs:copy-image { path } → { ok } | { ok:false, code }          that picture onto the clipboard
 *
 * Only an existing .docx / .xlsx / .pptx inside Documents\Jarvis is accepted (codes: bad_path,
 * not_document, outside, missing, locked, open_failed, bad_request). Nothing opens while Face Lock is on.
 */
const electron = require('electron');
const { ipcMain: electronIpcMain } = electron;
const { createDocFiles } = require('../../services/doc-files');
const { objectArg, stringArg } = require('./validate');

const bad = { ok: false, code: 'bad_request' };

/** The clipboard gets the picture itself (Electron 45's async clipboard, through clipboard-compat.js). */
async function copyImageFile(file) {
  const { createClipboard } = require('../../services/clipboard-compat');
  const png = require('fs').readFileSync(file);
  await createClipboard(electron).writeRich({ png });
  return true;
}

function pathOf(args) {
  return stringArg(objectArg(args, { optional: false }).path, { field: 'path', max: 1024, min: 1 });
}

/**
 * @param {object} o
 * @param {() => string} o.getDocumentsDir
 * @param {(p: string) => Promise<string>} o.openPath
 * @param {(p: string) => void} o.showItemInFolder
 * @param {() => boolean} [o.isLocked]
 * @param {(p: string) => boolean | Promise<boolean>} [o.copyImage]  default: the PNG onto Electron's clipboard (clipboard-compat writeRich)
 */
function registerDocs({ getDocumentsDir, openPath, showItemInFolder, isLocked, copyImage = copyImageFile, ipcMain = electronIpcMain, log = console } = {}) {
  const docs = createDocFiles({ getDocumentsDir, openPath, showItemInFolder, isLocked, copyImage, log });
  const withPath = (fn) => async (_event, args) => {
    let target;
    try {
      target = pathOf(args);
    } catch {
      return bad;
    }
    try {
      return await fn(target);
    } catch (err) {
      log.warn?.('[docs] failed:', err?.message || err);
      return { ok: false, code: 'failed' };
    }
  };
  ipcMain.handle('docs:open', withPath((p) => docs.open(p)));
  ipcMain.handle('docs:reveal', withPath((p) => docs.reveal(p)));
  ipcMain.handle('docs:stat', withPath((p) => docs.stat(p)));
  ipcMain.handle('docs:preview', withPath((p) => docs.preview(p)));
  ipcMain.handle('docs:copy-image', withPath((p) => docs.copyImage(p)));
  return docs;
}

module.exports = { registerDocs };
