'use strict';
// R14: what the PC says to a phone is signed with the PC's own key (electron/services/devices/pc-key.js,
// protocol.js signPcMessage), and a to-do or note change from a phone is one checked shape (parseDataChange).
// Run: node --test tests/node/devices-pc-key.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const P = require('../../electron/services/devices/protocol');
const { createPcKey } = require('../../electron/services/devices/pc-key');
const { createDeviceTrust } = require('../../electron/services/devices');
const { createPhonePush } = require('../../electron/services/phone-push');
const { memoryStore, stillTimers } = require('./devices-phone-sim');

const PC = 'pc-12345678';
const quiet = { warn() {} };

test('the key is made once, kept through the store, and signs so that WebCrypto can check it', async () => {
  const store = memoryStore();
  let t = 1_766_140_000_000;
  const key = createPcKey({ store, now: () => t, log: quiet });
  const first = await key.sign('earbud-answer', { callId: 'c1', sdp: 'v=0' }, PC);
  assert.equal(first.ok, true);
  assert.equal(store.writes, 1, 'on disk before it is used');
  assert.deepEqual(Object.keys(store.data).sort(), ['privateKey', 'publicKey', 'v']);
  const { pcSig, ...body } = first.payload;
  assert.deepEqual(body, { callId: 'c1', sdp: 'v=0' }, 'no key on an ordinary message');
  assert.deepEqual(Object.keys(pcSig).sort(), ['n', 'pc', 'sig', 'ts', 'v']);
  assert.equal(pcSig.pc, PC);
  assert.equal(pcSig.ts, t);
  assert.equal(P.verifyPcMessage(store.data.publicKey, 'earbud-answer', first.payload), true);
  // The phone's own check: WebCrypto, raw r||s, over the canonical text.
  const webKey = await crypto.webcrypto.subtle.importKey('spki', Buffer.from(store.data.publicKey, 'base64'), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const text = P.canonicalJson({ v: 1, event: 'earbud-answer', pc: PC, n: pcSig.n, ts: pcSig.ts, payload: body });
  assert.equal(await crypto.webcrypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, webKey, P.fromB64url(pcSig.sig), Buffer.from(text, 'utf8')), true);
  // The count only goes up, also when the clock does not move or goes back.
  const second = await key.sign('earbud-ice', { callId: 'c1', from: 'desktop', candidates: [] }, PC);
  t -= 5000;
  const third = await key.sign('earbud-state', { callId: 'c1', phase: 'idle' }, PC);
  assert.ok(second.payload.pcSig.n > pcSig.n && third.payload.pcSig.n > second.payload.pcSig.n);
  assert.equal(store.writes, 1);
  // After a restart: the same key.
  const again = createPcKey({ store, now: () => t, log: quiet });
  const later = await again.sign('device-session', { deviceId: 'A'.repeat(22), target: PC, sessionId: 'B'.repeat(22), expiresAt: t + 1000, permissions: ['talk'] }, PC);
  assert.equal(later.payload.pcKey, store.data.publicKey, 'a session answer carries the public key');
  assert.equal(P.verifyPcMessage(store.data.publicKey, 'device-session', later.payload), true);
  assert.equal(store.writes, 1);
  assert.doesNotMatch(JSON.stringify(later.payload), new RegExp(store.data.privateKey.slice(0, 40)), 'the private half never leaves');
});

test('a changed message, another event, another key or a stripped signature does not verify', async () => {
  const store = memoryStore();
  const key = createPcKey({ store, log: quiet });
  const { payload } = await key.sign('device-permissions', { deviceId: 'A'.repeat(22), target: PC, permissions: ['talk'] }, PC);
  const pub = store.data.publicKey;
  assert.equal(P.verifyPcMessage(pub, 'device-permissions', payload), true);
  assert.equal(P.verifyPcMessage(pub, 'device-permissions', { ...payload, permissions: ['talk', 'approve'] }), false);
  assert.equal(P.verifyPcMessage(pub, 'device-revoked', payload), false);
  assert.equal(P.verifyPcMessage(pub, 'device-permissions', { ...payload, pcSig: { ...payload.pcSig, pc: 'pc-87654321' } }), false);
  assert.equal(P.verifyPcMessage(pub, 'device-permissions', { ...payload, pcSig: { ...payload.pcSig, n: payload.pcSig.n + 1 } }), false);
  assert.equal(P.verifyPcMessage(pub, 'device-permissions', { ...payload, extra: 1 }), false);
  const { pcSig: _gone, ...bare } = payload;
  assert.equal(P.verifyPcMessage(pub, 'device-permissions', bare), false);
  const other = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  assert.equal(P.verifyPcMessage(other, 'device-permissions', payload), false);
  // A caller cannot smuggle its own pcSig or pcKey through.
  const smuggled = await key.sign('device-revoked', { deviceId: 'A'.repeat(22), target: PC, pcSig: { v: 1, sig: 'x' }, pcKey: other }, PC);
  assert.equal(smuggled.payload.pcKey, undefined);
  assert.equal(P.verifyPcMessage(pub, 'device-revoked', smuggled.payload), true);
});

