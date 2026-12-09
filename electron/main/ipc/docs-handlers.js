'use strict';
/**
 * Word / Excel / PowerPoint files Jarvis made (electron/services/doc-files.js): the chat's file card.
 *
 *   docs:open    { path }  → { ok } | { ok:false, code }          opens it in its own program
 *   docs:reveal  { path }  → { ok } | { ok:false, code }          shows it selected in Explorer
 *   docs:stat    { path }  → { ok, exists, size } | { ok:false, code }
 *
 * Only an existing .docx / .xlsx / .pptx inside Documents\Jarvis is accepted (codes: bad_path,
 * not_document, outside, missing, locked, open_failed, bad_request). Nothing opens while Face Lock is on.
 */
const { ipcMain: electronIpcMain } = require('electron');
const { createDocFiles } = require('../../services/doc-files');
const { objectArg, stringArg } = require('./validate');

const bad = { ok: false, code: 'bad_request' };

function pathOf(args) {
  return stringArg(objectArg(args, { optional: false }).path, { field: 'path', max: 1024, min: 1 });
}

/**
 * @param {object} o
 * @param {() => string} o.getDocumentsDir
 * @param {(p: string) => Promise<string>} o.openPath
 * @param {(p: string) => void} o.showItemInFolder
 * @param {() => boolean} [o.isLocked]
 */
function registerDocs({ getDocumentsDir, openPath, showItemInFolder, isLocked, ipcMain = electronIpcMain, log = console } = {}) {
  const docs = createDocFiles({ getDocumentsDir, openPath, showItemInFolder, isLocked, log });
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
  return docs;
}

module.exports = { registerDocs };
