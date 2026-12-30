'use strict';
// Written from docs/cleanroom/voice-beta.md section 8 (clean-room, 24 Dec 2026).
//
// The work desk: typed tasks the brain runs in the engine, their steps and reports, stop and status,
// background tasks (the Task panel) and their commands, and interrupting work. Also the route,
// payload and stop helpers that the Visual Hub, "Your world" and the soul share with the desk.
// Mixed into VoiceBetaManager (../voice-beta-manager.js): `this` is the manager.

const crypto = require('crypto');
const vb = require('./shared');

const { clean } = vb;
const TASKS_KEPT = 60;
const STOP_ON_EMERGENCY = new Set(['queued', 'running', 'paused', 'needs_input', 'interrupted']);
const ACCOUNT_PROBLEM = /auth|billing|401|402|403|sign.?in|plan/i;
const DONE_STATES = ['completed', 'failed', 'stopped'];

const plain = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const live = (mgr) => mgr.state === 'ready' && Boolean(mgr.child);
const okId = (pattern, id) => typeof id === 'string' && pattern.test(id);
const jobsOf = (list) => (Array.isArray(list) ? list.map((j) => clean(j, 160)).filter(Boolean) : []);
const no = (code, message) => (message ? { ok: false, code, message } : { ok: false, code });

class WorkPart {
  /** POST a stop to the engine: `{ok: true, stopped}`; an engine that is off or fails stopped nothing. */
  async _stopOnEngine(route, body) {
    if (!live(this)) return { ok: true, stopped: false };
    let stopped = false;
    try {
      const reply = await this._request('POST', route, body);
      stopped = Boolean(reply && reply.data && reply.data.stopped);
    } catch { stopped = false; }
    return { ok: true, stopped };
  }

  interruptWork() {
    this._overlayEvent({ event: 'pointer_clear' });
    // The conversation is being stopped from here (the lock, sign-out): the questions asked for the tools
    // the page runs are answered no. Questions asked through an engine call go with their own turn's stop.
    try { this._declineAsksOf?.('page'); } catch { /* the stop itself goes on */ }
    return this._stopOnEngine('/beta/interrupt');
  }

  _workRoute(config) {
    if (this._mode(config) === 'cloud') return { ok: true, mode: 'cloud' };
    const brain = this._provider(config);
    if (!this._acts(config, brain)) return no('brain_not_claude');
    if (!this._brainKey(config, brain)) return no(`${brain}_key_missing`);
    return { ok: true, mode: 'custom', provider: brain };
  }

  /** A cloud session for background jobs; only successes are reused, for a few minutes. */
  async _workCloudSession(config) {
    const reuse = this._workCloud;
    if (reuse && Date.now() - reuse.at < vb.WORK_CLOUD_TTL_MS) return { ok: true, cloud: reuse.cloud };
    const fresh = await this._openCloudSession(config);
    this._workCloud = fresh && fresh.ok ? { cloud: fresh.cloud, at: Date.now() } : null;
    return fresh;
  }

  /**
   * The cloud part of a background job's route (desk, Visual Hub, briefs, soul): nothing on own keys;
   * in cloud mode a session whose brain can act (Claude), else a refusal.
   */
  async _jobCloud(config, route) {
    if (route.mode !== 'cloud') return { ok: true, cloud: null };
    const session = await this._workCloudSession(config);
    if (!session || !session.ok) return no(session?.code || 'cloud_unavailable', session?.message);
    if (session.cloud?.brain_provider !== 'anthropic') return no('cloud_no_agent');
    return { ok: true, cloud: session.cloud };
  }

  /** A background job's engine payload: no character, no memory; the Gemini key only for a Gemini brain. */
  _jobPayload(config, cloud) {
    const out = this._enginePayload(config, null, cloud, null);
    if (out && out.keys) {
      const keepLive = out.brain?.provider === 'gemini';
      out.keys = Object.assign({}, out.keys, { gemini_backup: '', gemini: keepLive ? out.keys.gemini : '' });
    }
    return out;
  }

  async workWarm() {
    this._classicLive = true;
    this._memoryUserActive();
    try {
      const settings = this._read();
      const route = this._workRoute(settings);
      if (!route.ok) return { ok: true, warmed: false, code: route.code };
      this._cancelIdleStop();
      await this._ensureEngine();
      if (route.mode !== 'cloud') return { ok: true, warmed: true };
      const session = await this._workCloudSession(settings);
      if (session && session.ok) return { ok: true, warmed: true };
      return { ok: true, warmed: true, cloud: false, code: session?.code || 'cloud_unavailable' };
    } catch (problem) {
      return no(problem?.code || 'engine_failed');
    }
  }

  workIdle() {
    this._classicLive = false;
    const idleEngine = this.child && !this._session;
    if (idleEngine) this._scheduleIdleStop(vb.WORK_KEEP_WARM_MS);
    return { ok: true };
  }

