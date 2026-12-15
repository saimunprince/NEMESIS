'use strict';

// Plan A4: an own character's tool limit reaches the engine; anything else is dropped.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

function manager() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-chartools-'));
  return new VoiceBetaManager({ userDataDir: dir });
}

const base = { id: 'female_custom', name: 'Friday', gender: 'female', prompt: 'Cheerful.' };

test('known words pass through in order, unknown ones are dropped', () => {
  const out = manager()._characterPayload({ ...base, tools: ['web', 'fly', 'read_files'] });
  assert.deepEqual(out.tools, ['read_files', 'web']);
});

test('no limit sends no tools key; talk-only stays none', () => {
  assert.equal('tools' in manager()._characterPayload(base), false);
  assert.equal('tools' in manager()._characterPayload({ ...base, tools: 'web' }), false);
  assert.deepEqual(manager()._characterPayload({ ...base, tools: ['none'] }).tools, ['none']);
  assert.deepEqual(manager()._characterPayload({ ...base, tools: ['none', 'web'] }).tools, ['web']);
});
