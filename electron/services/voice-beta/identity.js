'use strict';
// Who is speaking: the identity gate, the speaker state and speaker prints sent to the engine.
// Part of VoiceBetaManager (../voice-beta-manager.js): these methods are copied onto its prototype there,
// as if written in the class; `this` is the manager.

const {
  MAX_SPEAKER_SAMPLE_B64,
  clean,
} = require('./shared');

class IdentityPart {
  // ── People: the may-they question before a tool call (engine identity_gate.py) ──

  /** People is on or off, and whether its answers are followed (`enforce`) or only recorded (`log`). Re-sent on every engine start. */
  setIdentityGate({ enabled, mode } = {}) {
    this._identityGate = { enabled: Boolean(enabled), mode: mode === 'enforce' ? 'enforce' : 'log' };
    return this._pushIdentityGate();
  }

  async _pushIdentityGate() {
    if (!this.child || !this.port) return { ok: false, code: 'engine_stopped' };
    try {
      const res = await this._request('POST', '/beta/identity', this._identityGate || { enabled: false, mode: 'log' });
      return res.status === 200 && res.data?.ok ? { ok: true, enabled: res.data.enabled === true } : { ok: false, code: clean(res.data?.code, 40) || 'identity_failed' };
    } catch (err) {
      return { ok: false, code: err?.code || 'engine_unreachable' };
    }
  }

  async _answerIdentity(message) {
    const id = clean(message.id, 40);
    if (!id) return;
    let answer = { effect: 'deny', mode: this._identityGate?.mode || 'log' };
    try {
      if (typeof this.onIdentityAsk === 'function') {
        const given = this.onIdentityAsk({ action: clean(message.action, 40), channel: message.channel === 'typed' ? 'typed' : 'voice', tool: clean(message.tool, 80) });
        if (given && typeof given.effect === 'string') answer = { effect: given.effect, mode: given.mode === 'enforce' ? 'enforce' : 'log' };
      }
    } catch { /* the deny above stands */ }
    try { await this._request('POST', '/beta/identity/answer', { id, ...answer }); } catch { /* the engine stopped: nobody is waiting */ }
  }

  // ── People: who the engine is talking to (identity/memory-scope.js) ────────

  /**
   * The speaker state: who is speaking, who is at the screen, and whether their memory may be used
   * right now. Names and preferences only, never an id. Kept here and sent again whenever the
   * engine starts; `{ on: false }` (People off) makes the engine behave as it did before.
   */
  setSpeakerState(state) {
    const one = (p) => ({ known: p?.known === true, name: clean(p?.name, 60), language: clean(p?.language, 16), style: clean(p?.style, 200), private: p?.private === true });
    this._speakerState = state && state.on === true ? { on: true, voice: one(state.voice), typed: one(state.typed) } : { on: false };
    return this._pushSpeakerState();
  }

  async _pushSpeakerState() {
    if (!this.child || !this.port) return { ok: false, code: 'engine_stopped' };
    try {
      const res = await this._request('POST', '/beta/identity/speaker', this._speakerState || { on: false });
      return res.status === 200 && res.data?.ok ? { ok: true } : { ok: false, code: clean(res.data?.code, 40) || 'speaker_state_failed' };
    } catch (err) {
      return { ok: false, code: err?.code || 'engine_unreachable' };
    }
  }

  // ── People: speaker prints (engine speaker.py) ─────────────────────────────

  /**
   * The app's switch for speaker prints. Kept here and sent again whenever the engine starts.
   * Resolves the engine's answer `{ ok, enabled, available, model }`, or `{ ok: false, code }`
   * while no engine runs (the switch is then applied when one does).
   */
  setSpeakerPrints(on) {
    this._speakerWanted = Boolean(on);
    return this._pushSpeakerSwitch();
  }

  async _pushSpeakerSwitch() {
    if (!this.child || !this.port) return { ok: false, code: 'engine_stopped' };
    try {
      const res = await this._request('POST', '/beta/speaker', { enabled: this._speakerWanted === true });
      if (res.status !== 200 || !res.data?.ok) return { ok: false, code: clean(res.data?.code, 40) || 'speaker_failed' };
      return { ok: true, enabled: res.data.enabled === true, available: res.data.available === true, model: clean(res.data.model, 80) };
    } catch (err) {
      return { ok: false, code: err?.code || 'engine_unreachable' };
    }
  }

  /**
   * One enrolment recording (16-bit mono PCM, base64) in, its speaker print and sound checks out.
   * Starts the engine if it is not running. The print is for the identity service only.
   * Resolves `{ ok, probes, model, quality }` or `{ ok: false, code, quality? }`. Never throws.
   */
  async speakerPrint({ pcm, sampleRate } = {}) {
    if (typeof pcm !== 'string' || !pcm || pcm.length > MAX_SPEAKER_SAMPLE_B64 || !Number.isInteger(sampleRate)) return { ok: false, code: 'bad_request' };
    this._cancelIdleStop();
    try {
      await this._ensureEngine();
      this._speakerWanted = true;
      const on = await this._pushSpeakerSwitch();
      if (!on.ok) return on;
      if (!on.available) return { ok: false, code: 'no_model' };
      const res = await this._request('POST', '/beta/speaker/embed', { pcm, sample_rate: sampleRate });
      const data = res.data || {};
      if (res.status !== 200) return { ok: false, code: clean(data.code, 40) || 'speaker_failed' };
      if (!data.ok) return { ok: false, code: clean(data.reason, 40) || 'no_print', quality: data.quality };
      return { ok: true, probes: data.probes, model: data.model, quality: data.quality };
    } catch (err) {
      return { ok: false, code: err?.code || 'engine_failed' };
    } finally {
      this._idleAfterVisual();
    }
  }
}

module.exports = { IdentityPart };
