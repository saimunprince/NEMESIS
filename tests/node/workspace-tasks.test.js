'use strict';
// Phase G / H (docs/JARVIS_WORKSPACE_PLAN.md): engine tasks linked to a workspace (workspace_tasks,
// engine_task_id) with their checkpoints (task_checkpoints), the `workspaces:tasks` channel, and the
// coordination fields of a task summary (voice-beta shared.js taskSummary).
// Runs the real controller on node:sqlite (see _memory-sqlite-shim.js).
// Run: node --test tests/node/workspace-tasks.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { handlers, invoke } = require('./_ipc-electron-stub');
const { createWorkspaceController } = require('../../electron/services/workspaces/controller');
const { registerWorkspaces } = require('../../electron/main/ipc/workspaces-handlers');
const { taskSummary, plainTask } = require('../../electron/services/voice-beta/shared');

const ROOT = path.join(__dirname, '..', '..');
const made = [];
process.on('exit', () => { for (const dir of made) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* harmless */ } } });
const quiet = { log() {}, warn() {} };

function make() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-ws-tasks-'));
  made.push(dir);
  let n = 0;
  let t = 1_000_000;
  const c = createWorkspaceController({ dir, driver: ShimDatabase, idGen: (p) => `${p}_${(++n).toString(16).padStart(16, '0')}`, now: () => ++t, log: quiet });
  const events = [];
  c.on((e) => events.push(e));
  const home = c.restore().activeId;
  return { c, events, home };
}

const steps = (...statuses) => statuses.map((status, i) => ({ text: `step ${i + 1}`, status }));

test('a task with a workspace is linked once and keeps a checkpoint each time its steps move', () => {
  const { c, events, home } = make();
  const before = events.length;
  const revision = c.list().revision;
  const sum = { id: 't-1a2b3c4d', goal: 'Fill the form', role: 'browser', status: 'running', workspaceId: home, steps: steps('done', 'started', 'pending') };
  const first = c.taskSync(sum);
  assert.equal(first.ok, true);
  assert.equal(first.checkpoint, true);
  assert.equal(c.taskSync(sum).checkpoint, false, 'nothing moved: no new checkpoint');
  assert.equal(c.taskSync({ ...sum, status: 'interrupted', steps: steps('done', 'needs_verify', 'pending') }).checkpoint, true);
  const list = c.tasks({ workspaceId: home });
  assert.equal(list.ok, true);
  assert.equal(list.tasks.length, 1, 'one row per engine task (engine_task_id is unique)');
  const [row] = list.tasks;
  assert.equal(row.engineTaskId, 't-1a2b3c4d');
  assert.equal(row.status, 'interrupted');
  assert.equal(row.role, 'browser');
  assert.deepEqual({ ...row.checkpoint, at: 0 }, { done: 1, total: 3, step: 2, text: 'step 2', stepStatus: 'needs_verify', status: 'interrupted', at: 0 });
  assert.equal(events.length, before, 'task links are not layout: no workspace event');
  assert.equal(c.list().revision, revision, 'and no change-counter bump');
});

test('a task without a workspace, or with one that does not exist, is skipped', () => {
  const { c } = make();
  assert.deepEqual(c.taskSync({ id: 't-1a2b3c4d', status: 'running' }), { ok: true, skipped: true });
  assert.deepEqual(c.taskSync({ id: 't-1a2b3c4d', status: 'running', workspaceId: 'w_00000000000000ff' }), { ok: true, skipped: true });
  assert.deepEqual(c.taskSync({ id: '../x', status: 'running', workspaceId: 'w_0000000000000001' }), { ok: true, skipped: true });
  assert.equal(c.tasks().tasks.length, 0);
});

test('checkpoints are capped per task', () => {
  const { c, home } = make();
  for (let i = 0; i < 60; i += 1) c.taskSync({ id: 't-1a2b3c4d', status: 'running', workspaceId: home, steps: [{ text: `s${i}`, status: 'started' }] });
  const { tasks } = c.tasks({ workspaceId: home });
  assert.equal(tasks[0].checkpoint.text, 's59');
  const count = c.browserData((d) => d.prepare('select count(*) as n from task_checkpoints').get().n);
  assert.equal(count.value, 50, 'the controller keeps the newest 50');
});

