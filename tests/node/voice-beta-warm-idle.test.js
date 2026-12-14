'use strict';
// VoiceBetaManager: a start with no character only warms the engine (the user has begun to type).
// The engine then rests again by itself, but never under a conversation that began afterwards.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

function manager(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-warm-idle-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mgr = new VoiceBetaManager({ userDataDir: dir });
  t.after(() => mgr._cancelIdleStop());
  // No real engine: starting it is a no-op that leaves a "process" in place.
  mgr._ensureEngine = async () => { mgr.child = mgr.child || { fake: true }; mgr.port = 1; };
  let stops = 0;
  mgr.stop = () => { stops += 1; mgr.child = null; return { ok: true }; };
  return { mgr, stops: () => stops };
}

test('a warm-up start sets the rest timer; a start that is already inside a conversation does not', async (t) => {
  const { mgr } = manager(t);
  assert.equal(mgr._idleTimer, null);
  const res = await mgr.start({});
  assert.equal(res.ok, true);
  assert.notEqual(mgr._idleTimer, null, 'the warmed engine will rest by itself');

  mgr._cancelIdleStop();
  mgr._session = { mode: 'custom', provider: 'gemini' };
  await mgr.start({});
  assert.equal(mgr._idleTimer, null, 'no rest timer under a conversation');
});

test('the rest timer stops an idle engine, and leaves a conversation that began after it was set', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { mgr, stops } = manager(t);
  mgr.child = { fake: true };

  mgr._scheduleIdleStop(1000);
  mgr._session = { mode: 'custom', provider: 'gemini' };
  t.mock.timers.tick(1000);
  assert.equal(stops(), 0, 'a live conversation is not cut');

  mgr._session = null;
  mgr._scheduleIdleStop(1000);
  t.mock.timers.tick(1000);
  assert.equal(stops(), 1, 'an engine nobody uses is stopped');
});
