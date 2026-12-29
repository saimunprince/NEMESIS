'use strict';
// People: the main process's own sensitive channels ask the same rules as the engine's tool calls
// (electron/services/identity/ipc-gate.js; plan 5.7; review finding CORE-10).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const stub = require('./_ipc-electron-stub');
const gate = require('../../electron/services/identity/ipc-gate');
const { registerKeyReveal } = require('../../electron/main/ipc/key-reveal-handlers');
const { ShimDatabase } = require('./_memory-sqlite-shim');
const { IdentityService } = require('../../electron/services/identity/service');

const KEY = 'sk-ant-api03-abcdefghijklmnop';
const quiet = { warn() {} };

/** A service that answers every question with `answer` and records what it was asked. */
function fakeService(answer, extra = {}) {
  const asked = [];
  return {
    asked,
    answerTool: (q) => { asked.push(q); return typeof answer === 'function' ? answer(q) : answer; },
    ...extra,
  };
}

const run = (svc, o = {}) => gate.mayRun({ getService: () => svc, action: 'credentials', name: 'keys:show-saved', log: quiet, ...o });

// ── mayRun ──────────────────────────────────────────────────────────────────

test('no service, People off and the log stage are let through', () => {
  assert.deepEqual(gate.mayRun({ getService: () => null, action: 'credentials' }), { ok: true });
  assert.deepEqual(gate.mayRun({ action: 'credentials' }), { ok: true });
  assert.deepEqual(gate.mayRun({ getService: () => { throw new Error('not made yet'); }, action: 'credentials', log: quiet }), { ok: true });
  assert.deepEqual(gate.mayRun({ getService: () => ({}), action: 'credentials' }), { ok: true });
  // People off: the service answers allow in the log stage.
  assert.deepEqual(run(fakeService({ effect: 'allow', mode: 'log' })), { ok: true });
  // The log stage: whatever the rules say, nothing is blocked (the service wrote it down).
  for (const effect of ['confirm', 'prove', 'deny']) assert.deepEqual(run(fakeService({ effect, mode: 'log', reason: 'role_denies' })), { ok: true });
});

test('it asks answerTool as the person at the screen, with the channel as the tool', () => {
  const svc = fakeService({ effect: 'allow', mode: 'enforce' });
  run(svc, { action: 'payments', name: 'payment-claim-submit' });
  assert.deepEqual(svc.asked, [{ action: 'payments', actions: ['payments'], channel: 'typed', origin: 'typed', tool: 'payment-claim-submit', stretches: null, who: '' }]);
});

test('enforced: allow runs, prove asks for a proof, deny is not_allowed', () => {
  assert.deepEqual(run(fakeService({ effect: 'allow', mode: 'enforce' })), { ok: true });
  assert.deepEqual(run(fakeService({ effect: 'prove', mode: 'enforce', reason: 'proof_needed' })), { ok: false, reason: 'prove_first' });
  assert.deepEqual(run(fakeService({ effect: 'deny', mode: 'enforce', reason: 'role_denies' })), { ok: false, reason: 'not_allowed' });
  assert.deepEqual(run(fakeService({ effect: 'deny', mode: 'enforce', reason: 'store_fault' })), { ok: false, reason: 'store_fault' });
});

test('enforced deny (D10): nobody in particular is asked for a proof; a person who may not is not_allowed', () => {
  // Guest rules gave the deny (the asker is nobody in particular): a proof would open it.
  for (const reason of ['not_recognized', 'ambiguous_identity', 'speaker_unclear']) {
    for (const action of ['credentials', 'payments', 'remote_control']) {
      assert.deepEqual(run(fakeService({ effect: 'deny', mode: 'enforce', reason }), { action }), { ok: false, reason: 'prove_first' }, `${reason}/${action}`);
    }
    // A kind nobody may do, proven or not: a proof would not open it.
    assert.deepEqual(run(fakeService({ effect: 'deny', mode: 'enforce', reason }), { action: 'other_user_data' }), { ok: false, reason: 'not_allowed' });
  }
  // This person may not, proven or not.
  for (const reason of ['role_denies', 'profile_disabled', 'unknown_action', undefined]) {
    assert.deepEqual(run(fakeService({ effect: 'deny', mode: 'enforce', reason })), { ok: false, reason: 'not_allowed' }, String(reason));
  }
  // An effect nobody knows is no yes.
  assert.deepEqual(run(fakeService({ effect: 'maybe', mode: 'enforce' })), { ok: false, reason: 'store_fault' });
});

