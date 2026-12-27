'use strict';
// W9: optional approval for irreversible actions — the app's side.
// Run: node --test tests/node/

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { parseAsk, createApprovalRequests, answerBody } = require('../../electron/services/approval-requests');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

const ID = 'a'.repeat(32);
const OTHER = 'b'.repeat(32);

test('parseAsk accepts only a well-formed engine question', () => {
  assert.deepEqual(parseAsk({ id: ID, summary: '  Restart   this PC ', timeout: 90 }), { id: ID, summary: 'Restart this PC', timeoutSecs: 90 });
  assert.equal(parseAsk({ id: 'short', summary: 'x' }), null);
  assert.equal(parseAsk({ id: ID, summary: '' }), null);
  assert.equal(parseAsk(null), null);
  assert.equal(parseAsk({ id: ID, summary: 'x', timeout: 'soon' }).timeoutSecs, 90);
  assert.equal(parseAsk({ id: ID, summary: 'x', timeout: 99999 }).timeoutSecs, 300);
  assert.equal(parseAsk({ id: ID, summary: 'y'.repeat(1000) }).summary.length, 400);
});

test('an id can be answered once, and only before it expires', () => {
  let t = 1000;
  const store = createApprovalRequests({ now: () => t });
  assert.ok(store.add({ id: ID, summary: 'x', timeout: 90 }));
  assert.equal(store.take(OTHER), false);
  assert.equal(store.take(ID), true);
  assert.equal(store.take(ID), false);
  store.add({ id: ID, summary: 'x', timeout: 90 });
  t += 90 * 1000;
  assert.equal(store.take(ID), false);
  assert.equal(store.size(), 0);
});

test('only an explicit true approves', () => {
  assert.deepEqual(answerBody({ id: ID, approved: true }), { id: ID, approved: true });
  assert.equal(answerBody({ id: ID, approved: 'true' }).approved, false);
  assert.equal(answerBody({ id: ID }).approved, false);
  assert.equal(answerBody(null).id, '');
});

function manager() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-approval-'));
  return new VoiceBetaManager({ userDataDir: dir });
}

test('the setting is off by default and saved as a boolean', () => {
  const mgr = manager();
  assert.equal(mgr.getConfig().askBeforeIrreversible, false);
  assert.equal(mgr._enginePayload(mgr._read(), {}).approve_irreversible, false);
  assert.equal(mgr.saveConfig({ askBeforeIrreversible: 'yes' }).code, 'bad_ask_before_irreversible');
  assert.equal(mgr.saveConfig({ approvals: 'ask' }).approvals, 'ask');
  assert.equal(mgr.saveConfig({ askBeforeIrreversible: true }).askBeforeIrreversible, true);
  assert.equal(mgr._enginePayload(mgr._read(), {}).approve_irreversible, true);
  assert.equal(mgr._enginePayload(mgr._read(), {}, { brain_provider: 'anthropic' }).approve_irreversible, true);
  assert.equal(mgr.saveConfig({ askBeforeIrreversible: false }).askBeforeIrreversible, false);
});

test('approvals are full trust by default; "ask" is kept and sent to the engine', () => {
  const mgr = manager();
  assert.equal(mgr.getConfig().approvals, 'full-trust');
  let payload = mgr._enginePayload(mgr._read(), {});
  assert.equal(payload.approvals_mode, 'full-trust');
  assert.equal(mgr._enginePayload(mgr._read(), {}, { brain_provider: 'anthropic' }).approvals_mode, 'full-trust');
  assert.equal(mgr.saveConfig({ approvals: 'never-ask' }).code, 'bad_approvals');
  assert.equal(mgr.saveConfig({ approvals: true }).code, 'bad_approvals');
  // The irreversible switch left on does nothing in full trust.
  mgr.saveConfig({ askBeforeIrreversible: true });
  payload = mgr._enginePayload(mgr._read(), {});
  assert.equal(payload.approvals_mode, 'full-trust');
  assert.equal(payload.approve_irreversible, false);
  assert.equal(mgr.saveConfig({ approvals: 'ask' }).approvals, 'ask');
  payload = mgr._enginePayload(mgr._read(), {});
  assert.equal(payload.approvals_mode, 'ask');
  assert.equal(payload.approve_irreversible, true);
  assert.equal(mgr.saveConfig({ approvals: 'full-trust' }).approvals, 'full-trust');
});

