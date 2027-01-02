// Plain-text screen lane for a local model (docs/FREEFALL_AUDIT.md, item F17), the app side: the voice config's
// `textLane` switch (Settings > Interface), off by default, saved only as a boolean, and the engine payload's
// `screen.text_lane` only while the switch is on, the screen hands are on and the brain is the user's Ollama.
//
// Stand-ins only: no engine, model, window, mouse or keyboard.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { textLanePayload } = require('../../electron/services/voice-beta/text-lane');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

const OLLAMA = { provider: 'ollama', model: 'qwen3:4b-instruct' };

test('textLanePayload adds the switch only when it is on, the screen hands are on and the brain is Ollama', () => {
  const on = { textLane: true };
  assert.deepEqual(textLanePayload({ screen: { aim: 'claude' }, brain: OLLAMA }, { textLane: false }), { screen: { aim: 'claude' }, brain: OLLAMA });
  assert.deepEqual(textLanePayload({ screen: { aim: 'claude' }, brain: OLLAMA }, { textLane: 'yes' }), { screen: { aim: 'claude' }, brain: OLLAMA });
  assert.deepEqual(textLanePayload({ screen: { aim: 'off' }, brain: OLLAMA }, on), { screen: { aim: 'off' }, brain: OLLAMA });
  assert.deepEqual(textLanePayload({ screen: { aim: 'claude' }, brain: { provider: 'anthropic' } }, on),
    { screen: { aim: 'claude' }, brain: { provider: 'anthropic' } }, 'never for a cloud brain');
  assert.deepEqual(textLanePayload({ screen: { aim: 'claude' } }, on), { screen: { aim: 'claude' } });
  assert.deepEqual(textLanePayload({}, on), {});
  assert.equal(textLanePayload(null, on), null);
  assert.deepEqual(textLanePayload({ screen: { aim: 'claude', element_table: true }, brain: OLLAMA }, on),
    { screen: { aim: 'claude', element_table: true, text_lane: true }, brain: OLLAMA });
});

const CHARACTER = { id: 'jarvis', name: 'Jarvis', gender: 'male', prompt: 'You are Jarvis.' };

test('the switch is off by default, saved only as a boolean, and reaches the engine only for Ollama', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-text-lane-'));
  try {
    const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => 'g-test' });
    mgr._sendToWindow = () => {};
    assert.equal(mgr.getConfig().textLane, false);
    assert.deepEqual(mgr.saveConfig({ textLane: 'on' }), { ok: false, code: 'bad_textLane' });
    mgr.saveConfig({ mode: 'custom', provider: 'anthropic', keys: { anthropic: 'sk-test' } });
    // Screen control is off by default (QA-INV-06); the user turns it on first.
    assert.equal(mgr.saveConfig({ screen: 'claude' }).ok, true);
    const saved = mgr.saveConfig({ textLane: true });
    assert.equal(saved.ok, true);
    assert.equal(saved.textLane, true);
    assert.equal(mgr._enginePayload(mgr._read(), CHARACTER).screen.text_lane, undefined, 'a cloud brain never gets it');
    mgr.saveConfig({ provider: 'ollama', ollamaUrl: 'http://127.0.0.1:11434', models: { ollama: 'qwen3:4b-instruct' } });
    const on = mgr._enginePayload(mgr._read(), CHARACTER);
    assert.equal(on.brain.provider, 'ollama');
    // Screen control's own setting decides whether there are hands at all (Windows only); the lane follows it.
    assert.equal(on.screen.text_lane, on.screen.aim !== 'off' ? true : undefined);
    assert.notEqual(on.screen.aim, 'off', 'with the switch the Ollama brain gets screen hands, for the lane alone');
    assert.equal(on.screen.draw, undefined, 'the other screen switches are untouched');
    assert.equal(mgr.saveConfig({ textLane: false }).textLane, false);
    const off = mgr._enginePayload(mgr._read(), CHARACTER);
    assert.equal(off.screen.text_lane, undefined);
    assert.equal(off.screen.aim, 'off', 'without the switch an Ollama brain gets no screen hands, as before');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('switching windows is its own permission: off by default, and it reaches the engine with screen control off', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-window-switch-'));
  try {
    const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => 'g-test' });
    mgr._sendToWindow = () => {};
    const sent = () => mgr._enginePayload(mgr._read(), CHARACTER).screen;
    assert.equal(mgr.getConfig().windowSwitch, false);
    assert.equal(sent().windows, undefined);
    assert.deepEqual(mgr.saveConfig({ windowSwitch: 'on' }), { ok: false, code: 'bad_windowSwitch' });
    assert.equal(mgr.saveConfig({ windowSwitch: true }).windowSwitch, true);
    assert.deepEqual(sent(), { aim: 'off', windows: true });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
