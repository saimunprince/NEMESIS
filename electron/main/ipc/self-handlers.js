'use strict';
/**
 * Self-awareness (electron/services/self, docs/SELF_AWARENESS_PLAN.md): Settings and, later, the
 * Self page.
 *
 *   self:get-state                  → { ok, enabled, parts, job } | { ok:false, code }
 *   self:set-enabled  { enabled }   → the same | { ok:false, code, message? }
 *   self:clear        { table? }    → { ok, table, deleted, total, recorded } | { ok:false, code, message? }
 *                                     table: one of the six self_* tables, or 'all' (the default).
 *                                     The user's own "Clear" of the kept records (plan SW-01).
 *   self:read         { part }      → { ok, part, data } | { ok:false, code, message? }
 *                                     part: identity | environment | capabilities | memory | behaviour | goals
 *                                     data: the part's own answer. A part that was not read is
 *                                     `{ at, ok: false, reason }` there, never an empty value.
 *   self:records      { kind }      → { ok, kind, data } | { ok:false, code, message? }
 *                                     kind: decisions | reflections | proposals | snapshot. Read-only.
 *                                     data: that part's own answer; not read is `{ at, ok: false, reason }`.
 *   self:proposal-decide { id, decision } → { ok, id, state, applied: false } | { ok:false, code, message? }
 *                                     decision: accepted | dismissed. A person's own click at the
 *                                     screen. The proposal's state changes and one audit row is
 *                                     written; nothing else is changed, by this or by anything it calls.
 *   self:snapshot-now               → { ok, stored, unread } | { ok:false, code, message? }
 *                                     reads the six parts now and keeps one record (when its
 *                                     switch and the storage switch are on).
 *   event 'self:event' { type: 'changed', what }  → the main window, sent by main.js when a record
 *                                     was written (what: decisions | reflections | proposals | snapshot)
 *
 * Codes: locked (Face Lock is on or signed out: nothing is shown or changed), not_ready (the
 * service did not start), bad_request, failed, and People's refusals (prove_first, not_allowed,
 * confirm_needed, store_fault).
 *
 * People: self data is for the Owner and Admins.
 *   - self:get-state answers only the Owner or an Admin at the screen (`not_allowed` otherwise):
 *     which parts are on and when the roll-up last ran is self data too.
 *   - self:clear asks for `system_settings` like the switch (pressing Clear is the person's own
 *     yes), then the same Owner / Admin check. It works while the feature is off, so the records
 *     can be removed after it was switched off; it deletes rows of the self_* tables only.
 *   - self:read asks People's rules for `own_memory` through identity/ipc-gate.js (a guest is
 *     refused there while the rules are enforced), and the service then answers only an Owner or
 *     an Admin, whatever stage the rules are in.
 *   - self:set-enabled asks for `system_settings`; turning the switch in Settings is the person's
 *     own yes. Then the same Owner / Admin check.
 *   - self:records and self:snapshot-now ask for `own_memory` like self:read; the service then
 *     answers only an Owner or an Admin.
 *   - self:proposal-decide asks for `system_settings` (pressing Accept or Dismiss is the person's
 *     own yes), then the same Owner / Admin check.
 * Nothing here runs a command or changes a permission, a key, a rule or code: what is written is
 * the master switch, a proposal's state and a snapshot record, and the one thing deleted is the
 * self_* records.
 */
const { ipcMain: electronIpcMain } = require('electron');
const ipcGate = require('../../services/identity/ipc-gate');
const { objectArg, boolArg, enumArg, numberArg, guard } = require('./validate');

const { TABLES } = require('../../services/self/tables');

const PARTS = ['identity', 'environment', 'capabilities', 'memory', 'behaviour', 'goals'];
const CLEARABLE = [...TABLES, 'all'];
const RECORDS = ['decisions', 'reflections', 'proposals', 'snapshot'];
const DECISIONS = ['accepted', 'dismissed'];
const bad = (err) => ({ ok: false, code: 'bad_request', message: `invalid input (${err.field}: ${err.code})` });
const LOCKED = { ok: false, code: 'locked', message: 'The app is locked.' };
const NOT_READY = { ok: false, code: 'not_ready', message: 'Self-awareness is not available in this app.' };
const NOT_ALLOWED = ipcGate.refusal('not_allowed');

/**
 * @param {object} o
 * @param {() => object | null} o.getSelf        the service from services/self (createSelf)
 * @param {() => object | null} [o.getIdentity]  the People identity service
 * @param {() => boolean} [o.isLocked]
 */
