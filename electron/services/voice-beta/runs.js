'use strict';
// Usage and the per-turn run record the engine reports.
// Part of VoiceBetaManager (../voice-beta-manager.js): these methods are copied onto its prototype there,
// as if written in the class; `this` is the manager.

const {
  RUN_KIND,
  RUN_MAX_TOOLS,
  RUN_MODES,
  RUN_ROUTES,
  RUN_STATUSES,
  RUN_TOOL,
  RUN_TRIGGERS,
  WORK_ORIGINS,
  clean,
  selfRunFacts,
  selfFact,
} = require('./shared');

class RunsPart {
  /** Usage totals and provider health for the status panel (engine /usage). */
  async usage(args = {}) {
    if (!this.child || this.state !== 'ready') return { ok: false, code: 'engine_off', message: 'The voice engine is not running.' };
    const days = Math.max(1, Math.min(Number(args?.days) || 30, 366));
    try {
      const res = await this._request('GET', `/usage?days=${days}`);
      return res.data?.ok ? { ok: true, usage: res.data.usage, health: res.data.health } : { ok: false, code: 'engine_error' };
    } catch (err) {
      return { ok: false, code: 'engine_error', message: clean(err?.message, 200) };
    }
  }

  _onRun(message) {
    try {
      if (!RUN_MODES.has(message?.mode) || !RUN_STATUSES.has(message?.status)) return;
      const count = (value, max) => {
        const n = Number(value);
        return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), max) : 0;
      };
      const tools = [];
      for (const item of Array.isArray(message.tools) ? message.tools : []) {
        if (tools.length >= RUN_MAX_TOOLS) break;
        const name = typeof item?.name === 'string' ? item.name : '';
        if (!RUN_TOOL.test(name) || tools.some((tool) => tool.name === name)) continue;
        tools.push({ name, calls: count(item.calls, 10000), errors: count(item.errors, 10000), ms: count(item.ms, 24 * 60 * 60 * 1000) });
      }
      const errorKind = typeof message.error_kind === 'string' && RUN_KIND.test(message.error_kind) ? message.error_kind : '';
      const run = {
        mode: message.mode,
        route: this._runRoute(),
        trigger: RUN_TRIGGERS.has(message.trigger) ? message.trigger : 'user',
        status: message.status,
        errorKind: message.status === 'failed' ? (errorKind || 'unknown') : '',
        steps: count(message.steps, 10000),
        toolCalls: count(message.tool_calls, 10000),
        toolErrors: count(message.tool_errors, 10000),
        held: count(message.held, 10000),
        refused: count(message.refused, 10000),
        durationMs: count(message.duration_ms, 24 * 60 * 60 * 1000),
        tools,
      };
      if (run.mode === 'classic') run.origin = WORK_ORIGINS.has(message.origin) ? message.origin : 'task';
      // A New-lane run belongs to the chat its conversation was opened for (only for memory's look back:
      // main's telemetry keeps a fixed list of fields, and this is not one).
      else if (this._session?.chat) run.chat = this._session.chat;
      // Self-awareness on (services/self reflection.js): the run's checks, failure kinds and held claims,
      // as the engine sent them. Off, or nothing sent: the run is exactly what it was.
      if (this._selfOn?.() === true) {
        const facts = selfRunFacts(message.self);
        if (facts) run.self = facts;
      }
      this._recordRun(run);
    } catch (err) {
      console.warn('[VoiceBeta] run accounting failed (ignored):', err?.message || err);
    }
  }

  /**
   * Self-awareness (services/self decisions.js): a fact the engine sends only while that switch is on
   * (event "self_fact", jarvis_voice/self_state.py). Handed to `onSelfFact` when main set one; dropped
   * while the switch is off. Never logged, never sent to a window.
   */
  _onSelfFact(message) {
    try {
      if (this._selfOn?.() !== true || typeof this.onSelfFact !== 'function') return;
      const fact = selfFact(message);
      if (fact) this.onSelfFact(fact);
    } catch (err) {
      console.warn('[VoiceBeta] self fact failed (ignored):', err?.code || err?.name || 'error');
    }
  }

  /** Kaam kis raaste par chala: "cloud" | "anthropic" | "openrouter" | "gemini" | "unknown". */
  _runRoute() {
    try {
      const config = this._read();
      if (this._mode(config) === 'cloud') return 'cloud';
      const provider = this._provider(config);
      return RUN_ROUTES.has(provider) ? provider : 'unknown';
    } catch {
      return 'unknown';
    }
  }
}

module.exports = { RunsPart };
