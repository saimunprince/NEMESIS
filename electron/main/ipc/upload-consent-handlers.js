'use strict';
/**
 * Owner rule, approval before data upload (production readiness 5B, 26 Dec 2026).
 *
 * The notes and to-dos made on this PC before there was an account used to go up to the account
 * right after sign-in, with no question. Now the page asks once per account:
 *
 *   cloud-account:upload-ask     → { ok, ask: false } or { ok, ask: true, id, notes, tasks }
 *   cloud-account:upload-answer  { id, yes } → { ok, answer: 'yes', sent } | { ok, answer: 'no' }
 *                                 | { ok: false, code: bad_request | no_gesture | synthetic_input | locked | signed_out | ... }
 *
 * A Yes counts only right after a real click or key in the main window (services/approval-gesture.js),
 * so a script in the page cannot say yes. No is remembered. No answer (the question closed) records
 * nothing and uploads nothing; the question comes back next time.
 */
const crypto = require('crypto');

// `syntheticAge`: ms since the engine's screen hands last made input, null when nothing can have (no
// engine). Left out, every Yes is refused: a caller must say how it knows the click was a person's.
function registerUploadConsent({ ipcMain, getAccount, getLocalData, gesture, syntheticAge, isLocked = () => false, log = console }) {
  let pending = null; // the id of the one question on screen
  let retried = false; // a Yes whose copy failed is tried again once per run

  const counts = () => {
    const data = getLocalData();
    if (!data || typeof data.rows !== 'function') return null;
    const notes = data.rows('notes') || [];
    const tasks = data.rows('tasks') || [];
    return { notes, tasks };
  };

  ipcMain.handle('cloud-account:upload-ask', () => {
    if (isLocked()) return { ok: true, ask: false };
    const account = getAccount();
    const state = account && typeof account.uploadConsent === 'function' ? account.uploadConsent() : null;
    // A Yes whose copy failed (offline at the time): the answer stands, so try the copy again, once per
    // run, when the page asks at its start. Without this it waited for the next sign-in, which a kept
    // session never has.
    if (state && state.answer === 'yes' && !state.uploaded && !retried) {
      retried = true;
      const waiting = counts();
      if (waiting && (waiting.notes.length || waiting.tasks.length)) {
        Promise.resolve()
          .then(() => account.uploadLocal({ notes: waiting.notes, tasks: waiting.tasks }))
          .then((sent) => { if (sent && sent.sent && Object.keys(sent.sent).length) log.log('[Account] carried local notes and to-dos into the account:', JSON.stringify(sent.sent)); })
          .catch((err) => log.warn('[Account] the copy of local notes and to-dos failed again:', err?.message || err));
      }
    }
    if (!state || state.uploaded || state.answer) return { ok: true, ask: false };
    const rows = counts();
    if (!rows || (!rows.notes.length && !rows.tasks.length)) return { ok: true, ask: false };
    if (pending) { try { gesture.forget(pending); } catch { /* gone */ } }
    pending = `upload-${crypto.randomBytes(8).toString('hex')}`;
    gesture.noteShown(pending);
    return { ok: true, ask: true, id: pending, notes: rows.notes.length, tasks: rows.tasks.length };
  });

  ipcMain.handle('cloud-account:upload-answer', async (event, raw) => {
    const args = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const id = typeof args.id === 'string' ? args.id : '';
    if (isLocked()) return { ok: false, code: 'locked' };
    if (!pending || id !== pending) return { ok: false, code: 'bad_request' };
    const account = getAccount();
    if (!account) return { ok: false, code: 'signed_out' };
    if (args.yes !== true) {
      pending = null;
      try { gesture.forget(id); } catch { /* gone */ }
      const saved = account.setUploadConsent(false);
      return saved && saved.ok ? { ok: true, answer: 'no' } : saved;
    }
    // A real click or key, and not one the engine's own screen hands made (approval-gesture.js).
    let taken = { ok: false, code: 'no_gesture' };
    try { taken = await gesture.takeHumanApproval(id, event && event.sender, syntheticAge); } catch { taken = { ok: false, code: 'no_gesture' }; }
    if (!taken || taken.ok !== true) {
      const synthetic = Boolean(taken) && taken.code === 'synthetic_input';
      log.warn(synthetic ? '[Account] an upload Yes during screen-hands input was refused' : '[Account] an upload Yes without a user gesture was refused');
      try { require('../../services/security-log').recordRisk('approval', { what: synthetic ? 'upload_yes_during_synthetic_input' : 'upload_yes_without_gesture' }); } catch { /* best effort */ }
      return { ok: false, code: synthetic ? 'synthetic_input' : 'no_gesture' };
    }
    pending = null;
    const saved = account.setUploadConsent(true);
    if (!saved || !saved.ok) return saved || { ok: false, code: 'write_failed' };
    const rows = counts() || { notes: [], tasks: [] };
    const sent = await account.uploadLocal({ notes: rows.notes, tasks: rows.tasks });
    if (sent && sent.sent) log.log('[Account] carried local notes and to-dos into the account:', JSON.stringify(sent.sent));
    return sent && sent.ok !== false ? { ok: true, answer: 'yes', sent: sent.sent || {} } : { ok: false, code: 'upload_failed', answer: 'yes' };
  });
}

module.exports = { registerUploadConsent };
