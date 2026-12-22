'use strict';
// Visual Hub runs (page / meeting visuals) through the engine.
// Part of VoiceBetaManager (../voice-beta-manager.js): these methods are copied onto its prototype there,
// as if written in the class; `this` is the manager.

const {
  MAX_VISUAL_DELTA_CHARS,
  MAX_VISUAL_PROMPT_CHARS,
  MAX_VISUAL_SYSTEM_CHARS,
  VISUAL_KINDS,
  VISUAL_STATUSES,
  WORK_ID,
  WORK_KEEP_WARM_MS,
  clean,
  localBrainSkipLine,
} = require('./shared');

class VisualPart {
  // ── Visual Hub ka drawer (engine visual.py — wohi Claude Agent SDK dimagh) ──

  /**
   * Visual Hub ka HTML page user ke APNE dimagh par: wohi raasta jo work desk ke
   * kaam ka hai — Jarvis Cloud, apni Claude / OpenRouter key, ya muft Gemini key.
   * Drawer ke paas koi tool nahi (engine `tools=[]`), wo sirf likhta hai.
   * Foran lautta hai; lafz `voice-beta:visual` par aate hain. Kabhi throw nahi karta.
   *
   * @returns {Promise<{ok: true, run: string} | {ok: false, code: string, message?: string}>}
   */
  async visualRun({ run, kind, system, prompt } = {}) {
    const runId = String(run || '');
    const visualKind = String(kind || '');
    const systemText = typeof system === 'string' ? system.trim() : '';
    const promptText = typeof prompt === 'string' ? prompt.trim() : '';
    if (!WORK_ID.test(runId) || !VISUAL_KINDS.has(visualKind) || !systemText || !promptText) return { ok: false, code: 'bad_request' };
    if (systemText.length > MAX_VISUAL_SYSTEM_CHARS) return { ok: false, code: 'bad_request', message: 'system prompt too long' };
    const config = this._read();
    const route = this._visualRoute(config);
    if (!route.ok) return route;
    this._cancelIdleStop();
    try {
      await this._ensureEngine();
      let cloud = null;
      if (route.mode === 'cloud') {
        const opened = await this._workCloudSession(config);
        if (!opened.ok) return { ok: false, code: opened.code, message: opened.message || '' };
        // Purana gateway jo dimagh Claude nahi deta: drawer wahan nahi chalta (app ka purana designer).
        if (opened.cloud.brain_provider !== 'anthropic') return { ok: false, code: 'cloud_no_agent' };
        cloud = opened.cloud;
      }
      // Wohi config jo work desk ke kaam ko jata hai — kirdar / yaadash ke baghair, aur
      // Gemini ki chabi sirf tab jab dimagh khud Gemini ho.
      const payload = this._enginePayload(config, null, cloud, null);
      if (payload.keys) {
        const brainIsGemini = payload.brain?.provider === 'gemini';
        payload.keys = { ...payload.keys, gemini: brainIsGemini ? payload.keys.gemini : '', gemini_backup: '' };
      }
      const res = await this._request('POST', '/visual/run', {
        run: runId,
        kind: visualKind,
        system: systemText,
        prompt: promptText.slice(0, MAX_VISUAL_PROMPT_CHARS),
        config: payload,
      });
      if (res.status !== 200 || !res.data?.ok) {
        const held = localBrainSkipLine('visual page', res.data?.code);
        if (held) console.log(held);
        return { ok: false, code: res.data?.code || 'visual_rejected', message: res.data?.message || '' };
      }
      this._visualRuns.add(runId);
      // Raasta bhi: Custom API par nakaami ka card user ki usi chabi ka naam leta hai.
      return { ok: true, run: runId, route: route.mode === 'cloud' ? 'cloud' : route.provider };
    } catch (err) {
      return { ok: false, code: err?.code || 'engine_failed', message: err?.message || String(err) };
    } finally {
      this._idleAfterVisual();
    }
  }

