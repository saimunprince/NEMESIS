'use strict';
// PROV-01 / P-2: the engine prompts, the two character files and the prompt fixtures were rewritten as
// original text (23 Dec 2026). This fails if any of them drifts back above background overlap with the
// reference (word runs of 8+ shared with the port commit; tools/provenance/overlap.js).
const test = require('node:test');
const assert = require('node:assert');
const { ALL_FILES, LIMIT_PCT, REFERENCE_COMMIT, measure, overlap, reference } = require('../../tools/provenance/overlap.js');

test('the measure counts only words inside shared runs of eight or more', () => {
  const ref = 'one two three four five six seven eight nine ten';
  assert.strictEqual(overlap('one two three four five six seven eight', ref).pct, 100);
  assert.strictEqual(overlap('one two three four five six seven nine', ref).covered, 0);
  const half = overlap('one two three four five six seven eight a b c d e f g h', ref);
  assert.strictEqual(half.covered, 8);
  assert.strictEqual(half.pct, 50);
  // Product-name tokens are neutral and punctuation is ignored.
  assert.strictEqual(overlap('Jarvis: one, two — three four five six seven', 'JarvisApp one two three four five six seven').pct, 100);
});

const available = reference(ALL_FILES[0]) !== null;

test(`engine prompts and characters stay under ${LIMIT_PCT} % overlap with ${REFERENCE_COMMIT}`, { skip: available ? false : 'reference commit not in this clone' }, () => {
  for (const row of measure()) {
    assert.ok(!row.error, `${row.file}: ${row.error}`);
    assert.ok(row.words > 50, `${row.file}: unexpectedly short (${row.words} words)`);
    assert.ok(row.pct <= LIMIT_PCT, `${row.file}: ${row.pct.toFixed(1)} % of its words are in 8-word runs found in the reference`);
  }
});
