'use strict';
// Written from docs/cleanroom/voice-beta.md section 9 (clean-room, 24 Dec 2026).
//
// "Your world" briefs (the brain reads the notes folder read-only and asks this process for web
// searches), routines (the same brief engine, answered back to the main process instead of the
// World page), and the soul's thoughts (awareness on the brain, tools limited to the notes folder).
// Mixed into VoiceBetaManager (../voice-beta-manager.js): `this` is the manager.

const webSearch = require('../web-search');
const vb = require('./shared');

const { clean } = vb;
const ROUTINE_WAIT_MS = 6 * 60 * 1000;
const LONG_SYSTEM = 'The system prompt is too long.';

const goodRun = (id) => typeof id === 'string' && vb.WORK_ID.test(id);
const trimmed = (v) => (typeof v === 'string' ? v.trim() : '');
const n0 = (v) => Number(v) || 0;
const asObject = (v) => (v && typeof v === 'object' ? v : {});
const no = (code, message) => (message ? { ok: false, code, message } : { ok: false, code });
const routeName = (route) => (route.mode === 'cloud' ? 'cloud' : route.provider);
const finiteCost = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** A job that did not start: the local-brain line for the two hold codes, else one warning. */
function noteNotStarted(job, code, silent) {
  const held = vb.localBrainSkipLine(job, code);
  if (held) {
    console.log(held);
    return;
  }
  if (!silent) console.warn(`[VoiceBeta] ${job}: not started (${code})`);
}

