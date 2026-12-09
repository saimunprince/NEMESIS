'use strict';
/**
 * Files Jarvis made for the user (feature B5: Word / Excel / PowerPoint output).
 *
 * The voice engine (jarvis-voice/jarvis_voice/documents.py) saves them only in the user's
 * Documents\Jarvis folder. The chat's file card asks the main process to open one, show it in
 * its folder, or say whether it is still there. Because a prompt-injected page could ask for any
 * path, every request is checked here: an existing .docx / .xlsx / .pptx whose real path (links
 * resolved) is inside Documents\Jarvis. Nothing else is opened, revealed or even looked at.
 *
 * Pure apart from the disk reads; Electron is passed in (tests use stand-ins).
 */
const fs = require('fs');
const path = require('path');
const { resolveReal, isInside } = require('./fs-policy');

const FOLDER_NAME = 'Jarvis';
const DOC_EXTS = new Set(['.docx', '.xlsx', '.pptx']);
const MAX_PATH = 1024;

/** Documents\Jarvis (not created here). */
function docsFolder(documentsDir) {
  return documentsDir ? path.join(documentsDir, FOLDER_NAME) : '';
}

/**
 * Is `target` one of Jarvis's document files?
 * @returns {{ ok: true, path: string, size: number } | { ok: false, code: string }}
 *   code: bad_path | not_document | outside | missing
 */
function checkDocPath(target, { documentsDir } = {}) {
  if (typeof target !== 'string' || !target.trim() || target.length > MAX_PATH) return { ok: false, code: 'bad_path' };
  if (!path.isAbsolute(target)) return { ok: false, code: 'bad_path' };
  if (!DOC_EXTS.has(path.extname(target).toLowerCase())) return { ok: false, code: 'not_document' };
  const folder = docsFolder(documentsDir);
  if (!folder) return { ok: false, code: 'outside' };
  let real;
  let root;
  try {
    real = resolveReal(target);
    root = resolveReal(folder).real;
  } catch {
    return { ok: false, code: 'bad_path' }; // PolicyError (UNC, device names, streams ...) or unreadable
  }
  // Inside the folder, never the folder itself; the real path keeps the extension (a link to an .exe is refused).
  if (!isInside(root, real.real) || path.relative(root, real.real) === '' || !DOC_EXTS.has(path.extname(real.real).toLowerCase())) {
    return { ok: false, code: 'outside' };
  }
  if (!real.exists) return { ok: false, code: 'missing' };
  let stat;
  try {
    stat = fs.statSync(real.real);
  } catch {
    return { ok: false, code: 'missing' };
  }
  if (!stat.isFile()) return { ok: false, code: 'not_document' };
  return { ok: true, path: real.real, size: stat.size };
}

/**
 * The three actions behind the IPC channels (electron/main/ipc/docs-handlers.js).
 * @param {object} o
 * @param {() => string} o.getDocumentsDir   app.getPath('documents')
 * @param {(p: string) => Promise<string>} o.openPath        shell.openPath ('' = opened)
 * @param {(p: string) => void} o.showItemInFolder           shell.showItemInFolder
 * @param {() => boolean} [o.isLocked]       Face Lock: nothing is opened while locked
 */
function createDocFiles({ getDocumentsDir, openPath, showItemInFolder, isLocked = () => false, log = console } = {}) {
  const check = (target) => {
    let documentsDir = '';
    try { documentsDir = getDocumentsDir(); } catch { documentsDir = ''; }
    return checkDocPath(target, { documentsDir });
  };

  return {
    folder() {
      try { return docsFolder(getDocumentsDir()); } catch { return ''; }
    },

    stat(target) {
      const res = check(target);
      if (res.ok) return { ok: true, exists: true, size: res.size };
      if (res.code === 'missing') return { ok: true, exists: false, size: 0 };
      return { ok: false, code: res.code };
    },

    async open(target) {
      if (isLocked()) return { ok: false, code: 'locked' };
      const res = check(target);
      if (!res.ok) return { ok: false, code: res.code };
      const failure = await openPath(res.path);
      if (failure) {
        log.warn?.('[docs] open failed:', String(failure).slice(0, 200));
        return { ok: false, code: 'open_failed', message: String(failure).slice(0, 200) };
      }
      return { ok: true };
    },

    reveal(target) {
      if (isLocked()) return { ok: false, code: 'locked' };
      const res = check(target);
      if (!res.ok) return { ok: false, code: res.code };
      showItemInFolder(res.path);
      return { ok: true };
    },
  };
}

module.exports = { checkDocPath, createDocFiles, docsFolder, DOC_EXTS, FOLDER_NAME };
