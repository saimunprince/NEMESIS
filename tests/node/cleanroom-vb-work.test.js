'use strict';
// Clean-room black-box tests for electron/services/voice-beta/work.js (docs/cleanroom/voice-beta.md, section 8).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');
const { WorkPart } = require('../../electron/services/voice-beta/work');

const dirs = [];
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
const fakeKey = (tag) => ['test', tag, 'k3y', '0000'].join('-');

function manager({ ready = true, answer, ...opts } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-cr-vb-work-'));
  dirs.push(dir);
  const mgr = new VoiceBetaManager({ userDataDir: dir, ...opts });
  const calls = [];
  const sent = [];
  const overlay = [];
  mgr.setWindow({ isDestroyed: () => false, webContents: { send: (channel, payload) => sent.push({ channel, payload }) } });
  mgr.setOverlay({ event: (e) => overlay.push(e) });
  mgr._ensureEngine = async () => { calls.push(['ensure']); };
  mgr._cancelIdleStop = () => {};
  mgr._scheduleIdleStop = (ms) => calls.push(['idle', ms]);
  mgr._memoryUserActive = () => calls.push(['active']);
  mgr._request = async (method, route, body) => {
    calls.push([method, route, body]);
    return answer ? answer(route, body) : { status: 200, data: { ok: true } };
  };
  if (ready) { mgr.child = {}; mgr.state = 'ready'; }
  return { mgr, calls, sent, overlay };
}
const quietly = async (fn) => {
  const { log, warn } = console;
  console.log = () => {}; console.warn = () => {};
  try { return await fn(); } finally { console.log = log; console.warn = warn; }
};
const workSent = (sent) => sent.filter((s) => s.channel === 'voice-beta:work').map((s) => s.payload);

test('exports', () => assert.equal(typeof WorkPart, 'function'));

test('_workRoute', () => {
  const { mgr } = manager();
  let cfg = mgr._read();
  assert.deepEqual(mgr._workRoute(cfg), { ok: false, code: 'gemini_key_missing' });
  mgr.saveConfig({ provider: 'openrouter', keys: { openrouter: fakeKey('or') }, models: { openrouter: 'anthropic/claude-haiku-5.5' } });
  assert.deepEqual(mgr._workRoute(mgr._read()), { ok: true, mode: 'custom', provider: 'openrouter' });
  mgr.saveConfig({ mode: 'cloud' });
  assert.deepEqual(mgr._workRoute(mgr._read()), { ok: true, mode: 'cloud' });
});

test('_workCloudSession caches successes only', async () => {
  const { mgr } = manager();
  let n = 0; let ok = false;
  mgr._openCloudSession = async () => { n += 1; return ok ? { ok: true, cloud: { brain_provider: 'anthropic' } } : { ok: false, code: 'cloud_no_plan' }; };
  assert.deepEqual(await mgr._workCloudSession({}), { ok: false, code: 'cloud_no_plan' });
  await mgr._workCloudSession({});
  assert.equal(n, 2);
  ok = true;
  await mgr._workCloudSession({});
  const again = await mgr._workCloudSession({});
  assert.equal(n, 3);
  assert.deepEqual(again, { ok: true, cloud: { brain_provider: 'anthropic' } });
});

test('interruptWork', async () => {
  const off = manager({ ready: false });
  assert.deepEqual(await off.mgr.interruptWork(), { ok: true, stopped: false });
  assert.deepEqual(off.overlay, [{ event: 'pointer_clear' }]);
  const { mgr, calls } = manager({ answer: () => ({ status: 200, data: { stopped: 1 } }) });
  assert.deepEqual(await mgr.interruptWork(), { ok: true, stopped: true });
  assert.deepEqual(calls.at(-1).slice(0, 2), ['POST', '/beta/interrupt']);
  mgr._request = async () => { throw new Error('x'); };
  assert.deepEqual(await mgr.interruptWork(), { ok: true, stopped: false });
});

