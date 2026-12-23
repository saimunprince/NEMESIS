'use strict';
// Free drawing on the screen (docs/DESKTOP_AGENT_PLAN.md, "Free drawing").
// Part of VoiceBetaManager (../voice-beta-manager.js): these methods are copied onto its prototype there,
// as if written in the class; `this` is the manager.
//
// The engine's brain tool `draw_on_screen` (jarvis-voice/jarvis_voice/draw.py) places arrows, circles,
// boxes, underlines and short labels and sends `draw` events here. It never sends input. Here the event
// becomes the overlay's "draw" mark (overlay-marks.js cleanDrawing -> computer-overlay.js ->
// jarvis-computer/overlay_hud.py): only what the engine sent, cut to safe fields, is ever drawn. These
// events are apart from the action marks (`screen`: target / acted / check) and change none of them.
//
// The switch is the voice config's `drawOnScreen` (Settings > Interface), off by default. The engine
// gets `screen.draw: true` only while it is on and screen control itself is on. A running conversation
// keeps the tool it started with, so the switch is read here again for every drawing: turned off, nothing
// more is drawn (the brain is still told "sent"; its tool goes with the next conversation), and the
// drawing that is up goes at once (`_drawSwitched`, from saveConfig in config.js).
//
// All of this file is original code written for this project.

const { cleanDrawing } = require('../overlay-marks');

class DrawPart {
  /** Engine `draw` event: phase show (the shapes), clear (take the drawing down). Anything else draws nothing. */
  _onDraw(message = {}) {
    if (message.phase === 'clear') {
      this._overlayEvent({ event: 'draw_clear' });
      return;
    }
    if (!this._drawSwitchOn()) return;   // turned off while this conversation runs: nothing is drawn
    const drawing = cleanDrawing(message);
    if (drawing) this._overlayEvent({ event: 'draw', drawing });
  }

  /** Is the switch on right now? Anything but a saved `true` (also a config that cannot be read) is off. */
  _drawSwitchOn() {
    try {
      return this._read().drawOnScreen === true;
    } catch {
      return false;
    }
  }

  /** saveConfig (config.js): the switch was just saved. Turned off, a drawing that is up goes now. */
  _drawSwitched(on) {
    if (on === false) this._overlayEvent({ event: 'draw_clear' });
  }

  /**
   * The engine payload with the drawing switch (VoiceBetaManager._enginePayload). Added only while the
   * switch is on and the screen hands are on for this brain; otherwise the payload is unchanged.
   */
  _drawPayload(payload, config) {
    if (!payload || typeof payload !== 'object' || !config || config.drawOnScreen !== true) return payload;
    const screen = payload.screen && typeof payload.screen === 'object' ? payload.screen : null;
    if (!screen || !screen.aim || screen.aim === 'off') return payload;
    // Only where the HUD can draw it (the Windows layered window); the Linux HUD draws no free drawing,
    // so the brain is not offered a tool whose drawing nobody would see.
    if (!require('../../platform/supports').supports('computer.hud')) return payload;
    payload.screen = { ...screen, draw: true };
    return payload;
  }
}

module.exports = { DrawPart };
