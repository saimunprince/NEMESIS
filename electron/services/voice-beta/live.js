'use strict';
// Freefall audit F16 (docs/FREEFALL_AUDIT.md, wave F3): the optional "Live" mode, the app side.
// Part of VoiceBetaManager (../voice-beta-manager.js): these methods are copied onto its prototype there,
// as if written in the class; `this` is the manager.
//
// The engine (jarvis-voice/jarvis_voice/live_eye.py) runs one Gemini Live session with the microphone and a
// slow video of the screen; the model acts only through the engine's own screen tools and gates. Here:
//   - the switch (`liveMode`, off by default) and the consent the user gave on the consent screen
//     (`liveConsent`, LIVE_CONSENT_VERSION). The switch cannot be saved on without that consent;
//   - the engine gets `live_mode: true` + `live_consent` only while both are there and Local-only mode is off;
//   - the per-hour cost estimate shown before Live is offered (`liveEstimate`), from list prices kept here as
//     constants and always labelled as an estimate;
//   - start / stop (`setLive`, `stopLive`): Local-only refuses at once; the engine checks everything again;
//   - the always-on sign: while Live runs, the screen HUD (computer-overlay.js -> overlay_hud.py, kept out of
//     the screen pictures) shows a Live task on every screen, and the page gets `voice-beta:live-state`.
//
// All of this file is original code written for this project.

const { clean } = require('./shared');

const LIVE_CONSENT_VERSION = 1;          // jarvis_voice/config.py LIVE_CONSENT_VERSION; a new version asks again
const LIVE_MODEL = 'gemini-3.8-live';    // jarvis_voice/live_eye.py LIVE_MODEL
const FRAME_GAP_SECS = 2;                // live_eye.FRAME_GAP_SECS (first value)
const KEEPALIVE_SECS = 60;               // live_eye.KEEPALIVE_SECS: a still screen sends one frame a minute

// List prices in US dollars per million tokens. NOT re-read for this change (no network was used): these are
// the last published Live API prices known to the engineer for Google's Flash native-audio Live model
// (audio / video input 3.00, audio output 12.00). Check https://ai.google.dev/gemini-api/docs/pricing and
// update with AS_OF before relying on them. Every figure built from them is shown as an estimate.
const LIVE_PRICES = Object.freeze({
  [LIVE_MODEL]: Object.freeze({ mediaIn: 3.0, audioOut: 12.0 }),
});
const LIVE_PRICES_AS_OF = '';            // '' = not checked against the price page yet
// Tokens: 25 per second of audio (measured by Jarvis on Google's own meter, jarvis_voice/ears.py: 62 s = 1,550);
// 258 per frame (Google's figure for one image at the default resolution; MEDIA_RESOLUTION_LOW may be less,
// so this is the upper figure). The model is assumed to speak for a fifth of the hour (a first value).
const AUDIO_TOKENS_PER_SEC = 25;
const FRAME_TOKENS = 258;
const SPEAKING_SHARE = 0.2;
// Counted once only: Google's Live API may bill the conversation held so far again on every turn, so the real
// cost can be much higher than this. The page says so beside every figure (liveStrings.ts cost, consentCost).

const round2 = (n) => Math.round(n * 100) / 100;

/**
 * The cost of one hour of Live mode, in US dollars, as an estimate: `low` for a screen that stays still
 * (one frame a minute), `high` for one that changes all the time (a frame every FRAME_GAP_SECS). The
 * microphone is sent the whole hour in both. null = no list price for this model (Live is then not offered).
 */
function liveEstimate(model = LIVE_MODEL) {
  const price = LIVE_PRICES[model];
  if (!price) return null;
  const hour = 3600;
  const mic = hour * AUDIO_TOKENS_PER_SEC;
  const speech = hour * SPEAKING_SHARE * AUDIO_TOKENS_PER_SEC;
  const usd = (frames) => ((frames * FRAME_TOKENS + mic) * price.mediaIn + speech * price.audioOut) / 1e6;
  return {
    estimate: true,
    currency: 'USD',
    model,
    low: round2(usd(hour / KEEPALIVE_SECS)),
    high: round2(usd(hour / FRAME_GAP_SECS)),
    asOf: LIVE_PRICES_AS_OF,
    frameGapSecs: FRAME_GAP_SECS,
  };
}

/** The stored Live settings, cleaned: the switch counts only with the consent of this version. */
function liveStored(stored = {}) {
  const consent = stored.liveConsent === LIVE_CONSENT_VERSION ? LIVE_CONSENT_VERSION : 0;
  return { liveMode: stored.liveMode === true && consent === LIVE_CONSENT_VERSION, liveConsent: consent };
}

class LivePart {
  /** VoiceBetaManager._read: the Live fields of the stored settings. */
  _liveStored(stored) {
    return liveStored(stored);
  }

  /**
   * saveConfig (config.js): `liveConsent` (only this version) and `liveMode` (a boolean; on only with the consent,
   * already saved or in the same patch). Returns an error code, or '' and writes the fields into `config`.
   */
  _liveSave(patch, config) {
    if (patch.liveConsent !== undefined) {
      if (patch.liveConsent !== LIVE_CONSENT_VERSION) return 'bad_liveConsent';
      config.liveConsent = LIVE_CONSENT_VERSION;
    }
    if (patch.liveMode !== undefined) {
      if (typeof patch.liveMode !== 'boolean') return 'bad_liveMode';
      if (patch.liveMode && config.liveConsent !== LIVE_CONSENT_VERSION) return 'live_consent';
      if (patch.liveMode && !liveEstimate()) return 'live_no_price';
      config.liveMode = patch.liveMode;
    }
    return '';
  }

