'use strict';
// Plan D6: "what did we talk about" — past conversations grouped by conversation, no model call.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ShimDatabase } = require('./_memory-sqlite-shim');
const { openMemoryDb, closeMemoryDb } = require('../../electron/services/memory/db');
const { MemoryStore } = require('../../electron/services/memory/store');

const NOW = Date.UTC(2026, 11, 15, 10, 0, 0);
const DAY = 24 * 3600 * 1000;

function store(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-mem-conv-'));
  const { db } = openMemoryDb(dir, { driver: ShimDatabase });
  const s = new MemoryStore(db, { now: () => NOW });
  t.after(() => { closeMemoryDb(db); fs.rmSync(dir, { recursive: true, force: true }); });
  return s;
}
const say = (s, id, ts, lines) => s.appendTurns({ channel: 'voice', sessionId: id, turns: lines.map(([speaker, text], i) => ({ speaker, text, ts: ts + i * 1000 })) });

test('newest first, each with how it opened; awareness lines never count', (t) => {
  const s = store(t);
  say(s, 'a', NOW - 2 * DAY, [['user', 'Plan the trip to Sylhet'], ['assistant', 'Sure, by train?']]);
  say(s, 'b', NOW - DAY, [['user', 'What is the weather in Dhaka?'], ['assistant', 'Warm and dry.']]);
  say(s, 'c', NOW - 3600e3, [['awareness', 'User opened Code']]);
  const all = s.conversations({ sinceTs: 0, untilTs: NOW });
  assert.deepEqual(all.map((c) => c.opening), ['What is the weather in Dhaka?', 'Plan the trip to Sylhet']);
  assert.equal(all[0].turns, 2);
});

test('a query keeps the conversations with a line holding all its words, and shows that line', (t) => {
  const s = store(t);
  say(s, 'a', NOW - 2 * DAY, [['user', 'Plan the trip to Sylhet'], ['assistant', 'Sure, by train to Sylhet?']]);
  say(s, 'b', NOW - DAY, [['user', 'What is the weather in Dhaka?']]);
  const hits = s.conversations({ query: 'Sylhet train' });
  assert.equal(hits.length, 1);
  assert.deepEqual(hits[0].matches, [{ speaker: 'assistant', text: 'Sure, by train to Sylhet?' }]);
  assert.equal(s.conversations({ query: '100%_' }).length, 0, 'like wildcards are taken literally');
});

test('a time window keeps only conversations that overlap it', (t) => {
  const s = store(t);
  say(s, 'a', NOW - 3 * DAY, [['user', 'old talk']]);
  say(s, 'b', NOW - 3600e3, [['user', 'today talk']]);
  const today = s.conversations({ sinceTs: NOW - 12 * 3600e3, untilTs: NOW });
  assert.deepEqual(today.map((c) => c.opening), ['today talk']);
});