test('enforced confirm: only a channel that asks for its own yes lets it by', () => {
  const svc = fakeService({ effect: 'confirm', mode: 'enforce', reason: 'role_rule' });
  assert.deepEqual(run(svc), { ok: false, reason: 'confirm_needed' });
  assert.deepEqual(run(svc, { ownYes: true }), { ok: true });
  assert.deepEqual(run(svc, { ownYes: 'yes' }), { ok: false, reason: 'confirm_needed' });
});

test('a service that cannot answer: refused only when the rules are known to be enforced', () => {
  const boom = () => { throw new Error('disk'); };
  // Enforced, said by gateState: refused.
  assert.deepEqual(run(fakeService(boom, { gateState: () => ({ enabled: true, mode: 'enforce' }) })), { ok: false, reason: 'store_fault' });
  // Enforced, said by the older questions.
  assert.deepEqual(run(fakeService(boom, { isEnabled: () => true, policyMode: () => 'enforce' })), { ok: false, reason: 'store_fault' });
  // People off or the log stage: a fault never turns into a refusal.
  assert.deepEqual(run(fakeService(boom, { gateState: () => ({ enabled: false, mode: 'enforce' }) })), { ok: true });
  assert.deepEqual(run(fakeService(boom, { gateState: () => ({ enabled: true, mode: 'log' }) })), { ok: true });
  assert.deepEqual(run(fakeService(boom, { gateState: boom, isEnabled: () => false })), { ok: true });
  // Nothing can be asked and nothing was seen before: let through.
  assert.deepEqual(run(fakeService(boom, { gateState: boom, isEnabled: boom })), { ok: true });
  assert.deepEqual(run(fakeService(boom)), { ok: true });
  // A promise or a shapeless answer is not an answer.
  assert.deepEqual(run(fakeService(Promise.resolve({ effect: 'allow', mode: 'enforce' }), { gateState: () => ({ enabled: true, mode: 'enforce' }) })), { ok: false, reason: 'store_fault' });
  assert.deepEqual(run(fakeService(null, { gateState: () => ({ enabled: true, mode: 'enforce' }) })), { ok: false, reason: 'store_fault' });
  assert.deepEqual(run(fakeService({ effect: 'allow' }, { gateState: () => ({ enabled: false, mode: 'log' }) })), { ok: true });
});

test('a stage seen earlier never refuses: People switched off since, then nothing can be asked', () => {
  let stage = 'enforce';
  let broken = false;
  const boom = () => { throw new Error('disk'); };
  const svc = {
    answerTool: () => { if (broken) throw new Error('disk'); return stage === 'off' ? { effect: 'allow', mode: 'log', reason: 'identity_off' } : { effect: 'allow', mode: 'enforce' }; },
    gateState: () => { if (broken) throw new Error('disk'); return stage === 'off' ? { enabled: false, mode: 'log' } : { enabled: true, mode: 'enforce' }; },
    isEnabled: () => { if (broken) throw new Error('disk'); return stage !== 'off'; },
    policyMode: () => (stage === 'off' ? 'log' : 'enforce'),
  };
  assert.deepEqual(run(svc), { ok: true }); // enforce seen
  stage = 'off'; // the Owner switches People off; no gated channel is called in between
  broken = true; // and now answerTool, gateState and isEnabled all throw
  assert.deepEqual(run(svc), { ok: true });
  // While the stage can still be read as enforced, a fault is refused as before.
  assert.deepEqual(run({ answerTool: boom, gateState: () => ({ enabled: true, mode: 'enforce' }) }), { ok: false, reason: 'store_fault' });
});

