'use strict';
// World briefs, routines and the soul's moments: runs through the engine and their events.
// Part of VoiceBetaManager (../voice-beta-manager.js): these methods are copied onto its prototype there,
// as if written in the class; `this` is the manager.

const webSearch = require('../web-search');
const {
  MAX_SOUL_IMAGES,
  MAX_SOUL_IMAGE_CHARS,
  MAX_SOUL_PROMPT_CHARS,
  MAX_SOUL_SYSTEM_CHARS,
  MAX_SOUL_TEXT_CHARS,
  MAX_WORLD_BRIEF_CHARS,
  MAX_WORLD_PROMPT_CHARS,
  MAX_WORLD_SEARCHES,
  MAX_WORLD_SOURCES,
  MAX_WORLD_SYSTEM_CHARS,
  SOUL_IMAGE,
  SOUL_MODES,
  SOUL_STATUSES,
  SOUL_STEP_TOOLS,
  WORK_ID,
  WORLD_SEARCH_ASK,
  WORLD_STATUSES,
  WORLD_STEP_TOOLS,
  clean,
  localBrainSkipLine,
} = require('./shared');

class WorldPart {
  // ── Your world ka brief (engine world.py — wohi Claude Agent SDK dimagh) ──

  /**
   * Baayan panel "Your world": user ka APNA dimagh (wohi raasta jo work desk ke kaam
   * ka hai) yaadash ka folder parhta hai, web par dhoondta hai aur brief likhta hai.
   * Dimagh ke paas sirf parhne ke tools hain, aur wo bhi sirf yaadash ke folder par
   * (engine ka pehra); web search yahin main process mein chalti hai (`_onWorld`).
   * Foran lautta hai; qadam aur brief `voice-beta:world` par aate hain. Kabhi throw nahi karta.
   *
   * @returns {Promise<{ok: true, run: string, route: string, memory: boolean} | {ok: false, code: string, message?: string}>}
   */
  async worldRun({ run, system, prompt } = {}) {
    const runId = String(run || '');
    const systemText = typeof system === 'string' ? system.trim() : '';
    const promptText = typeof prompt === 'string' ? prompt.trim() : '';
    if (!WORK_ID.test(runId) || !systemText || !promptText) return { ok: false, code: 'bad_request' };
    if (systemText.length > MAX_WORLD_SYSTEM_CHARS) return { ok: false, code: 'bad_request', message: 'system prompt too long' };
    // UI-03: a stop that comes while this run is still starting (the engine is waking up) is
    // remembered here, and the run then never reaches the engine.
    const starting = this._worldStartingRuns();
    starting.set(runId, false);
    try {
      return await this._worldRunStart(runId, systemText, promptText, starting);
    } finally {
      starting.delete(runId);
    }
  }

  /** Runs between worldRun's call and the engine's answer: run id -> stop asked (UI-03). */
  _worldStartingRuns() {
    if (!(this._worldStarting instanceof Map)) this._worldStarting = new Map();
    return this._worldStarting;
  }

