'use strict';
// Who is speaking: the identity gate, the speaker state and speaker prints sent to the engine.
// Part of VoiceBetaManager (../voice-beta-manager.js): these methods are copied onto its prototype there,
// as if written in the class; `this` is the manager.

const {
  MAX_SPEAKER_SAMPLE_B64,
  clean,
} = require('./shared');

const EFFECTS = ['allow', 'confirm', 'prove', 'deny'];
const ORIGINS = ['spoken', 'typed', 'scheduled'];
// The rules stage push: first retry after this, doubling up to the cap, until the engine confirms.
// First values, not measured.
const IDENTITY_RETRY_FIRST_MS = 500;
const IDENTITY_RETRY_MAX_MS = 30 * 1000;
// While enforcing, this many unconfirmed pushes in a row are reported in the manager's status.
const IDENTITY_FAILING_AFTER = 3;

/**
 * The rules stage of an identity service: { enabled, mode }. `gateState()` when it has one (a store
 * that cannot be opened answers "enforce" there), else isEnabled() + policyMode(), else off.
 */
function identityGateOf(service) {
  try {
    if (service && typeof service.gateState === 'function') {
      const g = service.gateState();
      if (g && typeof g === 'object' && typeof g.enabled === 'boolean') return { enabled: g.enabled, mode: g.enabled && g.mode === 'enforce' ? 'enforce' : 'log' };
    }
  } catch { /* the older questions below */ }
  try {
    if (service && typeof service.isEnabled === 'function') {
      const enabled = service.isEnabled() === true;
      return { enabled, mode: enabled && typeof service.policyMode === 'function' && service.policyMode() === 'enforce' ? 'enforce' : 'log' };
    }
  } catch { /* nothing more to ask */ }
  return { enabled: false, mode: 'log' };
}

/** [first, last] stretch numbers, or null. */
function stretchPair(value) {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const [first, last] = value;
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 0 || first > last) return null;
  return [first, last];
}

/**
 * The engine's question before a tool call, in clean fields (shared interface "identity_ask"):
 * { action, actions, channel, origin, tool, stretches, who }. `actions` always holds `action`.
 */
function identityAsk(message = {}) {
  const channel = message.channel === 'typed' ? 'typed' : 'voice';
  const origin = ORIGINS.includes(message.origin) ? message.origin : (channel === 'typed' ? 'typed' : 'spoken');
  const action = clean(message.action, 40);
  const actions = [];
  for (const one of Array.isArray(message.actions) ? message.actions.slice(0, 20) : []) {
    const kind = clean(one, 40);
    if (kind && !actions.includes(kind)) actions.push(kind);
  }
  if (action && !actions.includes(action)) actions.unshift(action);
  return {
    action: action || actions[0] || '',
    actions,
    channel,
    origin,
    tool: clean(message.tool, 80),
    stretches: origin === 'spoken' ? stretchPair(message.stretches) : null,
    who: origin === 'scheduled' ? clean(message.who, 80) : '',
  };
}

/** One engine "speaker" event as the identity service's observeVoice takes it (every stretch, printed or not). */
function voiceEvidence(message = {}) {
  const model = message.model && typeof message.model === 'object'
    ? { name: clean(message.model.name, 80), version: clean(message.model.version, 40) }
    : { name: clean(message.model, 80), version: '' };
  // An older engine says `ok` instead of `printed`.
  const printed = typeof message.printed === 'boolean' ? message.printed : message.ok === true;
  return {
    seq: Number.isSafeInteger(message.seq) && message.seq > 0 ? message.seq : null,
    probes: printed && Array.isArray(message.probes) ? message.probes : [],
    model,
    overJarvis: message.over_jarvis === true,
    printed,
    reason: clean(message.reason, 40),
    mixed: message.mixed === true,
  };
}

/**
 * The engine's note around a quick command (stdout "identity_quick"): before the page is asked,
 * where the line came from ({ origin, stretches, call }); after the page answered, { done: true, call }.
 * `call` is the engine's one-time id of that page call ('' from an older engine).
 */
function quickContext(message = {}) {
  const call = clean(message.call, 40);
  if (message.done === true) return { done: true, call };
  const origin = ORIGINS.includes(message.origin) ? message.origin : 'spoken';
  return { origin, stretches: origin === 'spoken' ? stretchPair(message.stretches) : null, call };
}

class IdentityPart {
  // ── People: the may-they question before a tool call (engine identity_gate.py) ──

  /**
   * People is on or off, and whether its answers are followed (`enforce`) or only recorded (`log`).
   * Sent at once; until the engine confirms that stage it is sent again with backoff (the engine
   * keeps the stage it was started in meanwhile: JARVIS_IDENTITY_GATE, `identityStartStage`).
   * Resolves the first push's answer.
   */
  setIdentityGate({ enabled, mode } = {}) {
    this._identityGate = { enabled: Boolean(enabled), mode: mode === 'enforce' ? 'enforce' : 'log' };
    return this._syncIdentityGate();
  }