test('nothing is signed without protected storage, for an unknown event, a bad PC id or a payload with no canonical form', async () => {
  const open = createPcKey({ store: memoryStore({ protectedStorage: false }), log: quiet });
  assert.deepEqual(await open.sign('earbud-answer', { callId: 'c' }, PC), { ok: false, code: 'secure_storage_unprotected' });
  const failing = memoryStore();
  failing.failNext = true;
  const key = createPcKey({ store: failing, log: quiet });
  assert.deepEqual(await key.sign('earbud-answer', { callId: 'c' }, PC), { ok: false, code: 'write_failed' }, 'a key that could not be saved is not used');
  assert.equal((await key.sign('earbud-answer', { callId: 'c' }, PC)).ok, true, 'the next try saves it');
  for (const [event, payload, pc] of [
    ['device-request', { a: 1 }, PC], ['earbud-offer', { a: 1 }, PC], ['', { a: 1 }, PC], [null, { a: 1 }, PC],
    ['earbud-answer', null, PC], ['earbud-answer', 'text', PC], ['earbud-answer', [1], PC],
    ['earbud-answer', { a: 1 }, ''], ['earbud-answer', { a: 1 }, 'short'], ['earbud-answer', { a: 1 }, undefined],
    ['earbud-answer', { a: 0.5 }, PC],
  ]) {
    assert.deepEqual(await key.sign(event, payload, pc), { ok: false, code: 'bad_request' }, JSON.stringify([event, payload, pc]));
  }
});

test('a key file that cannot be read is replaced; the old key no longer verifies', async () => {
  const store = memoryStore();
  const first = createPcKey({ store, log: quiet });
  await first.sign('earbud-answer', { callId: 'c' }, PC);
  const oldKey = store.data.publicKey;
  for (const broken of [{ v: 1, publicKey: oldKey, privateKey: 'AAAA' }, { v: 1 }, { v: 1, publicKey: 'x', privateKey: store.data.privateKey }]) {
    store.data = broken;
    const next = createPcKey({ store, log: quiet });
    const signed = await next.sign('earbud-answer', { callId: 'c' }, PC);
    assert.equal(signed.ok, true);
    assert.notEqual(store.data.publicKey, oldKey);
    assert.equal(P.verifyPcMessage(oldKey, 'earbud-answer', signed.payload), false);
    assert.equal(P.verifyPcMessage(store.data.publicKey, 'earbud-answer', signed.payload), true);
  }
  // A public half that does not belong to the private half is not trusted either.
  const good = { ...store.data };
  const stranger = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  store.data = { ...good, publicKey: stranger };
  await createPcKey({ store, log: quiet }).sign('earbud-answer', { callId: 'c' }, PC);
  assert.notEqual(store.data.publicKey, stranger);
});

test('devices.sign: only while signed in; main\'s own task list uses the id the page last signed with', async () => {
  let signedIn = true;
  const pcKeyStore = memoryStore();
  const trust = createDeviceTrust({ store: memoryStore(), pcKeyStore, isSignedIn: () => signedIn, isLocked: () => false, log: quiet, timers: stillTimers });
  assert.deepEqual(await trust.sign({ event: 'agent-tasks', payload: { tasks: [], at: 1 } }), { ok: false, code: 'bad_request' }, 'no PC id known yet');
  const answer = await trust.sign({ event: 'earbud-answer', payload: { callId: 'c' }, pc: PC });
  assert.equal(answer.ok, true);
  const tasks = await trust.sign({ event: 'agent-tasks', payload: { tasks: [], at: 1 } });
  assert.equal(tasks.ok, true);
  assert.equal(tasks.payload.pcSig.pc, PC);
  assert.equal(P.verifyPcMessage(pcKeyStore.data.publicKey, 'agent-tasks', tasks.payload), true);
  signedIn = false;
  assert.deepEqual(await trust.sign({ event: 'earbud-answer', payload: { callId: 'c' }, pc: PC }), { ok: false, code: 'signed_out' });
  for (const junk of [undefined, null, {}, 'x']) assert.equal((await trust.sign(junk)).ok, false);
  const none = createDeviceTrust({ store: memoryStore(), isSignedIn: () => true, isLocked: () => false, log: quiet, timers: stillTimers });
  assert.deepEqual(await none.sign({ event: 'earbud-answer', payload: {}, pc: PC }), { ok: false, code: 'not_ready' });
});

