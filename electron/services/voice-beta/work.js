'use strict';
// Work desks and background tasks: start, stop, status, and the engine's work / task events.
// Part of VoiceBetaManager (../voice-beta-manager.js): these methods are copied onto its prototype there,
// as if written in the class; `this` is the manager.

const crypto = require('crypto');
const {
  MAX_WORK_TEXT_CHARS,
  TASK_ACTIONS,
  TASK_ID,
  TASK_OPEN,
  WORK_CLOUD_TTL_MS,
  WORK_EVENT_KINDS,
  WORK_ID,
  WORK_INTENTS,
  WORK_KEEP_WARM_MS,
  WORK_ORIGINS,
  cidOf,
  clean,
  taskSummary,
  plainTask,
} = require('./shared');

class WorkPart {
  /** Chalta kaam roko (HUD ka Esc). Baat-cheet chalti rehti hai. */
  async interruptWork() {
    // "Roko" (HUD ka Esc, Jarvis ka lock): "show me how" ki ring bhi hat jaye.
    this._overlayEvent({ event: 'pointer_clear' });
    if (!this.child || this.state !== 'ready') return { ok: true, stopped: false };
    try {
      const result = await this._request('POST', '/beta/interrupt');
      return { ok: true, stopped: Boolean(result.data?.stopped) };
    } catch {
      return { ok: true, stopped: false };
    }
  }

  // ── Classic voice ka kaam (engine work.py — wohi Claude Agent SDK dimagh) ──

  /**
   * Classic ka kaam kis raaste par chalega, ya kyun nahi chal sakta. Kaam Claude
   * Code harness karta hai: Jarvis Cloud, apni Anthropic key, OpenRouter par Claude
   * ka model, ya muft Gemini key (engine ka pul — gemini_relay.py).
   */
  _workRoute(config) {
    const mode = this._mode(config);
    if (mode === 'cloud') return { ok: true, mode };
    const provider = this._provider(config);
    if (!this._acts(config, provider)) return { ok: false, code: 'brain_not_claude' };
    if (!this._brainKey(config, provider)) return { ok: false, code: `${provider}_key_missing` };
    return { ok: true, mode, provider };
  }

  /**
   * Kaam ke liye Cloud gateway ka jawab (plan chalta hai? dimagh ka model?) — taaza
   * ho to yaad se (WORK_CLOUD_TTL_MS). Sirf kamyab jawab yaad rehta hai: "plan nahi"
   * / "hadd bhar gayi" har dafa gateway se taaza.
   */
  async _workCloudSession(config) {
    const cached = this._workCloud;
    if (cached && Date.now() - cached.at < WORK_CLOUD_TTL_MS) return { ok: true, cloud: cached.cloud };
    const opened = await this._openCloudSession(config);
    this._workCloud = opened.ok ? { at: Date.now(), cloud: opened.cloud } : null;
    return opened;
  }

  /**
   * Classic (Gemini Live) ki baat-cheet judi: engine abhi se garam — pehla PC ka kaam
   * ~1 s mein shuru (pehle thanda engine ~10 s + gateway ~3 s leta tha, aur user is
   * khamoshi mein "karo" keh kar wohi kaam dobara bhejwa deta tha). Kaam ka raasta hi
   * na ho (Claude ki chabi / Cloud nahi) to kuch nahi uthta. Kabhi throw nahi karta.
   */
  async workWarm() {
    this._classicLive = true;
    this._memoryUserActive();
    const config = this._read();
    const route = this._workRoute(config);
    if (!route.ok) return { ok: true, warmed: false, code: route.code };
    this._cancelIdleStop();
    try {
      await this._ensureEngine();
      if (route.mode === 'cloud') {
        const opened = await this._workCloudSession(config);
        if (!opened.ok) return { ok: true, warmed: true, cloud: false, code: opened.code };
      }
      return { ok: true, warmed: true };
    } catch (err) {
      return { ok: false, code: err?.code || 'engine_failed' };
    }
  }

  /**
   * Classic ki baat-cheet band: thori der (WORK_KEEP_WARM_MS) baad engine bhi band —
   * magar New voice chal rahi ho ya koi kaam chal raha ho to nahi.
   */
  workIdle() {
    this._classicLive = false;
    if (this.child && !this._session) this._scheduleIdleStop(WORK_KEEP_WARM_MS);
    return { ok: true };
  }

