'use strict';
/**
 * "Show saved key" in Settings › AI keys (owner decision, 9 Dec 2026).
 *
 * A saved key leaves the main process only here, and only on the user's explicit, confirmed
 * request for one slot:
 *   - show({ slot, confirmed: true }) → { ok: true, key }      the page shows it for 20 s at most
 *   - copy({ slot, confirmed: true }) → { ok: true, clearsInMs } main puts it on the clipboard
 *     itself (the page never needs the key to copy it) and, 30 s later, empties the clipboard if it
 *     still holds that key (anything the user copied meanwhile is left alone).
 * Refused while Jarvis is locked or held (Face Lock, signed out): code 'locked'. Without
 * `confirmed: true`: 'not_confirmed'. No key saved: 'not_set'.
 *
 * SEC-09: the page's `confirmed: true` is only a request. Before a key is shown or copied, main
 * asks the person itself (`confirm`, a native dialog made by key-reveal-handlers.js). No `confirm`,
 * a No, a closed dialog, a fault, or a second request while one is open: 'not_confirmed'. The lock
 * is checked again after the answer.
 *
 * Every show and copy writes a `key_viewed` entry to the security log (slot and action, never the
 * key). The key is never logged and never kept here, except inside the one clipboard timer.
 */

const SLOTS = new Set(['gemini', 'geminiBackup', 'anthropic', 'groq', 'openrouter']);
const CLIPBOARD_CLEAR_MS = 30_000;
const MAX_KEY = 500;

const fail = (code, message) => ({ ok: false, code, message });

/**
 * @param {object} o
 * @param {(slot: string) => string} o.readSavedKey   the saved key of a slot ('' = none)
 * @param {() => boolean} [o.isLocked]                 true while Jarvis is locked or held
 * @param {(ask: { slot: string, action: 'show' | 'copy' }) => boolean | Promise<boolean>} o.confirm
 *        main's own question to the person; only `true` is a yes. Without it nothing is revealed.
 * @param {() => ({ record: Function } | null)} [o.getSecurityLog]
 * @param {{ readText: () => Promise<string>, writeText: (text: string) => Promise<void> }} [o.clipboard]
 * @param {{ setTimeout: Function, clearTimeout: Function }} [o.timers]
 * @param {number} [o.clearAfterMs]
 */
function createKeyReveal({ readSavedKey, isLocked, confirm = null, getSecurityLog, clipboard = null, timers = { setTimeout, clearTimeout }, clearAfterMs = CLIPBOARD_CLEAR_MS, log = console } = {}) {
  let pendingClear = null; // { timer, key }
  let asking = false; // one question at a time

  const locked = () => { try { return Boolean(isLocked?.()); } catch { return true; } };
  const audit = (slot, action) => {
    try { getSecurityLog?.()?.record?.('key_viewed', { slot, action }); } catch { /* the log never breaks this */ }
  };

  /** Checks the request and reads the key. Returns { ok: true, key } or a failure. */
  function check(args) {
    const a = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
    const slot = typeof a.slot === 'string' ? a.slot : '';
    if (!SLOTS.has(slot)) return fail('bad_request', 'Unknown key.');
    if (a.confirmed !== true) return fail('not_confirmed', 'Confirm first.');
    if (locked()) return fail('locked', 'Jarvis is locked.');
    let key = '';
    try { key = String(readSavedKey?.(slot) ?? '').trim(); } catch { key = ''; }
    if (!key || key.length > MAX_KEY || /\s/.test(key)) return fail('not_set', 'No key is saved here.');
    return { ok: true, slot, key };
  }

  /** The request checked, then main's own question; the key only after a yes while still unlocked. */
  async function take(args, action) {
    const got = check(args);
    if (!got.ok) return got;
    if (typeof confirm !== 'function' || asking) return fail('not_confirmed', 'Confirm first.');
    asking = true;
    let yes = false;
    try {
      yes = (await confirm({ slot: got.slot, action })) === true;
    } catch (err) {
      log.warn?.('[KeyReveal] the confirmation could not be asked:', err?.message || 'error');
      yes = false;
    } finally {
      asking = false;
    }
    if (!yes) return fail('not_confirmed', 'Confirm first.');
    if (locked()) return fail('locked', 'Jarvis is locked.');
    return got;
  }

  async function clearIfStill(key) {
    pendingClear = null;
    if (!clipboard) return;
    try {
      if ((await clipboard.readText()) === key) await clipboard.writeText('');
    } catch (err) {
      log.warn?.('[KeyReveal] could not check the clipboard:', err?.message || 'error');
    }
  }

  return {
    async show(args) {
      const got = await take(args, 'show');
      if (!got.ok) return got;
      audit(got.slot, 'show');
      return { ok: true, key: got.key };
    },

    async copy(args) {
      if (!clipboard) return fail('unavailable', 'The clipboard is not available.');
      const got = await take(args, 'copy');
      if (!got.ok) return got;
      try {
        await clipboard.writeText(got.key);
      } catch (err) {
        log.warn?.('[KeyReveal] copy failed:', err?.message || 'error');
        return fail('failed', 'The key could not be copied.');
      }
      // Checked again after the wait: locked meanwhile = the clipboard is emptied at once.
      if (locked()) {
        await clearIfStill(got.key);
        return fail('locked', 'Jarvis is locked.');
      }
      audit(got.slot, 'copy');
      if (pendingClear) timers.clearTimeout(pendingClear.timer);
      const key = got.key;
      pendingClear = { key, timer: timers.setTimeout(() => { void clearIfStill(key); }, clearAfterMs) };
      return { ok: true, clearsInMs: clearAfterMs };
    },

    /** Empties the clipboard now if it still holds a copied key (lock, sign-out, quit). */
    async clearNow() {
      if (!pendingClear) return;
      timers.clearTimeout(pendingClear.timer);
      await clearIfStill(pendingClear.key);
    },
  };
}

module.exports = { createKeyReveal, SLOTS, CLIPBOARD_CLEAR_MS };
