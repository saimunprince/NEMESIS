'use strict';
/**
 * "Share anonymous usage statistics" (Settings > Account, "Your data"). Consent first: OFF unless
 * the user turned it on. A new install, and an existing install that never chose, both start off;
 * only `{ "on": true }` written by this switch counts as a yes. Saved in
 * `<userData>/usage-sharing.json` (not a secret).
 *
 * While it is off, services/events.js sends nothing and keeps nothing for later.
 */

const fs = require('fs');
const path = require('path');

const FILE_NAME = 'usage-sharing.json';

function createUsageSharing({ userDataDir, now = () => Date.now() } = {}) {
  const file = userDataDir ? path.join(userDataDir, FILE_NAME) : '';
  let on = false;
  let chosenAt = 0;
  try {
    const raw = file ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
    on = Boolean(raw && raw.on === true);
    chosenAt = Number(raw && raw.chosenAt) || 0;
  } catch { /* never chosen: off */ }

  return {
    FILE_NAME,
    enabled: () => on,
    status: () => ({ ok: true, on, chosen: chosenAt > 0 }),
    /** Saves the choice; throws when it could not be written (the switch then stays as it was). */
    set(next) {
      const value = next === true;
      const at = now();
      if (file) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify({ on: value, chosenAt: at }));
        fs.renameSync(tmp, file);
      }
      on = value;
      chosenAt = at;
      return { ok: true, on, chosen: true };
    },
  };
}

/**
 *   usage-sharing:get → { ok, on, chosen }
 *   usage-sharing:set { on: boolean } → { ok, on, chosen } | { ok:false, code, message }
 * Turning it on is refused while the app is locked; turning it off is always allowed.
 */
function registerUsageSharingHandlers({ handle, sharing, isLocked = () => false }) {
  handle('usage-sharing:get', () => sharing.status());
  handle('usage-sharing:set', (arg) => {
    if (!arg || typeof arg !== 'object' || typeof arg.on !== 'boolean') return { ok: false, code: 'bad_request', message: 'on: true or false' };
    if (arg.on) {
      let locked = false;
      try { locked = Boolean(isLocked()); } catch { locked = true; }
      if (locked) return { ok: false, code: 'locked', message: 'Unlock first.' };
    }
    try { return sharing.set(arg.on); } catch (err) { return { ok: false, code: 'save_failed', message: String(err?.message || err).slice(0, 200) }; }
  });
}

module.exports = { createUsageSharing, registerUsageSharingHandlers, FILE_NAME };
