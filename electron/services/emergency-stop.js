'use strict';
// ═══════════════════════════════════════════════════════════════
//  One emergency stop (docs/DESKTOP_AGENT_PLAN.md, section 3 decision 6, Phase 1).
//
//  Every way of saying "stop everything" calls stopAll(reason):
//    'shortcut'  Ctrl+Alt+Esc, registered globally while the engine's screen hands are on or a
//                teach-by-showing recording runs (each holds it here; see hold / release)
//    'overlay'   the screen HUD's stop (its Esc hook, computer-overlay.js onStop)
//    'floating'  the floating window's Stop (desktop-presence.js 'stop-work')
//    'voice'     a stop that started inside the engine (engine stop_all.py tells the app
//                through its "screen" event, phase "stop_all"); the engine part is done already
//
//  stopAll reaches each target once:
//    engine   the engine's screen work, its work desks, its open approval questions and its
//             screen-holding background tasks (POST /beta/stop-all). The engine then refuses
//             new screen input until the user's next turn (the latch in hands.py). The engine part
//             retries until the engine confirms the latch (voice-beta/screen.js emergencyStop).
//    chrome   Chrome control: every tab the user handed over is let go and commands still waiting
//             for the extension end (chrome-control.js emergencyStop)
//    asks     the app's own approval questions on the banner, answered no
//    boards   a pin write on a board on USB that waits for the board's answer is dropped
//             (boards/service.js stopAll; docs/ARDUINO_SENSORS_PLAN.md section 4)
//    browser  the Jarvis Browser's automation: the running action ends, queued ones are dropped
//             (browser/automation.js stopAll; docs/JARVIS_WORKSPACE_PLAN.md Phase D)
//    workspaces the engine's workspace_* / browser_* / map_* calls still running in the app: each
//             answers 'stopped' at once (workspaces/engine-bridge.js stopAll; Phase H)
//    tasks    workspace tasks: every hook registered with addStopHook(name, fn) is called once
//             (Phase H hook point; task coordination registers its own stop here). With no hook
//             it counts as "nothing to stop". A hook that throws or never answers is reported,
//             the others still run.
//  then writes one security-log entry and tells the page ('emergency-stop:event').
//
//  Nothing here approves, allows or starts anything: it only stops.
// ═══════════════════════════════════════════════════════════════

const ACCELERATOR = 'Control+Alt+Escape';
const TARGETS = ['engine', 'chrome', 'asks', 'boards', 'browser', 'workspaces', 'tasks'];
const HOOK_NAME = /^[a-z][a-z0-9:_-]{0,39}$/;
const MAX_HOOKS = 32;
const REASONS = new Set(['shortcut', 'overlay', 'floating', 'voice', 'app']);
// Presses that land this close together (the shortcut and the HUD's Esc at once, a key that
// repeats) are one stop. First value, not measured.
const REPEAT_MS = 800;
// A target that has not answered by then is reported as such; the others are not held up.
// First value: the engine waits up to 5 s for its brain to stop (agent.py INTERRUPT_WAIT_SECS).
const TARGET_WAIT_MS = 8000;
const SHORTCUT_OFF = 'Ctrl+Alt+Esc could not be registered: another app may be using it, or this desktop does not allow global shortcuts. The emergency stop shortcut is off; the Stop buttons and Esc on the screen HUD still stop everything.';

function cleanReason(reason) {
  const text = String(reason || '').toLowerCase();
  return REASONS.has(text) ? text : 'app';
}

function short(err) {
  return String(err?.message || err || 'failed').replace(/\s+/g, ' ').slice(0, 120);
}

/**
 * @param {object} o
 * @param {{ engine?: Function, chrome?: Function, asks?: Function, boards?: Function, browser?: Function, workspaces?: Function, tasks?: Function }} o.targets
 *   each `(reason: string) => any`; 'tasks' defaults to the hooks given to addStopHook
 *   each target is called at most once per stop; a missing one counts as "nothing to stop"
 * @param {(fields: object) => void} [o.record]   one security-log entry per stop (default: recordRisk)
 * @param {(payload: object) => void} [o.notify]  the page's 'emergency-stop:event'
 * @param {{ register: Function, unregister: Function }} [o.globalShortcut]  Electron's, or a fake in tests
 * @param {() => number} [o.now]
 * @param {Pick<Console, 'log' | 'warn'>} [o.log]
 */
