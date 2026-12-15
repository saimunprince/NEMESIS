'use strict';
// NEXT_LEVEL_PLAN F8: memory and awareness longer than one conversation can carry are still
// shortened, but no longer silently.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

test('a long memory or awareness is shortened, logged and named for the page', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-trim-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => 'g-test' });
  const warned = [];
  t.mock.method(console, 'warn', (...a) => warned.push(a.join(' ')));
  const out = mgr._agentPayload({ memory: 'm'.repeat(50000), awareness: 'a'.repeat(9000) });
  assert.equal(out.memory.length, 40000);
  assert.ok(out.awareness.length <= 8000);
  assert.deepEqual(mgr._trimmed, ['memory', 'awareness']);
  assert.ok(warned.some((w) => /trimmed for this conversation: memory \(50000 > 40000 chars\), awareness/.test(w)), warned.join('\n'));
  assert.ok(!warned.join('').includes('mmmm'));
  mgr._agentPayload({ memory: 'short' });
  assert.deepEqual(mgr._trimmed, []);
});
