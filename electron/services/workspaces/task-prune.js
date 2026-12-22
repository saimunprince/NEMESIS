'use strict';
/**
 * Clean-up of workspace task links (workspace_tasks + task_checkpoints), at start and once a day.
 *
 * The controller's taskPrune() drops finished links older than 30 days, and links whose engine task
 * no longer exists when the engine's full task list is known. The list is asked of the engine
 * (voice-beta `tasksCommand({ action: 'list' })`); when the engine is off (an `offline` answer is
 * only the app's cached copy) or the call fails, only the age rule runs. Never throws.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const FIRST_RUN_MS = 2 * 60 * 1000; // after start, so the engine has had time to come up

/**
 * One pass.
 * @param {{ controller: object, listEngineTasks?: () => Promise<object>, now?: () => number, log?: object }} deps
 */
async function pruneWorkspaceTasksOnce({ controller, listEngineTasks, now = Date.now, log = console }) {
  if (!controller || typeof controller.taskPrune !== 'function') return { ok: false, code: 'unavailable' };
  let engineTaskIds = null;
  let listedAt;
  if (typeof listEngineTasks === 'function') {
    try {
      listedAt = now();
      const res = await listEngineTasks();
      if (res && res.ok && !res.offline && Array.isArray(res.tasks)) engineTaskIds = res.tasks.map((t) => String(t && t.id ? t.id : '')).filter(Boolean);
    } catch (err) {
      log.warn?.(`[Workspaces] engine task list for clean-up: ${err && err.message ? err.message : err}`);
    }
  }
  try {
    const out = controller.taskPrune(engineTaskIds ? { engineTaskIds, listedAt } : {});
    if (out && out.removed) log.log?.(`[Workspaces] removed ${out.removed} old task link(s)`);
    return out;
  } catch (err) {
    log.warn?.(`[Workspaces] task clean-up: ${err && err.message ? err.message : err}`);
    return { ok: false, code: 'failed' };
  }
}

/**
 * Runs a pass shortly after start, then daily. Returns stop().
 * @param {{ controller: object, listEngineTasks?: Function, log?: object, setTimeoutFn?: Function, setIntervalFn?: Function, firstRunMs?: number }} deps
 */
function startWorkspaceTaskPrune({ controller, listEngineTasks, log = console, setTimeoutFn = setTimeout, setIntervalFn = setInterval, clearTimeoutFn = clearTimeout, clearIntervalFn = clearInterval, firstRunMs = FIRST_RUN_MS }) {
  const run = () => { void pruneWorkspaceTasksOnce({ controller, listEngineTasks, log }); };
  const first = setTimeoutFn(run, firstRunMs);
  const daily = setIntervalFn(run, DAY_MS);
  first?.unref?.();
  daily?.unref?.();
  return () => { clearTimeoutFn(first); clearIntervalFn(daily); };
}

module.exports = { pruneWorkspaceTasksOnce, startWorkspaceTaskPrune, DAY_MS, FIRST_RUN_MS };