test('refusal(): the shapes the channels already use', () => {
  assert.deepEqual(gate.refusal('prove_first'), { ok: false, code: 'prove_first', message: gate.MESSAGES.prove_first });
  assert.deepEqual(gate.refusal('not_allowed', 'success'), { success: false, code: 'not_allowed', error: gate.MESSAGES.not_allowed });
  assert.equal(gate.refusal('whatever').code, 'not_allowed');
  for (const r of gate.REASONS) assert.equal(typeof gate.MESSAGES[r], 'string');
  let ran = 0;
  assert.deepEqual(gate.guardCall({ getService: () => fakeService({ effect: 'prove', mode: 'enforce' }), action: 'payments' }, () => { ran += 1; return 'ran'; }, 'success'), { success: false, code: 'prove_first', error: gate.MESSAGES.prove_first });
  assert.equal(ran, 0);
  assert.equal(gate.guardCall({ getService: () => fakeService({ effect: 'prove', mode: 'log' }), action: 'payments' }, () => 'ran'), 'ran');
});

test('touchesKeys: only a save that sets or removes a key', () => {
  assert.equal(gate.touchesKeys({ keys: { gemini: '' } }), true);
  assert.equal(gate.touchesKeys({ keys: { anthropic: 'sk-x' }, provider: 'anthropic' }), true);
  assert.equal(gate.touchesKeys({ keys: {} }), false);
  assert.equal(gate.touchesKeys({ keys: { gemini: 3 } }), false);
  assert.equal(gate.touchesKeys({ provider: 'gemini' }), false);
  assert.equal(gate.touchesKeys(null), false);
  assert.equal(gate.touchesKeys({ keys: ['x'] }), false);
});

// ── keys:show-saved / keys:copy-saved ───────────────────────────────────────

function fakeClipboard() {
  const c = { text: 'before', writes: [] };
  c.readText = async () => c.text;
  c.writeText = async (t) => { c.text = String(t); c.writes.push(String(t)); };
  return c;
}
const fakeTimers = { setTimeout: () => ({}), clearTimeout: () => {} };

function keyHandlers(getIdentity) {
  const handlers = new Map();
  const clipboard = fakeClipboard();
  registerKeyReveal({
    getVoiceBeta: () => ({ savedKey: (n) => (n === 'anthropic' ? KEY : '') }),
    isLocked: () => false,
    getSecurityLog: () => null,
    ...(getIdentity ? { getIdentity } : null),
    ipcMain: { handle: (c, f) => handlers.set(c, f) },
    clipboard,
    timers: fakeTimers,
    // SEC-09: main's own question; here the person says yes, so only People's rules decide.
    dialog: { showMessageBox: async () => ({ response: 0 }) },
    getWindow: () => ({ isDestroyed: () => false }),
    log: quiet,
  });
  return { call: (ch, arg) => handlers.get(ch)({}, arg), clipboard };
}

const ASK = { slot: 'anthropic', confirmed: true };

test('keys: with the rules enforced, nobody proven gets no key and nothing is copied', async () => {
  const svc = fakeService({ effect: 'prove', mode: 'enforce', reason: 'proof_needed' });
  const { call, clipboard } = keyHandlers(() => svc);
  assert.deepEqual(await call('keys:show-saved', ASK), { ok: false, code: 'prove_first', message: gate.MESSAGES.prove_first });
  assert.deepEqual(await call('keys:copy-saved', ASK), { ok: false, code: 'prove_first', message: gate.MESSAGES.prove_first });
  assert.deepEqual(clipboard.writes, []);
  assert.deepEqual(svc.asked.map((q) => [q.action, q.tool, q.channel]), [['credentials', 'keys:show-saved', 'typed'], ['credentials', 'keys:copy-saved', 'typed']]);

  const deny = keyHandlers(() => fakeService({ effect: 'deny', mode: 'enforce', reason: 'role_denies' }));
  assert.equal((await deny.call('keys:show-saved', ASK)).code, 'not_allowed');
  assert.equal((await deny.call('keys:copy-saved', ASK)).code, 'not_allowed');
  // A bad request is still a bad request, before anyone is asked.
  assert.equal((await deny.call('keys:show-saved', 'anthropic')).code, 'bad_request');
  // The page's confirm dialog is this channel's own yes.
  const confirm = keyHandlers(() => fakeService({ effect: 'confirm', mode: 'enforce' }));
  assert.deepEqual(await confirm.call('keys:show-saved', ASK), { ok: true, key: KEY });
  // Allowed (a proven Owner): as before.
  const allow = keyHandlers(() => fakeService({ effect: 'allow', mode: 'enforce', reason: 'proved' }));
  assert.deepEqual(await allow.call('keys:show-saved', ASK), { ok: true, key: KEY });
});

