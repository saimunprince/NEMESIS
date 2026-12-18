'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { heardSummary, normalise, similarity, isBackchannel } = require('../../electron/services/heard');

const NOW = new Date(2026, 11, 20, 12, 0, 0).getTime();
const S = 1000;

function chat(id, turns) {
  return {
    id,
    messages: turns.flatMap(([offsetS, text, source], i) => [
      { id: `u${i}`, role: 'user', text, timestamp: NOW - offsetS * S, source: source || 'chat' },
      { id: `a${i}`, role: 'assistant', text: 'Done.', timestamp: NOW - offsetS * S + 500 },
    ]),
  };
}

test('a request said again a minute later is a repeat', () => {
  const r = heardSummary({ chats: [chat('c', [[200, 'open the notes folder', 'voice'], [140, 'open the notes folder please', 'voice']])], now: NOW });
  assert.equal(r.bySource.voice.turns, 2);
  assert.equal(r.bySource.voice.repeats, 1);
  assert.equal(r.bySource.voice.rate, 50);
  assert.equal(r.samples.length, 1);
  assert.equal(r.samples[0].source, 'voice');
});

test('different requests, back-channels and far-apart repeats are not', () => {
  const r = heardSummary({
    chats: [chat('c', [
      [3000, 'open the notes folder', 'voice'],
      [2990, 'what is the weather today', 'voice'],
      [2980, 'ok', 'voice'],
      [2970, 'ok', 'voice'],
      // Same words 20 minutes later: two requests, not one that failed.
      [1790, 'what is the weather today', 'voice'],
    ])],
    now: NOW,
  });
  assert.equal(r.bySource.voice.turns, 5);
  assert.equal(r.repeats, 0);
});

test('a double-logged line (no time apart) is not the user repeating', () => {
  const r = heardSummary({ chats: [chat('c', [[100, 'set a timer for ten minutes', 'voice'], [99.5, 'set a timer for ten minutes', 'voice']])], now: NOW });
  assert.equal(r.repeats, 0);
});

test('typed and spoken are counted apart, and a new chat is a new start', () => {
  const r = heardSummary({
    chats: [
      chat('a', [[100, 'send the report to my boss']]),
      chat('b', [[60, 'send the report to my boss']]),
      chat('c', [[50, 'remind me about the dentist', 'voice'], [30, 'remind me about the dentist']]),
    ],
    now: NOW,
  });
  assert.equal(r.repeats, 0);
  assert.equal(r.bySource.typed.turns, 3);
  assert.equal(r.bySource.voice.turns, 1);
});

test('old turns are outside the window', () => {
  const r = heardSummary({ chats: [chat('c', [[8 * 86400, 'open the notes folder', 'voice'], [8 * 86400 - 30, 'open the notes folder', 'voice']])], now: NOW, days: 7 });
  assert.equal(r.turns, 0);
});

test('Bangla keeps its vowel signs when normalised', () => {
  assert.equal(normalise('আমার ফাইলটা খোলো!'), 'আমার ফাইলটা খোলো');
  assert.ok(similarity(normalise('আমার ফাইলটা খোলো'), normalise('আমার ফাইলটা খোলো তো')) >= 0.75);
  assert.equal(isBackchannel('ঠিক আছে'), true);
});

test('similarity bounds', () => {
  assert.equal(similarity('abc', 'abc'), 1);
  assert.equal(similarity('', 'abc'), 0);
  assert.ok(similarity('open the note', 'close a window') < 0.5);
});

test('garbage in, zeros out', () => {
  const r = heardSummary({ chats: 'nope', now: NOW });
  assert.equal(r.turns, 0);
  assert.equal(r.rate, 0);
  assert.throws(() => heardSummary({ chats: [] }));
});
