'use strict';
/**
 * What Jarvis does on its own, and how the user keeps it in check (ported from the owner's Zoya repo:
 * zoya_quiet.py, zoya_nudge_learning.py, zoya_open_loops.py):
 *
 *   - timed quiet ("be quiet" / "chup thako", 6 h by default, 24 h at most) — notify-center.js
 *   - kinds of suggestions the user turned down three times in a week, silenced 14 days — nudge-learning.js
 *   - automatic follow-ups ("how did the interview go?") — follow-ups.js + the memory follow-ups
 *
 *   proactive:state       → { ok, quiet, silenced, followUps, factors }
 *   proactive:quiet       { hours?, reason? } | { off: true }   → { ok, quiet } | { ok:false, code }
 *   proactive:dismiss     { kind }                              → { ok, suppressed, opened?, until? }
 *   proactive:allow       { kind }                              → { ok, cleared }
 *   proactive:follow-ups  { enabled }                           → { ok, settings }
 *
 * Changes are refused while Face Lock is on (the page that would make them is behind the lock).
 */
const { ipcMain: electronIpcMain } = require('electron');
const { objectArg, stringArg, numberArg, boolArg, guard } = require('./validate');
const { createNudgeLearning } = require('../../services/nudge-learning');
const { createFollowUps } = require('../../services/follow-ups');

const KIND = /^[a-z][a-z0-9_]{0,30}(?::[a-z0-9_]{1,30})?$/;
const bad = (err) => ({ ok: false, code: 'bad_request', message: `invalid input (${err.field}: ${err.code})` });

/**
 * Build nudge learning + follow-ups and register the channels.
 * @param {object} o
 * @param {string} o.userDataDir
 * @param {() => any} o.getNotifyCenter   notify-center (quiet state, hush, notify)
 * @param {() => any} o.getMemory         MemoryService
 * @param {() => boolean} o.isLocked      Face Lock
 * @returns {{ nudges: object, followUps: object, onUnlock: () => void }}
 */
function registerProactive({ userDataDir, getNotifyCenter, getMemory, isLocked = () => false, ipcMain = electronIpcMain, log = console } = {}) {
  const locked = () => { try { return Boolean(isLocked()); } catch { return true; } };
  const center = () => { try { return getNotifyCenter?.() || null; } catch { return null; } };
  const nudges = createNudgeLearning({ userDataDir, log });

  // The memory service can be built after this (or rebuilt): reach it through a getter, and hand it
  // the follow-ups switch once per instance so its digest knows whether to pick up events.
  let gated = null;
  let followUps = null;
  const mem = () => {
    let m = null;
    try { m = getMemory?.() || null; } catch { m = null; }
    if (m && m !== gated && typeof m.setEventFollowUpsGate === 'function') {
      m.setEventFollowUpsGate(() => (followUps ? followUps.enabled() : true));
      gated = m;
    }
    return m;
  };
  const memory = {
    dueEventFollowUp: () => mem()?.dueEventFollowUp?.() ?? null,
    markFollowUpAsked: (id) => mem()?.markFollowUpAsked?.(id) ?? false,
  };
  mem();

  followUps = createFollowUps({
    userDataDir,
    memory,
    notify: (alert) => {
      const c = center();
      return c ? c.notify(alert) : { ok: false, error: 'no_notify' };
    },
    isLocked: locked,
    isQuiet: () => Boolean(center()?.isQuiet?.()),
    isSuppressed: (kind) => nudges.isSuppressed(kind),
    log,
  });

  const quietNow = () => {
    const c = center();
    return c && typeof c.quietState === 'function' ? c.quietState() : null;
  };

  // factors: how much longer than usual a family waits before speaking up again (0.5x..3x), from how
  // often its suggestions were turned down. Only Awareness has a gap of its own today.
  const state = () => ({ ok: true, quiet: quietNow(), silenced: nudges.list(), followUps: followUps.getSettings(), factors: { awareness: nudges.cooldownFactor('awareness') } });

  ipcMain.handle('proactive:state', () => state());

  ipcMain.handle('proactive:quiet', guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    if (locked()) return { ok: false, code: 'locked' };
    const c = center();
    if (!c || typeof c.hush !== 'function') return { ok: false, code: 'unavailable' };
    if (boolArg(args.off, { field: 'off' }) === true) {
      const res = c.unhush();
      followUps.poke();
      return { ok: res.ok, quiet: c.quietState(), ...(res.ok ? {} : { code: 'not_saved' }) };
    }
    const hours = numberArg(args.hours, { field: 'hours', min: 0.05, max: 24, optional: true });
    const reason = stringArg(args.reason, { field: 'reason', max: 200, optional: true });
    const res = c.hush({ hours, reason: reason || '' });
    log.log?.(`[Quiet] quiet for ${res.hours} h`);
    return { ok: res.ok, quiet: c.quietState(), ...(res.ok ? {} : { code: 'not_saved' }) };
  }, bad));

  ipcMain.handle('proactive:dismiss', guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    if (locked()) return { ok: false, code: 'locked' };
    return nudges.recordDismissal(stringArg(args.kind, { field: 'kind', max: 64, pattern: KIND }));
  }, bad));

  ipcMain.handle('proactive:allow', guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    if (locked()) return { ok: false, code: 'locked' };
    const res = nudges.allowAgain(stringArg(args.kind, { field: 'kind', max: 64, pattern: KIND }));
    if (res.ok) followUps.poke();
    return res;
  }, bad));

  ipcMain.handle('proactive:follow-ups', guard((_e, raw) => {
    const args = objectArg(raw, { optional: false, depth: 1 });
    if (locked()) return { ok: false, code: 'locked' };
    return followUps.setSettings({ enabled: boolArg(args.enabled, { field: 'enabled', optional: false }) });
  }, bad));

  followUps.start();
  return { nudges, followUps, onUnlock: () => followUps.poke(), stop: () => followUps.stop() };
}

module.exports = { registerProactive };
