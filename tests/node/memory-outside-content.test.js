'use strict';
// Wave 0 R1: a turn in which the brain read outside content (a web page, mail, a file, the screen)
// marks its conversation in memory, so the digest keeps nothing inferred from it. The engine says so
// in its `run` event (`outside`); before this, no caller ever set the store's `external` flag.
// The model is a fake: no real calls. Run: node --test tests/node/memory-outside-content.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MemoryService } = require('../../electron/services/memory/service');
const { DIGEST } = require('../../electron/services/memory/config');
const { createMemoryScope } = require('../../electron/services/identity/memory-scope');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

const MIN = 60 * 1000;
const SAID = 'My shift at the city hospital starts at seven every morning';

function setup(t) {
  const clock = { t: new Date(2026, 11, 15, 10, 0).getTime() };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-outside-'));
  const svc = new MemoryService({ baseDir: dir, now: () => clock.t });
  assert.equal(svc.init().ok, true, svc.reason);
  t.after(() => { svc.shutdown(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows */ } });
  const calls = [];
  svc.setLlm(async (req) => { calls.push(req); return { text: '{"memories":[]}', costUsd: 0.001 }; });
  return { svc, clock, calls };
}

function talk(svc, clock, sessionId) {
  return svc.appendTurns({ channel: 'voice', sessionId, turns: [
    { speaker: 'user', text: SAID, ts: clock.t - 3 * MIN, sourceRef: `${sessionId}:0` },
    { speaker: 'user', text: 'What does the hospital page say about it?', ts: clock.t - 2 * MIN, sourceRef: `${sessionId}:1` },
    { speaker: 'assistant', text: 'The page says shifts moved to eight.', ts: clock.t - MIN, sourceRef: `${sessionId}:2` },
  ] });
}

const flag = (svc, sessionId) => svc.store.getSession(`voice:${sessionId}`)?.external_content;
/** Enough of the identity service for a scope that is switched off. */
const IDENTITY = { fusion: { subscribe: () => () => {} }, isEnabled: () => false, now: () => Date.now() };
const RUN = { status: 'completed', trigger: 'user', toolCalls: 1, durationMs: MIN, tools: ['WebFetch'] };

test('a run that read outside content marks its chat; a run that did not leaves it alone', (t) => {
  const { svc, clock } = setup(t);
  const key = talk(svc, clock, 'c1').sessionKey;
  assert.equal(svc.store.getSession(key).external_content, 0);
  assert.equal(svc.noteOutside({ ...RUN, chat: 'c1' }).marked, false, 'no outside flag on the run');
  assert.equal(svc.noteOutside({ ...RUN, chat: 'c1', outside: 'yes' }).marked, false, 'only true counts');
  assert.equal(svc.store.getSession(key).external_content, 0);
  assert.deepEqual(svc.noteOutside({ ...RUN, chat: 'c1', outside: true }), { marked: true, sessionKey: key });
  assert.equal(svc.store.getSession(key).external_content, 1);
  // Later turns of the same chat keep the mark.
  svc.appendTurns({ channel: 'voice', sessionId: 'c1', turns: [{ speaker: 'user', text: 'Thanks', ts: clock.t, sourceRef: 'c1:3' }] });
  assert.equal(svc.store.getSession(key).external_content, 1);
});

test('the run may end before the chat is saved: the chat is marked when its turns come in', (t) => {
  const { svc, clock } = setup(t);
  const out = svc.noteOutside({ ...RUN, chat: 'c2', outside: true });
  assert.equal(out.marked, false);
  assert.equal(out.why, 'waiting_for_turns');
  talk(svc, clock, 'other');
  assert.equal(flag(svc, 'other'), 0, 'another chat is not marked');
  talk(svc, clock, 'c2');
  assert.equal(flag(svc, 'c2'), 1);
  assert.equal(svc._outsideChats.size, 0);
});

test('only a bounded number of chats wait for their turns', (t) => {
  const { svc } = setup(t);
  for (let i = 0; i < 80; i += 1) svc.noteOutside({ ...RUN, chat: `w${i}`, outside: true });
  assert.equal(svc._outsideChats.size, 50);
  assert.ok(svc._outsideChats.has('voice:w79') && !svc._outsideChats.has('voice:w0'));
});

test('a run with no chat named marks the conversation that was going on', (t) => {
  const { svc, clock } = setup(t);
  assert.equal(svc.noteOutside({ ...RUN, outside: true }).why, 'no_session');
  talk(svc, clock, 'c3');
  assert.equal(svc.noteOutside({ ...RUN, outside: true }).sessionKey, 'voice:c3');
  assert.equal(flag(svc, 'c3'), 1);
});

test('the digest of a marked chat is told about the outside content; an unmarked one is not', async (t) => {
  const { svc, clock, calls } = setup(t);
  talk(svc, clock, 'plain');
  talk(svc, clock, 'web');
  svc.noteOutside({ ...RUN, chat: 'web', outside: true });
  clock.t += DIGEST.quietMs + MIN;
  for (let i = 0; i < 4; i += 1) await svc.tick();
  const asked = calls.filter((c) => String(c.user).includes(SAID));
  assert.equal(asked.length, 2, 'both chats were digested');
  assert.equal(asked.filter((c) => c.user.includes('NOTE: during this conversation the assistant read outside content')).length, 1);
});

test('memory off: nothing is noted and nothing throws', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-outside-off-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows */ } });
  const svc = new MemoryService({ baseDir: dir, enabled: false });
  assert.equal(svc.noteOutside({ ...RUN, chat: 'c1', outside: true }).marked, false);
  assert.equal(svc.noteOutside(null).marked, false);
});

test('the engine run event carries the yes/no to the app, and nothing else new', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-outside-vb-'));
  const runs = [];
  try {
    const mgr = new VoiceBetaManager({ userDataDir: dir, recordRun: (r) => runs.push(r) });
    mgr._session = { chat: 'chat-1' };
    mgr._onRun({ mode: 'new', status: 'completed', tool_calls: 1, outside: true });
    mgr._onRun({ mode: 'new', status: 'completed', tool_calls: 1, outside: 'a web page' });
    mgr._onRun({ mode: 'new', status: 'completed', tool_calls: 1 });
    mgr._session = null;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  assert.equal(runs[0].outside, true);
  assert.equal(runs[0].chat, 'chat-1');
  assert.ok(!('outside' in runs[1]) && !('outside' in runs[2]));
});

test('with a memory per person, the Owner\'s store is told', () => {
  const told = [];
  const owner = { noteOutside: (run) => { told.push(run); return { marked: true }; } };
  const scope = createMemoryScope({ identity: IDENTITY, ownerMemory: () => owner });
  assert.deepEqual(scope.noteOutside({ chat: 'c1', outside: true }), { marked: 1 });
  assert.equal(told.length, 1);
  const none = createMemoryScope({ identity: IDENTITY, ownerMemory: () => null });
  assert.deepEqual(none.noteOutside({ chat: 'c1', outside: true }), { marked: 0 });
});
