'use strict';

/**
 * Sidecar supervisor — restart-with-backoff policy for a child process.
 *
 * Pure logic: it never spawns or kills anything itself. The owner (a manager)
 * tells it what happened and, optionally, gives it a `start()` to call when a
 * restart is due. Timers and the clock are injectable so it can be unit-tested.
 *
 *   sup.started()            the process is up and healthy
 *   sup.exited({ code, error, fatal })
 *                            the process went away on its own (a crash).
 *                            `fatal` = it can never work as configured (no
 *                            retries, state 'failed'). Returns the decision.
 *   sup.stop()               intentional stop (user stop, sign-out, idle, quit):
 *                            cancels any pending restart; later exits are ignored
 *                            until `started()` is called again.
 *   sup.reset()              forget the crash history (e.g. new config)
 *
 * `start()` may return a promise: resolve = up (running), reject = another crash
 * (`err.fatal` = give up). A synchronous `start()` must call `started()` itself.
 *   sup.status()             { name, state, restarts, lastExitCode, lastError, since }
 *
 * Policy (defaults): delay 1 s, 2 s, 4 s, ... capped at 30 s; give up ('failed')
 * after 5 crashes inside 2 minutes; a run that stayed up 5 minutes clears the
 * crash history (the next crash starts again at 1 s).
 */

const DEFAULTS = {
  baseDelayMs: 1000,
  maxDelayMs: 30 * 1000,
  maxCrashes: 5,
  windowMs: 2 * 60 * 1000,
  stableMs: 5 * 60 * 1000,
};

function createSupervisor({
  name = 'sidecar',
  start = null,
  onChange = null,
  baseDelayMs = DEFAULTS.baseDelayMs,
  maxDelayMs = DEFAULTS.maxDelayMs,
  maxCrashes = DEFAULTS.maxCrashes,
  windowMs = DEFAULTS.windowMs,
  stableMs = DEFAULTS.stableMs,
  setTimer = (fn, ms) => {
    const t = setTimeout(fn, ms);
    if (t && typeof t.unref === 'function') t.unref();
    return t;
  },
  clearTimer = (t) => clearTimeout(t),
  now = () => Date.now(),
  log = null,
} = {}) {
  let state = 'stopped';
  let since = now();
  let runningSince = null;   // when the current healthy run began
  let restarts = 0;          // restarts in the current crash streak
  let lastExitCode = null;
  let lastError = null;
  let crashes = [];          // timestamps of recent unexpected exits
  let timer = null;
  let disposed = false;

  const status = () => ({ name, state, restarts, lastExitCode, lastError, since });

  const set = (next) => {
    if (next === state) return;
    state = next;
    since = now();
    if (typeof onChange === 'function') {
      try { onChange(status()); } catch { /* a listener must not break the supervisor */ }
    }
  };

  const say = (msg) => { if (typeof log === 'function') { try { log(`[Supervisor:${name}] ${msg}`); } catch { /* */ } } };

  const cancel = () => {
    if (timer) { clearTimer(timer); timer = null; }
  };

  const delayFor = (n) => Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, n - 1));

  function started() {
    if (disposed) return;
    cancel();
    runningSince = now();
    set('running');
  }

  function exited({ code = null, error = null, fatal = false } = {}) {
    if (disposed) return { action: 'ignore' };
    // Stopped on purpose (or never started): an exit now is the stop finishing.
    if (state === 'stopped' || state === 'failed') return { action: 'ignore' };
    const t = now();
    lastExitCode = code === undefined ? null : code;
    lastError = error ? String(error.message || error) : null;

    // A long healthy run wipes the slate.
    if (state === 'running' && runningSince !== null && t - runningSince >= stableMs) {
      crashes = [];
      restarts = 0;
    }
    runningSince = null;
    cancel();

    if (fatal) {
      say(`gave up: ${lastError || `exit ${lastExitCode}`} (configuration problem, not retrying)`);
      set('failed');
      return { action: 'give_up', reason: 'fatal' };
    }

    crashes = crashes.filter((at) => t - at < windowMs);
    crashes.push(t);
    if (crashes.length >= maxCrashes) {
      say(`gave up after ${crashes.length} crashes in ${Math.round(windowMs / 1000)} s`);
      set('failed');
      return { action: 'give_up', reason: 'too_many_crashes' };
    }

    restarts += 1;
    const delayMs = delayFor(restarts);
    say(`unexpected exit (${lastError || `exit ${lastExitCode}`}) — restart #${restarts} in ${delayMs} ms`);
    set('restarting');
    if (typeof start === 'function') {
      timer = setTimer(() => {
        timer = null;
        if (disposed || state !== 'restarting') return;
        let result;
        try {
          result = start();
        } catch (err) {
          exited({ error: err, fatal: Boolean(err && err.fatal) });
          return;
        }
        if (result && typeof result.then === 'function') {
          result.then(
            () => { if (state === 'restarting') started(); },
            (err) => { if (state === 'restarting') exited({ error: err, fatal: Boolean(err && err.fatal) }); },
          );
        }
      }, delayMs);
    }
    return { action: 'restart', delayMs };
  }

  function stop() {
    if (disposed) return;
    cancel();
    runningSince = null;
    set('stopped');
  }

  function reset() {
    crashes = [];
    restarts = 0;
    if (state === 'failed') set('stopped');
  }

  function dispose() {
    cancel();
    disposed = true;
  }

  return { started, exited, stop, reset, dispose, status, get state() { return state; } };
}

module.exports = { createSupervisor, SUPERVISOR_DEFAULTS: DEFAULTS };