  /**
   * The stage a new engine starts in ('off' | 'log' | 'enforce'), read from `identityGateSource`
   * (main sets it: the identity service's gateState) when there is one, else the last one set.
   */
  identityStartStage() {
    if (typeof this.identityGateSource === 'function') {
      let g = null;
      try { g = this.identityGateSource(); } catch { g = null; }
      if (g && typeof g === 'object' && typeof g.enabled === 'boolean') {
        this._identityGate = { enabled: g.enabled, mode: g.enabled && g.mode === 'enforce' ? 'enforce' : 'log' };
      }
    }
    const now = this._identityGate;
    return now && now.enabled ? now.mode : 'off';
  }

  /**
   * A new engine is being started (called before its stdout is read). Main sets `onEngineStart` to
   * tell the identity service (voiceEngineStarted): stretches of the old run are never used again,
   * even when the new run's numbers come back to the same values (D1). Never throws.
   */
  _identityEngineStarts() {
    if (typeof this.onEngineStart !== 'function') return;
    try { this.onEngineStart(); } catch (err) { console.warn('[VoiceBeta] People: the new engine run could not be told:', err?.message || err); }
  }

  /** For the manager's status: the stage wanted, whether the running engine confirmed it, and whether that keeps failing. */
  identityGateStatus() {
    const st = this._identityGateState;
    if (!st) return null;
    return { enabled: st.enabled, mode: st.mode, confirmed: st.confirmed, failing: st.failing, attempts: st.attempts };
  }

  _stopIdentityRetry() {
    if (this._identityTimer) { clearTimeout(this._identityTimer); this._identityTimer = null; }
  }

  _syncIdentityGate() {
    this._stopIdentityRetry();
    const gen = (this._identityGen = (this._identityGen || 0) + 1);
    const want = { ...(this._identityGate || { enabled: false, mode: 'log' }) };
    const child = this.child;
    const st = { enabled: want.enabled, mode: want.mode, confirmed: false, failing: false, attempts: 0 };
    this._identityGateState = st;
    const first = Number.isFinite(this._identityRetryMs) ? this._identityRetryMs : IDENTITY_RETRY_FIRST_MS;
    const attempt = async () => {
      st.attempts += 1;
      const res = await this._pushIdentityGate(want);
      if (gen !== this._identityGen) return res;
      if (res.ok && res.enabled === want.enabled && (!want.enabled || res.mode === want.mode)) {
        st.confirmed = true;
        st.failing = false;
        return res;
      }
      if (want.enabled && want.mode === 'enforce' && st.attempts >= IDENTITY_FAILING_AFTER && !st.failing) {
        st.failing = true;
        console.warn(`[VoiceBeta] People: the engine has not confirmed the enforced rules after ${st.attempts} tries; it keeps the stage it was started in`);
      }
      // Only this engine: a new one starts in the right stage and is pushed again when it is ready.
      if (child && this.child === child && this.port) {
        const delay = Math.min(first * 2 ** (st.attempts - 1), IDENTITY_RETRY_MAX_MS);
        this._identityTimer = setTimeout(() => {
          this._identityTimer = null;
          if (gen === this._identityGen && this.child === child) void attempt();
        }, delay);
        if (typeof this._identityTimer.unref === 'function') this._identityTimer.unref();
      }
      return res;
    };
    return attempt();
  }

  async _pushIdentityGate(want = this._identityGate) {
    if (!this.child || !this.port) return { ok: false, code: 'engine_stopped' };
    try {
      const res = await this._request('POST', '/beta/identity', want || { enabled: false, mode: 'log' });
      if (res.status !== 200 || !res.data?.ok) return { ok: false, code: clean(res.data?.code, 40) || 'identity_failed' };
      return { ok: true, enabled: res.data.enabled === true, mode: res.data.mode === 'enforce' ? 'enforce' : 'log' };
    } catch (err) {
      return { ok: false, code: err?.code || 'engine_unreachable' };
    }
  }

  async _answerIdentity(message) {
    const id = clean(message.id, 40);
    if (!id) return;
    const gate = this._identityGate;
    let answer = { effect: 'deny', mode: gate?.mode === 'enforce' ? 'enforce' : 'log', reason: 'store_fault', who: '' };
    try {
      if (typeof this.onIdentityAsk === 'function') {
        const given = await this.onIdentityAsk(identityAsk(message));
        if (given && EFFECTS.includes(given.effect)) {
          answer = { effect: given.effect, mode: given.mode === 'enforce' ? 'enforce' : 'log', reason: clean(given.reason, 40), who: clean(given.who, 80) };
        }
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
    const pushed = this._pushSpeakerState();
    // Plan R19: whether the Owner is the one on each channel goes with it (notes are the Owner's only).
    if (typeof this.pushNotes === 'function' && this.notesFolder) void this.pushNotes();
    return pushed;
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

module.exports = { IdentityPart, identityAsk, identityGateOf, voiceEvidence, quickContext, stretchPair };