test('keys: People off, the log stage or no service answer exactly as before', async () => {
  const before = keyHandlers(() => null);
  const off = keyHandlers(() => fakeService({ effect: 'allow', mode: 'log', reason: 'identity_off' }));
  const logged = keyHandlers(() => fakeService({ effect: 'prove', mode: 'log', reason: 'proof_needed' }));
  const throws = keyHandlers(() => fakeService(() => { throw new Error('disk'); }, { gateState: () => ({ enabled: false, mode: 'log' }) }));
  const defaultGetter = keyHandlers(null); // the IPC index's service: none in this test
  for (const arg of [ASK, { slot: 'gemini', confirmed: true }, { slot: 'anthropic' }, 'x', null]) {
    const expected = await before.call('keys:show-saved', arg);
    for (const h of [off, logged, throws, defaultGetter]) assert.deepEqual(await h.call('keys:show-saved', arg), expected);
  }
  for (const h of [before, off, logged, throws, defaultGetter]) assert.deepEqual(await h.call('keys:copy-saved', ASK), { ok: true, clearsInMs: 30_000 });
});

// ── the real service ────────────────────────────────────────────────────────

function realService(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-identity-ipcgate-'));
  const files = new Map();
  const ctx = { audit: [] };
  ctx.service = new IdentityService({
    rootDir: dir,
    ownerProvider: () => 'acct1',
    loadDriver: () => ShimDatabase,
    keyStore: {
      readObject: (file) => (files.has(file) ? JSON.parse(files.get(file)) : null),
      writeObject: (file, data) => { files.set(file, JSON.stringify(data)); },
    },
    isProtected: () => true,
    audit: (kind, fields) => ctx.audit.push({ kind, ...fields }),
    send: () => {},
    log: quiet,
  });
  t.after(() => { try { ctx.service.close(); } catch { /* closed */ } fs.rmSync(dir, { recursive: true, force: true }); });
  return ctx;
}

test('keys with the real People service: off as before, logged in the log stage, refused once enforced and unproven', async (t) => {
  const ctx = realService(t);
  const { call } = keyHandlers(() => ctx.service);
  // People off: the key, and nothing written down.
  assert.deepEqual(await call('keys:show-saved', ASK), { ok: true, key: KEY });
  assert.deepEqual(ctx.audit.filter((e) => e.kind === 'identity_policy'), []);

  assert.equal(ctx.service.setEnabled({ enabled: true, ownerName: 'Owner', pin: '482915' }).ok, true);
  const owner = ctx.service.listProfiles().profiles[0];
  // Log stage, nobody proven: the key still comes, and the rule that would block is written down.
  ctx.service.endProof();
  ctx.audit.length = 0;
  assert.deepEqual(await call('keys:show-saved', ASK), { ok: true, key: KEY });
  const logged = ctx.audit.filter((e) => e.kind === 'identity_policy');
  assert.equal(logged.length, 1);
  assert.equal(logged[0].action, 'credentials');
  assert.equal(logged[0].tool, 'keys:show-saved');
  assert.equal(logged[0].mode, 'log');

  // Enforced by the proven Owner; while proven the key is shown.
  assert.equal(ctx.service.authenticate({ profileId: owner.id, pin: '482915' }).ok, true);
  assert.equal(ctx.service.setPolicyMode({ mode: 'enforce' }).ok, true);
  assert.deepEqual(await call('keys:show-saved', ASK), { ok: true, key: KEY });
  // The proof ended, camera off: nobody at the screen is known, so no key, and a proof would
  // open it (D10): prove_first, never not_allowed.
  ctx.service.endProof();
  const refused = await call('keys:show-saved', ASK);
  assert.deepEqual(refused, { ok: false, code: 'prove_first', message: gate.MESSAGES.prove_first });
  // ...and the proof does open it.
  assert.equal(ctx.service.authenticate({ profileId: owner.id, pin: '482915' }).ok, true);
  assert.deepEqual(await call('keys:show-saved', ASK), { ok: true, key: KEY });
});

