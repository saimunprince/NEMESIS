'use strict';
/**
 * Main's own yes / no question to the person at the PC (round 3 security review, 30 Dec 2026).
 *
 * A few things the page can ask for must not happen on the page's word alone, because a script in the
 * page could say that word: a saved key shown (SEC-09), asking switched off (R3-SEC-2), a program on
 * this PC added as a connector and started (R3-SEC-3). For those, main asks in a native dialog on the
 * main window. The page cannot press its buttons.
 *
 *   - only button 0 is a yes; Cancel is button 1, the default and the Esc answer
 *   - no dialog, no window, a destroyed window, a fault, or a second question while one is open: no
 *   - the yes must be a person's (R3-SEC-1): the engine's own screen hands press a native button like a
 *     person does. `syntheticAge()` says how long ago they last made input (the engine marks every send,
 *     as for the approval banner: approval-gesture.js). The yes counts only when they were quiet from
 *     SYNTH_QUIET_MS before the question opened until the answer. null = nothing can have made input (no
 *     engine, or its hands never used). No answer, a fault or anything that is not such a number: no.
 *
 * Nothing here starts, allows or changes anything: it only answers true or false.
 */
const { SYNTH_QUIET_MS } = require('./approval-gesture');
const { named, DEFAULT_NAME } = require('./assistant-name');

/**
 * Were the engine's screen hands quiet from SYNTH_QUIET_MS before `since` until now?
 * `readAge` missing: this build has no hands to ask (true). It throwing, or a bad value: false.
 */
async function handsWereQuiet(readAge, since, now = () => Date.now()) {
  if (typeof readAge !== 'function') return true;
  let age;
  try { age = await readAge(); } catch { return false; }
  if (age === null) return true;
  return typeof age === 'number' && Number.isFinite(age) && age >= 0 && age >= now() - since + SYNTH_QUIET_MS;
}

/**
 * @param {object} o
 * @param {{ showMessageBox: Function }} o.dialog   Electron's dialog
 * @param {() => any} o.getWindow                   the main window
 * @param {() => (number | null | Promise<number | null>)} [o.syntheticAge]  ms since the screen hands last made input
 * @param {(fields: object) => void} [o.record]     a refused yes, for the security log
 * @returns {(ask: { what?: string, message: string, detail?: string, yes: string, cancel: string }) => Promise<boolean>}
 */
function createOwnQuestion({ dialog, getWindow, syntheticAge = null, record = () => {}, now = () => Date.now() } = {}) {
  let open = false;
  return async function ask({ what = '', message, detail = '', yes, cancel } = {}) {
    if (open) return false;
    if (!dialog || typeof dialog.showMessageBox !== 'function') return false;
    if (![message, yes, cancel].every((text) => typeof text === 'string' && text.trim())) return false;
    let win = null;
    try { win = (typeof getWindow === 'function' ? getWindow() : null) || null; } catch { win = null; }
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return false;
    open = true;
    try {
      const askedAt = now();
      const res = await dialog.showMessageBox(win, {
        type: 'warning',
        title: named(DEFAULT_NAME),
        message,
        // As given: a command line or a path in it must be shown as it is (the caller names its own words).
        detail: typeof detail === 'string' ? detail : '',
        buttons: [yes, cancel],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      });
      if (!res || res.response !== 0) return false;
      if (await handsWereQuiet(syntheticAge, askedAt, now)) return true;
      try { record({ what: 'own_question_during_synthetic_input', about: String(what || '').slice(0, 40) }); } catch { /* the log is best effort */ }
      return false;
    } catch {
      return false;
    } finally {
      open = false;
    }
  };
}

module.exports = { createOwnQuestion, handsWereQuiet };
