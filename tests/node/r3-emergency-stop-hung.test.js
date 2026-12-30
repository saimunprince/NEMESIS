'use strict';
// R3-SEC-4: the emergency stop asks the engine to stop itself (POST /beta/stop-all, three tries). An engine
// that is hung cannot answer, and until now the stop then only reported a failure: the engine process, its
// screen hands and the commands it started kept running. A stop the engine does not confirm now ends the
// engine's whole process tree.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

function hungEngine(t, answer) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-r3-stop-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mgr = new VoiceBetaManager({ userDataDir: dir });
  const hud = [];
  mgr.setOverlay({ event: (ev) => hud.push(ev) });
  mgr.child = { pid: 424242 }; mgr.port = 1; mgr.token = 'x'; mgr.state = 'ready';
  mgr._stopRetryMs = 1;
  mgr._request = answer;
  const stopped = [];
  // The manager's own stop() kills the process tree; here it only notes that it was asked to.
  mgr.stop = () => { stopped.push(mgr.child && mgr.child.pid); mgr.child = null; mgr.state = 'stopped'; return { ok: true }; };
  return { mgr, hud, stopped };
}

test('R3-SEC-4: an engine that never answers the stop is ended, process tree and all', async (t) => {
  const { mgr, stopped } = hungEngine(t, async () => { throw Object.assign(new Error('timed out'), { code: 'engine_timeout' }); });
  const answer = await mgr.emergencyStop('shortcut');
  assert.deepEqual(stopped, [424242], 'the engine was ended once, after the tries');
  assert.equal(answer.killed, true);
  assert.equal(answer.ok, false, 'the engine never confirmed, so this is still not reported as a clean stop');
  assert.equal(answer.attempts, 3);
  assert.equal(answer.error, 'engine_timeout');
});

test('R3-SEC-4: an engine that answers but does not confirm its latch is ended too', async (t) => {
  const { mgr, stopped } = hungEngine(t, async () => ({ status: 200, data: { ok: true } }));
  const answer = await mgr.emergencyStop('app');
  assert.deepEqual(stopped, [424242]);
  assert.equal(answer.killed, true);
  assert.equal(answer.error, 'latch_not_confirmed');
});

test('R3-SEC-4: an engine that confirms the stop is left running', async (t) => {
  const { mgr, stopped } = hungEngine(t, async () => ({ status: 200, data: { latched: true } }));
  const answer = await mgr.emergencyStop('app');
  assert.equal(answer.ok, true);
  assert.equal(answer.killed, undefined);
  assert.deepEqual(stopped, []);
});

test('R3-SEC-4: a fault while ending the engine still reports the failed stop', async (t) => {
  const { mgr } = hungEngine(t, async () => { throw new Error('x'); });
  mgr.stop = () => { throw new Error('kill failed'); };
  const answer = await mgr.emergencyStop('app');
  assert.equal(answer.ok, false);
  assert.equal(answer.killed, false);
});
