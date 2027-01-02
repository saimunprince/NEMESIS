'use strict';
/**
 * Settings › AI keys › Show / Copy saved key (electron/services/key-reveal.js).
 *
 *   keys:show-saved  { slot, confirmed: true } → { ok: true, key } | { ok: false, code, message }
 *   keys:copy-saved  { slot, confirmed: true } → { ok: true, clearsInMs } | { ok: false, code, message }
 *
 * SEC-09: `confirmed: true` from the page is not the yes. Main asks the person in a native dialog on
 * the main window (`dialog.showMessageBox`, Cancel as the default button) before a key is shown or
 * copied; no window, no dialog, a No or a fault = not_confirmed.
 *
 * Codes: bad_request, not_confirmed, locked (Face Lock on, or signed out), not_set, unavailable, failed,
 * and, only while People's rules are enforced (services/identity/ipc-gate.js, action `credentials`):
 * prove_first (a proof would open it), not_allowed (this person may not, proven or not),
 * store_fault (the rules could not be asked). People off or in the log stage: answers as before.
 * Returns the reveal object so main.js can call `clearNow()` when Jarvis locks or quits.
 */
const { ipcMain: electronIpcMain } = require('electron');
const { createKeyReveal } = require('../../services/key-reveal');
const { named, DEFAULT_NAME } = require('../../services/assistant-name');
const ipcGate = require('../../services/identity/ipc-gate');
const { handsWereQuiet } = require('../../services/own-question');
const { objectArg, guard } = require('./validate');

const bad = (err) => ({ ok: false, code: 'bad_request', message: `invalid input (${err.field}: ${err.code})` });

/** The People service main.js hands to the IPC index; read when asked, as it is made after this file loads. */
const identityFromIndex = () => require('./index').getIdentityService();

/** The main window main.js hands to the IPC index. */
const windowFromIndex = () => require('./index').getMainWindow();

const SLOT_LABELS = { gemini: 'Gemini', geminiBackup: 'Gemini (backup)', anthropic: 'Anthropic', groq: 'Groq', openrouter: 'OpenRouter' };
// The words of main's own question (SEC-09). The title is the assistant's name, through named().
const WORDS = {
  en: {
    show: { message: (slot) => `Show the saved ${slot} key?`, detail: 'The key will be on the screen for up to 20 seconds. Anyone who can see the screen can read it.', yes: 'Show the key' },
    copy: { message: (slot) => `Copy the saved ${slot} key?`, detail: 'The key will be put on the clipboard and removed from it after 30 seconds.', yes: 'Copy the key' },
    cancel: 'Cancel',
  },
  bn: {
    show: { message: (slot) => `সেভ করা ${slot} কী দেখাবেন?`, detail: 'কী-টা সর্বোচ্চ ২০ সেকেন্ড স্ক্রিনে থাকবে। স্ক্রিন যে দেখতে পায় সে-ই এটা পড়তে পারবে।', yes: 'কী দেখান' },
    copy: { message: (slot) => `সেভ করা ${slot} কী কপি করবেন?`, detail: 'কী-টা ক্লিপবোর্ডে রাখা হবে, ৩০ সেকেন্ড পরে সেখান থেকে মুছে যাবে।', yes: 'কী কপি করুন' },
    cancel: 'বাতিল',
  },
};

/** The dialog's options for one question: Cancel is button 1, the default and the Esc answer. */
function confirmOptions({ slot, action, language }) {
  const words = language === 'bn' ? WORDS.bn : WORDS.en;
  const ask = action === 'copy' ? words.copy : words.show;
  return {
    type: 'warning',
    title: named(DEFAULT_NAME),
    message: ask.message(SLOT_LABELS[slot] || 'AI'),
    detail: ask.detail,
    buttons: [ask.yes, words.cancel],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  };
}

/**
 * Main's own question, on the main window. Only button 0 is a yes; no window (or a destroyed
 * one), no dialog, or a dialog that fails is a no.
 */
