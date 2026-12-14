'use strict';
// NEXT_LEVEL_PLAN F1: while a conversation is open the memory store's background jobs wait, and
// a conversation that is never hung up lets them go after a while.
// Run: node --test tests/node/voice-beta-memory-busy.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

function manager(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-busy-'));
  const calls = [];
  const memory = { remember() {}, setBusy: (on) => calls.push(on) };
  const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => 'g-test', memory });
  t.after(() => { mgr._memoryBusy(false); fs.rmSync(dir, { recursive: true, force: true }); });
  return { mgr, calls };
}

test('a conversation holds the memory jobs, hanging up lets them go', async (t) => {
  const { mgr, calls } = manager(t);
  mgr._memoryBusy(true);
  assert.deepEqual(calls, [true]);
  await mgr.hangup();
  assert.deepEqual(calls, [true, false]);
});

test('leaving Jarvis Voice and the engine stopping also let them go', async (t) => {
  const { mgr, calls } = manager(t);
  mgr._memoryBusy(true);
  await mgr.leave();
  assert.equal(calls.at(-1), false);
});

test('a call that is never hung up lets them go after the time limit', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { mgr, calls } = manager(t);
  mgr._memoryBusy(true);
  t.mock.timers.tick(29 * 60 * 1000);
  assert.deepEqual(calls, [true]);
  t.mock.timers.tick(60 * 1000 + 1);
  assert.deepEqual(calls, [true, false]);
});

test('no memory store: nothing breaks', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-busy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => 'g-test' });
  assert.doesNotThrow(() => { mgr._memoryBusy(true); mgr._memoryBusy(false); });
  await mgr.hangup();
});