  async _worldRunStart(runId, systemText, promptText, starting) {
    const config = this._read();
    const route = this._workRoute(config);
    // Har nakaami log mein (jarvis_main.log): panel sirf "na ho saka" dikhata hai, wajah yahan.
    const refuse = (code, message = '') => {
      const held = localBrainSkipLine('world brief', code);
      if (held) console.log(held);
      else console.warn(`[VoiceBeta] world brief could not start: ${code}${message ? ` — ${String(message).slice(0, 200)}` : ''}`);
      return { ok: false, code, ...(message ? { message } : null) };
    };
    const stoppedEarly = () => {
      console.log('[VoiceBeta] world brief stopped before it started');
      return { ok: false, code: 'stopped' };
    };
    if (!route.ok) return refuse(route.code);
    this._cancelIdleStop();
    try {
      await this._ensureEngine();
      let cloud = null;
      if (route.mode === 'cloud') {
        const opened = await this._workCloudSession(config);
        if (!opened.ok) return refuse(opened.code, opened.message);
        if (opened.cloud.brain_provider !== 'anthropic') return refuse('cloud_no_agent');
        cloud = opened.cloud;
      }
      // Wohi config jo work desk ke kaam ko jata hai — kirdar ke baghair, aur Gemini ki
      // chabi sirf tab jab dimagh khud Gemini ho (search ki chabiyan engine tak jati hi nahi).
      const payload = this._enginePayload(config, null, cloud, null);
      if (payload.keys) {
        const brainIsGemini = payload.brain?.provider === 'gemini';
        payload.keys = { ...payload.keys, gemini: brainIsGemini ? payload.keys.gemini : '', gemini_backup: '' };
      }
      // Yaadash ka folder renderer se nahi: seedha FileMemoryService ka is waqt ka account
      // folder (sign out / yaadash band = khali, aur dimagh ko file tools milte hi nahi).
      const memoryDir = this._worldMemoryDir();
      // Stopped while the engine was waking up: nobody wants this brief any more.
      if (starting.get(runId)) return stoppedEarly();
      // Jawab se pehle hi yaad: engine ki pehli khabar (stdout) is jawab se pehle bhi aa sakti hai.
      this._worldRuns.add(runId);
      const res = await this._request('POST', '/world/run', {
        run: runId,
        system: systemText,
        prompt: promptText.slice(0, MAX_WORLD_PROMPT_CHARS),
        config: payload,
        max_searches: MAX_WORLD_SEARCHES,
        ...(memoryDir ? { memory_dir: memoryDir } : null),
      });
      if (res.status !== 200 || !res.data?.ok) {
        this._worldRuns.delete(runId);
        return refuse(res.data?.code || 'world_rejected', res.data?.message || '');
      }
      const via = route.mode === 'cloud' ? 'cloud' : route.provider;
      console.log(`[VoiceBeta] world brief started — route ${via}, memory folder ${res.data.memory ? 'found' : 'not found'}`);
      // A stop that came while the engine was taking the run may have reached it first: say it again.
      if (starting.get(runId)) await this._worldStopEngine(runId);
      return { ok: true, run: runId, route: via, memory: Boolean(res.data.memory) };
    } catch (err) {
      this._worldRuns.delete(runId);
      return refuse(err?.code || 'engine_failed', err?.message || String(err));
    } finally {
      this._idleAfterVisual();
    }
  }