function createEmergencyStop({ targets = {}, record, notify, globalShortcut, now = () => Date.now(), log = console, targetWaitMs = TARGET_WAIT_MS } = {}) {
  const write = typeof record === 'function'
    ? record
    : (fields) => require('./security-log').recordRisk('emergency_stop', fields);
  const tell = typeof notify === 'function' ? notify : () => {};
  const holders = new Set();
  const shortcut = { registered: false, conflict: false, message: '' };
  let current = null;   // { at, promise } of the stop in progress (and REPEAT_MS after it began)
  let last = null;      // { at, reason, results } of the last finished stop
  let closed = false;
  const hooks = new Map(); // name -> fn: the 'tasks' target's stop hooks

  // ── Stop hooks (the 'tasks' target) ─────────────────────────────────────

  /**
   * Registers a stop for workspace tasks (or any later part that must stop with everything else).
   * `fn(reason)` is called once per stop, with the same time cap as a target. Registering the same
   * name again replaces it. Returns the unregister function.
   */
  function addStopHook(name, fn) {
    const key = String(name || '');
    if (!HOOK_NAME.test(key)) throw new Error(`emergency stop: bad hook name ${JSON.stringify(key).slice(0, 50)}`);
    if (typeof fn !== 'function') throw new Error('emergency stop: hook must be a function');
    if (!hooks.has(key) && hooks.size >= MAX_HOOKS) throw new Error('emergency stop: too many hooks');
    hooks.set(key, fn);
    return () => { if (hooks.get(key) === fn) hooks.delete(key); };
  }

  async function runHooks(why) {
    if (hooks.size === 0) return { ok: true, absent: true };
    const results = {};
    await Promise.all([...hooks].map(async ([name, fn]) => { results[name] = await call(name, fn, why); }));
    const failed = Object.keys(results).filter((n) => results[n]?.ok === false);
    return { ok: failed.length === 0, hooks: results, ...(failed.length ? { error: `failed: ${failed.join(',')}` } : {}) };
  }

  // ── The shortcut ─────────────────────────────────────────────────────────

  function onShortcut() {
    log.log('[EmergencyStop] Ctrl+Alt+Esc');
    void stopAll('shortcut');
  }

  function sync() {
    const want = holders.size > 0 && !closed;
    if (want && !shortcut.registered) {
      let ok = false;
      try { ok = Boolean(globalShortcut?.register(ACCELERATOR, onShortcut)); } catch (err) { log.warn('[EmergencyStop] shortcut:', short(err)); }
      shortcut.registered = ok;
      // A refused bind returns false without an error (another app has the keys, or Wayland without
      // a shortcut portal). Start-up goes on; the status says so.
      if (!ok && !shortcut.conflict) log.warn(`[EmergencyStop] ${SHORTCUT_OFF}`);
      shortcut.conflict = !ok;
      shortcut.message = ok ? '' : SHORTCUT_OFF;
    } else if (!want && shortcut.registered) {
      try { globalShortcut?.unregister(ACCELERATOR); } catch { /* already gone */ }
      shortcut.registered = false;
    }
    if (!want) { shortcut.conflict = false; shortcut.message = ''; }
  }

  /** `holder` wants the shortcut ('engine-screen', 'teach'). Safe to call again. */
  function hold(holder) {
    holders.add(String(holder));
    sync();
    return status().shortcut;
  }

  /** `holder` no longer needs it; the keys are let go when nobody holds them. */
  function release(holder) {
    holders.delete(String(holder));
    sync();
    return status().shortcut;
  }

  /** On or off for a holder in one call (main.js: the engine's screen setting). */
  function setHeld(holder, on) {
    return on ? hold(holder) : release(holder);
  }

  // ── The stop ─────────────────────────────────────────────────────────────

  async function reach(name, why) {
    const fn = targets[name];
    if (name === 'tasks' && typeof fn !== 'function') return runHooks(why);
    if (typeof fn !== 'function') return { ok: true, absent: true };
    return call(name, fn, why);
  }

  async function call(name, fn, why) {
    let timer = null;
    try {
      const late = new Promise((resolve) => {
        timer = setTimeout(() => resolve({ ok: false, error: 'no answer in time' }), targetWaitMs);
        timer.unref?.();
      });
      const answer = await Promise.race([Promise.resolve().then(() => fn(why)), late]);
      return answer && typeof answer === 'object' ? answer : { ok: true };
    } catch (err) {
      log.warn(`[EmergencyStop] ${name}:`, short(err));
      return { ok: false, error: short(err) };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Stop everything. `skip`: targets already stopped by the source itself ('engine' for a stop
   * that began in the engine). Resolves with what each target answered; never rejects.
   */
  function stopAll(reason, { skip = [] } = {}) {
    const why = cleanReason(reason);
    const at = now();
    if (current && at - current.at < REPEAT_MS) return current.promise;
    const skipped = new Set(Array.isArray(skip) ? skip : []);
    const promise = (async () => {
      log.log(`[EmergencyStop] stop all (${why})`);
      try { tell({ phase: 'stopping', reason: why, at }); } catch { /* the page is optional */ }
      const results = {};
      await Promise.all(TARGETS.map(async (name) => {
        results[name] = skipped.has(name) ? { ok: true, skipped: true } : await reach(name, why);
      }));
      const failed = TARGETS.filter((name) => results[name]?.ok === false);
      try {
        write({ what: 'stop_all', reason: why, failed: failed.join(',') || 'none', skipped: [...skipped].filter((n) => TARGETS.includes(n)).join(',') || 'none' });
      } catch { /* a lost log line never undoes a stop */ }
      last = { at, reason: why, failed };
      try { tell({ phase: 'stopped', reason: why, at, failed, results }); } catch { /* the page is optional */ }
      return { ok: failed.length === 0, reason: why, at, results };
    })();
    current = { at, promise };
    return promise;
  }

  function status() {
    return {
      shortcut: { accelerator: ACCELERATOR, wanted: holders.size > 0 && !closed, registered: shortcut.registered, conflict: shortcut.conflict, message: shortcut.message, holders: [...holders].sort() },
      lastStop: last ? { at: last.at, reason: last.reason, failed: [...last.failed] } : null,
    };
  }

  /** App quit: the keys are let go and nothing registers them again. */
  function shutdown() {
    closed = true;
    holders.clear();
    sync();
  }

  return { stopAll, hold, release, setHeld, status, shutdown, addStopHook, stopHooks: () => [...hooks.keys()].sort() };
}

module.exports = { createEmergencyStop, ACCELERATOR, REPEAT_MS, TARGETS, SHORTCUT_OFF };
