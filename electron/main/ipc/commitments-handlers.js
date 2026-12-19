'use strict';
/**
 * Commitments (docs/ROAMIES_IDEAS_PLAN.md R3; services/memory/commitments.js): the switch, the
 * Memory page's list and buttons, and the nudge when one falls due.
 *
 *   commitments:state   → { ok, settings: { enabled }, held }
 *   commitments:set     { enabled }        → { ok, settings } | { ok:false, code }
 *   commitments:list    { limit? }         → { ok, items } | { ok:false, code:'off'|'locked' } | memory refusal
 *   commitments:done    { id, uid }        → { ok, ... } | refusal
 *   commitments:time    { id, uid, dueTs } → { ok, id, dueTs } | { ok:false, reason:'bad_time'|'not_found' } | refusal
 *   commitments:forget  { id, uid }        → { ok, id } | refusal
 *
 * A button names the row by its number and its own random key (`uid`): each person's memory counts
 * its rows from 1, so a list read while one person was at the screen and clicked after another sat
 * down must not reach the other person's row with the same number (it is refused as 'not_found').
 *
 * The list and its buttons go through the memory the Memory page uses (the memory scope while People
 * keeps a memory per person), so each person reaches only their own commitments. Everything is
 * refused while the switch is off and while Face Lock is on.
 */
const { ipcMain: electronIpcMain } = require('electron');
const { objectArg, numberArg, boolArg, stringArg, guard } = require('./validate');
const { createCommitmentNudge } = require('../../services/memory/commitments');

const bad = (err) => ({ ok: false, code: 'bad_request', message: `invalid input (${err.field}: ${err.code})` });
const MAX_TS = 8.64e15;
/** An intention's own key (store.js: 'i_' and random hex). */
const UID = /^i_[A-Za-z0-9]{4,64}$/;

/**
 * @param {object} o
 * @param {string} o.userDataDir
 * @param {() => any} o.getPageMemory     the memory the Memory page uses (memory scope's `memory()`)
 * @param {() => any} o.getOwnerMemory    the app's own MemoryService (the reminder watch reads it)
 * @param {() => ({ memory: any, shared: boolean } | null)} o.getNudgeSource  see commitments.js
 * @param {(alert: object) => any} o.notify
 * @param {() => boolean} [o.isLocked]   Face Lock or signed out
 * @param {() => boolean} [o.isQuiet]    quiet hours or a timed "be quiet"
 * @param {(kind: string) => boolean} [o.isSuppressed]  nudge learning
 */
function registerCommitments({
  userDataDir,
  getPageMemory,
  getOwnerMemory = () => null,
  getNudgeSource,
  notify,
  isLocked = () => false,
  isQuiet = () => false,
  isSuppressed = () => false,
  ipcMain = electronIpcMain,
  log = console,
  times,
  timers,
  now,
} = {}) {
  const locked = () => { try { return Boolean(isLocked()); } catch { return true; } };

  const nudge = createCommitmentNudge({
    userDataDir,
    getSource: () => (typeof getNudgeSource === 'function' ? getNudgeSource() : null),
    notify,
    isLocked: locked,
    isQuiet,
    isSuppressed,
    log,
    ...(times ? { times } : {}),
    ...(timers ? { timers } : {}),
    ...(now ? { now } : {}),
  });

  // The reminder watch reads the app's own memory: hand it the switch once per instance, so while
  // commitments are on it leaves the digest's commitments to the nudge (quiet hours, one at a time).
  let gated = null;
  const gateOwner = () => {
    let m = null;
    try { m = getOwnerMemory() || null; } catch { m = null; }
    if (m && m !== gated && typeof m.setCommitmentsGate === 'function') {
      m.setCommitmentsGate(() => nudge.enabled());
      gated = m;
    }
  };
  gateOwner();

  /** The page's memory, or why not. */
  const page = () => {
    gateOwner();
    if (!nudge.enabled()) return { refused: { ok: false, code: 'off' } };
    if (locked()) return { refused: { ok: false, code: 'locked' } };
    let m = null;
    try { m = getPageMemory?.() || null; } catch { m = null; }
    if (!m) return { refused: { ok: false, enabled: false, reason: 'not_initialised' } };
    return { memory: m };
  };
  const failed = (err) => ({ ok: false, reason: 'error', error: String(err && err.message ? err.message : err).slice(0, 200) });
  const run = (fn) => guard(async (_e, raw) => {
    const args = objectArg(raw, { optional: true, depth: 1 });
    const got = page();
    if (got.refused) return got.refused;
    return fn(got.memory, args);
  }, bad, failed);
  const idOf = (args) => numberArg(args.id, { field: 'id', min: 1, max: Number.MAX_SAFE_INTEGER, integer: true });
  const uidOf = (args) => stringArg(args.uid, { field: 'uid', max: 70, pattern: UID });

  ipcMain.handle('commitments:state', () => {
    gateOwner();
    return { ok: true, settings: nudge.getSettings(), held: nudge.holdReason() };
  });

  ipcMain.handle('commitments:set', guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    if (locked()) return { ok: false, code: 'locked' };
    gateOwner();
    const res = nudge.setSettings({ enabled: boolArg(args.enabled, { field: 'enabled', optional: false }) });
    if (res.ok && res.settings.enabled) nudge.poke();
    return res;
  }, bad));

  ipcMain.handle('commitments:list', run((m, args) => m.listCommitments({
    limit: numberArg(args.limit, { field: 'limit', min: 1, max: 200, integer: true, optional: true }),
  })));
  ipcMain.handle('commitments:done', run((m, args) => m.commitmentDone({ id: idOf(args), uid: uidOf(args) })));
  ipcMain.handle('commitments:time', run((m, args) => m.commitmentReschedule({
    id: idOf(args),
    uid: uidOf(args),
    dueTs: numberArg(args.dueTs, { field: 'dueTs', min: 0, max: MAX_TS }),
  })));
  ipcMain.handle('commitments:forget', run((m, args) => m.commitmentForget({ id: idOf(args), uid: uidOf(args) })));

  nudge.start();
  return { nudge, onUnlock: () => nudge.poke(), stop: () => nudge.stop() };
}

module.exports = { registerCommitments };