/** Only sources whose link is https reach the page. */
function safeSources(list, most) {
  const kept = [];
  for (const s of Array.isArray(list) ? list : []) {
    if (kept.length === most) break;
    const link = s && typeof s.uri === 'string' ? s.uri : '';
    if (!/^https:\/\//i.test(link)) continue;
    kept.push({ title: clean(s.title, 160), uri: link.slice(0, 2000) });
  }
  return kept;
}

const BRIEF_FAILED = { status: 'failed', error: 'engine_stopped', detail: '', text: '', sources: [], searches: 0, reads: 0, ms: 0 };
const THOUGHT_FAILED = { status: 'failed', error: 'engine_stopped', detail: '', text: '', writes: [], reads: 0, ms: 0, model: '' };

class WorldPart {
  // ── briefs ──────────────────────────────────────────────────────────────

  /** Brief runs being started, each with "a stop was asked" (UI-03). */
  _worldStartingRuns() {
    this._worldStarting = this._worldStarting || new Map();
    return this._worldStarting;
  }

  async worldRun({ run, system, prompt } = {}) {
    const sys = trimmed(system);
    const ask = trimmed(prompt);
    if (!goodRun(run) || !sys || !ask) return no('bad_request');
    if (sys.length > vb.MAX_WORLD_SYSTEM_CHARS) return no('bad_request', LONG_SYSTEM);
    const pending = this._worldStartingRuns();
    pending.set(run, false);
    try {
      return await this._worldRunStart(run, sys, ask, pending);
    } finally {
      pending.delete(run);
      this._idleAfterVisual();
    }
  }

  async _worldRunStart(runId, systemText, promptText, starting) {
    const refuse = (code, message) => {
      noteNotStarted('world brief', code, false);
      return no(code, message);
    };
    try {
      const settings = this._read();
      const route = this._workRoute(settings);
      if (!route.ok) return refuse(route.code, route.message);
      this._cancelIdleStop();
      await this._ensureEngine();
      const opened = await this._jobCloud(settings, route);
      if (!opened.ok) return refuse(opened.code, opened.message);
      const engineConfig = this._jobPayload(settings, opened.cloud);
      const notes = this._worldMemoryDir();
      if (starting.get(runId) === true) return no('stopped');

      // Known before asking: the engine may print its first event before it answers.
      this._worldRuns.add(runId);
      const request = { max_searches: vb.MAX_WORLD_SEARCHES, config: engineConfig, run: runId };
      request.prompt = promptText.slice(0, vb.MAX_WORLD_PROMPT_CHARS);
      request.system = systemText;
      if (notes) request.memory_dir = notes;
      const reply = await this._request('POST', '/world/run', request);
      const body = asObject(reply && reply.data);
      if (!reply || reply.status !== 200 || !body.ok) {
        this._worldRuns.delete(runId);
        return refuse(body.code || 'world_rejected', body.message);
      }
      console.log(`[VoiceBeta] brief ${runId} running on ${routeName(route)}; notes folder: ${notes ? 'yes' : 'no'}`);
      if (starting.get(runId) === true) void this._worldStopEngine(runId);
      return { ok: true, run: runId, route: routeName(route), memory: Boolean(body.memory) };
    } catch (problem) {
      this._worldRuns.delete(runId);
      return refuse(problem?.code || 'engine_failed', problem?.message || String(problem));
    }
  }

  /** A brief answered to the caller (routines.js), never shown on the World page. Never throws. */
  async runRoutine({ run, system, prompt, timeoutMs = ROUTINE_WAIT_MS } = {}) {
    if (!goodRun(run)) return no('bad_request');
    let hear;
    const heard = new Promise((resolve) => { hear = resolve; });
    // Waiting before the start: the final event can come before worldRun returns.
    this._routineWaiters.set(run, hear);
    const begun = await this.worldRun({ run, system, prompt });
    if (!begun || !begun.ok) {
      this._routineWaiters.delete(run);
      return { ok: false, code: begun?.code || 'engine_failed', message: begun?.message || '' };
    }
    let clock;
    const giveUp = new Promise((resolve) => { clock = setTimeout(resolve, timeoutMs, null); });
    const last = await Promise.race([heard, giveUp]);
    clearTimeout(clock);
    if (last === null) {
      this._routineWaiters.delete(run);
      void this.worldStop({ run });
      return { ok: false, code: 'timeout', message: 'The routine ran too long, so it was stopped.' };
    }
    if (last.status === 'done') {
      return { ok: true, text: String(last.text || ''), sources: Array.isArray(last.sources) ? last.sources : [] };
    }
    return { ok: false, code: last.error || last.status || 'failed', message: last.detail || '' };
  }

  async worldStop({ run } = {}) {
    if (!goodRun(run)) return no('bad_request');
    const pending = this._worldStartingRuns();
    if (pending.has(run)) {
      pending.set(run, true);
      // Not asked of the engine yet: the start itself sees the mark and gives up.
      if (!this._worldRuns.has(run)) return { ok: true, stopped: true };
    }
    return this._worldStopEngine(run);
  }

  _worldStopEngine(runId) {
    return this._stopOnEngine('/world/stop', { run: runId });
  }

  /** The notes folder a brief may read: chosen by this process, never by the page. */
  _worldMemoryDir() {
    if (this._peopleMode()) {
      try { return this._memoryScope.notesDir('typed') || ''; } catch { return ''; }
    }
    const files = this.fileMemory;
    if (!files || typeof files.folder !== 'function') return '';
    try { return this._memoryDir(files.folder()) || ''; } catch { return ''; }
  }

  /** Engine event `world`. */
  _onWorld(message) {
    const evt = asObject(message);
    const { run, kind } = evt;
    if (!goodRun(run) || !this._worldRuns.has(run)) return;
    switch (kind) {
      case 'search':
        void this._worldSearch(run, String(evt.id), evt.query, n0(evt.n));
        return;
      case 'started':
        this._sendWorld({ run, kind, memory: Boolean(evt.memory) });
        return;
      case 'step':
        if (vb.WORLD_STEP_TOOLS.has(evt.tool)) this._sendWorld({ run, kind, n: n0(evt.n), tool: evt.tool, detail: clean(evt.detail, 120) });
        return;
      case 'done':
        this._worldDone(evt);
        return;
      default:
    }
  }

  _worldDone(evt) {
    const { run, kind } = evt;
    this._worldRuns.delete(run);
    const outcome = {
      run,
      kind,
      status: vb.WORLD_STATUSES.has(evt.status) ? evt.status : 'failed',
      error: clean(evt.error, 40),
      detail: clean(evt.detail, 300),
      text: typeof evt.text === 'string' ? evt.text.slice(0, vb.MAX_WORLD_BRIEF_CHARS) : '',
      sources: safeSources(evt.sources, vb.MAX_WORLD_SOURCES),
      reads: n0(evt.reads),
      searches: n0(evt.searches),
      ms: n0(evt.ms),
    };
    const cost = finiteCost(evt.cost_usd);
    if (cost !== undefined) outcome.costUsd = cost;
    const tag = outcome.error ? `/${outcome.error}` : '';
    console.log(`[VoiceBeta] brief ${run} ${outcome.status}${tag} after ${(outcome.ms / 1000).toFixed(1)} s (${outcome.searches} searches, ${outcome.reads} reads)`);
    this._sendWorld(outcome);
    this._idleAfterVisual();
  }

  /** The brief's brain wants a web search: this process runs it, then hands the result back. */
  async _worldSearch(run, id, rawQuery, n) {
    const words = webSearch.cleanQuery(rawQuery);
    this._sendWorld({ run, kind: 'step', tool: 'search', n, detail: clean(words, 120) });
    let found = { ok: false, code: 'bad_request' };
    if (words) {
      try { found = await this._searchRaw(`${words}. ${vb.WORLD_SEARCH_ASK}`); } catch { found = { ok: false, code: 'search_network' }; }
    }
    const good = Boolean(found && found.ok);
    const why = good ? '' : clean(found && found.code, 40);
    if (!good) console.warn(`[VoiceBeta] brief search gave nothing (${why})`);
    this._sendWorld({ run, kind: 'searched', n, ok: good, code: why });
    const answer = { id, run, ok: good, sources: [] };
    if (good) {
      answer.text = String(found.text || '').slice(0, 6000);
      answer.sources = (Array.isArray(found.sources) ? found.sources : []).filter((s) => s && s.uri).slice(0, 10);
    } else {
      answer.text = `No web search is possible at the moment (reason: ${why || 'unknown'}). Finish the brief with what you have.`;
    }
    try { await this._request('POST', '/world/search-result', answer); } catch { /* the brief goes on without it */ }
  }

  /** A routine's events stop here: only its final one reaches its waiter. */
  _sendWorld(event) {
    const waiter = this._routineWaiters.get(event.run);
    if (!waiter) {
      this._sendToWindow('voice-beta:world', event);
      return;
    }
    if (event.kind !== 'done') return;
    this._routineWaiters.delete(event.run);
    waiter(event);
  }

  _failOpenWorlds() {
    const open = Array.from(this._worldRuns);
    this._worldRuns.clear();
    for (const run of open) this._sendWorld({ run, kind: 'done', ...BRIEF_FAILED });
  }

  // ── the soul ────────────────────────────────────────────────────────────

  /** The notes folder and its rules for a thought, or the refusal code. */
  async _soulNotes() {
    if (this._peopleMode()) {
      let ownerThere = false;
      try { ownerThere = this._memoryScope.ownerAtScreen() === true; } catch { ownerThere = false; }
      if (!ownerThere) return { code: 'no_memory' };
    }
    const files = this.fileMemory;
    if (!files || typeof files.agentSetup !== 'function') return { code: 'no_memory' };
    let ready = null;
    try { ready = await files.agentSetup(); } catch { ready = null; }
    const folder = ready && ready.ok && ready.dir ? this._memoryDir(ready.dir) : '';
    return folder ? { folder, rules: ready.rules || '' } : { code: 'no_memory' };
  }

  async soulThink({ run, mode, system, prompt, images } = {}) {
    const sys = trimmed(system);
    const ask = trimmed(prompt);
    if (!goodRun(run) || !vb.SOUL_MODES.has(mode) || !sys || !ask) return no('bad_request');
    if (sys.length > vb.MAX_SOUL_SYSTEM_CHARS) return no('bad_request', LONG_SYSTEM);
    const shots = [];
    for (const img of Array.isArray(images) ? images : []) {
      if (shots.length === vb.MAX_SOUL_IMAGES) break;
      if (typeof img === 'string' && img.length <= vb.MAX_SOUL_IMAGE_CHARS && vb.SOUL_IMAGE.test(img)) shots.push(img);
    }
    const refuse = (code, message) => {
      noteNotStarted(`soul ${mode}`, code, code === 'busy');
      return no(code, message);
    };
    try {
      const settings = this._read();
      const route = this._workRoute(settings);
      if (!route.ok) return refuse(route.code, route.message);
      const notes = await this._soulNotes();
      if (!notes.folder) return refuse(notes.code);
      this._cancelIdleStop();
      await this._ensureEngine();
      const opened = await this._jobCloud(settings, route);
      if (!opened.ok) return refuse(opened.code, opened.message);
      const engineConfig = this._jobPayload(settings, opened.cloud);
      this._soulRuns.add(run);
      const reply = await this._request('POST', '/soul/think', {
        memory_dir: notes.folder,
        config: engineConfig,
        images: shots,
        prompt: ask.slice(0, vb.MAX_SOUL_PROMPT_CHARS),
        system: [sys, notes.rules].join('\n\n').trim(),
        mode,
        run,
      });
      const body = asObject(reply && reply.data);
      if (!reply || reply.status !== 200 || !body.ok) {
        this._soulRuns.delete(run);
        return refuse(body.code || 'soul_rejected', body.message);
      }
      return { ok: true, run, route: routeName(route) };
    } catch (problem) {
      this._soulRuns.delete(run);
      return refuse(problem?.code || 'engine_failed', problem?.message || String(problem));
    } finally {
      this._idleAfterVisual();
    }
  }

  async soulStop({ run } = {}) {
    if (!goodRun(run)) return no('bad_request');
    return this._stopOnEngine('/soul/stop', { run });
  }

  /** Engine event `soul`. */
  _onSoul(message) {
    const evt = asObject(message);
    const { run, kind } = evt;
    if (!goodRun(run) || !this._soulRuns.has(run)) return;
    if (kind === 'started') {
      this._sendSoul({ run, kind, images: n0(evt.images) });
    } else if (kind === 'step' && vb.SOUL_STEP_TOOLS.has(evt.tool)) {
      this._sendSoul({ run, kind, n: n0(evt.n), tool: evt.tool, action: clean(evt.action, 12), file: clean(evt.file, 120) });
    } else if (kind === 'done') {
      this._soulDone(evt);
    }
  }

  _soulDone(evt) {
    const { run, kind } = evt;
    this._soulRuns.delete(run);
    const notesTouched = (Array.isArray(evt.writes) ? evt.writes : [])
      .filter((w) => w && typeof w.file === 'string')
      .slice(0, 20)
      .map((w) => ({ action: w.action === 'created' ? 'created' : 'updated', file: clean(w.file, 120) }));
    const outcome = {
      run,
      kind,
      status: vb.SOUL_STATUSES.has(evt.status) ? evt.status : 'failed',
      error: clean(evt.error, 40),
      detail: clean(evt.detail, 300),
      model: clean(evt.model, 80),
      text: typeof evt.text === 'string' ? evt.text.slice(0, vb.MAX_SOUL_TEXT_CHARS) : '',
      writes: notesTouched,
      reads: n0(evt.reads),
      ms: n0(evt.ms),
    };
    const cost = finiteCost(evt.cost_usd);
    if (cost !== undefined) outcome.costUsd = cost;
    const tag = outcome.error ? `/${outcome.error}` : '';
    console.log(`[VoiceBeta] thought ${run} (${clean(evt.mode, 12) || '?'}) ${outcome.status}${tag} after ${(outcome.ms / 1000).toFixed(1)} s, ${notesTouched.length} notes written`);
    this._sendSoul(outcome);
    this._idleAfterVisual();
  }

  _sendSoul(event) {
    this._sendToWindow('voice-beta:soul', event);
  }

  _failOpenSouls() {
    const open = Array.from(this._soulRuns);
    this._soulRuns.clear();
    for (const run of open) this._sendSoul({ run, kind: 'done', ...THOUGHT_FAILED });
  }
}

module.exports = { WorldPart };
