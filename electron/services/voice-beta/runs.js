'use strict';
// Written from docs/cleanroom/voice-beta.md section 5 (clean-room, 24 Dec 2026).
//
// Engine usage totals for the status panel, the per-turn run record (event `run`) reduced to known
// values, and self-awareness facts (event `self_fact`).
// Mixed into VoiceBetaManager (../voice-beta-manager.js): `this` is the manager.

const vb = require('./shared');

const COUNT_CAP = 10000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_EPOCH_MS = 8.64e15;   // the largest time a Date holds

/** A whole, non-negative, capped number; anything else is 0. */
function count(value, cap = COUNT_CAP) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.min(Math.floor(value), cap) : 0;
}

function toolRows(raw) {
  const rows = [];
  const seen = new Set();
  for (const item of Array.isArray(raw) ? raw : []) {
    if (rows.length >= vb.RUN_MAX_TOOLS) break;
    if (!item || typeof item !== 'object' || typeof item.name !== 'string') continue;
    if (!vb.RUN_TOOL.test(item.name) || seen.has(item.name)) continue;
    seen.add(item.name);
    rows.push({ name: item.name, calls: count(item.calls), errors: count(item.errors), ms: count(item.ms, DAY_MS) });
  }
  return rows;
}

/**
 * The run's execution attempts, one row each, as known values only: a number, the tool's short name, when
 * it began, how long it took, how it ended and at most a class word. A row that is not understood is left
 * out, and so is a number that was already taken: a run from an engine that sends no attempts gives [].
 */
function attemptRows(raw) {
  const rows = [];
  const seen = new Set();
  for (const item of Array.isArray(raw) ? raw : []) {
    if (rows.length >= vb.RUN_MAX_ATTEMPTS) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const n = count(item.n);
    if (!n || seen.has(n)) continue;
    if (typeof item.tool !== 'string' || !vb.RUN_TOOL.test(item.tool) || !vb.RUN_ATTEMPT_STATES.has(item.status)) continue;
    seen.add(n);
    const row = { n, tool: item.tool, at: count(item.at, MAX_EPOCH_MS), status: item.status };
    if (typeof item.ms === 'number' && Number.isFinite(item.ms) && item.ms >= 0) row.ms = Math.min(Math.floor(item.ms), DAY_MS);
    if (item.status === 'failed' && typeof item.kind === 'string' && vb.RUN_KIND.test(item.kind)) row.kind = item.kind;
    rows.push(row);
  }
  return rows;
}

class RunsPart {
  async usage(args = {}) {
    const running = this.state === 'ready' && Boolean(this.child);
    if (!running) return { ok: false, code: 'engine_off', message: 'The voice engine is not running.' };
    const wanted = Math.round(Number(args?.days) || 30);
    const days = wanted < 1 ? 1 : Math.min(wanted, 366);
    let reply;
    try {
      reply = await this._request('GET', '/usage?days=' + days);
    } catch (problem) {
      return { ok: false, code: 'engine_error', message: vb.clean(problem?.message, 200) };
    }
    const body = reply && reply.data;
    return body && body.ok ? { ok: true, usage: body.usage, health: body.health } : { ok: false, code: 'engine_error' };
  }

  /** Event `run`: one finished turn, kept as known values only (no engine free text). */
  _onRun(message) {
    try {
      const m = message && typeof message === 'object' ? message : {};
      if (!vb.RUN_MODES.has(m.mode) || !vb.RUN_STATUSES.has(m.status)) return;
      let errorKind = '';
      if (m.status === 'failed') errorKind = typeof m.error_kind === 'string' && vb.RUN_KIND.test(m.error_kind) ? m.error_kind : 'unknown';
      const run = {
        mode: m.mode,
        route: this._runRoute(),
        trigger: vb.RUN_TRIGGERS.has(m.trigger) ? m.trigger : 'user',
        status: m.status,
        errorKind,
        steps: count(m.steps),
        toolCalls: count(m.tool_calls),
        toolErrors: count(m.tool_errors),
        held: count(m.held),
        refused: count(m.refused),
        durationMs: count(m.duration_ms, DAY_MS),
        tools: toolRows(m.tools),
        // Every execution attempt on its own (R3-AI-7). No arguments and no result text, as the rest.
        attempts: attemptRows(m.attempts),
      };
      const dropped = count(m.attempts_dropped);
      if (dropped) run.attemptsDropped = dropped;
      if (m.mode === 'classic') run.origin = vb.WORK_ORIGINS.has(m.origin) ? m.origin : 'task';
      if (m.mode === 'new' && this._session && this._session.chat) run.chat = this._session.chat;
      if (m.outside === true) run.outside = true;
      if (this._selfOn?.() === true) {
        const facts = vb.selfRunFacts(m.self);
        if (facts) run.self = facts;
      }
      this._recordRun(run);
    } catch (err) {
      console.warn('[VoiceBeta] run record dropped:', err?.code || err?.message || 'error');
    }
  }

  /** Event `self_fact`: handed to self-awareness only; never logged or shown. */
  _onSelfFact(message) {
    try {
      if (this._selfOn?.() !== true || typeof this.onSelfFact !== 'function') return;
      const fact = vb.selfFact(message);
      if (fact) this.onSelfFact(fact);
    } catch (err) {
      console.warn('[VoiceBeta] self fact dropped:', err?.code || 'error');
    }
  }

  /** Which route a run went on, for telemetry: 'cloud', a known provider, or 'unknown'. */
  _runRoute() {
    let route = 'unknown';
    try {
      const settings = this._read();
      const brain = this._mode(settings) === 'cloud' ? 'cloud' : this._provider(settings);
      if (brain === 'cloud' || vb.RUN_ROUTES.has(brain)) route = brain;
    } catch { route = 'unknown'; }
    return route;
  }
}

module.exports = { RunsPart, attemptRows };