test('a config saved before approvals existed keeps asking when the irreversible switch was on', () => {
  const mgr = manager();
  const keyStore = require('../../electron/services/key-store');
  keyStore.writeObject(mgr.configPath, { version: 1, askBeforeIrreversible: true });
  assert.equal(mgr.getConfig().approvals, 'ask');
  assert.equal(mgr._enginePayload(mgr._read(), {}).approve_irreversible, true);
});

test('the engine question reaches the window; only known ids are forwarded to the engine', async () => {
  const mgr = manager();
  const sent = [];
  mgr.setWindow({ isDestroyed: () => false, isFocused: () => true, flashFrame: () => {}, webContents: { send: (channel, data) => sent.push({ channel, data }) } });
  const requests = [];
  mgr._request = async (method, route, body) => { requests.push({ method, route, body }); return { status: 200, data: { ok: true, delivered: true } }; };

  mgr._onApprove({ event: 'approve', id: ID, summary: 'Delete a folder: Remove-Item x -Recurse', timeout: 90 });
  assert.equal(sent[0].channel, 'voice-beta:approve');
  assert.equal(sent[0].data.id, ID);

  assert.deepEqual(await mgr.answerApproval({ id: OTHER, approved: true }), { ok: false, code: 'unknown_approval' });
  assert.equal(requests.length, 0);

  assert.deepEqual(await mgr.answerApproval({ id: ID, approved: true }), { ok: true, delivered: true });
  assert.deepEqual(requests[0], { method: 'POST', route: '/beta/approve', body: { id: ID, approved: true } });
  assert.ok(sent.some((m) => m.channel === 'voice-beta:approve-closed' && m.data.id === ID));

  // A second answer for the same id goes nowhere.
  assert.equal((await mgr.answerApproval({ id: ID, approved: true })).code, 'unknown_approval');
  assert.equal(requests.length, 1);
});

test('R5: the engine is asked when its screen hands last made input; no engine means none', async () => {
  const mgr = manager();
  const calls = [];
  let reply = { status: 200, data: { ok: true, age_ms: 1234 } };
  mgr._request = async (method, route) => { calls.push([method, route]); if (reply instanceof Error) throw reply; return reply; };
  assert.equal(await mgr.syntheticInputAge(), null, 'no engine process: nothing can have made input');
  assert.equal(calls.length, 0);
  mgr.child = {};
  mgr.port = 5;
  assert.equal(await mgr.syntheticInputAge(), 1234);
  assert.deepEqual(calls, [['GET', '/beta/input-age']]);
  reply = { status: 200, data: { ok: true, age_ms: null } };
  assert.equal(await mgr.syntheticInputAge(), null, 'the hands were never used');
  reply = { status: 200, data: { ok: true, age_ms: 0 } };
  assert.equal(await mgr.syntheticInputAge(), 0);
  // A running engine with no usable answer throws, so the Approve is refused.
  for (const bad of [{ status: 404, data: {} }, { status: 200, data: {} }, { status: 200, data: { age_ms: null } }, { status: 200, data: { ok: true, age_ms: '5' } },
    { status: 200, data: { ok: true, age_ms: -1 } }, { status: 500, data: { ok: true, age_ms: null } }, new Error('engine_unreachable')]) {
    reply = bad;
    await assert.rejects(mgr.syntheticInputAge(), undefined, JSON.stringify(bad.data || 'throws'));
  }
});

test('with no window to ask in, the answer is no at once', async () => {
  const mgr = manager();
  const requests = [];
  mgr._request = async (method, route, body) => { requests.push(body); return { status: 200, data: { delivered: true } }; };
  mgr._onApprove({ event: 'approve', id: ID, summary: 'Shut down this PC', timeout: 90 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(requests, [{ id: ID, approved: false }]);
});