// ── voice-beta:save-config (a provider key) ─────────────────────────────────

test('voice-beta:save-config asks only when it saves or removes a key', async () => {
  const saved = [];
  require('../../electron/main/ipc/voice-beta-handlers').registerVoiceBetaHandlers({
    getVoiceBetaManager: () => ({ isAllowed: () => true, saveConfig: (patch) => { saved.push(patch); return { ok: true }; } }),
  });
  const ipcIndex = require('../../electron/main/ipc/index');
  const svc = fakeService({ effect: 'prove', mode: 'enforce' });
  ipcIndex.setIdentityService(svc);
  try {
    const refused = await stub.invoke('voice-beta:save-config', { keys: { anthropic: 'sk-ant-new' } });
    assert.deepEqual(refused, { ok: false, code: 'prove_first', message: gate.MESSAGES.prove_first });
    assert.deepEqual(saved, []);
    assert.deepEqual(await stub.invoke('voice-beta:save-config', { provider: 'gemini' }), { ok: true });
    assert.deepEqual(saved, [{ provider: 'gemini' }]);
    assert.equal(svc.asked.length, 1);
    ipcIndex.setIdentityService(fakeService({ effect: 'prove', mode: 'log' }));
    assert.deepEqual(await stub.invoke('voice-beta:save-config', { keys: { anthropic: '' } }), { ok: true });
    ipcIndex.setIdentityService(null);
    assert.deepEqual(await stub.invoke('voice-beta:save-config', { keys: { anthropic: '' } }), { ok: true });
  } finally {
    ipcIndex.setIdentityService(null);
  }
});

// ── main.js call sites (main.js cannot be loaded in a test: its text is checked) ──

test('main.js: saving a provider key, the phone link and a payment claim ask the rules', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  const line = (re) => src.split(/\r?\n/).find((l) => re.test(l)) || '';
  const save = line(/const saveUnlessPlaceholder = /);
  assert.match(save, /isPlaceholder\(keyArg\(k\)\) \? OK : require\('\.\/services\/identity\/ipc-gate'\)\.guardCall\(\{[^}]*action: 'credentials'/);
  assert.match(save, /'success'\)\);$/);
  assert.match(line(/handle\('payment-claim-submit'/), /guardCall\(\{[^}]*action: 'payments'[^}]*\}, \(\) => services\.billing\.submitClaim\(arg \|\| \{\}\), 'success'\)/);
  const phone = src.slice(src.indexOf("handle('phone-link:info'"), src.indexOf("handle('phone-link:info'") + 900);
  assert.match(phone, /mayRun\(\{[^}]*action: 'remote_control'[^}]*\}\);\s*\n\s*if \(!may\.ok\) return require\('\.\/services\/identity\/ipc-gate'\)\.refusal\(may\.reason\);/);
  // UI-04: the LAN listener starts only on the user's button ({ start: true }), after the rules were asked.
  assert.ok(phone.indexOf('refusal(may.reason)') < phone.indexOf('if (startLan) await services.phone.start();'));
  // Signed out is answered before anyone is asked.
  assert.ok(phone.indexOf('if (!state.signedIn)') < phone.indexOf('mayRun('));
});
