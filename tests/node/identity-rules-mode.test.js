'use strict';
// People: the rules at a tool call (IdentityService.answerTool) and the log / enforce switch.
// The engine asks before each tool call; this is the answer it gets and what is written down.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { IdentityService } = require('../../electron/services/identity/service');

const PIN = '482915';
const PIN2 = '730264';

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-identity-rules-'));
  const files = new Map();
  const ctx = { dir, audit: [], events: [], clock: { t: 1_800_000_000_000 } };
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
    send: (event) => ctx.events.push(event),
    now: () => ctx.clock.t,
    log: { warn() {} },
  });
  t.after(() => { try { ctx.service.close(); } catch { /* already closed */ } fs.rmSync(dir, { recursive: true, force: true }); });
  return ctx;
}

/** People switched on; the Owner has just proved themself with the PIN. */
function ready(t) {
  const ctx = setup(t);
  assert.equal(ctx.service.setEnabled({ enabled: true, ownerName: 'Owner One', pin: PIN }).ok, true);
  ctx.owner = ctx.service.listProfiles().profiles[0];
  return ctx;
}

const policyEntries = (ctx) => ctx.audit.filter((e) => e.kind === 'identity_policy');
/** The effect and the stage of an answer; `reason` and `who` are checked where they matter. */
const em = ({ effect, mode }) => ({ effect, mode });

test('while People is off every tool call is allowed and nothing is written down', (t) => {
  const { service, audit } = setup(t);
  assert.equal(service.policyMode(), 'log');
  for (const action of ['everyday', 'delete_files', 'payments', 'not_an_action']) {
    assert.deepEqual(service.answerTool({ action, channel: 'voice', tool: 'PowerShell' }), { effect: 'allow', mode: 'log', reason: 'identity_off', who: '' });
  }
  assert.deepEqual(audit, []);
  assert.equal(service.setPolicyMode({ mode: 'enforce' }).reason, 'disabled');
});

test('the rules start as log-only and only a proved manager can make them apply', (t) => {
  const ctx = ready(t);
  const { service } = ctx;
  assert.equal(service.policyMode(), 'log');
  assert.equal(service.status().policyMode, 'log');

  assert.equal(service.setPolicyMode({ mode: 'strict' }).reason, 'bad_input');
  assert.equal(service.setPolicyMode({}).reason, 'bad_input');

  // The proof is over: nobody may change how the rules work.
  service.endProof();
  assert.equal(service.setPolicyMode({ mode: 'enforce' }).reason, 'prove_first');
  assert.equal(service.policyMode(), 'log');

  assert.equal(service.authenticate({ profileId: ctx.owner.id, pin: PIN }).ok, true);
  ctx.audit.length = 0;
  ctx.events.length = 0;
  const on = service.setPolicyMode({ mode: 'enforce' });
  assert.equal(on.ok, true);
  assert.equal(on.status.policyMode, 'enforce');
  assert.equal(service.policyMode(), 'enforce');
  assert.deepEqual(ctx.audit.filter((e) => e.kind === 'identity_change').map((e) => [e.what, e.by]), [['rules_enforced', ctx.owner.id]]);
  assert.ok(ctx.events.length > 0, 'the page is told');

  ctx.audit.length = 0;
  assert.equal(service.setPolicyMode({ mode: 'log' }).ok, true);
  assert.equal(service.policyMode(), 'log');
  assert.deepEqual(ctx.audit.filter((e) => e.kind === 'identity_change').map((e) => e.what), ['rules_log_only']);
});

test('someone who is not a manager cannot switch the rules, even with their own proof', (t) => {
  const ctx = ready(t);
  const { service } = ctx;
  const saved = service.saveProfile({ name: 'Family Member', role: 'family', pin: PIN2 });
  assert.equal(saved.ok, true, saved.reason);
  service.endProof();
  assert.equal(service.authenticate({ profileId: saved.profile.id, pin: PIN2 }).ok, true);
  // D8/D10: the stage is the Owner's alone; someone proven is told so, not asked to prove.
  assert.equal(service.setPolicyMode({ mode: 'enforce' }).reason, 'owner_only');
  assert.equal(service.policyMode(), 'log');
});

