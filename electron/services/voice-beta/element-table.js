'use strict';

/**
 * Numbered control table (FREEFALL_AUDIT.md F11; engine jarvis_voice/element_table.py). The voice config's
 * `elementTable` switch (Settings > Interface), off by default: with it on, every whole screenshot the brain
 * gets comes with a numbered list of the controls of the window in front, and the brain may click one by its
 * number; the engine checks the control again right before the click, and every check of a click stays.
 *
 * The engine payload gets `screen.element_table: true` only while the switch is on and the screen hands are on
 * for this brain (a payload whose `screen.aim` is 'off' or missing is left as it is).
 */
function elementTablePayload(payload, config) {
  if (!payload || typeof payload !== 'object' || !config || config.elementTable !== true) return payload;
  const screen = payload.screen && typeof payload.screen === 'object' ? payload.screen : null;
  if (!screen || !screen.aim || screen.aim === 'off') return payload;
  payload.screen = { ...screen, element_table: true };
  return payload;
}

module.exports = { elementTablePayload };
