'use strict';
// NEXT_LEVEL_PLAN F9: a work task carries its task id as the turn id, and is sent once more with the
// same id when the engine's answer was lost (the engine runs it only once: jarvis_voice/receipts.py).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

function manager(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-receipt-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => 'g-test' });
  mgr._workRoute = () => ({ ok: true, mode: 'local' });
  mgr._ensureEngine = async () => {};
  mgr._enginePayload = () => ({});
  mgr._pushMouse = async () => {};
  mgr._cancelIdleStop = () => {};
  return mgr;
}

test('a lost answer is asked again once, with the same turn id', async (t) => {
  const mgr = manager(t);
  const sent = [];
  mgr._request = async (_method, route, body) => {
    sent.push({ route, body });
    if (sent.length === 1) throw { code: 'engine_unreachable', message: 'socket hang up' };
    return { status: 200, data: { ok: true, task: body.task, repeat: true } };
  };
  const res = await mgr.workTask({ desk: 'desk-1', task: 'task-abcdef12', text: 'open notepad' });
  assert.equal(sent.length, 2);
  assert.equal(sent[0].body.turn_id, 'task-abcdef12');
  assert.equal(sent[1].body.turn_id, 'task-abcdef12');
  assert.deepEqual(res, { ok: true, task: 'task-abcdef12', joined: false, duplicate: true });
});

test('a refusal is not resent', async (t) => {
  const mgr = manager(t);
  let calls = 0;
  mgr._request = async () => { calls += 1; throw { code: 'engine_stopped', message: 'x' }; };
  const res = await mgr.workTask({ desk: 'desk-1', task: 'task-abcdef12', text: 'open notepad' });
  assert.equal(calls, 1);
  assert.equal(res.ok, false);
});
