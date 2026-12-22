'use strict';
// All the characters share one memory (owner, 21 Dec 2026): each one knows the others'
// conversations, and every line says which character was talking (memory/character-names.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { openMemoryDb, closeMemoryDb } = require('../../electron/services/memory/db');
const { MemoryStore } = require('../../electron/services/memory/store');
const { MemoryContext } = require('../../electron/services/memory/context');
const { characterName, noteCharacterName } = require('../../electron/services/memory/character-names');

function freshStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-mem-shared-'));
  const { db } = openMemoryDb(dir, { driver: ShimDatabase });
  const store = new MemoryStore(db, { now: () => Date.UTC(2026, 11, 21, 10) });
  t.after(() => closeMemoryDb(db));
  return store;
}

test('names: ready-made roles by name, an own character by the name it was given, else "another character"', () => {
  assert.equal(characterName('male_bro'), 'Bro');
  assert.equal(characterName('female_girlfriend'), 'Girlfriend');
  assert.equal(characterName(''), '');
  assert.equal(characterName('custom_abc'), 'another character');
  noteCharacterName('custom_abc', 'Riya\n[x]');
  assert.equal(characterName('custom_abc'), 'Riya x');
  noteCharacterName('female_girlfriend', 'Mira');
  assert.equal(characterName('female_girlfriend'), 'Mira');
  noteCharacterName('female_girlfriend', 'Girlfriend');
});

test("the last conversation is shared: Jarvis knows what was said with Bro, and that Bro said it", (t) => {
  const store = freshStore(t);
  store.appendTurns({
    channel: 'voice', sessionId: 's-bro', characterId: 'male_bro',
    turns: [{ speaker: 'user', text: 'I am going to Sylhet on Friday' }, { speaker: 'assistant', text: 'Sylhet trip, nice, bring tea back' }],
  });
  const ctx = new MemoryContext(store, null);
  const card = ctx.stateCard({ mind: 'voice', characterId: 'male_jarvis' });
  assert.match(card.text, /Sylhet on Friday/);
  assert.match(card.text, /you were Bro then/);
  // Bro sees its own last conversation without a label.
  const own = ctx.stateCard({ mind: 'voice', characterId: 'male_bro' });
  assert.match(own.text, /Sylhet on Friday/);
  assert.doesNotMatch(own.text, /you were Bro then/);
});

test('a found conversation of another character says whose it was', () => {
  const ctx = new MemoryContext({ now: () => 0 }, null);
  const result = {
    status: 'FOUND',
    items: [{ kind: 'turn', characterId: 'female_girlfriend', whenText: 'yesterday', context: [{ speaker: 'user', text: 'my exam is on Monday' }, { speaker: 'assistant', text: 'you will do great' }] }],
  };
  const text = ctx.formatRecall(result, { mind: 'voice', characterId: 'male_jarvis' });
  assert.match(text, /\[conversation, yesterday, with Girlfriend\]/);
  assert.match(text, /you as Girlfriend: "you will do great"/);
  const same = ctx.formatRecall(result, { mind: 'voice', characterId: 'female_girlfriend' });
  assert.doesNotMatch(same, /with Girlfriend/);
});
