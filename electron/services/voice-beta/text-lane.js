'use strict';

/**
 * Plain-text screen lane for a small local model (FREEFALL_AUDIT.md F17; engine
 * jarvis_voice/vision/text_lane.py). The voice config's `textLane` switch (Settings > Interface), off by
 * default: with it on and the brain on the user's own Ollama, the brain gets one tool, `screen_lane`, that
 * lets a model with no sight work the window in front by its numbered controls, one plain command per line,
 * each through every check a screen action passes.
 *
 * The engine payload gets `screen.text_lane: true` only while the switch is on, the screen hands are on for
 * this brain (a payload whose `screen.aim` is 'off' or missing is left as it is) and the brain is Ollama. The
 * engine checks the last two again itself.
 *
 * All of this file is original code written for this project.
 */
function textLanePayload(payload, config) {
  if (!payload || typeof payload !== 'object' || !config || config.textLane !== true) return payload;
  const screen = payload.screen && typeof payload.screen === 'object' ? payload.screen : null;
  if (!screen || !screen.aim || screen.aim === 'off') return payload;
  const brain = payload.brain && typeof payload.brain === 'object' ? payload.brain : null;
  if (!brain || brain.provider !== 'ollama') return payload;
  payload.screen = { ...screen, text_lane: true };
  return payload;
}

module.exports = { textLanePayload };