  /**
   * A routine (electron/services/routines.js) on the brief's brain: the same route, tools and guard
   * as "Write my brief" (memory folder read-only + the app's web search; no screen, no shell, no
   * files elsewhere), but run by the main process and answered here instead of on the World page.
   * Resolves { ok: true, text, sources } or { ok: false, code, message }. Never throws.
   */
  async runRoutine({ run, system, prompt, timeoutMs = 6 * 60 * 1000 } = {}) {
    const runId = String(run || '');
    if (!WORK_ID.test(runId)) return { ok: false, code: 'bad_request' };
    let resolveDone;
    const done = new Promise((resolve) => { resolveDone = resolve; });
    // Before the run starts: the engine's first event may come before worldRun answers.
    this._routineWaiters.set(runId, resolveDone);
    const started = await this.worldRun({ run: runId, system, prompt });
    if (!started.ok) {
      this._routineWaiters.delete(runId);
      return { ok: false, code: started.code || 'engine_failed', message: started.message || '' };
    }
    let timer;
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); });
    const event = await Promise.race([done, timeout]);
    clearTimeout(timer);
    if (!event) {
      this._routineWaiters.delete(runId);
      void this.worldStop({ run: runId });
      return { ok: false, code: 'timeout', message: 'The routine took too long and was stopped.' };
    }
    if (event.status !== 'done') return { ok: false, code: event.error || event.status || 'failed', message: event.detail || '' };
    return { ok: true, text: String(event.text || ''), sources: Array.isArray(event.sources) ? event.sources : [] };
  }

  /** Chalta brief roko. Hamesha khula. */
  async worldStop({ run } = {}) {
    const runId = String(run || '');
    if (!WORK_ID.test(runId)) return { ok: false, code: 'bad_request' };
    // Still starting (UI-03): remember the stop, so worldRun does not start it.
    const starting = this._worldStartingRuns();
    const early = starting.has(runId) && !this._worldRuns.has(runId);
    if (starting.has(runId)) starting.set(runId, true);
    if (early) return { ok: true, stopped: true };
    return this._worldStopEngine(runId);
  }

  async _worldStopEngine(runId) {
    if (!this.child || this.state !== 'ready') return { ok: true, stopped: false };
    try {
      const res = await this._request('POST', '/world/stop', { run: runId });
      return { ok: true, stopped: Boolean(res.data?.stopped) };
    } catch {
      return { ok: true, stopped: false };
    }
  }

  /** FileMemoryService ka is waqt ka account folder (na ho to ''). */
  _worldMemoryDir() {
    // People, each person's own memory: the notes of the person at the screen, or none.
    if (this._memoryScope?.active?.()) { try { return this._memoryScope.notesDir('typed'); } catch { return ''; } }
    if (!this.fileMemory || typeof this.fileMemory.folder !== 'function') return '';
    try {
      const actual = String(this.fileMemory.folder() || '');
      return actual ? this._memoryDir(actual) : '';
    } catch {
      return '';
    }
  }

  /** Engine ki "world" khabar (stdout): search yahin chalti hai, baqi saaf ho kar renderer ko. */
  _onWorld(message) {
    const run = String(message.run || '');
    const kind = String(message.kind || '');
    if (!WORK_ID.test(run) || !this._worldRuns.has(run)) return;
    if (kind === 'search') {
      void this._worldSearch(run, String(message.id || ''), message.query, Number(message.n) || 0);
    } else if (kind === 'started') {
      this._sendWorld({ run, kind, memory: Boolean(message.memory) });
    } else if (kind === 'step') {
      const tool = String(message.tool || '');
      if (!WORLD_STEP_TOOLS.has(tool)) return;
      this._sendWorld({ run, kind, tool, detail: clean(message.detail, 120), n: Number(message.n) || 0 });
    } else if (kind === 'done') {
      this._worldRuns.delete(run);
      const status = WORLD_STATUSES.has(message.status) ? message.status : 'failed';
      // Sirf ginti aur code — brief ka matn / yaadon ke naam log mein kabhi nahi.
      console.log(`[VoiceBeta] world brief ${status}${message.error ? ` (${clean(message.error, 40)}${message.detail ? `: ${clean(message.detail, 200)}` : ''})` : ''} — ${Number(message.reads) || 0} memories, ${Number(message.searches) || 0} searches, ${Math.round((Number(message.ms) || 0) / 1000)} s`);
      const sources = (Array.isArray(message.sources) ? message.sources : [])
        .filter((s) => s && /^https:\/\//i.test(String(s.uri || '')))
        .slice(0, MAX_WORLD_SOURCES)
        .map((s) => ({ uri: String(s.uri).slice(0, 2000), title: clean(s.title, 160) }));
      this._sendWorld({
        run,
        kind,
        status,
        error: clean(message.error, 40),
        detail: clean(message.detail, 300),
        text: typeof message.text === 'string' ? message.text.slice(0, MAX_WORLD_BRIEF_CHARS) : '',
        sources,
        searches: Number(message.searches) || 0,
        reads: Number(message.reads) || 0,
        ms: Number(message.ms) || 0,
        ...(Number.isFinite(message.cost_usd) ? { costUsd: Number(message.cost_usd) } : null),
      });
      this._idleAfterVisual();
    }
  }

  /**
   * Brief ke dimagh ne web search maangi: wohi raaste jo dimagh ke `web_search` tool
   * ke hain (Cloud = gateway; Custom API = user ki chabiyan). Natija engine ko wapas
   * (matn + asli links); renderer ko sirf "kya dhoonda aur mila ya nahi".
   */
  async _worldSearch(run, id, rawQuery, n) {
    const query = webSearch.cleanQuery(rawQuery);
    this._sendWorld({ run, kind: 'step', tool: 'search', detail: clean(query, 120), n });
    const result = query ? await this._searchRaw(`${query}. ${WORLD_SEARCH_ASK}`) : { ok: false, code: 'bad_request' };
    if (!result.ok) console.warn(`[VoiceBeta] world search failed: ${result.code}${result.reason ? ` — ${result.reason}` : ''}`);
    this._sendWorld({ run, kind: 'searched', ok: Boolean(result.ok), code: result.ok ? '' : clean(result.code, 40), n });
    const body = result.ok
      ? { ok: true, text: String(result.text || '').slice(0, 6000), sources: (result.sources || []).filter((s) => s && s.uri).slice(0, 10) }
      : { ok: false, text: `The web search is not available right now (${result.code || 'error'}). Carry on with what you already found.`, sources: [] };
    try {
      await this._request('POST', '/world/search-result', { run, id, ...body });
    } catch { /* engine ja chuka: brief "engine_stopped" ban kar khatam hota hai */ }
  }

  _sendWorld(event) {
    // A routine's run (routines.js) is answered here and never shown on the World page.
    const waiter = this._routineWaiters.get(event?.run);
    if (waiter) {
      if (event.kind === 'done') {
        this._routineWaiters.delete(event.run);
        waiter(event);
      }
      return;
    }
    try {
      const win = this.mainWindow;
      if (win && !win.isDestroyed()) win.webContents.send('voice-beta:world', event);
    } catch { /* window ja chuki */ }
  }

  /** Engine band ho gaya: chalte briefs renderer mein "atke" na rahein. */
  _failOpenWorlds() {
    for (const run of this._worldRuns) {
      this._sendWorld({ run, kind: 'done', status: 'failed', error: 'engine_stopped', detail: '', text: '', sources: [], searches: 0, reads: 0, ms: 0 });
    }
    this._worldRuns.clear();
  }

  // ── Jarvis ki Ruh (engine soul.py — awareness ka dimagh, Claude Agent SDK) ──

  /**
   * Awareness ki ek soch Ruh se: user ka apna dimagh-raasta (Cloud / apni Claude ya
   * OpenRouter key / muft Gemini — wohi jo work desk ke kaam ka), halka Claude, aur
   * tools sirf yaadash ke folder ke (engine ka pehra). Yaadash Claude Code ki OFFICIAL
   * auto memory hai — wohi folder aur wohi "# Memory" hidayat jo New voice ki hai
   * (FileMemoryService.agentSetup). Foran lautta hai; qadam aur jawab `voice-beta:soul`
   * par. Kabhi throw nahi karta.
   *
   * @returns {Promise<{ok: true, run: string, route: string} | {ok: false, code: string, message?: string}>}
   */
  async soulThink({ run, mode, system, prompt, images } = {}) {
    const runId = String(run || '');
    const kind = SOUL_MODES.has(mode) ? mode : '';
    const systemText = typeof system === 'string' ? system.trim() : '';
    const promptText = typeof prompt === 'string' ? prompt.trim() : '';
    if (!WORK_ID.test(runId) || !kind || !systemText || !promptText) return { ok: false, code: 'bad_request' };
    if (systemText.length > MAX_SOUL_SYSTEM_CHARS) return { ok: false, code: 'bad_request', message: 'system prompt too long' };
    const pictures = (Array.isArray(images) ? images : [])
      .filter((url) => typeof url === 'string' && url.length <= MAX_SOUL_IMAGE_CHARS && SOUL_IMAGE.test(url))
      .slice(0, MAX_SOUL_IMAGES);
    const config = this._read();
    const route = this._workRoute(config);
    // Nakaami ki wajah log mein; renderer chupke se purane halke dimagh par soch leta hai.
    const refuse = (code, message = '') => {
      const held = localBrainSkipLine(`soul ${kind}`, code);
      if (held) console.log(held);
      else if (code !== 'busy') console.warn(`[VoiceBeta] soul thought could not start: ${code}${message ? ` — ${String(message).slice(0, 200)}` : ''}`);
      return { ok: false, code, ...(message ? { message } : null) };
    };
    if (!route.ok) return refuse(route.code);
    // People, each person's own memory: these thoughts live in the Owner's notes, so they run only
    // while the Owner is the one at the screen and nobody else may be there.
    if (this._memoryScope?.active?.()) { let own = false; try { own = this._memoryScope.ownerAtScreen() === true; } catch { own = false; } if (!own) return refuse('no_memory'); }
    if (!this.fileMemory || typeof this.fileMemory.agentSetup !== 'function') return refuse('no_memory');
    let setup = null;
    try { setup = await this.fileMemory.agentSetup(); } catch { setup = null; }
    const memoryDir = setup && setup.ok && setup.dir ? this._memoryDir(setup.dir) : '';
    // Yaadash nahi (sign out / band) = ruh nahi: us ka poora wujood yaadash hai.
    if (!memoryDir) return refuse('no_memory');
    this._cancelIdleStop();
    try {
      await this._ensureEngine();
      let cloud = null;
      if (route.mode === 'cloud') {
        const opened = await this._workCloudSession(config);
        if (!opened.ok) return refuse(opened.code, opened.message);
        if (opened.cloud.brain_provider !== 'anthropic') return refuse('cloud_no_agent');
        cloud = opened.cloud;
      }
      const payload = this._enginePayload(config, null, cloud, null);
      if (payload.keys) {
        const brainIsGemini = payload.brain?.provider === 'gemini';
        payload.keys = { ...payload.keys, gemini: brainIsGemini ? payload.keys.gemini : '', gemini_backup: '' };
      }
      this._soulRuns.add(runId);
      const res = await this._request('POST', '/soul/think', {
        run: runId,
        mode: kind,
        // App ka prompt + Claude Code ki official "# Memory" hidayat (custom prompt par SDK khud nahi bhejta).
        system: `${systemText}\n\n${String(setup.rules || '')}`.trim(),
        prompt: promptText.slice(0, MAX_SOUL_PROMPT_CHARS),
        images: pictures,
        config: payload,
        memory_dir: memoryDir,
      });
      if (res.status !== 200 || !res.data?.ok) {
        this._soulRuns.delete(runId);
        return refuse(res.data?.code || 'soul_rejected', res.data?.message || '');
      }
      const via = route.mode === 'cloud' ? 'cloud' : route.provider;
      return { ok: true, run: runId, route: via };
    } catch (err) {
      this._soulRuns.delete(runId);
      return refuse(err?.code || 'engine_failed', err?.message || String(err));
    } finally {
      this._idleAfterVisual();
    }
  }

  /** Chalti soch roko (awareness band hui). Hamesha khula. */
  async soulStop({ run } = {}) {
    const runId = String(run || '');
    if (!WORK_ID.test(runId)) return { ok: false, code: 'bad_request' };
    if (!this.child || this.state !== 'ready') return { ok: true, stopped: false };
    try {
      const res = await this._request('POST', '/soul/stop', { run: runId });
      return { ok: true, stopped: Boolean(res.data?.stopped) };
    } catch {
      return { ok: true, stopped: false };
    }
  }

  /** Engine ki "soul" khabar (stdout) — saaf kar ke renderer ko. Note ka matn kabhi log mein nahi. */
  _onSoul(message) {
    const run = String(message.run || '');
    const kind = String(message.kind || '');
    if (!WORK_ID.test(run) || !this._soulRuns.has(run)) return;
    if (kind === 'started') {
      this._sendSoul({ run, kind, images: Number(message.images) || 0 });
    } else if (kind === 'step') {
      const tool = String(message.tool || '');
      if (!SOUL_STEP_TOOLS.has(tool)) return;
      this._sendSoul({ run, kind, tool, file: clean(message.file, 120), action: clean(message.action, 12), n: Number(message.n) || 0 });
    } else if (kind === 'done') {
      this._soulRuns.delete(run);
      const status = SOUL_STATUSES.has(message.status) ? message.status : 'failed';
      const writes = (Array.isArray(message.writes) ? message.writes : [])
        .filter((w) => w && typeof w.file === 'string')
        .slice(0, 20)
        .map((w) => ({ file: clean(w.file, 120), action: w.action === 'created' ? 'created' : 'updated' }));
      console.log(`[VoiceBeta] soul (${clean(message.mode, 8)}) ${status}${message.error ? ` (${clean(message.error, 40)}${message.detail ? `: ${clean(message.detail, 200)}` : ''})` : ''} — ${Number(message.reads) || 0} read, ${writes.length} written, ${Math.round((Number(message.ms) || 0) / 100) / 10} s`);
      this._sendSoul({
        run,
        kind,
        status,
        error: clean(message.error, 40),
        detail: clean(message.detail, 300),
        text: typeof message.text === 'string' ? message.text.slice(0, MAX_SOUL_TEXT_CHARS) : '',
        writes,
        reads: Number(message.reads) || 0,
        ms: Number(message.ms) || 0,
        model: clean(message.model, 80),
        ...(Number.isFinite(message.cost_usd) ? { costUsd: Number(message.cost_usd) } : null),
      });
      this._idleAfterVisual();
    }
  }

  _sendSoul(event) {
    try {
      const win = this.mainWindow;
      if (win && !win.isDestroyed()) win.webContents.send('voice-beta:soul', event);
    } catch { /* window ja chuki */ }
  }

  /** Engine band ho gaya: chalti sochein renderer mein "atki" na rahein. */
  _failOpenSouls() {
    for (const run of this._soulRuns) {
      this._sendSoul({ run, kind: 'done', status: 'failed', error: 'engine_stopped', detail: '', text: '', writes: [], reads: 0, ms: 0, model: '' });
    }
    this._soulRuns.clear();
  }
}

module.exports = { WorldPart };