  async workTask({ desk, task, text, userName, intent } = {}) {
    const said = clean(text, vb.MAX_WORK_TEXT_CHARS);
    if (!okId(vb.WORK_ID, desk) || !said) return no('bad_request');
    this._memoryUserActive();
    const turn = okId(vb.WORK_ID, task) ? task : 'task-' + crypto.randomBytes(5).toString('hex');
    try {
      const settings = this._read();
      const route = this._workRoute(settings);
      if (!route.ok) return route;
      this._cancelIdleStop();
      await this._ensureEngine();
      const opened = await this._jobCloud(settings, route);
      if (!opened.ok) return opened;
      const engineConfig = this._jobPayload(settings, opened.cloud);
      engineConfig.agent = { user_name: clean(userName, 60) };
      const request = { turn_id: turn, intent: vb.WORK_INTENTS.has(intent) ? intent : 'task', config: engineConfig };
      Object.assign(request, { text: said, task: turn, desk });
      const reply = await this._sendWorkTask(request);
      const body = plain(reply && reply.data);
      if (!reply || reply.status !== 200 || !body.ok) return { ok: false, code: body.code || 'work_rejected', message: body.message || '' };
      const accepted = String(body.task || turn);
      this._workTasks.set(accepted, desk);
      const answer = { ok: true, task: accepted, joined: Boolean(body.joined) };
      if (body.duplicate || body.repeat) answer.duplicate = true;
      return answer;
    } catch (problem) {
      return { ok: false, code: problem?.code || 'engine_failed', message: problem?.message || String(problem) };
    }
  }

  /** Sends the task; a lost engine is started again and gets the very same request (one turn id runs once). */
  async _sendWorkTask(request) {
    try {
      return await this._request('POST', '/work/task', request);
    } catch (problem) {
      if (problem?.code !== 'engine_unreachable') throw problem;
    }
    await this._ensureEngine();
    return this._request('POST', '/work/task', request);
  }

  workStop({ desk } = {}) {
    if (!okId(vb.WORK_ID, desk)) return Promise.resolve(no('bad_request'));
    return this._stopOnEngine('/work/stop', { desk });
  }

  async workStatus({ desk } = {}) {
    if (!okId(vb.WORK_ID, desk)) return no('bad_request');
    const nothing = { ok: true, open: false, busy: false, task: '', steps: 0, jobs: [] };
    if (!live(this)) return nothing;
    let body;
    try {
      body = plain((await this._request('POST', '/work/status', { desk })).data);
    } catch {
      return nothing;
    }
    const status = { ok: true, jobs: jobsOf(body.jobs), steps: Number(body.steps) || 0, task: clean(body.task, 200) };
    Object.assign(status, { open: Boolean(body.open), busy: Boolean(body.busy) });
    if (body.starting) status.starting = true;
    if (body.stopping) status.stopping = true;
    return status;
  }

  /** Engine event `work` → `voice-beta:work`. Logs carry ids and status only, never task words. */
  _onWork(message) {
    const evt = plain(message);
    if (!vb.WORK_EVENT_KINDS.has(evt.kind) || !okId(vb.WORK_ID, evt.desk) || !okId(vb.WORK_ID, evt.task)) return;
    const out = { desk: evt.desk, task: evt.task, kind: evt.kind };
    const cid = vb.cidOf(evt);
    if (cid) out.cid = cid;
    const origin = vb.WORK_ORIGINS.has(evt.origin) ? evt.origin : 'task';
    switch (evt.kind) {
      case 'started':
        this._workTasks.set(evt.task, evt.desk);
        out.origin = origin;
        if (origin === 'followup') out.text = clean(evt.text, 300);
        console.log(`[VoiceBeta] desk ${evt.desk}: task ${evt.task} began${cid ? ` [${cid}]` : ''}`);
        break;
      case 'step':
        // The tool's name only: its arguments stay in the engine.
        Object.assign(out, { step: Number(evt.step) || 0, tool: clean(evt.tool, 80), label: clean(evt.label, 160) });
        break;
      case 'step_failed':
        Object.assign(out, { step: Number(evt.step) || 0, output: clean(evt.output, 400) });
        break;
      case 'job':
        Object.assign(out, { running: Number(evt.running) || 0, label: clean(evt.label, 160), status: clean(evt.status, 20) });
        break;
      default:
        this._workDone(evt, out, origin);
    }
    this._sendWork(out);
  }

