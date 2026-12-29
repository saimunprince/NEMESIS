'use strict';
/**
 * A user-data file that is there but cannot be used (not JSON, the wrong shape) is kept, never
 * written over: it is moved beside itself as `<file>.damaged-<time>` before the store starts
 * again with nothing, and the log says so. Used by the small JSON stores whose "fresh start"
 * would otherwise replace the damaged file on the next save.
 */
const nodeFs = require('fs');

/**
 * @param {string} file
 * @param {{ log?: object, label?: string, now?: () => number, fs?: object }} [o] `fs` for callers
 *   that take their file system as an argument
 * @returns {string} where the file was kept, '' when there was no file or it could not be kept
 */
function setAsideDamaged(file, { log = console, label = 'Store', now = Date.now, fs = nodeFs } = {}) {
  let there = false;
  try { there = fs.statSync(file).isFile(); } catch { there = false; }
  if (!there) return '';
  const aside = `${file}.damaged-${now()}`;
  try {
    fs.renameSync(file, aside);
  } catch {
    try { fs.copyFileSync(file, aside); } catch (err) {
      log?.warn?.(`[${label}] the saved file could not be read and could not be kept aside:`, err?.message || err);
      return '';
    }
  }
  log?.warn?.(`[${label}] the saved file could not be read; it is kept as ${aside} and a new one is started.`);
  return aside;
}

/**
 * The same, as a copy: for a file the key store could not read. The read may have failed only
 * because the key store was not ready, so the file itself stays where it is (the caller is about
 * to write a new one over it) and a copy is kept as `<file>.damaged-<time>`.
 * @returns {string} where the copy is, '' when there was no file or it could not be copied
 */
function copyAsideDamaged(file, { log = console, label = 'Store', now = Date.now, fs = nodeFs } = {}) {
  let there = false;
  try { there = fs.statSync(file).isFile(); } catch { there = false; }
  if (!there) return '';
  const aside = `${file}.damaged-${now()}`;
  try { fs.copyFileSync(file, aside); } catch (err) {
    log?.warn?.(`[${label}] the saved file could not be read and could not be kept aside:`, err?.message || err);
    return '';
  }
  log?.warn?.(`[${label}] the saved file could not be read; a copy is kept as ${aside} before a new one is written.`);
  return aside;
}

/**
 * For a store that reads with "anything unreadable is the fallback": called just before a save,
 * it keeps the file aside when it is there but is not JSON, so the save never replaces it.
 * A missing file and a file that parses (also `null`) are left alone.
 * @returns {string} where the file was kept, '' when nothing was moved
 */
function setAsideUnlessJson(file, o = {}) {
  let text;
  try { text = (o.fs || nodeFs).readFileSync(file, 'utf8'); } catch (err) {
    return err && err.code === 'ENOENT' ? '' : setAsideDamaged(file, o);
  }
  try { JSON.parse(text.replace(/^\uFEFF/, '')); return ''; } catch { return setAsideDamaged(file, o); }
}

module.exports = { setAsideDamaged, copyAsideDamaged, setAsideUnlessJson };