  /**
   * Gemini Live (Classic) ka `agent_task`: kaam engine ke dimagh ko. Foran lautta
   * hai ("shuru hua" / "chalte kaam mein gaya" / "dohraya — kuch naya nahi"); qadam
   * aur report `voice-beta:work` par aate hain. Kabhi throw nahi karta.
   *
   * @returns {Promise<{ok: true, task: string, joined: boolean, duplicate?: boolean} | {ok: false, code: string, message?: string}>}
   */
  async workTask({ desk, task, text, userName, intent } = {}) {
    const deskId = String(desk || '');
    const body = clean(text, MAX_WORK_TEXT_CHARS);
    if (!WORK_ID.test(deskId) || !body) return { ok: false, code: 'bad_request' };
    this._memoryUserActive();
    const taskId = WORK_ID.test(String(task || '')) ? String(task) : `task-${crypto.randomBytes(5).toString('hex')}`;
    const config = this._read();
    const route = this._workRoute(config);
    if (!route.ok) return route;
    this._cancelIdleStop();
    try {
      await this._ensureEngine();
      let cloud = null;
      if (route.mode === 'cloud') {
        const opened = await this._workCloudSession(config);
        if (!opened.ok) return { ok: false, code: opened.code, message: opened.message || '' };
        // Purana gateway jo dimagh Claude nahi deta: wahan kaam nahi hota (sirf baat).
        if (opened.cloud.brain_provider !== 'anthropic') return { ok: false, code: 'cloud_no_agent' };
        cloud = opened.cloud;
      }
      // Wohi config jo New ko jata hai — magar kirdar / yaadash ke baghair, aur
      // Gemini ki chabi bhi nahi (kaam ko us ki zaroorat nahi) — siwaye jab dimagh
      // khud Gemini ho: tab wohi chabi kaam karti hai.
      const payload = this._enginePayload(config, null, cloud, null);
      if (payload.keys) {
        const brainIsGemini = payload.brain?.provider === 'gemini';
        payload.keys = { ...payload.keys, gemini: brainIsGemini ? payload.keys.gemini : '', gemini_backup: '' };
      }
      payload.agent = { user_name: clean(userName, 60) };
      // Gemini ka kaun sa tool: naya kaam / chalte kaam mein tabdeeli / roka hua kaam wapas.
      const kind = WORK_INTENTS.has(intent) ? intent : 'task';
      // Plan F9: the task id doubles as the turn id. When the answer is lost on the way (the engine
      // was unreachable), the same request is sent once more; the engine runs it only once.
      const request = { desk: deskId, task: taskId, text: body, config: payload, intent: kind, turn_id: taskId };
      let res;
      try {
        res = await this._request('POST', '/work/task', request);
      } catch (err) {
        if (err?.code !== 'engine_unreachable') throw err;
        await this._ensureEngine();
        res = await this._request('POST', '/work/task', request);
      }
      if (res.status !== 200 || !res.data?.ok) {
        return { ok: false, code: res.data?.code || 'work_rejected', message: res.data?.message || '' };
      }
      const started = String(res.data.task || taskId);
      this._workTasks.set(started, deskId);
      // Naya (ya garam) engine: use pata ho ke mouse abhi kis ke paas hai.
      await this._pushMouse();
      return { ok: true, task: started, joined: Boolean(res.data.joined), ...(res.data.duplicate || res.data.repeat ? { duplicate: true } : null) };
    } catch (err) {
      return { ok: false, code: err?.code || 'engine_failed', message: err?.message || String(err) };
    }
  }

  /** Classic ka chalta kaam roko (dimagh zinda rehta hai). */
  async workStop({ desk } = {}) {
    const deskId = String(desk || '');
    if (!WORK_ID.test(deskId)) return { ok: false, code: 'bad_request' };
    if (!this.child || this.state !== 'ready') return { ok: true, stopped: false };
    try {
      const res = await this._request('POST', '/work/stop', { desk: deskId });
      return { ok: true, stopped: Boolean(res.data?.stopped) };
    } catch {
      return { ok: true, stopped: false };
    }
  }

  /** Classic ki baat-cheet khatam aur koi kaam nahi chal raha: dimagh (Claude Code ka process) band. */
  async workClose({ desk } = {}) {
    const deskId = String(desk || '');
    if (!WORK_ID.test(deskId)) return { ok: false, code: 'bad_request' };
    if (!this.child || this.state !== 'ready') return { ok: true, closed: false };
    try {
      const res = await this._request('POST', '/work/close', { desk: deskId });
      return { ok: true, closed: Boolean(res.data?.closed) };
    } catch {
      return { ok: true, closed: false };
    }
  }

