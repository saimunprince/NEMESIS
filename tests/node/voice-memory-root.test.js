'use strict';
// The engine is told where the account memory folders really are (JARVIS_VOICE_MEMORY_ROOT).
// On Linux the memory lives in ~/.config/Jarvis/Memory while the engine's home is under
// ~/.config/jarvis: two folders, so the engine's own guess refused the world brief's memory.
// spawn is replaced before the manager loads: the environment it would start the engine with is read
// and nothing is started.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const childProcess = require('child_process');

let seen = null;
childProcess.spawn = (command, args, options) => {
  seen = options.env;
  throw new Error('not started in this test');
};
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

const runtime = () => ({ ok: true, python: process.execPath, root: path.join(__dirname, '..', '..', 'jarvis-voice'), missing: [], launchMode: 'venv' });

async function envFor(fileMemory) {
  seen = null;
  const mgr = new VoiceBetaManager({ userDataDir: path.join(os.tmpdir(), 'jarvis-memroot-test'), describeRuntime: runtime });
  if (fileMemory) mgr.setFileMemory(fileMemory);
  try { await mgr._ensureEngine(); } catch { /* spawn refused on purpose */ }
  return seen;
}

test('the app names the account memory root for the engine', async () => {
  const root = path.join(os.tmpdir(), 'Jarvis', 'Memory');
  const env = await envFor({ rootDir: root, folder: () => path.join(root, 'u-1') });
  assert.ok(env, 'spawn was reached');
  assert.equal(env.JARVIS_VOICE_MEMORY_ROOT, root);
});

test('no memory store, or a relative root: nothing is named and the engine keeps its own rule', async () => {
  assert.equal((await envFor(null)).JARVIS_VOICE_MEMORY_ROOT, undefined);
  assert.equal((await envFor({ rootDir: 'relative/Memory' })).JARVIS_VOICE_MEMORY_ROOT, undefined);
});