test('the answer follows the person and their proof, and carries the stage', (t) => {
  const ctx = ready(t);
  const { service } = ctx;

  // A proved Owner: everyday things run, deleting asks first, managing people is allowed by the proof.
  assert.deepEqual(em(service.answerTool({ action: 'everyday', channel: 'voice', tool: 'Read' })), { effect: 'allow', mode: 'log' });
  assert.deepEqual(em(service.answerTool({ action: 'delete_files', channel: 'voice', tool: 'PowerShell' })), { effect: 'confirm', mode: 'log' });
  assert.deepEqual(em(service.answerTool({ action: 'manage_people', channel: 'typed', tool: 'x' })), { effect: 'allow', mode: 'log' });
  // The answer names the person it was judged as (the engine keeps it only to tag a schedule).
  assert.equal(service.answerTool({ action: 'everyday', channel: 'voice', tool: 'Read' }).who, ctx.owner.id);
  // Nobody reads another person's data through Jarvis, whoever asks.
  assert.equal(service.answerTool({ action: 'other_user_data', channel: 'voice', tool: 'x' }).effect, 'deny');
  // A kind of action nobody defined is refused.
  assert.equal(service.answerTool({ action: 'format_the_disk', channel: 'voice', tool: 'x' }).effect, 'deny');

  assert.equal(service.setPolicyMode({ mode: 'enforce' }).ok, true);
  assert.deepEqual(em(service.answerTool({ action: 'delete_files', channel: 'voice', tool: 'PowerShell' })), { effect: 'confirm', mode: 'enforce' });

  // The proof ended and nobody is recognised: a guest may talk and nothing else.
  service.endProof();
  assert.deepEqual(em(service.answerTool({ action: 'talk', channel: 'voice', tool: '' })), { effect: 'allow', mode: 'enforce' });
  assert.deepEqual(em(service.answerTool({ action: 'everyday', channel: 'voice', tool: 'Read' })), { effect: 'deny', mode: 'enforce' });
  assert.deepEqual(em(service.answerTool({ action: 'payments', channel: 'typed', tool: 'x' })), { effect: 'deny', mode: 'enforce' });
  assert.deepEqual(service.answerTool({ action: 'everyday', channel: 'typed', tool: 'Read' }), { effect: 'deny', mode: 'enforce', reason: 'not_recognized', who: '' });
});

test('a proof is needed again once it has run out', (t) => {
  const ctx = ready(t);
  const { service } = ctx;
  assert.equal(service.answerTool({ action: 'credentials', channel: 'voice', tool: 'x' }).effect, 'allow');
  ctx.clock.t += 6 * 60_000;
  // D4: the Owner stays recognised from the proof that ran out (the session), never proven.
  assert.equal(service.answerTool({ action: 'credentials', channel: 'voice', tool: 'x' }).effect, 'prove', 'the proof ran out');
  assert.equal(service.answerTool({ action: 'everyday', channel: 'voice', tool: 'x' }).effect, 'allow', 'still recognised: the session');
  assert.equal(service.authenticate({ profileId: ctx.owner.id, pin: PIN }).ok, true);
  assert.equal(service.answerTool({ action: 'credentials', channel: 'voice', tool: 'x' }).effect, 'allow');
});

test('what is written down: the kind, the answer, the stage and the tool name, never the command', (t) => {
  const ctx = ready(t);
  const { service } = ctx;
  ctx.audit.length = 0;

  service.answerTool({ action: 'everyday', channel: 'voice', tool: 'Read' });
  assert.deepEqual(policyEntries(ctx), [], 'a plain allow is not logged');

  service.answerTool({ action: 'delete_files', channel: 'somewhere', tool: `PowerShell${'x'.repeat(200)}` });
  const [entry] = policyEntries(ctx);
  assert.equal(entry.action, 'delete_files');
  assert.equal(entry.effect, 'confirm');
  assert.equal(entry.role, 'owner');
  assert.equal(entry.profile, ctx.owner.id);
  assert.equal(entry.channel, 'voice', 'an unknown channel counts as voice');
  assert.equal(entry.mode, 'log');
  assert.ok(entry.tool.length <= 80);
  assert.deepEqual(Object.keys(entry).sort(), ['action', 'actions', 'channel', 'effect', 'kind', 'mode', 'origin', 'profile', 'reason', 'role', 'tool']);

  ctx.audit.length = 0;
  service.answerTool({ action: 'a'.repeat(300), channel: 'typed', tool: 5 });
  const [odd] = policyEntries(ctx);
  assert.equal(odd.effect, 'deny');
  assert.equal(odd.reason, 'unknown_action');
  assert.ok(odd.action.length <= 40);
  assert.equal(odd.channel, 'typed');
});

test('a disabled person is refused whatever their role allows', (t) => {
  const ctx = ready(t);
  const { service } = ctx;
  const saved = service.saveProfile({ name: 'Trusted Friend', role: 'trusted', pin: PIN2 });
  assert.equal(saved.ok, true, saved.reason);
  assert.equal(service.saveProfile({ id: saved.profile.id, name: 'Trusted Friend', role: 'trusted', enabled: false }).ok, true);
  service.endProof();
  // A disabled person cannot prove themself, so they stay nobody in particular.
  assert.equal(service.authenticate({ profileId: saved.profile.id, pin: PIN2 }).ok, false);
  assert.equal(service.answerTool({ action: 'everyday', channel: 'voice', tool: 'Read' }).effect, 'deny');
});
