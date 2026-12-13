'use strict';
/**
 * The PC's own sound as a recordable source, on Linux (meeting notes, EL-07).
 *
 * Chromium's loopback capture (`audio: 'loopback'`) is Windows only, and it hides PulseAudio /
 * PipeWire "Monitor of ..." devices from the page. `pw-loopback` (part of PipeWire) can publish
 * the default output's sound as an ordinary source instead; the page then opens it by name like
 * a microphone. The source exists only while a meeting is recorded: stopping kills the child and
 * PipeWire removes it.
 */
const { spawn } = require('child_process');

/** The label the page looks for (src/renderer/services/meetingCapture.ts SYSTEM_SOURCE_LABEL). */
const SOURCE_LABEL = 'Jarvis system sound';

function createSystemSound({ platform = process.platform, start = spawn, log = console } = {}) {
  let child = null;
  return {
    /** True when the source was started (or already runs). Never throws. */
    start() {
      if (platform !== 'linux') return false;
      if (child) return true;
      try {
        child = start('pw-loopback', [
          '--capture-props=stream.capture.sink=true node.name=jarvis_system_sound_in',
          `--playback-props=media.class=Audio/Source node.name=jarvis_system_sound node.description="${SOURCE_LABEL}"`,
        ], { stdio: 'ignore' });
      } catch (err) {
        log.warn('[Meeting] PC sound source did not start:', err.message);
        child = null;
        return false;
      }
      const mine = child;
      child.on('error', (err) => { log.warn('[Meeting] pw-loopback is not available, so only the microphone is recorded:', err.message); if (child === mine) child = null; });
      child.on('exit', () => { if (child === mine) child = null; });
      return true;
    },
    stop() {
      const c = child;
      child = null;
      if (c) { try { c.kill(); } catch { /* already gone */ } }
    },
    get running() { return Boolean(child); },
  };
}

module.exports = { createSystemSound, SOURCE_LABEL };
