'use strict';
// Jarvis Voice, 7 Dec 2026 (smoke profile, Ollama hunter-fast): after "Start a new chat" the
// question showed twice. The second send came from the chat box path again (a fresh `typed`
// line 36 s later, while the first answer was still being spoken: Retry under that answer), it cut
// the spoken answer, and its own turn ended `error_during_execution` with 0 tokens. Its message got
// no reply and no card, and the voice pill stayed on "Jarvis is thinking".
// dist/jv-polish.js section R: a turn that ends with the newest line unanswered puts a card on it;
// Retry waits while Jarvis is still speaking. The bundle hands every engine message to it
// (tools/patch-bundle.js 'voice turn with no answer').
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const polish = require('../../dist/jv-polish.js');

const NOW = 1796645825145; // 18:17:05.145, the failed turn's end
const user = (id, text, at) => ({ id, role: 'user', text, timestamp: at, source: 'chat' });
const reply = (id, steps) => ({ id, role: 'assistant', text: '', isStreaming: false, voiceLane: 'beta', steps });

/** A stand-in for the app's transcript (the bundle's l0e): an ordered Map plus add / pushStep. */
function fakeTranscript(messages) {
  const owned = new Map(messages.map((m) => [m.id, m]));
  return {
    owned,
    closed: false,
    add(m) { owned.set(m.id, m); },
    pushStep(m, st) { const cur = owned.get(m.id) || m; owned.set(m.id, { ...cur, steps: [...(cur.steps || []), st] }); },
  };
}
function fakeSession(transcript, snapshot = { phase: 'thinking' }) {
  return {
    transcript, snapshot, replyOpen: false, botSpeaking: false,
    get active() { return this.snapshot.phase !== 'off'; },
    set(patch) { this.snapshot = { ...this.snapshot, ...patch }; },
  };
}

test('the 7 Dec case: a line whose turn errored with nothing said gets an error card', () => {
  const answered = [user('u1', 'What is my favourite colour?', NOW - 40000), reply('a1', [{ id: 's', type: 'response', content: 'Teal.' }])];
  const tr = fakeTranscript([...answered, user('u2', 'What is my favourite colour?', NOW - 3568)]);
  const session = fakeSession(tr);
  polish.onBetaMessage(session, { type: 'jarvis-error', code: 'session_unknown', detail: 'error_during_execution' }, NOW);
  const plan = polish.onBetaMessage(session, { type: 'jarvis-activity', state: 'idle', aborted: false, steps: 2 }, NOW);
  assert.strictEqual(plan.kind, 'error');
  const list = [...tr.owned.values()];
  assert.strictEqual(list.length, 4);
  const card = list[3];
  assert.strictEqual(card.role, 'assistant');
  assert.strictEqual(card.isStreaming, false);
  assert.strictEqual(card.jvTurnCard, 'error');
  assert.deepStrictEqual(card.steps.map((s) => s.type), ['response', 'status']);
  assert.strictEqual(card.steps[0].content, polish.TURN_CARD.error.say);
  assert.strictEqual(session.snapshot.phase, 'listening', 'the pill no longer says "thinking"');
  assert.strictEqual(session.__jvTurnErr, null, 'the error belongs to that turn only');
});

test('a turn cut by push-to-talk with nothing said: the line says it was stopped', () => {
  const tr = fakeTranscript([user('u1', 'Hi', NOW - 3568)]);
  const plan = polish.onBetaMessage(fakeSession(tr), { type: 'jarvis-activity', state: 'idle', aborted: true }, NOW);
  assert.strictEqual(plan.kind, 'stopped');
  assert.strictEqual([...tr.owned.values()].pop().jvTurnCard, 'stopped');
});

test('a turn that completed without a word: "no answer" card', () => {
  const plan = polish.turnCardPlan([user('u1', 'Hi', NOW - 9000)], { aborted: false }, null, NOW);
  assert.strictEqual(plan.kind, 'empty');
  assert.strictEqual(plan.into, null);
});

test('an answered line gets nothing (normal turns are untouched)', () => {
  const tr = fakeTranscript([user('u1', 'Hi', NOW - 9000), reply('a1', [{ id: 't', type: 'thinking', content: 'lean notice' }, { id: 'r', type: 'response', content: 'Hello.' }])]);
  const session = fakeSession(tr, { phase: 'speaking' });
  assert.strictEqual(polish.onBetaMessage(session, { type: 'jarvis-activity', state: 'idle', aborted: false }, NOW), null);
  assert.strictEqual(tr.owned.size, 2);
  assert.strictEqual(session.snapshot.phase, 'speaking', 'a turn with an answer keeps its phase');
});

