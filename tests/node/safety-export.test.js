'use strict';
// S05 / T-047: the engine reads the same table (jarvis-voice/jarvis_voice/rules_table.json), and
// its test compares its answers with the app's (jarvis-voice/tests/rules_table_vectors.json).
// Both files are written by tools/gen-rules-table.js; this fails when either is stale.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

const gen = require('../../tools/gen-rules-table');
const rules = require('../../electron/services/safety/rules');

const read = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

test('rules_table.json is the table in rules.js (run: node tools/gen-rules-table.js)', () => {
  assert.equal(read(gen.TABLE_FILE), gen.tableText());
  const table = JSON.parse(read(gen.TABLE_FILE));
  assert.deepEqual(table.kinds, [...rules.KINDS]);
  for (const kind of rules.KINDS) assert.deepEqual(table.rows[kind].effects, { ...rules.ROWS[kind].effects });
});

test('rules_table_vectors.json holds rules.decide() answers (run: node tools/gen-rules-table.js)', () => {
  assert.equal(read(gen.VECTORS_FILE), gen.vectorsText());
  const { cases } = JSON.parse(read(gen.VECTORS_FILE));
  // Every kind and origin is in it, with and without a workflow.
  for (const kind of rules.KINDS) {
    for (const origin of rules.ORIGINS) {
      assert.ok(cases.some((c) => c[0] === kind && c[1] === origin && c[3] === false), `${kind}/${origin}`);
      assert.ok(cases.some((c) => c[0] === kind && c[1] === origin && c[3] === true), `${kind}/${origin} workflow`);
    }
  }
});

test('the generator\'s --check passes on the files as they are', () => {
  const errors = [];
  const original = console.error;
  const log = console.log;
  console.error = (m) => errors.push(m);
  console.log = () => {};
  try {
    assert.equal(gen.main(['--check']), 0, errors.join('\n'));
  } finally {
    console.error = original;
    console.log = log;
  }
});