  /**
   * Voice judi: Visual Hub ka drawer peeche se garam (pehla page bhi foran — thanda
   * Claude Code process ~2–3 s leta hai, garam ~0.1 s). Engine pehle se chal raha ho
   * tabhi; sirf is ke liye engine nahi uthaya jata. Kabhi throw nahi karta.
   */
  async visualWarm({ kind, system } = {}) {
    const visualKind = String(kind || '');
    const systemText = typeof system === 'string' ? system.trim() : '';
    if (!VISUAL_KINDS.has(visualKind) || !systemText || systemText.length > MAX_VISUAL_SYSTEM_CHARS) return { ok: false, code: 'bad_request' };
    if (!this.child || this.state !== 'ready') return { ok: true, warmed: false };
    const config = this._read();
    const route = this._visualRoute(config);
    if (!route.ok) return { ok: true, warmed: false, code: route.code };
    try {
      let cloud = null;
      if (route.mode === 'cloud') {
        const opened = await this._workCloudSession(config);
        if (!opened.ok || opened.cloud.brain_provider !== 'anthropic') return { ok: true, warmed: false };
        cloud = opened.cloud;
      }
      const payload = this._enginePayload(config, null, cloud, null);
      if (payload.keys) {
        const brainIsGemini = payload.brain?.provider === 'gemini';
        payload.keys = { ...payload.keys, gemini: brainIsGemini ? payload.keys.gemini : '', gemini_backup: '' };
      }
      const res = await this._request('POST', '/visual/warm', { kind: visualKind, system: systemText, config: payload });
      return { ok: true, warmed: res.status === 200 && Boolean(res.data?.ok) };
    } catch {
      return { ok: true, warmed: false };
    }
  }

  /** Chalta visual roko (Visual Hub ka Stop, ya naya visual). Hamesha khula. */
  async visualStop({ run } = {}) {
    const runId = String(run || '');
    if (!WORK_ID.test(runId)) return { ok: false, code: 'bad_request' };
    if (!this.child || this.state !== 'ready') return { ok: true, stopped: false };
    try {
      const res = await this._request('POST', '/visual/stop', { run: runId });
      return { ok: true, stopped: Boolean(res.data?.stopped) };
    } catch {
      return { ok: true, stopped: false };
    }
  }

  /**
   * Drawer kis raaste par chalega, ya kyun nahi. Wohi raaste jo work desk ke kaam ke
   * hain (_workRoute) — drawer bhi Claude Code harness hi hai, bas bina tools ke.
   */
  _visualRoute(config) {
    return this._workRoute(config);
  }

  /** Visual ke baad: koi aur engine ko nahi chala raha to thori der baad band. */
  _idleAfterVisual() {
    if (this.child && !this._session && !this._classicLive) this._scheduleIdleStop(WORK_KEEP_WARM_MS);
  }

  /** Engine ki "visual" khabar (stdout) — saaf kar ke renderer ko. */
  _onVisual(message) {
    const run = String(message.run || '');
    const kind = String(message.kind || '');
    if (!WORK_ID.test(run)) return;
    const waiter = this._meetingWaiters?.get(run);
    if (waiter) {
      if (kind === 'delta' && typeof message.text === 'string') waiter.text += message.text;
      if (kind === 'done') {
        this._meetingWaiters.delete(run);
        this._visualRuns.delete(run);
        waiter.resolve({ status: VISUAL_STATUSES.has(message.status) ? message.status : 'failed', error: clean(message.error, 40), text: waiter.text });
        this._idleAfterVisual();
      }
      return;
    }
    if (kind === 'delta') {
      const text = typeof message.text === 'string' ? message.text.slice(0, MAX_VISUAL_DELTA_CHARS) : '';
      if (text) this._sendVisual({ run, kind, text });
    } else if (kind === 'started') {
      this._sendVisual({ run, kind, warm: Boolean(message.warm) });
    } else if (kind === 'done') {
      this._visualRuns.delete(run);
      const status = VISUAL_STATUSES.has(message.status) ? message.status : 'failed';
      this._sendVisual({
        run,
        kind,
        status,
        error: clean(message.error, 40),
        detail: clean(message.detail, 300),
        truncated: Boolean(message.truncated),
        outputTokens: Number(message.output_tokens) || 0,
        ms: Number(message.ms) || 0,
        firstMs: Number(message.first_ms) || 0,
        warm: Boolean(message.warm),
      });
      this._idleAfterVisual();
    }
  }

  _sendVisual(event) {
    try {
      const win = this.mainWindow;
      if (win && !win.isDestroyed()) win.webContents.send('voice-beta:visual', event);
    } catch { /* window ja chuki */ }
  }

  /** Engine band ho gaya: chalte visuals renderer mein "atke" na rahein. */
  _failOpenVisuals() {
    // A meeting summary waiting on the engine: answered "failed" (meeting-notes.js keeps the transcript).
    for (const [run, waiter] of this._meetingWaiters || []) {
      this._visualRuns.delete(run);
      waiter.resolve({ status: 'failed', error: 'engine_stopped', text: waiter.text });
    }
    this._meetingWaiters?.clear();
    for (const run of this._visualRuns) {
      this._sendVisual({ run, kind: 'done', status: 'failed', error: 'engine_stopped', detail: '', truncated: false, outputTokens: 0, ms: 0, firstMs: 0, warm: false });
    }
    this._visualRuns.clear();
  }
}

module.exports = { VisualPart };
