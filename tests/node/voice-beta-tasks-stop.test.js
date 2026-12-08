'use strict';
// VoiceBetaManager: when the engine stops, the phone's task card (the `onTask` hook) is told that
// its open background tasks are not running any more; the Task panel's own copy is left alone.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');
const { createPhoneTaskFeed } = require('../../electron/services/phone-push');

function manager(t, onTask) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-tasks-stop-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return new VoiceBetaManager({ userDataDir: dir, onTask });
}
const task = (id, status) => ({ task: { id, agent: 'researcher', goal: 'Compare laptops', status } });

test('stop(): every open task is reported once more through the hook, as stopped', (t) => {
  const seen = [];
  const mgr = manager(t, (summary) => seen.push(summary));
  mgr._onTask(task('task-run', 'running'));
  mgr._onTask(task('task-ask', 'needs_input'));
  mgr._onTask(task('task-wait', 'queued'));
  mgr._onTask(task('task-park', 'paused'));
  mgr._onTask(task('task-done', 'done'));
  seen.length = 0;

  assert.deepEqual(mgr.stop(), { ok: true });
  assert.deepEqual(seen.map((s) => [s.id, s.status, s.reason]), [
    ['task-run', 'stopped', 'engine_stopped'],
    ['task-ask', 'stopped', 'engine_stopped'],
    ['task-wait', 'stopped', 'engine_stopped'],
  ]);
  assert.equal(seen[0].goal, 'Compare laptops', 'the same summary shape as a normal update');
  // The Task panel's copy is what the engine last said: it takes these tasks up again at its next start.
  assert.equal(mgr._tasks.get('task-run').status, 'running');
});

test('the phone feed stops showing the tasks of an engine that is gone', (t) => {
  const sent = [];
  const pending = [];
  const feed = createPhoneTaskFeed({
    send: (list) => { sent.push(list.map((x) => x.id)); },
    timers: { setTimeout: (fn) => { pending.push(fn); return fn; }, clearTimeout() {}, setInterval: () => ({}), clearInterval() {} },
  });
  const flush = async () => { while (pending.length) pending.shift()(); await new Promise((r) => setImmediate(r)); };
  const mgr = manager(t, (summary) => feed.update(summary));
  mgr._onTask(task('task-run', 'running'));
  return flush().then(async () => {
    assert.deepEqual(sent, [['task-run']]);
    mgr._endOpenTasks(); // what the engine's exit handler calls
    await flush();
    assert.deepEqual(sent, [['task-run'], []]);
  });
});

test('a hook that throws, or no hook at all, never breaks stop()', (t) => {
  const broken = manager(t, () => { throw new Error('phone'); });
  broken._tasks.set('task-run', { id: 'task-run', status: 'running' });
  assert.deepEqual(broken.stop(), { ok: true });
  assert.deepEqual(manager(t).stop(), { ok: true });
});
