'use strict';
/**
 * Workspace events: one per committed change (docs/JARVIS_WORKSPACE_PLAN.md Phase B).
 *
 * The controller emits an event only after its transaction committed, so a listener never hears
 * about a change that was rolled back. Each event carries the database's change counter
 * (`revision`): a listener that sees a gap (it missed one) asks the controller for the whole
 * state again (`list` / `restore`) instead of patching its copy. The renderer and, later, the
 * engine hold no copy of their own as truth.
 *
 * main.js forwards every event to the main window as 'workspaces:event'. A listener that throws
 * is logged and skipped; it never undoes the change or stops the other listeners.
 */

/** Every event type, one per operation. */
const TYPES = Object.freeze([
  'created', 'renamed', 'closed', 'reopened', 'duplicated', 'reordered', 'pinned', 'switched',
  'panel-opened', 'panel-closed', 'panel-moved', 'saved', 'restored', 'restore-failed',
  // Phase E: the map view of a workspace, saved places and routes.
  'map-saved', 'location-saved', 'location-deleted', 'route-saved', 'route-deleted',
]);
const KNOWN = new Set(TYPES);

/**
 * @param {{ now?: () => number, log?: Pick<Console, 'warn'> }} [o]
 */
function createWorkspaceEvents({ now = () => Date.now(), log = console } = {}) {
  const listeners = new Set();

  /** @returns {() => void} unsubscribe */
  function on(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  /** One event to every listener. Unknown types are a programming error. */
  function emit(type, { revision = 0, ...payload } = {}) {
    if (!KNOWN.has(type)) throw new Error(`unknown workspace event: ${type}`);
    const event = Object.freeze({ type, revision, at: now(), ...payload });
    for (const fn of [...listeners]) {
      try { fn(event); } catch (err) { log.warn?.(`[Workspaces] event listener failed: ${err && err.message ? err.message : err}`); }
    }
    return event;
  }

  return { on, emit, listenerCount: () => listeners.size };
}

module.exports = { createWorkspaceEvents, TYPES };
