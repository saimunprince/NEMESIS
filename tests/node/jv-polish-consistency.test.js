// UI consistency helpers (dist/jv-polish.js section H). The DOM part is checked in a smoke run.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const { samePreview, localName, friendlyIdentity } = require(path.join(__dirname, '..', '..', 'dist', 'jv-polish.js'));

test('a history preview that only repeats the title counts as the same', () => {
  assert.equal(samePreview('Explain how Wi-Fi works in simple words', 'Explain how Wi-Fi works in simple words'), true);
  assert.equal(samePreview('What can you do?', '  what can you do?  '), true);
  assert.equal(samePreview('Plan my day', 'Plan my day…'), true);
  assert.equal(samePreview('ফোন করা', 'ফোন করা'), true);
});

test('a preview that adds something stays', () => {
  assert.equal(samePreview('What is 6 times 7? Reply', 'What is 6 times 7? Reply with just the number.'), false);
  assert.equal(samePreview('What can you do?', 'Hello. I am Jarvis.'), false);
  assert.equal(samePreview('', ''), false);
  assert.equal(samePreview('New Chat', 'No messages yet'), false);
});

test('a local-only account shows the profile name, else the part before @local', () => {
  assert.equal(localName('sanmu@local', 'Prince'), 'Prince');
  assert.equal(localName('sanmu@local', '  Rahim   Ahmed '), 'Rahim Ahmed');
  assert.equal(localName('sanmu@local', ''), 'sanmu');
  assert.equal(localName('someone@gmail.com', ''), '');
});

test('only a bare name@local is rewritten', () => {
  assert.equal(friendlyIdentity('sanmu@local', ''), 'sanmu');
  assert.equal(friendlyIdentity(' sanmu@local ', 'Prince'), 'Prince');
  assert.equal(friendlyIdentity('prince@gmail.com', 'Prince'), 'prince@gmail.com');
  assert.equal(friendlyIdentity('Linked by sanmu@local', 'Prince'), 'Linked by sanmu@local');
  assert.equal(friendlyIdentity(undefined, 'x'), '');
});

const { matchTimes, stampText } = require(path.join(__dirname, '..', '..', 'dist', 'jv-polish.js'));

test('chat bubbles get the time of their saved message, in order', () => {
  const messages = [
    { role: 'user', text: 'Reply with just the word ok.', timestamp: 100 },
    { role: 'assistant', text: '', timestamp: 150 },
    { role: 'assistant', text: '**Ok.** Done', timestamp: 200 },
    { role: 'user', text: 'এটা কেডা আবার?', timestamp: 300 },
  ];
  assert.deepEqual(matchTimes(['Reply with just the word ok.', 'Ok. Done', 'এটা কেডা আবার?'], messages), [100, 200, 300]);
});

test('a bubble with no saved message gets no time, and the rest still line up', () => {
  const messages = [{ text: 'hi', timestamp: 1 }, { text: 'Right here, Sir.', timestamp: 2 }];
  assert.deepEqual(matchTimes(['hi', 'Something streamed but not saved', 'Right here, Sir.'], messages), [1, null, 2]);
  assert.deepEqual(matchTimes(['hi'], null), [null]);
  assert.deepEqual(matchTimes([''], messages), [null]);
});

test('times read as people say them', () => {
  const now = new Date(2026, 11, 3, 20, 0).getTime();
  assert.match(stampText(new Date(2026, 11, 3, 18, 42).getTime(), now), /^6:42\sPM$/);
  assert.match(stampText(new Date(2026, 11, 2, 9, 5).getTime(), now), /^Yesterday 9:05\sAM$/);
  assert.match(stampText(new Date(2026, 10, 20, 9, 5).getTime(), now), /^20 Nov, 9:05\sAM$/);
  assert.match(stampText(new Date(2025, 10, 20, 9, 5).getTime(), now), /^20 Nov 2025, 9:05\sAM$/);
  assert.equal(stampText(NaN, now), '');
});