test('workWarm and workIdle', async () => {
  const { mgr, calls } = manager();
  assert.deepEqual(await mgr.workWarm(), { ok: true, warmed: false, code: 'gemini_key_missing' });
  assert.equal(mgr._classicLive, true);
  mgr.saveConfig({ keys: { gemini: fakeKey('g') } });
  assert.deepEqual(await mgr.workWarm(), { ok: true, warmed: true });
  mgr.saveConfig({ mode: 'cloud' });
  mgr._openCloudSession = async () => ({ ok: false, code: 'cloud_signin' });
  assert.deepEqual(await mgr.workWarm(), { ok: true, warmed: true, cloud: false, code: 'cloud_signin' });
  mgr._ensureEngine = async () => { throw Object.assign(new Error('x'), { code: 'runtime_missing' }); };
  assert.deepEqual(await mgr.workWarm(), { ok: false, code: 'runtime_missing' });
  assert.deepEqual(mgr.workIdle(), { ok: true });
  assert.equal(mgr._classicLive, false);
  assert.deepEqual(calls.at(-1), ['idle', 10 * 60 * 1000]);
});

test('workTask: validation and route refusal', async () => {
  const { mgr, calls } = manager();
  assert.deepEqual(await mgr.workTask({ desk: 'bad desk', text: 'x' }), { ok: false, code: 'bad_request' });
  assert.deepEqual(await mgr.workTask({ desk: 'd1', text: '   ' }), { ok: false, code: 'bad_request' });
  assert.deepEqual(await mgr.workTask({ desk: 'd1', text: 'do it' }), { ok: false, code: 'gemini_key_missing' });
  assert.ok(!calls.some((c) => c[1] === '/work/task'));
});

test('workTask: request shape, no Gemini key for a non-Gemini brain, desk remembered', async () => {
  const { mgr, calls } = manager({ answer: () => ({ status: 200, data: { ok: true, task: 'task-x', joined: 1, repeat: true } }) });
  mgr.saveConfig({ provider: 'anthropic', keys: { anthropic: fakeKey('a'), gemini: fakeKey('g') } });
  const out = await mgr.workTask({ desk: 'd1', text: ' write a note ', userName: 'Ana', intent: 'weird' });
  assert.deepEqual(out, { ok: true, task: 'task-x', joined: true, duplicate: true });
  const req = calls.find((c) => c[1] === '/work/task')[2];
  assert.equal(req.desk, 'd1');
  assert.equal(req.text, 'write a note');
  assert.equal(req.intent, 'task');
  assert.match(req.task, /^task-[0-9a-f]{10}$/);
  assert.equal(req.turn_id, req.task);
  assert.deepEqual(req.config.agent, { user_name: 'Ana' });
  assert.equal(req.config.keys.gemini, '');
  assert.equal(req.config.keys.gemini_backup, '');
  assert.equal(mgr._workTasks.get('task-x'), 'd1');
});

test('workTask: Gemini brain keeps its key; given task id and update intent pass through', async () => {
  const key = fakeKey('g');
  const { mgr, calls } = manager({ getAppGeminiKey: () => key });
  await mgr.workTask({ desk: 'd1', task: 'mytask', text: 'go', intent: 'update' });
  const req = calls.find((c) => c[1] === '/work/task')[2];
  assert.equal(req.task, 'mytask');
  assert.equal(req.intent, 'update');
  assert.equal(req.config.keys.gemini, key);
});

test('workTask: one resend of the same request when the engine was unreachable', async () => {
  let first = true;
  const { mgr, calls } = manager({ getAppGeminiKey: () => fakeKey('g'), answer: () => {
    if (first) { first = false; throw Object.assign(new Error('lost'), { code: 'engine_unreachable' }); }
    return { status: 200, data: { ok: true } };
  } });
  const out = await mgr.workTask({ desk: 'd1', task: 't1', text: 'go' });
  assert.deepEqual(out, { ok: true, task: 't1', joined: false });
  const sends = calls.filter((c) => c[1] === '/work/task');
  assert.equal(sends.length, 2);
  assert.deepEqual(sends[0][2], sends[1][2]);
});

test('workTask: refusals and errors', async () => {
  let reply = { status: 200, data: { ok: false, code: 'desk_busy', message: 'busy' } };
  const { mgr } = manager({ getAppGeminiKey: () => fakeKey('g'), answer: () => reply });
  assert.deepEqual(await mgr.workTask({ desk: 'd1', text: 'go' }), { ok: false, code: 'desk_busy', message: 'busy' });
  reply = { status: 500, data: {} };
  assert.deepEqual(await mgr.workTask({ desk: 'd1', text: 'go' }), { ok: false, code: 'work_rejected', message: '' });
  mgr._request = async () => { throw Object.assign(new Error('boom'), { code: 'other' }); };
  assert.deepEqual(await mgr.workTask({ desk: 'd1', text: 'go' }), { ok: false, code: 'other', message: 'boom' });
  mgr.saveConfig({ mode: 'cloud' });
  mgr._workCloud = null;
  mgr._openCloudSession = async () => ({ ok: true, cloud: { brain_provider: 'gemini' } });
  assert.deepEqual(await mgr.workTask({ desk: 'd1', text: 'go' }), { ok: false, code: 'cloud_no_agent' });
});

