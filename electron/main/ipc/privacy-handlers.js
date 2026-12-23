'use strict';
/**
 * Privacy channels (REL-PRIVACY):
 *
 *   legal:open      { doc: 'privacy' | 'terms' | 'eula' } → opens the bundled copy in the default
 *                   browser (resources/legal/<doc>.html; site/legal in development). Only those
 *                   three names: the page cannot name a path.
 *   data:erase-info → what "Delete all my data" removes (paths to show) and the result of the last
 *                   erase, once.
 *   data:erase-all  { confirm: CONFIRM_TOKEN } → the page asked twice (a button, then the typed
 *                   word); main asks a third time in a native dialog the page cannot answer. Then:
 *                   reminders' scheduled tasks removed, start-at-login off, signed out, the erase
 *                   marker written, and the app restarts; the next start erases the files
 *                   (services/data-wipe.js) and shows the first-run screen.
 *
 * Refused while Face Lock is locked, and asked of the People rules as 'manage_people' (a guest
 * cannot erase the owner's data).
 */

const fs = require('fs');
const path = require('path');
const wipe = require('../../services/data-wipe');

const LEGAL_DOCS = Object.freeze({ privacy: 'privacy.html', terms: 'terms.html', eula: 'eula.html' });

function legalFile(legalDir, doc) {
  const name = Object.prototype.hasOwnProperty.call(LEGAL_DOCS, doc) ? LEGAL_DOCS[doc] : null;
  return name ? path.join(legalDir, name) : null;
}

/**
 * @param {{
 *   handle: (channel: string, fn: Function) => void,
 *   legalDir: string, openPath: (p: string) => Promise<string>,
 *   dirs: () => { userDataDir: string, appDataDir: string, documentsDir: string, homeDir: string },
 *   isLocked: () => boolean, peopleGate: () => { ok: boolean, reason?: string, message?: string },
 *   confirmNative: () => Promise<boolean>,
 *   beforeErase: () => Promise<void>, restart: () => void, log?: Console,
 * }} deps
 */
function registerPrivacyHandlers(deps) {
  const { handle, legalDir, openPath, dirs, isLocked, peopleGate, confirmNative, beforeErase, restart, log = console } = deps;
  let erasing = false;

  handle('legal:open', async (arg) => {
    const file = legalFile(legalDir, arg && typeof arg === 'object' ? arg.doc : arg);
    if (!file) return { ok: false, code: 'unknown_doc' };
    if (!fs.existsSync(file)) return { ok: false, code: 'missing' };
    const error = await openPath(file);
    return error ? { ok: false, code: 'open_failed', message: String(error).slice(0, 200) } : { ok: true };
  });

  handle('data:erase-info', () => ({
    ok: true,
    targets: wipe.describeTargets(dirs()),
    token: wipe.CONFIRM_TOKEN,
    lastErase: wipe.takeResult(dirs().userDataDir),
  }));

  handle('data:erase-all', async (arg) => {
    if (!arg || typeof arg !== 'object' || arg.confirm !== wipe.CONFIRM_TOKEN) return { ok: false, code: 'confirm' };
    if (isLocked()) return { ok: false, code: 'locked' };
    const may = peopleGate();
    if (!may.ok) return { ok: false, code: may.reason || 'not_allowed', message: may.message };
    if (erasing) return { ok: false, code: 'busy' };
    erasing = true;
    try {
      if (!(await confirmNative())) return { ok: false, code: 'canceled' };
      try { await beforeErase(); } catch (err) { log.warn?.('[Erase] a step before the erase failed (continuing):', err?.message || err); }
      wipe.requestWipe(dirs().userDataDir);
      log.log?.('[Erase] erase requested; restarting.');
      setTimeout(() => { try { restart(); } catch (err) { log.warn?.('[Erase] restart failed:', err?.message || err); } }, 300);
      return { ok: true };
    } catch (err) {
      return { ok: false, code: 'failed', message: String(err?.message || err).slice(0, 200) };
    } finally {
      erasing = false;
    }
  });
}

module.exports = { registerPrivacyHandlers, legalFile, LEGAL_DOCS };