  /** Classic ka kaam kahan tak pohncha (Gemini ka `agent_task_status`). */
  async workStatus({ desk } = {}) {
    const deskId = String(desk || '');
    if (!WORK_ID.test(deskId)) return { ok: false, code: 'bad_request' };
    if (!this.child || this.state !== 'ready') return { ok: true, open: false, busy: false, task: '', steps: 0, jobs: [] };
    try {
      const res = await this._request('POST', '/work/status', { desk: deskId });
      const data = res.data || {};
      return {
        ok: true,
        open: Boolean(data.open),
        busy: Boolean(data.busy),
        task: String(data.task || ''),
        steps: Number(data.steps) || 0,
        jobs: Array.isArray(data.jobs) ? data.jobs.map((job) => clean(job, 160)).filter(Boolean) : [],
        ...(data.starting ? { starting: true } : null),
        ...(data.stopping ? { stopping: true } : null),
      };
    } catch {
      return { ok: true, open: false, busy: false, task: '', steps: 0, jobs: [] };
    }
  }

  /** Engine ki "work" khabar (stdout) — saaf kar ke renderer ko. */
  _onWork(message) {
    const kind = String(message.kind || '');
    if (!WORK_EVENT_KINDS.has(kind)) return;
    const desk = String(message.desk || '');
    const task = String(message.task || '');
    if (!WORK_ID.test(desk) || !WORK_ID.test(task)) return;
    const event = { desk, task, kind };
    const cid = cidOf(message);
    if (cid) event.cid = cid;
    if (kind === 'started' || kind === 'done') {
      console.log(`[VoiceBeta] work ${kind} desk=${desk} task=${task}${kind === 'done' ? ` status=${clean(message.status, 20)}` : ''}${cid ? ` cid=${cid}` : ''}`);
    }
    if (kind === 'started') {
      this._workTasks.set(task, desk);
      event.origin = WORK_ORIGINS.has(message.origin) ? message.origin : 'task';
      // "followup": kaam ke aakhir mein joda hukm — Gemini ko batana hai ke kis baat ka jawab hai.
      if (event.origin === 'followup') event.text = clean(message.text, 300);
    } else if (kind === 'step') {
      event.step = Number(message.step) || 0;
      // The tool's name only (no arguments): the page lights its Screen flag for a screen tool.
      event.tool = clean(message.tool, 80);
      event.label = clean(message.label, 160);
    } else if (kind === 'step_failed') {
      event.step = Number(message.step) || 0;
      event.output = clean(message.output, 400);
    } else if (kind === 'job') {
      event.status = clean(message.status, 20);
      event.label = clean(message.label, 160);
      event.running = Number(message.running) || 0;
    } else if (kind === 'done') {
      this._workTasks.delete(task);
      event.origin = WORK_ORIGINS.has(message.origin) ? message.origin : 'task';
      // Cloud ne chabi / plan par roka: yaad wala gateway jawab purana — agla kaam taaza poochhe.
      if (message.status === 'failed' && /auth|billing|401|402|403|sign.?in|plan/i.test(`${message.error_kind || ''} ${message.error || ''}`)) {
        this._workCloud = null;
      }
      event.status = ['completed', 'failed', 'stopped'].includes(message.status) ? message.status : 'failed';
      event.report = clean(message.report, 6000);
      event.steps = Number(message.steps) || 0;
      event.jobs = Array.isArray(message.jobs) ? message.jobs.map((job) => clean(job, 160)).filter(Boolean) : [];
      if (message.error) event.error = clean(message.error, 600);
      if (message.error_kind) event.errorKind = clean(message.error_kind, 40);
      // Apni keys par kaam kis dimagh par tha — renderer ka card (ApiIssueModal) sahi
      // provider ka naam aur hal dikhaye. Cloud par nahi (wahan andar ka naam raaz hai).
      if (message.error) {
        try {
          const config = this._read();
          if (this._mode(config) === 'custom') event.provider = this._provider(config);
        } catch { /* config na parhi ja saki: card provider ke baghair */ }
      }
    }
    this._sendWork(event);
  }

  /** Background task changed in the engine (tasks/): keep the latest copy and tell the Task panel. */
  _onTask(message) {
    const task = taskSummary(message.task, { self: this._selfOn?.() === true });
    if (!task) return;
    const before = this._tasks.get(task.id);
    if (!before || before.status !== task.status) {
      const cid = cidOf(message);
      console.log(`[VoiceBeta] task ${task.id} ${task.status}${cid ? ` cid=${cid}` : ''}`);
    }
    this._tasks.set(task.id, task);
    if (this._tasks.size > 60) this._tasks.delete(this._tasks.keys().next().value);
    this._sendToWindow('voice-beta:task', task);
    try { this._onTaskHook?.(task); } catch { /* phone is optional */ }
  }

