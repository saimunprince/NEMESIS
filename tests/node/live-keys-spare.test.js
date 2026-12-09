// P14 spare Gemini key (port of the owner's ERIX core/live/keys.py): the saved spare key reaches
// the engine (keys.gemini_backup), where the live voice moves to it when the main key hits its
// limit (jarvis-voice/jarvis_voice/live_keys.py). Keys here are fakes; nothing leaves the PC.
// Run: node --test tests/node/live-keys-spare.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

const MAIN = 'AIzaFAKEmain0000000000000000000000000000';
const SPARE = 'AIzaFAKEspare111111111111111111111111111';

function manager(appKey = MAIN) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-spare-'));
  const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => appKey });
  return { mgr, dir };
}

test('the saved spare key goes to the engine beside the main key', () => {
  const { mgr, dir } = manager();
  try {
    assert.equal(mgr.saveConfig({ mode: 'custom', provider: 'anthropic', keys: { anthropic: 'sk-ant-test', geminiBackup: SPARE } }).ok, true);
    const payload = mgr._enginePayload(mgr._read(), { id: 'jarvis', prompt: 'x' });
    assert.equal(payload.keys.gemini, MAIN);
    assert.equal(payload.keys.gemini_backup, SPARE);
    // Settings shows it as saved (last characters only), never the key.
    const shown = mgr.getConfig ? mgr.getConfig() : null;
    if (shown && shown.keys) {
      assert.equal(shown.keys.geminiBackup.set, true);
      assert.ok(!JSON.stringify(shown).includes(SPARE));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('no spare saved, or no main key: no spare is sent', () => {
  let { mgr, dir } = manager();
  try {
    mgr.saveConfig({ mode: 'custom', provider: 'anthropic', keys: { anthropic: 'sk-ant-test' } });
    assert.equal(mgr._enginePayload(mgr._read(), { id: 'jarvis', prompt: 'x' }).keys.gemini_backup, '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  ({ mgr, dir } = manager(''));
  try {
    mgr.saveConfig({ mode: 'custom', provider: 'anthropic', keys: { anthropic: 'sk-ant-test', geminiBackup: SPARE } });
    assert.equal(mgr._enginePayload(mgr._read(), { id: 'jarvis', prompt: 'x' }).keys.gemini_backup, '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('check-provider checks the spare key as a Gemini key (typed or saved)', async () => {
  const { mgr, dir } = manager();
  try {
    const calls = [];
    mgr._ensureEngine = async () => {};
    mgr._request = async (method, route, body) => { calls.push(body); return { data: { ok: true, models: [] } }; };
    assert.deepEqual(await mgr.checkProvider({ provider: 'geminiBackup' }), { ok: false, code: 'gemini_key_missing' });
    mgr.saveConfig({ keys: { geminiBackup: SPARE } });
    assert.deepEqual(await mgr.checkProvider({ provider: 'geminiBackup' }), { ok: true, models: [] });
    assert.deepEqual(await mgr.checkProvider({ provider: 'geminiBackup', key: 'AIzaTYPED' + '0'.repeat(30) }), { ok: true, models: [] });
    assert.deepEqual(calls, [
      { provider: 'gemini', key: SPARE },
      { provider: 'gemini', key: 'AIzaTYPED' + '0'.repeat(30) },
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
