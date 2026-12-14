'use strict';
/**
 * Jarvis working its own interface (`operate_app`, src/renderer/services/appControl.ts).
 *
 * The page presses its own buttons; this side only owns the question. A control the page marks
 * as "ask" (deleting, signing out, paying, safety, keys, accounts, anything that lets Jarvis see
 * or hear more) is acted on only after the user presses Approve on the approval banner. The
 * brain cannot answer that banner: the page never lists or touches it.
 *
 *   app-control:ask {action, label, where, value?} → { ok: true, approved }
 *
 * No answer, a locked or signed-out app, or no banner to show it on all count as "not approved".
 */
const { ipcMain: electronIpcMain } = require('electron');
const { objectArg, stringArg, enumArg, guard } = require('./validate');

const ASK_SECS = 40;
const bad = (err) => ({ ok: false, code: 'bad_request', message: String(err?.message || err) });
const oneLine = (text) => String(text || '').replace(/\s+/g, ' ').trim();

/** The question as the user reads it. */
function question({ action, label, where, value }) {
  const what = action === 'set' ? `change “${label}”${value ? ` to “${value}”` : ''}` : `press “${label}”`;
  return {
    summary: `Jarvis wants to ${what}${where ? ` in ${where}` : ''}.`,
    detail: 'Jarvis is working its own screen. This one changes something important, so it waits for you. Approve only if you asked for it.',
  };
}

/**
 * @param {object} o
 * @param {() => boolean} o.isLocked                          Face Lock or signed out
 * @param {(q:object) => Promise<boolean>} o.askUser          the approval banner (voice-beta-manager askUser)
 * @param {(kind:string, fields:object) => void} [o.onSecurity]  the security log
 */
function registerAppControl({ isLocked, askUser, onSecurity, ipcMain = electronIpcMain } = {}) {
  ipcMain.handle('app-control:ask', guard(async (_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    const ask = {
      action: enumArg(args.action, ['press', 'set'], { field: 'action' }),
      label: oneLine(stringArg(args.label, { field: 'label', max: 160, min: 1 })),
      where: oneLine(stringArg(args.where, { field: 'where', max: 200, optional: true }) || ''),
      value: oneLine(stringArg(args.value, { field: 'value', max: 160, optional: true }) || ''),
    };
    if (!ask.label) return bad(new Error('label is empty'));
    let approved = false;
    if (!(typeof isLocked === 'function' && isLocked()) && typeof askUser === 'function') {
      const q = question(ask);
      try { approved = (await askUser({ summary: q.summary, detail: q.detail, timeoutSecs: ASK_SECS })) === true; } catch { approved = false; }
    }
    try { onSecurity?.('app_control', { action: ask.action, label: ask.label, where: ask.where, approved }); } catch { /* the log is best effort */ }
    return { ok: true, approved };
  }, bad));
}

module.exports = { registerAppControl, question, ASK_SECS };
