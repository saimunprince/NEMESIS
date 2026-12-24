'use strict';
/**
 * What the main process does with an exception nobody caught (production readiness A9).
 *
 * Policy:
 *   - every uncaught exception is logged (the log redacts keys) and recorded in the crash records
 *     with the fixed reason word 'uncaught_exception' (never the message);
 *   - the first one in a run shows one prompt: "Restart now" or "Keep using". It is never shown
 *     again in that run, so a repeating fault cannot pile up dialogs;
 *   - a burst (BURST_COUNT within BURST_MS) means main is in an unknown state: the app relaunches
 *     once, with AFTER_FAULT_ARG on the command line;
 *   - a run started with AFTER_FAULT_ARG never relaunches again (no crash loop). Repeated
 *     unclean runs also put the next start in safe mode (crash-records.js loop()).
 *   - before the app is ready, and in smoke runs: log and record only.
 *   - an unhandled promise rejection is logged only: it does not stop the process and is
 *     usually a lost background task, not a broken state.
 * Every step is guarded: the policy itself never throws.
 */

const AFTER_FAULT_ARG = '--after-fault';
const BURST_COUNT = 3;
const BURST_MS = 60 * 1000;

/**
 * @param {object} o
 * @param {(kind: string, reason: string) => void} o.record    crash-records record
 * @param {() => Promise<'restart'|'keep'>} o.prompt           the one restart question
 * @param {(args: string[]) => void} o.relaunch                app.relaunch({ args }) + app.exit(0)
 * @param {() => boolean} o.isReady
 * @param {string[]} [o.argv]
 * @param {boolean} [o.smoke]
 */
function createFaultPolicy({ record, prompt, relaunch, isReady = () => true, argv = process.argv, smoke = false, now = () => Date.now(), log = console }) {
  const afterFault = Array.isArray(argv) && argv.includes(AFTER_FAULT_ARG);
  const times = [];
  let asked = false;
  let relaunched = false;

  function restart() {
    if (relaunched || afterFault || smoke) return;
    relaunched = true;
    try { log.warn?.('[Fault] relaunching once after an uncaught exception'); } catch { /* */ }
    try {
      const args = (Array.isArray(argv) ? argv.slice(1) : []).filter((a) => a !== AFTER_FAULT_ARG);
      relaunch([...args, AFTER_FAULT_ARG]);
    } catch { /* the user can still restart by hand */ }
  }

  function onUncaught(err) {
    try { log.error?.('[UNCAUGHT EXCEPTION]', err); } catch { /* */ }
    try { record?.('app', 'uncaught_exception'); } catch { /* the log line is enough */ }
    const at = now();
    times.push(at);
    while (times.length && at - times[0] > BURST_MS) times.shift();
    let ready = false;
    try { ready = Boolean(isReady()); } catch { ready = false; }
    if (smoke || !ready) return;
    if (times.length >= BURST_COUNT) { restart(); return; }
    if (asked) return;
    asked = true;
    try {
      Promise.resolve(prompt())
        .then((answer) => { if (answer === 'restart') restart(); })
        .catch(() => {});
    } catch { /* no dialog available: logged and recorded above */ }
  }

  function onRejection(err) {
    try { log.error?.('[UNHANDLED REJECTION]', err); } catch { /* */ }
  }

  return { onUncaught, onRejection, afterFault };
}

module.exports = { createFaultPolicy, AFTER_FAULT_ARG, BURST_COUNT, BURST_MS };