function createNativeConfirm({ dialog, getWindow, getLanguage, syntheticAge = null, record = () => {}, now = () => Date.now() }) {
  return async ({ slot, action }) => {
    if (!dialog || typeof dialog.showMessageBox !== 'function') return false;
    let win = null;
    try { win = getWindow?.() || null; } catch { win = null; }
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return false;
    let language = 'en';
    try { language = getLanguage?.() === 'bn' ? 'bn' : 'en'; } catch { language = 'en'; }
    const askedAt = now();
    const res = await dialog.showMessageBox(win, confirmOptions({ slot, action, language }));
    if (!res || res.response !== 0) return false;
    // R3-SEC-1: the engine's own screen hands press a native button as a person does. The yes counts only
    // when they were quiet from before the question opened until now (services/own-question.js).
    if (await handsWereQuiet(syntheticAge, askedAt, now)) return true;
    try { record({ what: 'own_question_during_synthetic_input', about: `key_${action === 'copy' ? 'copy' : 'show'}` }); } catch { /* the log is best effort */ }
    return false;
  };
}

/**
 * @param {object} o
 * @param {() => any} o.getVoiceBeta      the VoiceBetaManager (its savedKey(name))
 * @param {() => boolean} [o.isLocked]    main.js: heldOrLocked
 * @param {() => any} [o.getSecurityLog]
 * @param {() => any} [o.getIdentity]     the People service (identity/service.js); default: the IPC index's
 * @param {{ showMessageBox: Function }} [o.dialog]  Electron's dialog (tests pass a stub)
 * @param {() => any} [o.getWindow]       the main window; default: the IPC index's
 * @param {() => string} [o.getLanguage]  'bn' = the question in Bangla
 * @param {() => (number | null | Promise<number | null>)} [o.syntheticAge]  ms since the engine's screen hands
 *        last made input (null: none can have); a yes they could have pressed is a no (R3-SEC-1)
 */
function registerKeyReveal({ getVoiceBeta, isLocked, getSecurityLog, getIdentity = identityFromIndex, ipcMain = electronIpcMain, clipboard = null, timers, log = console, dialog, getWindow = windowFromIndex, getLanguage, syntheticAge = null } = {}) {
  let box = dialog;
  if (box === undefined) {
    try { box = require('electron').dialog; } catch { box = null; }
  }
  let clip = clipboard;
  if (!clip) {
    try { clip = require('../../services/clipboard-compat').createClipboard(require('electron')); } catch { clip = null; }
  }
  const reveal = createKeyReveal({
    readSavedKey: (slot) => {
      const vb = getVoiceBeta?.();
      return vb && typeof vb.savedKey === 'function' ? vb.savedKey(slot) : '';
    },
    isLocked,
    confirm: createNativeConfirm({ dialog: box, getWindow, getLanguage, syntheticAge, record: (fields) => { try { getSecurityLog?.()?.record?.('risky_action', fields); } catch { /* the log never breaks this */ } } }),
    getSecurityLog,
    clipboard: clip,
    ...(timers ? { timers } : null),
    log,
  });
  const arg = (raw) => objectArg(raw, { optional: false, depth: 1 });
  // A saved key is a credential: People's rules are asked as for the person at the screen. The
  // page's own confirm step (`confirmed: true`) is only the request; the yes is main's native
  // dialog, asked by key-reveal.js after its own checks (SEC-09).
  const gated = (channel, run) => (_e, raw) => {
    const args = arg(raw);
    return ipcGate.guardCall({ getService: getIdentity, action: 'credentials', name: channel, ownYes: true, log }, () => run(args));
  };
  ipcMain.handle('keys:show-saved', guard(gated('keys:show-saved', (args) => reveal.show(args)), bad));
  ipcMain.handle('keys:copy-saved', guard(gated('keys:copy-saved', (args) => reveal.copy(args)), bad));
  return reveal;
}

module.exports = { registerKeyReveal, createNativeConfirm, confirmOptions };