test('a tool step or the quiet card counts as an answer', () => {
  const tool = reply('a1', [{ id: 'x', type: 'action', content: 'Searching the web' }]);
  assert.strictEqual(polish.turnCardPlan([user('u1', 'Hi', NOW - 9000), tool], { aborted: false }, null, NOW), null);
  const quiet = { id: 'q1', role: 'assistant', text: '', betaQuiet: { why: 'aside', count: 1 } };
  assert.strictEqual(polish.turnCardPlan([user('u1', 'Hi', NOW - 9000), quiet], { aborted: false }, null, NOW), null);
});

test('a line typed just now that cut the previous turn is not marked (its own turn comes next)', () => {
  const msgs = [user('u1', 'First', NOW - 20000), reply('a1', [{ id: 'r', type: 'response', content: 'Half an ans' }]), user('u2', 'Second', NOW - 300)];
  assert.strictEqual(polish.turnCardPlan(msgs, { aborted: true }, null, NOW), null);
  assert.strictEqual(polish.turnCardPlan(msgs, { aborted: false }, null, NOW), null);
  // ...but an error on that turn is reported at once.
  assert.strictEqual(polish.turnCardPlan(msgs, { aborted: false }, { code: 'x' }, NOW).kind, 'error');
});

test('an answer bubble holding only the thinking note gets the card steps instead of a second bubble', () => {
  const thinking = { ...reply('a1', [{ id: 't', type: 'thinking', content: 'Your local model has a small memory…' }]), isStreaming: true };
  const tr = fakeTranscript([user('u1', 'Hi', NOW - 9000), thinking]);
  const plan = polish.onBetaMessage(fakeSession(tr), { type: 'jarvis-activity', state: 'idle', aborted: false }, NOW);
  assert.strictEqual(plan.into.id, 'a1');
  assert.strictEqual(tr.owned.size, 2);
  assert.deepStrictEqual(tr.owned.get('a1').steps.map((s) => s.type), ['thinking', 'response', 'status']);
});

test('other engine messages and a closed or missing transcript change nothing', () => {
  const tr = fakeTranscript([user('u1', 'Hi', NOW - 9000)]);
  assert.strictEqual(polish.onBetaMessage(fakeSession(tr), { type: 'jarvis-latency', ms: 300 }, NOW), null);
  assert.strictEqual(polish.onBetaMessage(fakeSession(tr), { type: 'jarvis-activity', state: 'working', label: 'x' }, NOW), null);
  assert.strictEqual(tr.owned.size, 1);
  tr.closed = true;
  assert.strictEqual(polish.onBetaMessage(fakeSession(tr), { type: 'jarvis-activity', state: 'idle' }, NOW), null);
  assert.strictEqual(polish.onBetaMessage(fakeSession(null), { type: 'jarvis-activity', state: 'idle' }, NOW), null);
  assert.strictEqual(polish.onBetaMessage(null, null), null);
});

test('Retry waits while Jarvis is speaking or working, not otherwise', () => {
  const s = fakeSession(null, { phase: 'listening' });
  assert.strictEqual(polish.voiceBusy(s), false);
  s.botSpeaking = true; assert.strictEqual(polish.voiceBusy(s), true);
  s.botSpeaking = false; s.replyOpen = true; assert.strictEqual(polish.voiceBusy(s), true);
  s.replyOpen = false; s.snapshot = { phase: 'thinking' }; assert.strictEqual(polish.voiceBusy(s), true);
  s.snapshot = { phase: 'listening', activity: { label: 'x' } }; assert.strictEqual(polish.voiceBusy(s), true);
  s.snapshot = { phase: 'off' }; s.botSpeaking = true; assert.strictEqual(polish.voiceBusy(s), false, 'a session that ended is not busy');
  assert.strictEqual(polish.voiceBusy(null), false);
});

test('the bundle hands every voice engine message to the polish layer, once, before it handles it', () => {
  const bundle = fs.readFileSync(path.join(__dirname, '../../dist/assets/index-jctDx1f9.js'), 'utf8');
  const hook = 'try{globalThis.__jvBetaMsg&&globalThis.__jvBetaMsg(this,n)}catch{}/*jv:turn-card*/';
  assert.strictEqual(bundle.split(hook).length, 2);
  const at = bundle.indexOf(hook);
  assert.ok(bundle.slice(at - 60, at).endsWith('n=t&&typeof t===e(308)?t:{};'), 'right at the start of onServerMessage');
  const patch = fs.readFileSync(path.join(__dirname, '../../tools/patch-bundle.js'), 'utf8');
  assert.ok(patch.includes("done: '/*jv:turn-card*/'"));
  const polishSrc = fs.readFileSync(path.join(__dirname, '../../dist/jv-polish.js'), 'utf8');
  assert.ok(polishSrc.includes('window.__jvBetaMsg = (session, msg) =>'));
  assert.ok(/function retryLast\(button\) \{\s*\/\/[^\n]*\n\s*if \(voiceBusy\(betaSession\)\)/.test(polishSrc), 'Retry checks the session first');
});