  _workDone(evt, out, origin) {
    this._workTasks.delete(evt.task);
    if (evt.status === 'failed' && ACCOUNT_PROBLEM.test([evt.error_kind ?? '', evt.error ?? ''].join(' '))) this._workCloud = null;
    out.origin = origin;
    out.status = DONE_STATES.includes(evt.status) ? evt.status : 'failed';
    out.report = clean(evt.report, 6000);
    out.steps = Number(evt.steps) || 0;
    out.jobs = jobsOf(evt.jobs);
    const error = clean(evt.error, 600);
    const kind = clean(evt.error_kind, 40);
    if (error) out.error = error;
    if (kind) out.errorKind = kind;
    if (error) {
      // The model behind Jarvis Cloud is never named to the page; own keys may say which brain failed.
      try {
        const settings = this._read();
        if (this._mode(settings) !== 'cloud') out.provider = this._provider(settings);
      } catch { /* left out */ }
    }
    console.log(`[VoiceBeta] desk ${evt.desk}: task ${evt.task} ended ${out.status}`);
  }

  /** Engine event `task`: a background task changed. */
  _onTask(message) {
    const summary = vb.taskSummary(message && message.task, { self: this._selfOn?.() === true });
    if (!summary) return;
    const known = this._tasks.get(summary.id);
    if (!known || known.status !== summary.status) {
      const cid = vb.cidOf(message);
      console.log(`[VoiceBeta] background task ${summary.id} is ${summary.status}${cid ? ` [${cid}]` : ''}`);
    }
    this._keepTask(summary);
    this._sendToWindow('voice-beta:task', summary);
    if (typeof this._onTaskHook !== 'function') return;
    try { this._onTaskHook(summary); } catch { /* the hook is optional */ }
  }

  /** Newest last; the oldest goes once more than TASKS_KEPT are known. */
  _keepTask(summary) {
    this._tasks.delete(summary.id);
    this._tasks.set(summary.id, summary);
    for (const oldest of this._tasks.keys()) {
      if (this._tasks.size <= TASKS_KEPT) break;
      this._tasks.delete(oldest);
    }
  }

  /** The engine went away: the hook hears every open task as stopped (the stored list is unchanged). */
  _endOpenTasks() {
    const hook = this._onTaskHook;
    if (typeof hook !== 'function') return;
    const open = Array.from(this._tasks.values()).filter((t) => vb.TASK_OPEN.has(t.status));
    for (const task of open) {
      try { hook({ ...task, status: 'stopped', reason: 'engine_stopped' }); } catch { /* optional */ }
    }
  }

  /** The emergency stop's share: workflows and workspace tasks stop; other background tasks go on. */
  async stopWorkspaceTasks() {
    const stopped = [];
    try {
      const listed = await this.tasksCommand({ action: 'list' });
      const all = Array.isArray(listed?.tasks) ? listed.tasks : Array.from(this._tasks.values());
      const targets = all.filter((t) => t && STOP_ON_EMERGENCY.has(t.status) && (t.agent === 'workflow' || t.workspaceId));
      for (const { id } of targets) {
        const said = await this.tasksCommand({ action: 'stop', id });
        if (said?.ok) stopped.push(id);
      }
    } catch { /* report what stopped so far */ }
    return { ok: true, stopped };
  }

  async tasksCommand(args = {}) {
    const given = plain(args);
    const action = String(given.action ?? '').toLowerCase();
    if (!vb.TASK_ACTIONS.has(action)) return no('bad_request');
    const listing = action === 'list';
    if (!listing && !okId(vb.TASK_ID, given.id)) return no('bad_request');
    const self = this._selfOn?.() === true;
    if (!live(this)) {
      if (!listing) return no('engine_off');
      const copies = Array.from(this._tasks.values(), (t) => (self ? { ...t } : vb.plainTask({ ...t })));
      return { ok: true, offline: true, tasks: copies };
    }
    const command = listing ? { action } : { action, id: given.id };
    if (action === 'steer') command.note = clean(given.note, 2000);
    if (action === 'priority') command.priority = ['high', 'normal', 'low'].includes(given.priority) ? given.priority : 'normal';
    let body;
    try {
      body = plain((await this._request('POST', '/tasks/command', command)).data);
    } catch (problem) {
      return { ok: false, code: 'engine_error', message: clean(problem?.message, 200) };
    }
    if (Array.isArray(body.tasks)) {
      const tasks = body.tasks.map((t) => vb.taskSummary(t, { self })).filter(Boolean);
      tasks.forEach((t) => this._keepTask(t));
      return { ok: Boolean(body.ok), tasks };
    }
    const one = vb.taskSummary(body.task, { self });
    if (one) this._keepTask(one);
    return { ok: Boolean(body.ok), message: clean(body.message || body.error, 300), task: one };
  }

  _sendWork(event) {
    this._sendToWindow('voice-beta:work', event);
  }

  _failOpenWork(reason) {
    const open = Array.from(this._workTasks);
    this._workTasks.clear();
    for (const [task, desk] of open) {
      this._sendWork({ kind: 'done', desk, task, status: 'failed', origin: 'task', error: reason, report: '', jobs: [], steps: 0 });
    }
  }
}

module.exports = { WorkPart };
