'use strict';
// VoiceBetaManager.runRoutine: a routine on the World brief's brain, answered in main, never sent to the window.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

function manager() {
  const mgr = new VoiceBetaManager({ userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'routine-brain-')) });
  const toWindow = [];
  mgr.mainWindow = { isDestroyed: () => false, webContents: { send: (ch, p) => toWindow.push({ ch, p }) } };
  return { mgr, toWindow };
}

test('the done event resolves the routine and does not reach the World page', async () => {
  const { mgr, toWindow } = manager();
  let started = null;
  mgr.worldRun = async (args) => { started = args; return { ok: true, run: args.run }; };
  const pending = mgr.runRoutine({ run: 'routine-abc-1', system: 'S', prompt: 'P' });
  await new Promise((r) => setImmediate(r));
  assert.equal(started.system, 'S');
  mgr._sendWorld({ run: 'routine-abc-1', kind: 'step', tool: 'search' });
  mgr._sendWorld({ run: 'routine-abc-1', kind: 'done', status: 'done', text: 'Answer', sources: [{ uri: 'https://a.example', title: 'A' }] });
  const res = await pending;
  assert.deepEqual(res, { ok: true, text: 'Answer', sources: [{ uri: 'https://a.example', title: 'A' }] });
  assert.equal(toWindow.length, 0);
  // Other runs (the World page's own) still go to the window.
  mgr._sendWorld({ run: 'world-1', kind: 'step', tool: 'read' });
  assert.equal(toWindow.length, 1);
});

test('a refused start and a failed run come back as errors', async () => {
  const { mgr } = manager();
  mgr.worldRun = async () => ({ ok: false, code: 'no_brain_key' });
  assert.deepEqual(await mgr.runRoutine({ run: 'routine-x-1', system: 'S', prompt: 'P' }), { ok: false, code: 'no_brain_key', message: '' });
  assert.equal(mgr._routineWaiters.size, 0);
  mgr.worldRun = async (a) => ({ ok: true, run: a.run });
  const p = mgr.runRoutine({ run: 'routine-x-2', system: 'S', prompt: 'P' });
  await new Promise((r) => setImmediate(r));
  mgr._sendWorld({ run: 'routine-x-2', kind: 'done', status: 'failed', error: 'timeout', detail: 'slow' });
  assert.deepEqual(await p, { ok: false, code: 'timeout', message: 'slow' });
  assert.equal((await mgr.runRoutine({ run: 'bad id!' })).code, 'bad_request');
});

test('a run that never ends is stopped after the time-out', async () => {
  const { mgr } = manager();
  const stopped = [];
  mgr.worldRun = async (a) => ({ ok: true, run: a.run });
  mgr.worldStop = async (a) => { stopped.push(a.run); return { ok: true }; };
  const res = await mgr.runRoutine({ run: 'routine-y-1', system: 'S', prompt: 'P', timeoutMs: 20 });
  assert.equal(res.code, 'timeout');
  assert.deepEqual(stopped, ['routine-y-1']);
  assert.equal(mgr._routineWaiters.size, 0);
});