function registerSelf({ getSelf, getIdentity = () => null, isLocked, ipcMain = electronIpcMain, log = console } = {}) {
  const locked = () => { try { return Boolean(isLocked?.()); } catch { return true; } };
  const service = () => { try { return (typeof getSelf === 'function' && getSelf()) || null; } catch { return null; } };
  const failed = (err) => {
    log.warn?.('[Self] channel failed:', err?.code || err?.name || 'error');
    return { ok: false, code: 'failed', message: 'Self-awareness could not answer.' };
  };
  /** The person at the screen is the Owner or an Admin (People off: everyone). */
  const managerHere = (self) => { try { return self.allowed(self.viewer('typed')); } catch { return false; } };

  ipcMain.handle('self:get-state', () => {
    if (locked()) return LOCKED;
    const self = service();
    if (!self) return NOT_READY;
    // People on: a guest at the screen learns nothing about it, not even which parts are on.
    if (!managerHere(self)) return NOT_ALLOWED;
    try { return self.state(); } catch (err) { return failed(err); }
  });

  ipcMain.handle('self:clear', guard((_e, raw) => {
    const args = objectArg(raw, { optional: true, depth: 1 }) || {};
    const table = args.table === undefined ? 'all' : enumArg(args.table, CLEARABLE, { field: 'table' });
    if (locked()) return LOCKED;
    const self = service();
    if (!self) return NOT_READY;
    return ipcGate.guardCall({ getService: getIdentity, action: 'system_settings', name: 'self:clear', ownYes: true, log }, () => {
      if (!managerHere(self)) return NOT_ALLOWED;
      try {
        const done = self.clearRecords(table, { channel: 'typed' });
        if (done && done.ok === true) return { ok: true, table: done.table, deleted: done.deleted, total: done.total, recorded: done.recorded === true };
        if (done && done.reason === 'not_allowed') return NOT_ALLOWED;
        // The memory database is not open (memory off, or signed out): nothing could be deleted.
        if (done && done.reason === 'no_database') return { ok: false, code: 'not_ready', message: 'The records are not available right now.' };
        return { ok: false, code: 'failed', message: 'The records could not be cleared.' };
      } catch (err) { return failed(err); }
    });
  }, bad));

  ipcMain.handle('self:set-enabled', guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    const enabled = boolArg(args.enabled, { field: 'enabled', optional: false });
    if (locked()) return LOCKED;
    const self = service();
    if (!self) return NOT_READY;
    return ipcGate.guardCall({ getService: getIdentity, action: 'system_settings', name: 'self:set-enabled', ownYes: true, log }, () => {
      if (!managerHere(self)) return NOT_ALLOWED;
      try { return self.setEnabled(enabled); } catch (err) { return failed(err); }
    });
  }, bad));

  ipcMain.handle('self:read', guard(async (_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    const part = enumArg(args.part, PARTS, { field: 'part' });
    if (locked()) return LOCKED;
    const self = service();
    if (!self) return NOT_READY;
    // Off: the part itself says so, and People is not asked.
    if (self.enabled()) {
      const may = ipcGate.mayRun({ getService: getIdentity, action: 'own_memory', name: 'self:read', log });
      if (!may.ok) return ipcGate.refusal(may.reason);
    }
    try {
      return { ok: true, part, data: await self.read(part, { channel: 'typed' }) };
    } catch (err) {
      return failed(err);
    }
  }, bad));

  /** People's rules for a read of self data, asked only while the feature is on. null = go on. */
  const readRefused = (self, name) => {
    if (!self.enabled()) return null; // off: the service itself says so, and People is not asked
    const may = ipcGate.mayRun({ getService: getIdentity, action: 'own_memory', name, log });
    return may.ok ? null : ipcGate.refusal(may.reason);
  };

  ipcMain.handle('self:records', guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    const kind = enumArg(args.kind, RECORDS, { field: 'kind' });
    if (locked()) return LOCKED;
    const self = service();
    if (!self) return NOT_READY;
    const refused = readRefused(self, 'self:records');
    if (refused) return refused;
    try {
      return { ok: true, kind, data: self.records(kind, { channel: 'typed' }) };
    } catch (err) {
      return failed(err);
    }
  }, bad));

  ipcMain.handle('self:proposal-decide', guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    const id = numberArg(args.id, { field: 'id', integer: true, min: 1, max: Number.MAX_SAFE_INTEGER });
    const decision = enumArg(args.decision, DECISIONS, { field: 'decision' });
    if (locked()) return LOCKED;
    const self = service();
    if (!self) return NOT_READY;
    return ipcGate.guardCall({ getService: getIdentity, action: 'system_settings', name: 'self:proposal-decide', ownYes: true, log }, () => {
      if (!managerHere(self)) return NOT_ALLOWED;
      try {
        const done = self.decideProposal(id, decision);
        // `applied` is always false: accepting a proposal changes its state and nothing else.
        if (done && done.ok === true) return { ok: true, id: done.id, state: done.state, applied: false };
        const reason = done && typeof done.reason === 'string' ? done.reason : 'error';
        if (reason === 'not_allowed') return NOT_ALLOWED;
        if (reason === 'locked') return LOCKED;
        if (reason === 'off') return { ok: false, code: 'off', message: 'Proposals are switched off.' };
        if (reason === 'not_found') return { ok: false, code: 'not_found', message: 'That proposal is not there any more.' };
        if (reason === 'bad_transition') return { ok: false, code: 'already_decided', message: 'That proposal was already decided.' };
        if (reason === 'no_database') return { ok: false, code: 'not_ready', message: 'The records are not available right now.' };
        return { ok: false, code: 'failed', message: 'The proposal could not be changed.' };
      } catch (err) { return failed(err); }
    });
  }, bad));

  ipcMain.handle('self:snapshot-now', async () => {
    if (locked()) return LOCKED;
    const self = service();
    if (!self) return NOT_READY;
    const refused = readRefused(self, 'self:snapshot-now');
    if (refused) return refused;
    try {
      const done = await self.snapshotNow({ channel: 'typed' });
      if (done && done.ok === true) return { ok: true, stored: done.stored, unread: done.unread };
      const reason = done && typeof done.reason === 'string' ? done.reason : 'error';
      if (reason === 'not_allowed') return NOT_ALLOWED;
      if (reason === 'locked') return LOCKED;
      if (reason === 'off') return { ok: false, code: 'off', message: 'The snapshot is switched off.' };
      if (reason === 'stopped') return { ok: false, code: 'stopped', message: 'Resting after the emergency stop.' };
      if (reason === 'busy') return { ok: false, code: 'busy', message: 'A snapshot is being taken.' };
      return { ok: false, code: 'failed', message: 'The snapshot could not be taken.' };
    } catch (err) {
      return failed(err);
    }
  });
}

module.exports = { registerSelf, PARTS, CLEARABLE, RECORDS, DECISIONS };
