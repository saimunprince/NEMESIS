'use strict';
// Roamies plan R4, "Show me how": a guided walkthrough (docs/ROAMIES_IDEAS_PLAN.md, section R4).
// Part of VoiceBetaManager (../voice-beta-manager.js): these methods are copied onto its prototype there,
// as if written in the class; `this` is the manager.
//
// The engine's brain tool `guide_walkthrough` (jarvis-voice/jarvis_voice/walkthrough.py) finds each
// step's control, sends `guide` events here, and watches for the user to do the step. It never sends
// input. Here the events become the overlay's "ring" mark (overlay-marks.js cleanRing ->
// computer-overlay.js -> jarvis-computer/overlay_hud.py). Esc while only a ring shows ends the
// walkthrough alone (`stopWalkthrough`: engine POST /beta/walkthrough-stop), never the app's emergency
// stop; the real Esc still reaches the user's app. The emergency stop also takes the ring down (`pointer_clear`).
//
// The switch is the voice config's `walkthrough` (Settings > Interface), off by default. The engine
// gets `screen.walkthrough: true` only while it is on and screen control itself is on.
//
// All of this file is original code written for this project. Roamies (AGPL-3.0) was not opened.

const { cleanRing } = require('../overlay-marks');

class GuidePart {
  /** Engine `guide` event: phase ring | missing (one step), clear (the walkthrough ended). */
  _onGuide(message = {}) {
    if (message.phase === 'clear') {
      this._overlayEvent({ event: 'ring_clear' });
      return;
    }
    const ring = cleanRing(message);
    if (ring) this._overlayEvent({ event: 'ring', ring });
  }

  /**
   * Esc while only a walkthrough's ring shows (computer-overlay.js `guide_stop`, via main.js): the ring
   * goes and the engine ends its walkthrough. Nothing else stops.
   */
  async stopWalkthrough() {
    this._overlayEvent({ event: 'ring_clear' });
    if (!this.child || this.state !== 'ready') return { ok: true, stopped: 0 };
    try {
      const result = await this._request('POST', '/beta/walkthrough-stop');
      return { ok: true, stopped: Number(result.data?.stopped) || 0 };
    } catch {
      return { ok: true, stopped: 0 };
    }
  }

  /**
   * The engine payload with the walkthrough switch (VoiceBetaManager._enginePayload). Added only while
   * the switch is on and the screen hands are on for this brain; otherwise the payload is unchanged.
   */
  _walkthroughPayload(payload, config) {
    if (!payload || typeof payload !== 'object' || !config || config.walkthrough !== true) return payload;
    const screen = payload.screen && typeof payload.screen === 'object' ? payload.screen : null;
    if (!screen || !screen.aim || screen.aim === 'off') return payload;
    payload.screen = { ...screen, walkthrough: true };
    return payload;
  }
}

module.exports = { GuidePart };
