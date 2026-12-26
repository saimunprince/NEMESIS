// QA-INV-06 (23 Dec 2026): screen control (the brain's screen hands) is OFF by default; the user turns it
// on in Settings > Interface > Screen control (voice config `screen: 'claude'`). A choice saved before stays.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

const CHARACTER = { id: 'jarvis', name: 'Jarvis', gender: 'male', prompt: 'You are Jarvis.' };

function manager() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-inv06-'));
  const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => 'g-test' });
  mgr._sendToWindow = () => {};
  return { mgr, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('a new profile has screen control off, in the config and in the engine payload', () => {
  const { mgr, done } = manager();
  try {
    assert.deepEqual(mgr.getConfig().screen, { aim: 'off', chosen: false });
    mgr.saveConfig({ mode: 'custom', provider: 'anthropic', keys: { anthropic: 'sk-test' } });
    assert.equal(mgr._enginePayload(mgr._read(), CHARACTER).screen.aim, 'off');
    assert.equal(mgr._aim(), 'off');
  } finally { done(); }
});

test('turning it on reaches the engine; turning it off again takes the hands away', () => {
  const { mgr, done } = manager();
  try {
    mgr.saveConfig({ mode: 'custom', provider: 'anthropic', keys: { anthropic: 'sk-test' } });
    const on = mgr.saveConfig({ screen: 'claude' });
    assert.equal(on.ok, true);
    assert.deepEqual(on.screen, { aim: 'claude', chosen: true });
    assert.equal(mgr._enginePayload(mgr._read(), CHARACTER).screen.aim, 'claude');
    const off = mgr.saveConfig({ screen: 'off' });
    assert.deepEqual(off.screen, { aim: 'off', chosen: true });
    assert.equal(mgr._enginePayload(mgr._read(), CHARACTER).screen.aim, 'off');
    assert.deepEqual(mgr.saveConfig({ screen: 'yes' }), { ok: false, code: 'bad_screen' });
  } finally { done(); }
});

test('an older saved choice is kept: claude and uitars stay on (as Claude\'s own aim), off stays off', () => {
  const { mgr, done } = manager();
  try {
    assert.equal(mgr._aim({ screen: 'claude' }), 'claude');
    assert.equal(mgr._aim({ screen: 'uitars' }), 'claude');
    assert.equal(mgr._aim({ screen: 'off' }), 'off');
    assert.equal(mgr._aim({ screen: null }), 'off');
    assert.equal(mgr._aim({}), 'off');
  } finally { done(); }
});

test('the Settings switch is in Settings > Interface, before the screen extras', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../src/renderer/features/settings/InterfaceSection.tsx'), 'utf8');
  const at = src.indexOf('<ScreenControlGroup');
  assert.ok(at > 0, 'ScreenControlGroup is rendered');
  assert.ok(at < src.indexOf('<WalkthroughGroup'), 'it comes before the walkthrough switch');
});

// Production readiness 5A (26 Dec 2026): the emergency-stop key is held while the engine has screen hands.
// main.js read that once at start, so a user who switched screen control on in Settings had hands with no
// stop key until a restart. saveConfig now tells main (onScreenSwitched) whenever the screen choice changes.
test('switching screen control tells main, so the emergency-stop key follows at once', () => {
  const { mgr, done } = manager();
  try {
    const calls = [];
    mgr.onScreenSwitched = (on) => calls.push(on);
    mgr.saveConfig({ mode: 'custom', provider: 'anthropic', keys: { anthropic: 'sk-test' } });
    assert.deepEqual(calls, [], 'a save without the screen choice says nothing');
    mgr.saveConfig({ screen: 'claude' });
    assert.deepEqual(calls, [mgr.screenHandsOn()]);
    mgr.saveConfig({ screen: 'off' });
    assert.equal(calls.length, 2);
    assert.equal(calls[1], false);
    mgr.saveConfig({ screen: 'yes' });
    assert.equal(calls.length, 2, 'a refused save says nothing');
  } finally { done(); }
});

test('main.js keeps the emergency-stop key in step with the screen switch', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../electron/main.js'), 'utf8');
  assert.ok(/voiceBeta\.onScreenSwitched\s*=\s*\(on\)\s*=>[^\n]*setHeld\('engine-screen', on\)/.test(src), 'main.js sets onScreenSwitched to setHeld');
});
