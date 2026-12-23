// Numbered control table (docs/FREEFALL_AUDIT.md, item F11), the app side: the voice config's `elementTable`
// switch (Settings > Interface), off by default, saved only as a boolean, and the engine payload's
// `screen.element_table` only while the switch is on and the screen hands are on.
//
// Stand-ins only: no engine, window, mouse or keyboard.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { elementTablePayload } = require('../../electron/services/voice-beta/element-table');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

test('elementTablePayload adds the switch only when it is on and the screen hands are on', () => {
  assert.deepEqual(elementTablePayload({ screen: { aim: 'claude' } }, { elementTable: false }), { screen: { aim: 'claude' } });
  assert.deepEqual(elementTablePayload({ screen: { aim: 'claude' } }, { elementTable: 'yes' }), { screen: { aim: 'claude' } });
  assert.deepEqual(elementTablePayload({ screen: { aim: 'off' } }, { elementTable: true }), { screen: { aim: 'off' } });
  assert.deepEqual(elementTablePayload({}, { elementTable: true }), {});
  assert.equal(elementTablePayload(null, { elementTable: true }), null);
  assert.deepEqual(elementTablePayload({ screen: { aim: 'claude', draw: true } }, { elementTable: true }),
    { screen: { aim: 'claude', draw: true, element_table: true } });
});

const CHARACTER = { id: 'jarvis', name: 'Jarvis', gender: 'male', prompt: 'You are Jarvis.' };

test('the switch is off by default, saved only as a boolean, and reaches the engine', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-element-table-'));
  try {
    const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => 'g-test' });
    mgr._sendToWindow = () => {};
    assert.equal(mgr.getConfig().elementTable, false);
    assert.deepEqual(mgr.saveConfig({ elementTable: 'on' }), { ok: false, code: 'bad_elementTable' });
    mgr.saveConfig({ mode: 'custom', provider: 'anthropic', keys: { anthropic: 'sk-test' } });
    assert.equal(mgr._enginePayload(mgr._read(), CHARACTER).screen.element_table, undefined);
    const saved = mgr.saveConfig({ elementTable: true });
    assert.equal(saved.ok, true);
    assert.equal(saved.elementTable, true);
    const on = mgr._enginePayload(mgr._read(), CHARACTER);
    assert.equal(on.screen.element_table, on.screen.aim !== 'off' ? true : undefined);
    assert.equal(on.screen.draw, undefined, 'the other screen switches are untouched');
    assert.equal(mgr.saveConfig({ elementTable: false }).elementTable, false);
    mgr.saveConfig({ elementTable: true, lite: true });
    assert.deepEqual(mgr._enginePayload(mgr._read(), CHARACTER).screen, { aim: 'off' }, 'no screen hands, no table');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
