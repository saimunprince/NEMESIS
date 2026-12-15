'use strict';
/**
 * Meeting notes (electron/services/meeting-notes.js): the page's channels.
 *
 *   meeting:status                                  → { ok, session, settings, route, code?, brain }
 *   meeting:settings-set { offer?, keepAudio?, summary? } → { ok, offer, keepAudio, summary } | { ok:false, code }
 *   meeting:start  { app?, keepAudio?, summary? }   → { ok, session } | { ok:false, code }
 *   meeting:piece  { id, seq, audio, rate }         → { ok, text, at, route } | { ok:false, code }
 *   meeting:stop   { id }                           → { ok, session }        (always allowed)
 *   meeting:finish { id, summary? }                 → { ok, transcript, summary, summaryCode, actions, audioFile, … }
 *                                                     actions: [{ task, owner, due }] read from the summary (plan D3)
 *   meeting:close  { id, deleteAudio? }             → { ok }                 (always allowed)
 *   meeting:reveal { file }                         → { ok }  shows a kept recording in Explorer
 *   event meeting:event { type: started | stopped | summarizing | piece_failed | closed, session, by?, code? }
 *
 * Codes: locked (Face Lock on or signed out: nothing starts, nothing is shown), busy, no_meeting,
 * not_recording, bad_request, gemini_key_missing / cloud_no_transcribe / offline_models_missing /
 * cloud_signin … (no way to write the meeting down), failed.
 * summaryCode (finish, the notes are still there): too_short, timeout, empty, <provider>_key_missing, cloud_signin, failed …
 */
const path = require('path');
const { ipcMain: electronIpcMain, shell: electronShell } = require('electron');
const { createMeetingNotes, MAX_PIECE_B64 } = require('../../services/meeting-notes');
const { objectArg, stringArg, boolArg, numberArg, guard } = require('./validate');

const bad = (err) => ({ ok: false, code: 'bad_request', message: `invalid input (${err.field}: ${err.code})` });
const LOCKED = { ok: false, code: 'locked', message: 'Jarvis is locked.' };
const ID = /^m-[a-z0-9]{6,24}$/;

/**
 * @param {object} o
 * @param {string} o.userDataDir
 * @param {object} o.voiceBeta          meetingRoute / meetingTranscribe / meetingSummary
 * @param {() => boolean} [o.isLocked]  main's heldOrLocked
 * @param {(channel: string, payload: any) => void} [o.send]
 */
function registerMeetingNotes({ userDataDir, voiceBeta, isLocked, send, ipcMain = electronIpcMain, shell = electronShell, notes = null, log = console } = {}) {
  const locked = () => { try { return Boolean(isLocked?.()); } catch { return true; } };
  const meeting = notes || createMeetingNotes({ userDataDir, voiceBeta, isLocked: locked, send });
  const audioDir = path.join(userDataDir || '.', 'meetings');
  const failed = (err) => {
    log.warn?.('[meeting] failed:', err?.message || err);
    return { ok: false, code: 'failed' };
  };
  const handle = (channel, fn) => ipcMain.handle(channel, guard(fn, bad, failed));

  handle('meeting:status', () => (locked() ? LOCKED : meeting.status()));
  handle('meeting:settings-set', (_e, raw) => {
    const a = objectArg(raw, { optional: false, depth: 1 });
    const patch = {
      offer: boolArg(a.offer, { field: 'offer' }),
      keepAudio: boolArg(a.keepAudio, { field: 'keepAudio' }),
      summary: boolArg(a.summary, { field: 'summary' }),
    };
    if (locked()) return LOCKED;
    return meeting.setSettings(patch);
  });
  handle('meeting:start', (_e, raw) => {
    const a = objectArg(raw, { depth: 1 });
    const args = {
      app: stringArg(a.app, { field: 'app', max: 60, optional: true }) || '',
      keepAudio: boolArg(a.keepAudio, { field: 'keepAudio' }) === true,
      summary: boolArg(a.summary, { field: 'summary' }) !== false,
    };
    if (locked()) return LOCKED;
    return meeting.start(args);
  });
  handle('meeting:piece', (_e, raw) => {
    const a = objectArg(raw, { optional: false, depth: 1 });
    const args = {
      id: stringArg(a.id, { field: 'id', max: 30, pattern: ID }),
      seq: numberArg(a.seq, { field: 'seq', min: 0, max: 100000, integer: true }),
      audio: stringArg(a.audio, { field: 'audio', max: MAX_PIECE_B64, min: 4 }),
      rate: numberArg(a.rate, { field: 'rate', integer: true, min: 8000, max: 48000 }),
    };
    // While locked the service stops the meeting and answers 'locked' (nothing is written down).
    return meeting.piece(args);
  });
  handle('meeting:stop', (_e, raw) => {
    const a = objectArg(raw, { optional: false, depth: 1 });
    return meeting.stop({ id: stringArg(a.id, { field: 'id', max: 30, pattern: ID }) });
  });
  handle('meeting:finish', (_e, raw) => {
    const a = objectArg(raw, { optional: false, depth: 1 });
    const args = { id: stringArg(a.id, { field: 'id', max: 30, pattern: ID }), summary: boolArg(a.summary, { field: 'summary' }) };
    if (locked()) return LOCKED;
    return meeting.finish(args);
  });
  handle('meeting:close', (_e, raw) => {
    const a = objectArg(raw, { optional: false, depth: 1 });
    return meeting.close({ id: stringArg(a.id, { field: 'id', max: 30, pattern: ID }), deleteAudio: boolArg(a.deleteAudio, { field: 'deleteAudio' }) === true });
  });
  handle('meeting:reveal', (_e, raw) => {
    const a = objectArg(raw, { optional: false, depth: 1 });
    const file = stringArg(a.file, { field: 'file', max: 1024 });
    if (locked()) return LOCKED;
    const full = path.resolve(file);
    // Only a recording this feature kept: a .wav directly in <userData>/meetings.
    if (path.dirname(full) !== path.resolve(audioDir) || path.extname(full).toLowerCase() !== '.wav') return { ok: false, code: 'bad_request' };
    shell.showItemInFolder(full);
    return { ok: true };
  });
  return meeting;
}

module.exports = { registerMeetingNotes };