  /** getConfig: what the Settings page shows. */
  _livePublic(config) {
    return {
      liveMode: config.liveMode === true,
      liveConsent: config.liveConsent === LIVE_CONSENT_VERSION ? LIVE_CONSENT_VERSION : 0,
      liveEstimate: liveEstimate(),
      // Is a Live session running now (the engine said so last)? The page reads it when Settings opens.
      liveRunning: this.liveOn(),
    };
  }

  /**
   * The engine payload (VoiceBetaManager._enginePayload). Added only while the switch is on with consent, on the
   * user's own keys, and never in Local-only mode; otherwise the payload is unchanged.
   */
  _livePayload(payload, config) {
    if (!payload || typeof payload !== 'object' || !config) return payload;
    const allowed = liveStored(config).liveMode && payload.mode === 'custom' && payload.local_only !== true
      && !require('../local-only').enabled();
    if (!allowed) return payload;
    payload.live_mode = true;
    payload.live_consent = LIVE_CONSENT_VERSION;
    return payload;
  }

  /** voice-beta:live — `{ on }`. Answers `{ ok, on, code? }`; codes: no_access, local_only, off, no_session, engine, and the engine's own. */
  async setLive(args = {}) {
    const on = args && args.on === true;
    if (!on) return this.stopLive('user');   // off is never refused
    // Starting needs the app's access, like voice-beta:start (the IPC channel itself stays open for off).
    let allowed = false;
    try { allowed = Boolean(this.isAllowed()); } catch { allowed = false; }
    if (!allowed) return { ok: false, on: false, code: 'no_access' };
    if (require('../local-only').enabled()) return { ok: false, on: false, code: 'local_only' };
    let config;
    try { config = this._read(); } catch { return { ok: false, on: false, code: 'off' }; }
    if (!liveStored(config).liveMode) return { ok: false, on: false, code: 'off' };
    if (!this.child || this.state !== 'ready') return { ok: false, on: false, code: 'no_session' };
    try {
      const res = await this._request('POST', '/beta/live', { on: true });
      const d = res?.data || {};
      if (res?.status !== 200) return { ok: false, on: false, code: 'engine' };
      return { ok: d.ok === true, on: d.on === true, ...(d.code ? { code: clean(d.code, 40) } : {}) };
    } catch {
      return { ok: false, on: false, code: 'engine' };
    }
  }

  /** Stop Live (the page's Stop, the Windows lock). Never refused; no engine = nothing running. */
  async stopLive(reason = 'user') {
    if (!this.child || this.state !== 'ready') {
      this._liveEnded(clean(reason, 40) || 'user');
      return { ok: true, on: false };
    }
    try {
      await this._request('POST', '/beta/live', { on: false });
    } catch { /* the engine going away ends Live with it */ }
    return { ok: true, on: false };
  }

  /**
   * Constructor: Local-only switched on while Live runs hangs Live up at once (the engine only hears of the switch
   * with its next config). Stopping is always safe, so it is sent whether or not the app saw Live start.
   */
  _liveWatchLocalOnly() {
    try {
      this._offLiveLocalOnly = require('../local-only').onChange((on) => {
        if (on === true) Promise.resolve(this.stopLive('local_only')).catch(() => {});
      });
    } catch { /* no switch module: nothing to follow */ }
  }

  /** Is Live running? (the engine said so last) */
  liveOn() {
    return Boolean(this._live);
  }

  /** Engine `live` event: phase on | off. */
  _onLive(message = {}) {
    if (message.phase === 'on') {
      this._liveRuns = (this._liveRuns || 0) + 1;
      this._live = { id: `live-${this._liveRuns}` };
      this._showLiveSign();
      this._sendToWindow?.('voice-beta:live-state', { on: true, at: Date.now() });
    } else if (message.phase === 'off') {
      this._liveEnded(clean(message.reason, 40) || 'stopped');
    }
  }

  /** The sign on every screen: the HUD's own task for Live (no other screen task may take it down while Live runs). */
  _showLiveSign() {
    const live = this._live;
    if (!live) return;
    const other = this._screen && this._screen.id !== live.id ? this._screen : null;
    if (other) this._overlayEvent({ event: 'task_done', id: other.id, status: 'stopped', summary: '' });
    this._screen = { id: live.id };
    this._overlayEvent({ event: 'task_queued', id: live.id, source: 'voice', engine: true, task: 'Live: your screen and voice go to Google' });
    this._overlayEvent({ event: 'task_started', id: live.id });
  }

  _liveEnded(reason) {
    const live = this._live;
    if (!live) return;
    this._live = null;
    if (this._screen && this._screen.id === live.id) this._endScreen('stopped');
    this._sendToWindow?.('voice-beta:live-state', { on: false, reason, at: Date.now() });
  }
}

module.exports = { LivePart, liveEstimate, liveStored, LIVE_CONSENT_VERSION, LIVE_MODEL, LIVE_PRICES };