test('workStop and workStatus', async () => {
  const off = manager({ ready: false });
  assert.deepEqual(await off.mgr.workStop({ desk: 'd1' }), { ok: true, stopped: false });
  assert.deepEqual(await off.mgr.workStatus({ desk: 'd1' }), { ok: true, open: false, busy: false, task: '', steps: 0, jobs: [] });
  assert.deepEqual(await off.mgr.workStop({ desk: '' }), { ok: false, code: 'bad_request' });
  assert.deepEqual(await off.mgr.workStatus({ desk: 'a b' }), { ok: false, code: 'bad_request' });
  const { mgr } = manager({ answer: (route) => (route === '/work/stop'
    ? { status: 200, data: { stopped: true } }
    : { status: 200, data: { open: 1, busy: 0, task: 't', steps: '3', jobs: [' j1 ', '', 'j2'], starting: true } }) });
  assert.deepEqual(await mgr.workStop({ desk: 'd1' }), { ok: true, stopped: true });
  assert.deepEqual(await mgr.workStatus({ desk: 'd1' }), { ok: true, open: true, busy: false, task: 't', steps: 3, jobs: ['j1', 'j2'], starting: true });
});

test('_onWork: each kind cleaned and sent; unknown ignored', async () => {
  const { mgr, sent } = manager();
  await quietly(() => {
    mgr._onWork({ kind: 'nope', desk: 'd1', task: 't1' });
    mgr._onWork({ kind: 'step', desk: 'bad desk', task: 't1' });
    mgr._onWork({ kind: 'started', desk: 'd1', task: 't1', origin: 'followup', text: 'and then?', cid: 'c-1' });
    mgr._onWork({ kind: 'step', desk: 'd1', task: 't1', step: '2', tool: 'screen_click', label: 'Click', args: { x: 1 } });
    mgr._onWork({ kind: 'step_failed', desk: 'd1', task: 't1', step: 2, output: 'o'.repeat(500) });
    mgr._onWork({ kind: 'job', desk: 'd1', task: 't1', status: 'running', label: 'build', running: '1' });
  });
  const w = workSent(sent);
  assert.equal(w.length, 4);
  assert.deepEqual(w[0], { desk: 'd1', task: 't1', kind: 'started', cid: 'c-1', origin: 'followup', text: 'and then?' });
  assert.equal(mgr._workTasks.get('t1'), 'd1');
  assert.deepEqual(w[1], { desk: 'd1', task: 't1', kind: 'step', step: 2, tool: 'screen_click', label: 'Click' });
  assert.equal(w[2].output.length, 400);
  assert.deepEqual(w[3], { desk: 'd1', task: 't1', kind: 'job', status: 'running', label: 'build', running: 1 });
});

test('_onWork done: report, provider on own keys, cloud cache dropped on an auth failure', async () => {
  const { mgr, sent } = manager();
  mgr._workTasks.set('t1', 'd1');
  mgr._workCloud = { at: Date.now(), cloud: {} };
  await quietly(() => mgr._onWork({ kind: 'done', desk: 'd1', task: 't1', status: 'failed', report: 'r', steps: 2, jobs: ['a', ''], error: 'HTTP 401 from gateway', error_kind: 'auth' }));
  const done = workSent(sent).at(-1);
  assert.deepEqual(done, { desk: 'd1', task: 't1', kind: 'done', origin: 'task', status: 'failed', report: 'r', steps: 2, jobs: ['a'], error: 'HTTP 401 from gateway', errorKind: 'auth', provider: 'gemini' });
  assert.equal(mgr._workCloud, null);
  assert.equal(mgr._workTasks.has('t1'), false);
  await quietly(() => mgr._onWork({ kind: 'done', desk: 'd1', task: 't2', status: 'odd' }));
  const plain = workSent(sent).at(-1);
  assert.equal(plain.status, 'failed');
  assert.ok(!('error' in plain) && !('provider' in plain));
});