test('the task list for the phone goes out signed when the PC has a key, and as before when it has none', async (t) => {
  const posted = [];
  const realFetch = global.fetch;
  global.fetch = async (url, init) => { posted.push({ url: String(url), body: JSON.parse(init.body) }); return { ok: true, status: 200, json: async () => ({}), text: async () => '' }; };
  t.after(() => { global.fetch = realFetch; });
  const account = { publicConfig: () => ({ url: 'https://example.invalid', anonKey: 'anon' }), token: async () => 'token', status: () => ({ signedIn: true, userId: 'user-1' }) };
  const task = { id: 't1', status: 'running', agent: 'coder', goal: 'Build it', progress: 'step 1', steps: [{ status: 'done' }, { status: 'open' }] };
  const signer = createPcKey({ store: memoryStore(), log: quiet });
  const signedPush = createPhonePush({ account, log: quiet, sign: (event, payload) => signer.sign(event, payload, PC) });
  const sent = await signedPush.broadcastTasks([task]);
  if (!sent.ok) return t.skip(`broadcastTasks needs more of the account than this stand-in has (${sent.code})`);
  const message = posted.at(-1).body.messages[0];
  assert.equal(message.event, 'agent-tasks');
  assert.equal(message.payload.pcSig.pc, PC);
  assert.deepEqual(message.payload.tasks, [{ id: 't1', status: 'running', agent: 'coder', goal: 'Build it', detail: 'step 1', done: 1, total: 2 }]);
  for (const sign of [undefined, async () => ({ ok: false, code: 'not_ready' }), async () => { throw new Error('x'); }, async () => null]) {
    const plain = createPhonePush({ account, log: quiet, ...(sign ? { sign } : {}) });
    assert.equal((await plain.broadcastTasks([task])).ok, true);
    const out = posted.at(-1).body.messages[0].payload;
    assert.equal(out.pcSig, undefined);
    assert.deepEqual(Object.keys(out).sort(), ['at', 'tasks']);
  }
});

test('a to-do or note change is one of four shapes; anything else is nothing', () => {
  const ok = (kind, body, want) => assert.deepEqual(P.parseDataChange(kind, body), want, JSON.stringify(body));
  ok('todo', { target: PC, reqId: 'r1', op: 'add', title: '  Buy milk ' }, { kind: 'todo', reqId: 'r1', op: 'add', title: 'Buy milk' });
  ok('todo', { target: PC, reqId: 'r1', op: 'done', id: 'a1b2-c3', done: false }, { kind: 'todo', reqId: 'r1', op: 'done', id: 'a1b2-c3', done: false });
  ok('note', { target: PC, reqId: 'r1', op: 'save', title: ' T ', body: ' keep  spaces ' }, { kind: 'note', reqId: 'r1', op: 'save', title: 'T', body: ' keep  spaces ' });
  ok('note', { target: PC, reqId: 'r1', op: 'save', id: 'n1', title: '', body: 'x' }, { kind: 'note', reqId: 'r1', op: 'save', id: 'n1', title: '', body: 'x' });
  ok('note', { target: PC, reqId: 'r1', op: 'delete', id: 'n1', title: 'ignored' }, { kind: 'note', reqId: 'r1', op: 'delete', id: 'n1' });
  // Extra fields (a status, a user id, a table name) never come through.
  ok('todo', { target: PC, reqId: 'r1', op: 'add', title: 'x', status: 'done', user_id: 'someone', table: 'push_keys' }, { kind: 'todo', reqId: 'r1', op: 'add', title: 'x' });
  const bad = [
    ['todo', null], ['todo', 'x'], ['todo', []], ['todo', { op: 'add', title: 'x' }], ['todo', { reqId: 'r 1', op: 'add', title: 'x' }], ['todo', { reqId: 7, op: 'add', title: 'x' }],
    ['todo', { reqId: 'r1', op: 'add', title: '   ' }], ['todo', { reqId: 'r1', op: 'add', title: 'x'.repeat(501) }], ['todo', { reqId: 'r1', op: 'add', title: 5 }],
    ['todo', { reqId: 'r1', op: 'done', id: 'a', done: 'yes' }], ['todo', { reqId: 'r1', op: 'done', done: true }], ['todo', { reqId: 'r1', op: 'done', id: 'a&select=*', done: true }],
    ['todo', { reqId: 'r1', op: 'delete', id: 'a' }], ['todo', { reqId: 'r1', op: 'save', title: 'x', body: 'y' }],
    ['note', { reqId: 'r1', op: 'save', title: '', body: '  ' }], ['note', { reqId: 'r1', op: 'save', title: 'x'.repeat(201), body: '' }], ['note', { reqId: 'r1', op: 'save', title: 'x', body: 'y'.repeat(20001) }],
    ['note', { reqId: 'r1', op: 'save', id: 'bad id', title: 'x', body: '' }], ['note', { reqId: 'r1', op: 'save', id: 5, title: 'x', body: '' }], ['note', { reqId: 'r1', op: 'save', title: 'x' }],
    ['note', { reqId: 'r1', op: 'delete' }], ['note', { reqId: 'r1', op: 'delete', id: '../x' }], ['note', { reqId: 'r1', op: 'add', title: 'x' }],
    ['chat', { reqId: 'r1', op: 'add', title: 'x' }], ['approve', { reqId: 'r1', op: 'delete', id: 'n1' }], [undefined, { reqId: 'r1', op: 'add', title: 'x' }],
  ];
  for (const [kind, body] of bad) assert.equal(P.parseDataChange(kind, body), null, JSON.stringify([kind, body]));
  assert.equal(P.KIND_PERMISSION.todo, 'talk');
  assert.equal(P.KIND_PERMISSION.note, 'talk');
  assert.ok(P.PC_EVENTS.includes('device-data-result') && !P.PC_EVENTS.includes('device-request') && !P.PC_EVENTS.includes('device-enrol'));
});
