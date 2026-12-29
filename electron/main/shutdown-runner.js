'use strict';
/**
 * The quit's step runner (shutdownServices in electron/main.js).
 *
 * Each step gets its own cap (a hanging service is named in the log and left behind). The whole
 * quit has a cap as well: with some forty steps, a few hanging ones used to add up to a quit of
 * minutes, and a restart cuts a quit that hangs after 10 s (faultPolicy.relaunch in main.js), which
 * then never reached the steps at the end of the list: the ones that write data.
 *
 * So there are two kinds of step:
 *   - a stop step (no mark) only ends a service. Past the overall cap the remaining ones are
 *     skipped and named in the log; the process is ending anyway.
 *   - a data step (third entry 'data') writes or closes something the user would lose: it always
 *     runs. Past the overall cap it gets a short cap of its own instead of the full one.
 * main.js puts the saves first (they can be repeated), the stop steps in the middle and the closing
 * of the stores last, so the saves are done before anything can use up the time.
 */

const STEP_CAP_MS = 2500;
/** Under the 10 s after which a restart cuts the quit, with room for the closing data steps. */
const QUIT_CAP_MS = 8000;
const LATE_STEP_CAP_MS = 500;

/**
 * @param {Array<[string, Function, ('data')?]>} steps
 * @param {{ stepMs?: number, capMs?: number, lateStepMs?: number, now?: () => number, log?: object }} [o]
 * @returns {Promise<{ ms: number, skipped: string[], capped: string[] }>}
 */
async function runShutdownSteps(steps, { stepMs = STEP_CAP_MS, capMs = QUIT_CAP_MS, lateStepMs = LATE_STEP_CAP_MS, now = Date.now, log = console } = {}) {
  const began = now();
  const skipped = [];
  const capped = [];
  for (const [name, fn, kind] of steps) {
    const late = now() - began >= capMs;
    if (late && kind !== 'data') { skipped.push(name); continue; }
    const cap = late ? lateStepMs : stepMs;
    const t = now();
    let timer = null;
    try {
      const outcome = await Promise.race([
        Promise.resolve().then(fn).then(() => 'done'),
        new Promise((resolve) => { timer = setTimeout(() => resolve('cap'), cap); }),
      ]);
      // A slow step is named in the log, so a slow quit can be traced to its service.
      if (outcome === 'cap') { capped.push(name); log.warn(`[Shutdown] ${name}: still running after ${cap} ms, moving on`); }
      else if (now() - t > 300) log.log(`[Shutdown] ${name}: ${now() - t} ms`);
    } catch (err) {
      log.warn(`[Shutdown] ${name}: ${err?.message || err}`);
    } finally {
      clearTimeout(timer);
    }
  }
  const ms = now() - began;
  if (skipped.length) log.warn(`[Shutdown] the quit took over ${capMs} ms: skipped ${skipped.join(', ')}`);
  log.log(`[Shutdown] services closed in ${ms} ms`);
  return { ms, skipped, capped };
}

module.exports = { runShutdownSteps, STEP_CAP_MS, QUIT_CAP_MS, LATE_STEP_CAP_MS };