test('_onTask: summary stored, sent and handed to the hook; at most 60 kept', async () => {
  const hooked = [];
  const { mgr, sent } = manager({ onTask: (t) => hooked.push(t) });
  await quietly(() => {
    mgr._onTask({ task: { id: 'x' } });
    for (let i = 0; i < 61; i++) mgr._onTask({ task: { id: `task-${i}`, status: 'running', secret: 's' } });
  });
  assert.equal(mgr._tasks.size, 60);
  assert.equal(mgr._tasks.has('task-0'), false);
  const last = sent.filter((s) => s.channel === 'voice-beta:task').at(-1).payload;
  assert.equal(last.id, 'task-60');
  assert.ok(!('secret' in last));
  assert.equal(hooked.length, 61);
});

test('_endOpenTasks and _failOpenWork', () => {
  const seen = [];
  const { mgr, sent } = manager({ onTask: (t) => seen.push(t) });
  mgr._tasks.set('task-a', { id: 'task-a', status: 'running' });
  mgr._tasks.set('task-b', { id: 'task-b', status: 'paused' });
  mgr._endOpenTasks();
  assert.deepEqual(seen, [{ id: 'task-a', status: 'stopped', reason: 'engine_stopped' }]);
  assert.equal(mgr._tasks.get('task-a').status, 'running');
  mgr._workTasks.set('t1', 'd1');
  mgr._failOpenWork('engine_stopped');
  assert.deepEqual(workSent(sent), [{ desk: 'd1', task: 't1', kind: 'done', origin: 'task', status: 'failed', report: '', steps: 0, jobs: [], error: 'engine_stopped' }]);
  assert.equal(mgr._workTasks.size, 0);
});

test('tasksCommand: validation, offline list, body extras, answers', async () => {
  const off = manager({ ready: false });
  assert.deepEqual(await off.mgr.tasksCommand({ action: 'explode' }), { ok: false, code: 'bad_request' });
  assert.deepEqual(await off.mgr.tasksCommand({ action: 'stop', id: 'x' }), { ok: false, code: 'bad_request' });
  assert.deepEqual(await off.mgr.tasksCommand({ action: 'stop', id: 'task-1' }), { ok: false, code: 'engine_off' });
  off.mgr._tasks.set('task-1', { id: 'task-1', status: 'running', brain: 'b', steps: [] });
  const list = await off.mgr.tasksCommand({ action: 'LIST' });
  assert.equal(list.ok, true);
  assert.equal(list.offline, true);
  assert.ok(!('brain' in list.tasks[0]), 'extras dropped while self-awareness is off');

  const bodies = [];
  const { mgr } = manager({ answer: (route, body) => {
    bodies.push(body);
    if (body.action === 'list') return { status: 200, data: { ok: true, tasks: [{ id: 'task-9', status: 'done' }, { id: 'x' }] } };
    return { status: 200, data: { ok: false, error: 'no such task', task: { id: 'task-9', status: 'stopped' } } };
  } });
  const listed = await mgr.tasksCommand({ action: 'list' });
  assert.equal(listed.tasks.length, 1);
  assert.equal(mgr._tasks.get('task-9').status, 'done');
  const steer = await mgr.tasksCommand({ action: 'steer', id: 'task-9', note: 'n'.repeat(3000) });
  assert.equal(steer.ok, false);
  assert.equal(steer.message, 'no such task');
  assert.equal(steer.task.status, 'stopped');
  await mgr.tasksCommand({ action: 'priority', id: 'task-9', priority: 'urgent' });
  assert.deepEqual(bodies[0], { action: 'list' });
  assert.equal(bodies[1].note.length, 2000);
  assert.deepEqual(bodies[2], { action: 'priority', id: 'task-9', priority: 'normal' });
  mgr._request = async () => { throw new Error('down'); };
  assert.deepEqual(await mgr.tasksCommand({ action: 'list' }), { ok: false, code: 'engine_error', message: 'down' });
});

test('stopWorkspaceTasks stops only open workflows and workspace tasks', async () => {
  const { mgr } = manager({ answer: (route, body) => {
    if (body.action === 'list') {
      return { status: 200, data: { ok: true, tasks: [
        { id: 'task-wf', agent: 'workflow', status: 'running' },
        { id: 'task-ws', agent: 'researcher', status: 'paused', workspace_id: 'w_0123456789abcdef' },
        { id: 'task-bg', agent: 'researcher', status: 'running' },
        { id: 'task-done', agent: 'workflow', status: 'done' },
      ] } };
    }
    return { status: 200, data: { ok: body.id !== 'task-ws', task: { id: body.id, status: 'stopped' } } };
  } });
  assert.deepEqual(await mgr.stopWorkspaceTasks(), { ok: true, stopped: ['task-wf'] });
});
