'use strict';
// Clean-room acceptance tests for electron/services/memory/lexicon.js (docs/cleanroom/memory.md, A3).
const test = require('node:test');
const assert = require('node:assert/strict');
const { synonymsOf } = require('../../electron/services/memory/lexicon');
const { foldText, skeleton } = require('../../electron/services/memory/normalize');

const folds = (word) => synonymsOf(foldText(word)).map((m) => m.fold);

test('a word in a group gives the other members, as { fold, skel }, in list order, without itself', () => {
  assert.deepEqual(synonymsOf('salary'), [
    { fold: 'vage', skel: '' },
    { fold: 'vages', skel: 'gs' },
    { fold: 'beton', skel: 'btn' },
    { fold: 'বেতন', skel: 'btn' },
  ]);
  assert.deepEqual(folds('beton'), ['salary', 'vage', 'vages', 'বেতন']);
});

test('English, Roman Bangla and Bangla script members meet', () => {
  assert.deepEqual(folds('Sunday'), ['robibar', 'রবিবার']);
  // Members are stored folded: "sunday" folds to "sunde".
  assert.deepEqual(folds('রবিবার'), ['sunde', 'robibar']);
  assert.ok(folds('mother').includes('মা'));
});

test('members are compared by their fold, so any spelling that folds the same works', () => {
  assert.deepEqual(synonymsOf(foldText('Sallary')), synonymsOf('salary'));
});

test('each member carries the skeleton of its written form', () => {
  for (const m of synonymsOf('salary')) {
    assert.equal(typeof m.fold, 'string');
    assert.equal(typeof m.skel, 'string');
  }
  assert.equal(synonymsOf('salary').find((m) => m.fold === 'beton').skel, skeleton('beton'));
});

test('a word in two groups belongs to the first group only (looked up from it)', () => {
  // "mama" is in the mother group and the uncle group; looked up, it gives the mother group.
  const fromMama = folds('mama');
  assert.ok(fromMama.includes('mother'));
  assert.ok(!fromMama.includes('uncle'));
  // It is still listed as a member of the later group.
  assert.ok(folds('chacha').includes('mama'));
});

test('each whitespace-separated word of a group line is its own member', () => {
  assert.ok(folds('sad').includes('mon'));
  assert.ok(folds('sad').includes('kharap'));
});

test('unknown words, phrases and empty input give an empty list', () => {
  for (const w of ['nothing', 'xyzzy', '', 'mon kharap', undefined]) assert.deepEqual(synonymsOf(w), [], String(w));
});

test('the result is a fresh array each call', () => {
  const a = synonymsOf('salary');
  a.length = 0;
  assert.equal(synonymsOf('salary').length, 4);
});