test('IPC workspaces:tasks: checked, allowlisted, typed, refused while locked', async () => {
  const { c, home } = make();
  c.taskSync({ id: 't-1a2b3c4d', goal: 'x', status: 'running', workspaceId: home, steps: [] });
  handlers.clear();
  let locked = false;
  registerWorkspaces({ getController: () => c, isLocked: () => locked, log: quiet });
  const ok = await invoke('workspaces:tasks', { workspaceId: home });
  assert.equal(ok.ok, true);
  assert.equal(ok.tasks[0].engineTaskId, 't-1a2b3c4d');
  assert.equal((await invoke('workspaces:tasks')).tasks.length, 1);
  assert.equal((await invoke('workspaces:tasks', { workspaceId: 'C:/x' })).code, 'bad_request');
  locked = true;
  assert.equal((await invoke('workspaces:tasks', {})).code, 'locked');
  const preload = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
  const types = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'types', 'ipc.ts'), 'utf8');
  assert.match(preload, /^\s+'workspaces:tasks',\r?$/m);
  assert.ok(types.includes("'workspaces:tasks':"));
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  assert.match(main, /services\.workspaces\?\.taskSync\(task\)/, 'each task event keeps its workspace link');
});

test('task summaries carry the coordination fields only when the engine sent them, checked', () => {
  const plain = taskSummary({ id: 't-1a2b3c4d', agent: 'research', goal: 'x', status: 'running' });
  for (const key of ['role', 'workspaceId', 'dependsOn', 'waiting', 'locks', 'history']) assert.equal(key in plain, false, key);
  const full = taskSummary({
    id: 't-1a2b3c4d', agent: 'workflow', goal: 'x', status: 'interrupted', role: 'browser', workspace_id: 'w_0000000000000001',
    depends_on: ['t-00000001', '../bad'], waiting: 'waiting for t-00000001 to finish', locks: ['tab:t_00000000000000a1', 'tab:<script>'],
    history: [{ at: 5, from: 'queued', to: 'running', reason: '' }, { at: 6, from: 'running', to: 'interrupted', reason: 'restart' }, { at: 7, from: 'x', to: 'evil' }],
  });
  assert.equal(full.status, 'interrupted');
  assert.equal(full.role, 'browser');
  assert.equal(full.workspaceId, 'w_0000000000000001');
  assert.deepEqual(full.dependsOn, ['t-00000001']);
  assert.deepEqual(full.locks, ['tab:t_00000000000000a1']);
  assert.deepEqual(full.history.map((h) => h.to), ['running', 'interrupted']);
  assert.equal(taskSummary({ id: 't-1a2b3c4d', status: 'running', role: 'admin' }).role, undefined, 'unknown roles are dropped');
  assert.equal(plainTask(full), full, 'nothing for the self-awareness switch to strip');
});

test('stopWorkspaceTasks (the emergency stop hook): stops open workflows and workspace tasks, leaves plain research alone', async (t) => {
  const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-ws-stop-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => 'g-test' });
  mgr.child = { pid: 1 };
  mgr.state = 'ready';
  const sent = [];
  const list = [
    { id: 't-00000001', agent: 'workflow', goal: 'a', status: 'running' },
    { id: 't-00000002', agent: 'research', goal: 'b', status: 'queued', workspace_id: 'w_0000000000000001' },
    { id: 't-00000003', agent: 'research', goal: 'c', status: 'running' },
    { id: 't-00000004', agent: 'workflow', goal: 'd', status: 'done' },
  ];
  mgr._request = async (method, route, body) => {
    sent.push(body);
    if (body.action === 'list') return { status: 200, data: { ok: true, tasks: list } };
    return { status: 200, data: { ok: true, task: { ...list.find((x) => x.id === body.id), status: 'stopped' } } };
  };
  const res = await mgr.stopWorkspaceTasks();
  assert.deepEqual(res, { ok: true, stopped: ['t-00000001', 't-00000002'] });
  assert.deepEqual(sent.filter((b) => b.action === 'stop').map((b) => b.id), ['t-00000001', 't-00000002']);
});