  /**
   * The engine is gone, so none of its background tasks is running now: the phone's task card is
   * told so through the same hook, or it would go on showing them as live. The Task panel's copy
   * (`_tasks`) is left as it is — the engine keeps these tasks on disk and takes them up again at
   * its next start (tasks/runner.py), and reports them again then.
   */
  _endOpenTasks() {
    if (!this._onTaskHook) return;
    for (const task of this._tasks.values()) {
      if (!TASK_OPEN.has(task.status)) continue;
      try { this._onTaskHook({ ...task, status: 'stopped', reason: 'engine_stopped' }); } catch { /* phone is optional */ }
    }
  }

  /**
   * Phase G/H stop target (meant for emergency-stop.js `addStopHook('workspace-tasks', ...)`): every
   * open workflow and every open task linked to a workspace is stopped in the engine, which lets go of
   * their workspace / browser tab locks as they stop (jarvis_voice/tasks/coordinator.py). Background
   * research tasks without a workspace are left alone. Never throws; answers { ok, stopped: [ids] }.
   */
  async stopWorkspaceTasks() {
    const stopped = [];
    const open = new Set(['queued', 'running', 'paused', 'needs_input', 'interrupted']);
    let tasks = [...this._tasks.values()];
    try {
      const listed = await this.tasksCommand({ action: 'list' });
      if (listed && Array.isArray(listed.tasks)) tasks = listed.tasks;
    } catch { /* the copy kept here is used */ }
    for (const task of tasks) {
      if (!task || !open.has(task.status) || !(task.agent === 'workflow' || task.workspaceId)) continue;
      try {
        const res = await this.tasksCommand({ action: 'stop', id: task.id });
        if (res && res.ok) stopped.push(task.id);
      } catch { /* the next one is still stopped */ }
    }
    return { ok: true, stopped };
  }

  /** The Task panel's commands: list / get / pause / resume / cancel / stop / wrap_up / steer / priority. */
  async tasksCommand(args = {}) {
    const action = String(args?.action || '').toLowerCase();
    if (!TASK_ACTIONS.has(action)) return { ok: false, code: 'bad_request' };
    const id = String(args?.id || '');
    if (action !== 'list' && !TASK_ID.test(id)) return { ok: false, code: 'bad_request' };
    if (!this.child || this.state !== 'ready') {
      // A copy kept from while self-awareness was on loses its extra fields once it is off (taskSummary).
      return action === 'list' ? { ok: true, offline: true, tasks: [...this._tasks.values()].map((t) => (this._selfOn?.() === true ? t : plainTask(t))) } : { ok: false, code: 'engine_off' };
    }
    const body = { action, ...(id ? { id } : null) };
    if (action === 'steer') body.note = clean(args?.note, 2000);
    if (action === 'priority') body.priority = ['low', 'normal', 'high'].includes(args?.priority) ? args.priority : 'normal';
    try {
      const res = await this._request('POST', '/tasks/command', body);
      const data = res.data || {};
      if (Array.isArray(data.tasks)) {
        const tasks = data.tasks.map((t) => taskSummary(t, { self: this._selfOn?.() === true })).filter(Boolean);
        for (const task of tasks) this._tasks.set(task.id, task);
        return { ok: Boolean(data.ok), tasks };
      }
      const task = taskSummary(data.task, { self: this._selfOn?.() === true });
      if (task) this._tasks.set(task.id, task);
      return { ok: Boolean(data.ok), message: clean(data.message || data.error, 300), task };
    } catch (err) {
      return { ok: false, code: 'engine_error', message: clean(err?.message, 200) };
    }
  }

  _sendWork(event) {
    try {
      const win = this.mainWindow;
      if (win && !win.isDestroyed()) win.webContents.send('voice-beta:work', event);
    } catch { /* window ja chuki */ }
  }

  /** Engine band ho gaya: chalte kaam renderer mein "atke" na rahein. */
  _failOpenWork(reason) {
    for (const [task, desk] of this._workTasks) {
      this._sendWork({ desk, task, kind: 'done', origin: 'task', status: 'failed', report: '', steps: 0, jobs: [], error: reason });
    }
    this._workTasks.clear();
  }
}

module.exports = { WorkPart };
