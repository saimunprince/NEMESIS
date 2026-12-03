'use strict';
// Work-desk memory bridge: engine `memory` events (jarvis_voice/app_memory.py) run on the memory
// service and the result is POSTed to /memory/result (voice-beta-manager.js _onMemory).
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

function fakeMemory() {
  const calls = [];
  return {
    calls,
    remember(input) { calls.push(['remember', input]); return { ok: true, id: 7, uid: 'u7', pinned: false, duplicate: false, message: 'Saved to memory.' }; },
    async recallHybrid(input) { calls.push(['recall', input]); return { ok: true, status: 'FOUND', items: [{ id: 7, text: 'secret row' }], text: '- (maybe) Their favourite colour is teal.' }; },
    forgetByQuery(input) { calls.push(['forget', input]); return { ok: true, id: 7, forgotten: 'x', message: 'Forgotten: "x".' }; },
  };
}

function managerWith(memory) {
  const mgr = new VoiceBetaManager({ userDataDir: os.tmpdir(), memory });
  const posts = [];
  mgr._request = async (method, route, body) => { posts.push([method, route, body]); return { status: 200, data: { ok: true } }; };
  return { mgr, posts };
}

test('remember runs on the memory service with voice provenance and posts the result', async () => {
  const memory = fakeMemory();
  const { mgr, posts } = managerWith(memory);
  await mgr._onMemory({ event: 'memory', id: 'abc123', action: 'remember', args: { text: '  Their favourite\ncolour is teal. ', about: 'colour', pin: true, source: 'user' } });
  assert.deepEqual(memory.calls[0], ['remember', { text: 'Their favourite colour is teal.', source: 'voice', sourceRef: 'remember:work', about: 'colour' }]);
  assert.deepEqual(posts[0], ['POST', '/memory/result', { id: 'abc123', result: { ok: true, message: 'Saved to memory.', duplicate: false } }]);
});

test('recall returns only status and text; forget goes by query', async () => {
  const memory = fakeMemory();
  const { mgr, posts } = managerWith(memory);
  await mgr._onMemory({ id: 'r1', action: 'recall', args: { query: 'teal'.repeat(200) } });
  assert.equal(memory.calls[0][1].query.length, 300, 'query capped');
  assert.deepEqual(posts[0][2].result, { ok: true, status: 'FOUND', text: '- (maybe) Their favourite colour is teal.' });
  await mgr._onMemory({ id: 'f1', action: 'forget', args: { query: 'favourite colour' } });
  assert.deepEqual(memory.calls[1], ['forget', { query: 'favourite colour', mind: 'voice' }]);
  assert.deepEqual(posts[1][2].result, { ok: true, message: 'Forgotten: "x".' });
});

test('bad input, unknown actions and bad ids never reach the service', async () => {
  const memory = fakeMemory();
  const { mgr, posts } = managerWith(memory);
  await mgr._onMemory({ id: 'a1', action: 'forgetMemory', args: { id: 1 } });
  await mgr._onMemory({ id: 'a2', action: 'remember', args: { text: '   ' } });
  await mgr._onMemory({ id: 'a3', action: 'remember', args: { text: 'x'.repeat(1001) } });
  await mgr._onMemory({ id: 'a4', action: 'recall', args: { query: 42 } });
  await mgr._onMemory({ id: 'a5', action: 'remember', args: ['not', 'an', 'object'] });
  await mgr._onMemory({ id: '../bad id', action: 'remember', args: { text: 'x' } });
  assert.equal(memory.calls.length, 0);
  assert.deepEqual(posts.map((p) => p[2].result.code), ['bad_action', 'empty', 'too_long', 'empty', 'empty']);
});

test('service failures and a missing service come back as plain errors', async () => {
  const memory = fakeMemory();
  memory.remember = () => ({ ok: false, reason: 'paused', message: 'Memory is paused, so this was not saved.' });
  memory.recallHybrid = async () => { throw new Error('db closed'); };
  const { mgr, posts } = managerWith(memory);
  await mgr._onMemory({ id: 'e1', action: 'remember', args: { text: 'x y' } });
  assert.deepEqual(posts[0][2].result, { ok: false, code: 'paused', message: 'Memory is paused, so this was not saved.' });
  await mgr._onMemory({ id: 'e2', action: 'recall', args: { query: 'x' } });
  assert.equal(posts[1][2].result.code, 'memory_failed');
  const bare = managerWith(undefined);
  await bare.mgr._onMemory({ id: 'e3', action: 'remember', args: { text: 'x' } });
  assert.equal(bare.posts[0][2].result.code, 'unavailable');
});
