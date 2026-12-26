'use strict';
// Written from docs/cleanroom/voice-beta.md section 7 (clean-room, 24 Dec 2026).
//
// Visual Hub drawer runs: an HTML page or a meeting summary written by the user's own brain route in
// the engine (text only, no tools), its words streamed to the window, and stopping it.
// Mixed into VoiceBetaManager (../voice-beta-manager.js): `this` is the manager.

const vb = require('./shared');

const { clean } = vb;
const LONG_SYSTEM = 'The system prompt is too long.';
const FAILED_RUN = { status: 'failed', error: 'engine_stopped', detail: '', truncated: false, outputTokens: 0, ms: 0, firstMs: 0, warm: false };

const goodRun = (id) => typeof id === 'string' && vb.WORK_ID.test(id);
const trimmed = (v) => (typeof v === 'string' ? v.trim() : '');
const n0 = (v) => Number(v) || 0;
const asObject = (v) => (v && typeof v === 'object' ? v : {});
const statusOf = (s) => (vb.VISUAL_STATUSES.has(s) ? s : 'failed');

class VisualPart {
  _visualRoute(config) {
    return this._workRoute(config);
  }

  /** `null` when a drawer of this kind with this system prompt may run, else the refusal. */
  _visualCheck(kind, system) {
    const sys = trimmed(system);
    if (!sys || !vb.VISUAL_KINDS.has(kind)) return { ok: false, code: 'bad_request' };
    return sys.length > vb.MAX_VISUAL_SYSTEM_CHARS ? { ok: false, code: 'bad_request', message: LONG_SYSTEM } : null;
  }

  async visualRun({ run, kind, system, prompt } = {}) {
    const ask = trimmed(prompt);
    if (!goodRun(run) || !ask) return { ok: false, code: 'bad_request' };
    const refused = this._visualCheck(kind, system);
    if (refused) return refused;
    try {
      const settings = this._read();
      const route = this._visualRoute(settings);
      if (!route.ok) return route;
      this._cancelIdleStop();
      await this._ensureEngine();
      const opened = await this._jobCloud(settings, route);
      if (!opened.ok) return opened;
      const request = { config: this._jobPayload(settings, opened.cloud), prompt: ask.slice(0, vb.MAX_VISUAL_PROMPT_CHARS) };
      Object.assign(request, { system: trimmed(system), kind, run });
      const reply = await this._request('POST', '/visual/run', request);
      const body = asObject(reply && reply.data);
      if (reply && reply.status === 200 && body.ok) {
        this._visualRuns.add(run);
        return { ok: true, run, route: route.mode === 'cloud' ? 'cloud' : route.provider };
      }
      const code = body.code || 'visual_rejected';
      const held = vb.localBrainSkipLine('visual page', code);
      if (held) console.log(held);
      return { ok: false, code, message: body.message || '' };
    } catch (problem) {
      return { ok: false, code: problem?.code || 'engine_failed', message: problem?.message || String(problem) };
    } finally {
      this._idleAfterVisual();
    }
  }

  /** Gets the brain ready for a drawer about to open. Never starts the engine; never throws. */
  async visualWarm({ kind, system } = {}) {
    const refused = this._visualCheck(kind, system);
    if (refused) return refused;
    const cold = { ok: true, warmed: false };
    if (!this.child || this.state !== 'ready') return cold;
    try {
      const settings = this._read();
      const route = this._visualRoute(settings);
      if (!route.ok) return { ...cold, code: route.code };
      const opened = await this._jobCloud(settings, route);
      if (!opened.ok) return cold;
      const reply = await this._request('POST', '/visual/warm', { config: this._jobPayload(settings, opened.cloud), system: trimmed(system), kind });
      const warmed = reply?.status === 200 && Boolean(reply.data && reply.data.ok);
      return { ok: true, warmed };
    } catch {
      return cold;
    }
  }

  async visualStop({ run } = {}) {
    if (!goodRun(run)) return { ok: false, code: 'bad_request' };
    return this._stopOnEngine('/visual/stop', { run });
  }

  /** Lets the engine wind down once no conversation and no work desk holds it. */
  _idleAfterVisual() {
    const free = this.child && !this._session && !this._classicLive;
    if (free) this._scheduleIdleStop(vb.WORK_KEEP_WARM_MS);
  }

  /** Engine event `visual`. A meeting summary gathers its words for its waiter and is never shown. */
  _onVisual(message) {
    const evt = asObject(message);
    const { run, kind } = evt;
    if (!goodRun(run)) return;
    const meeting = this._meetingWaiters?.get(run);
    if (meeting) {
      this._meetingPiece(meeting, evt);
      return;
    }
    switch (kind) {
      case 'delta': {
        const words = typeof evt.text === 'string' ? evt.text.slice(0, vb.MAX_VISUAL_DELTA_CHARS) : '';
        if (words) this._sendVisual({ run, kind, text: words });
        break;
      }
      case 'started':
        this._sendVisual({ run, kind, warm: Boolean(evt.warm) });
        break;
      case 'done':
        this._visualRuns.delete(run);
        this._sendVisual({
          run,
          kind,
          warm: Boolean(evt.warm),
          firstMs: n0(evt.first_ms),
          ms: n0(evt.ms),
          outputTokens: n0(evt.output_tokens),
          truncated: Boolean(evt.truncated),
          detail: clean(evt.detail, 300),
          error: clean(evt.error, 40),
          status: statusOf(evt.status),
        });
        this._idleAfterVisual();
        break;
      default:
    }
  }

  _meetingPiece(meeting, evt) {
    if (evt.kind === 'delta' && typeof evt.text === 'string') {
      meeting.text += evt.text;
      return;
    }
    if (evt.kind !== 'done') return;
    this._meetingWaiters.delete(evt.run);
    this._visualRuns.delete(evt.run);
    meeting.resolve({ text: meeting.text, error: clean(evt.error, 40), status: statusOf(evt.status) });
    this._idleAfterVisual();
  }

  _sendVisual(event) {
    this._sendToWindow('voice-beta:visual', event);
  }

  _failOpenVisuals() {
    const waiting = this._meetingWaiters;
    if (waiting) {
      for (const meeting of waiting.values()) {
        try { meeting.resolve({ text: meeting.text, error: 'engine_stopped', status: 'failed' }); } catch { /* the next one */ }
      }
      waiting.clear();
    }
    const open = Array.from(this._visualRuns);
    this._visualRuns.clear();
    for (const run of open) this._sendVisual({ run, kind: 'done', ...FAILED_RUN });
  }
}

module.exports = { VisualPart };
