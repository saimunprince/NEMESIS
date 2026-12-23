'use strict';
/**
 * QA-SEC-08 / SA-05 (23 Dec 2026): the page cannot answer "Approve" by itself.
 *
 * The approval banner lives in the app page, and the page sends the answer (voice-beta:approve-answer).
 * A script in the page could send `approved: true` on its own. Main now accepts an Approve from the
 * page only right after a REAL user gesture in the main window: a left mouse click (or a tap) seen by
 * main's `input-event`, or Enter / Space seen by `before-input-event`. A script cannot make those
 * (element.click() and dispatched DOM events never reach main as input). Rules:
 *
 *   - the gesture came after the question was shown, at least MIN_READ_MS later (a click already on
 *     its way when the banner appeared does not count);
 *   - it is at most MAX_GAP_MS old when the answer arrives;
 *   - one gesture answers one question (a click cannot approve two banners);
 *   - only the main window's own page may answer (the side windows load the same preload).
 *
 * Deny needs no gesture: no is always safe. An Approve without a gesture is turned into a No by the
 * IPC handler, so a script can never approve. Questions answered by a paired device (devices:verify,
 * signed by the device's own key) and the engine's own "no" (stop all) do not come through here.
 * The time values are first values, not measured.
 */

const MIN_READ_MS = 400;
const MAX_GAP_MS = 3000;
const MAX_SHOWN = 64;

const MOUSE = new Set(['mouseDown', 'mouseUp']);
const TOUCH = new Set(['touchEnd', 'gestureTap']);
const KEYS = new Set(['enter', 'numpadenter', 'return', 'space', ' ', 'spacebar']);

function createApprovalGesture({ now = () => Date.now() } = {}) {
  const shown = new Map(); // id -> when the question was sent to the page
  let lastAt = 0; // the newest real gesture
  let usedAt = 0; // the gesture last spent on an Approve
  let mainContentsId = null;

  return {
    /** Main's window: only its page may answer. */
    setMainContents(contents) {
      mainContentsId = contents && Number.isInteger(contents.id) ? contents.id : null;
    },
    /** webContents 'input-event' (mouse, touch). */
    noteInput(input) {
      if (!input || typeof input !== 'object') return;
      const type = String(input.type || '');
      if ((MOUSE.has(type) && (input.button === undefined || input.button === 'left')) || TOUCH.has(type)) lastAt = now();
    },
    /** webContents 'before-input-event' (keyboard). */
    noteKey(input) {
      if (!input || typeof input !== 'object') return;
      const type = String(input.type || '');
      if (type !== 'keyDown' && type !== 'keyUp' && type !== 'rawKeyDown') return;
      const key = String(input.key || '').toLowerCase();
      const code = String(input.code || '').toLowerCase();
      if (KEYS.has(key) || KEYS.has(code)) lastAt = now();
    },
    /** A question was sent to the page. */
    noteShown(id) {
      if (typeof id !== 'string' || !id) return;
      shown.set(id, now());
      while (shown.size > MAX_SHOWN) shown.delete(shown.keys().next().value);
    },
    /** The question is gone (answered, timed out, closed). */
    forget(id) { shown.delete(id); },
    /**
     * May this page answer approve question `id` now? Spends the gesture when yes.
     * `sender`: the IPC event's sender (webContents).
     */
    takeApproval(id, sender) {
      const at = shown.get(id);
      if (at === undefined) return false;
      if (mainContentsId !== null && (!sender || sender.id !== mainContentsId)) return false;
      const t = now();
      if (!lastAt || lastAt <= usedAt || lastAt < at + MIN_READ_MS || t - lastAt > MAX_GAP_MS) return false;
      usedAt = lastAt;
      shown.delete(id);
      return true;
    },
    _state() { return { lastAt, usedAt, shown: shown.size, mainContentsId }; },
  };
}

/** The one the app uses: main.js feeds it input, bridges.js notes the questions, the IPC handler asks it. */
const shared = createApprovalGesture();

module.exports = { createApprovalGesture, shared, MIN_READ_MS, MAX_GAP_MS };
