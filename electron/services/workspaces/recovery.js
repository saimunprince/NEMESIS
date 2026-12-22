'use strict';
/**
 * Workspace recovery, reported (docs/JARVIS_WORKSPACE_PLAN.md Phase H: "a restore failure is
 * reported, never hidden").
 *
 * The controller (controller.js) already notices a run that ended without closing (meta 'clean'
 * still '0') and answers restore() with `recovered: true`; the window shows a short notice
 * (WorkspaceHub 'ws.recovered'). A store that cannot be opened answers a refusal and sends a
 * 'restore-failed' event; the window shows it with Try again. This module puts the same facts in
 * Status → Problems (services/problems.js), so they are kept and visible even when the hub is shut:
 *
 *   restore-failed           kind 'failed'   "Workspaces could not be restored"
 *   restored, recovered      kind 'warning'  "Workspaces restored after an unexpected close"
 *   restored, quick check    kind 'warning'  "The workspaces database failed its health check"
 *
 * Problems counts the same entry again within its window instead of adding lines, so a window
 * that retries does not flood the list. Never throws.
 */

const TITLES = Object.freeze({
  failed: 'Workspaces could not be restored',
  recovered: 'Workspaces restored after an unexpected close',
  unhealthy: 'The workspaces database failed its health check',
});

const DETAIL = Object.freeze({
  recovered: 'Jarvis did not close properly last time (a crash or a killed process). Everything saved before that came back; a change that was being saved at that moment is missing.',
  unhealthy: 'SQLite quick_check did not answer ok for workspaces.db. The workspaces still opened; a copy of the file is made before the next upgrade. If panels look wrong, close Jarvis and keep a copy of <userData>/workspaces before deleting it.',
});

/**
 * @param {object} o
 * @param {{ on: (fn: (event: object) => void) => () => void }} o.controller   the Workspace Controller
 * @param {{ record: (entry: object) => any }} o.problems                       services/problems.js
 * @returns {() => void} stop listening
 */
function watchWorkspaceRecovery({ controller, problems } = {}) {
  if (!controller || typeof controller.on !== 'function' || !problems || typeof problems.record !== 'function') return () => {};
  const record = (entry) => { try { problems.record({ source: 'main', where: 'workspaces', ...entry }); } catch { /* the list is optional, the window still shows it */ } };
  let recoveredOnce = false;
  return controller.on((event) => {
    if (!event || typeof event !== 'object') return;
    if (event.type === 'restore-failed') {
      const code = typeof event.code === 'string' ? event.code : 'unavailable';
      const message = typeof event.message === 'string' ? event.message : '';
      record({ kind: 'failed', title: `${TITLES.failed} (${code})`, detail: message });
      return;
    }
    if (event.type !== 'restored') return;
    // One crash is one entry, however often the window reads the state again.
    if (event.recovered && !recoveredOnce) {
      recoveredOnce = true;
      record({ kind: 'warning', title: TITLES.recovered, detail: DETAIL.recovered });
    }
    if (Array.isArray(event.problems) && event.problems.includes('quick_check_failed')) {
      record({ kind: 'warning', title: TITLES.unhealthy, detail: DETAIL.unhealthy });
    }
  });
}

module.exports = { watchWorkspaceRecovery, TITLES };
