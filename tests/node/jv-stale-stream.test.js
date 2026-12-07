'use strict';
// A saved chat whose last turn never finished (7 Dec 2026: the Ollama host was off, the turn hung,
// the message was saved with isStreaming: true) must open as "Interrupted" with Retry, not as
// "Thinking…" forever. dist/jv-polish.js section O settles such messages when the chats load.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const polish = require('../../dist/jv-polish.js');

test('an empty unfinished reply says Interrupted and stops streaming', () => {
  const m = { id: 'beta-a-1', role: 'assistant', text: '', isStreaming: true, voiceLane: 'beta', steps: [{ id: 's1', type: 'thinking', content: 'Your local model has a small memory…' }] };
  const out = polish.settleMessage(m);
  assert.strictEqual(out.isStreaming, false);
  assert.strictEqual(out.interrupted, true);
  assert.strictEqual(out.text, polish.INTERRUPTED);
  // Drawn from its steps: the answer bubble says Interrupted (no second note under it).
  assert.deepStrictEqual(out.steps.map((s) => [s.type, s.content]), [['thinking', 'Your local model has a small memory…'], ['response', polish.INTERRUPTED]]);
  assert.strictEqual(m.isStreaming, true, 'the original is not changed');
});

test('a reply cut mid-way keeps its words and gets a short note; running steps stop', () => {
  const out = polish.settleMessage({
    id: 'a2', role: 'assistant', text: 'Checking now', isStreaming: true, timestamp: 5,
    steps: [{ id: 's', type: 'action', isActive: true, content: 'Searching the web' }],
  });
  assert.strictEqual(out.text, 'Checking now');
  assert.strictEqual(out.steps[0].isActive, false);
  // The words go in as the answer (a reply with steps shows only its steps), then the note.
  assert.deepStrictEqual(out.steps[1], { id: 'jv-said-a2', type: 'response', content: 'Checking now', timestamp: 5 });
  assert.deepStrictEqual(out.steps[2], { id: 'jv-int-a2', type: 'status', content: polish.INTERRUPTED, timestamp: 5 });
});

test('a cut reply whose words already sit in a response step gets only the note', () => {
  const out = polish.settleMessage({ id: 'a3', role: 'assistant', text: 'Hello Sir', isStreaming: true, timestamp: 7,
    steps: [{ id: 'r', type: 'response', content: 'Hello Sir' }] });
  assert.deepStrictEqual(out.steps.map((s) => s.type), ['response', 'status']);
});

test('a Gemini Live reply without steps just stops streaming', () => {
  const out = polish.settleMessage({ id: 'live-a-1', role: 'assistant', text: 'Good afternoon, Sir.', isStreaming: true });
  assert.deepStrictEqual(out, { id: 'live-a-1', role: 'assistant', text: 'Good afternoon, Sir.', isStreaming: false, interrupted: true });
});

test('a half-heard user line is kept as said; an empty one goes', () => {
  assert.deepStrictEqual(polish.settleMessage({ role: 'user', text: 'play some music', isStreaming: true, source: 'voice' }),
    { role: 'user', text: 'play some music', isStreaming: false, source: 'voice' });
  assert.strictEqual(polish.settleMessage({ role: 'user', text: '  ', isStreaming: true }), null);
});

test('settleChat: untouched chats come back as the same object; others are settled', () => {
  const clean = { id: 1, messages: [{ role: 'user', text: 'hi' }, { role: 'assistant', text: 'Hello', isStreaming: false }] };
  assert.strictEqual(polish.settleChat(clean), clean);
  assert.strictEqual(polish.settleChat(null), null);
  assert.deepStrictEqual(polish.settleChat({ id: 2 }), { id: 2 });
  const stale = { id: 3, title: 't', messages: [{ role: 'user', text: 'hello' }, { role: 'user', text: '', isStreaming: true }, { role: 'assistant', text: '', isStreaming: true, steps: [] }] };
  const out = polish.settleChat(stale);
  assert.notStrictEqual(out, stale);
  assert.strictEqual(out.title, 't');
  assert.strictEqual(out.messages.length, 2);
  assert.ok(out.messages.every((m) => m.isStreaming !== true));
  // Retry now finds the user's last words (lastUserText skips streaming messages).
  assert.strictEqual(polish.lastUserText(out.messages), 'hello');
});

test('the chat loader the bundle rule hooks into is still where the rule expects it', () => {
  const bundle = fs.readFileSync(path.join(__dirname, '..', '..', 'dist', 'assets', 'index-jctDx1f9.js'), 'utf8');
  const find = 'const j0=(Array.isArray(a0)?a0:[])[d0(186)](RCe)';
  assert.ok(bundle.includes('/*jv:stale-stream*/') || bundle.split(find).length === 2, 'load-chats mapping found once (or already patched)');
});
