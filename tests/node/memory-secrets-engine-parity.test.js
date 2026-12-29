'use strict';
// The engine's memory save (jarvis-voice/jarvis_voice/memory_secrets.py) is a port of
// electron/services/memory/secrets.js. Both sides are checked against the same sample lines
// (jarvis-voice/tests/fixtures/memory_secret_samples.json; the Python side:
// jarvis-voice/tests/test_memory_secrets.py), so a change to the rule here that the engine's copy
// does not follow fails one of the two.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { redactSecrets } = require('../../electron/services/memory/secrets');

const SAMPLES = path.join(__dirname, '..', '..', 'jarvis-voice', 'tests', 'fixtures', 'memory_secret_samples.json');
const rows = JSON.parse(fs.readFileSync(SAMPLES, 'utf8'));

test('the shared sample lines are there, masked and unmasked', () => {
  assert.ok(rows.length > 150);
  assert.ok(rows.filter((row) => row.kinds.length > 0).length > 80);
  assert.ok(rows.filter((row) => row.kinds.length === 0).length > 40);
});

test('every shared sample line gives the stored text and the kinds written in the file', () => {
  for (const row of rows) {
    const out = redactSecrets(row.line);
    assert.equal(out.text, row.text, row.line);
    assert.deepEqual(out.found.map((f) => f.kind), row.kinds, row.line);
  }
});
