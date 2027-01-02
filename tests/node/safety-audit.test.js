'use strict';
// S05 / T-047: the rule table consulted beside the gates that decide today, log-only first
// (electron/services/safety/audit.js, index.js; wiring in identity/ipc-gate.js and main.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createRulesObserver } = require('../../electron/services/safety/audit');
const safety = require('../../electron/services/safety');
const gate = require('../../electron/services/identity/ipc-gate');

function recorder() {
  const entries = [];
  return { entries, record: (kind, fields) => entries.push({ logKind: kind, ...fields }) };
}

/** The shared instance, reset around a test: log mode, a fresh recorder. */
function withSafety(mode, fn) {
  const rec = recorder();
  safety.configure({ record: rec.record });
  safety.setMode(mode);
  let out;
  try { out = fn(rec); } catch (err) { safety.configure({}); throw err; }
  if (out && typeof out.then === 'function') return out.finally(() => safety.configure({}));
  safety.configure({});
  return out;
}

test('observer, log mode: today\'s answer stands; a disagreement is written once per minute', () => {
  let t = 1000;
  const rec = recorder();
  const obs = createRulesObserver({ getMode: () => 'log', record: rec.record, now: () => t });
  const seen = obs.consult({ point: 'device', kinds: ['remote_control'], origin: 'remote_phone', today: 'allow', tool: 'approve' });
  assert.equal(seen.effect, 'allow');
  assert.equal(seen.refusesMore, false);
  assert.equal(seen.verdict, 'stricter');
  assert.equal(seen.table.effect, 'prove');
  assert.equal(rec.entries.length, 1);
  assert.deepEqual(
    { ...rec.entries[0] },
    {
      logKind: 'risky_action', area: 'safety_rules', point: 'device', action: 'remote_control', kinds: 'remote_control', origin: 'remote_phone', taint: 'none',
      today: 'allow', table: 'prove', verdict: 'stricter', mode: 'log', applied: false, risk: 'high', dryRun: false, tool: 'approve', repeats: 0,
    },
  );
  // The same disagreement again within the minute: counted, not written.
  obs.consult({ point: 'device', kinds: ['remote_control'], origin: 'remote_phone', today: 'allow' });
  obs.consult({ point: 'device', kinds: ['remote_control'], origin: 'remote_phone', today: 'allow' });
  assert.equal(rec.entries.length, 1);
  t += 60 * 1000;
  obs.consult({ point: 'device', kinds: ['remote_control'], origin: 'remote_phone', today: 'allow' });
  assert.equal(rec.entries.length, 2);
  assert.equal(rec.entries[1].repeats, 2);
  // Agreement: nothing written.
  obs.consult({ point: 'ipc', kinds: ['everyday'], origin: 'local_typed', today: 'allow' });
  assert.equal(rec.entries.length, 2);
});

test('observer, enforce: refuses more when the table is stricter, never less', () => {
  const rec = recorder();
  const obs = createRulesObserver({ getMode: () => 'enforce', record: rec.record });
  const stricter = obs.consult({ point: 'device', kinds: ['system_settings'], origin: 'remote_phone', today: 'allow' });
  assert.equal(stricter.refusesMore, true);
  assert.equal(stricter.effect, 'prove');
  assert.equal(rec.entries[0].applied, true);
  const looser = obs.consult({ point: 'device', kinds: ['remote_control'], origin: 'remote_phone', today: 'deny' });
  assert.equal(looser.verdict, 'looser');
  assert.equal(looser.refusesMore, false);
  assert.equal(looser.effect, 'deny');
  assert.equal(rec.entries[1].applied, false);
});

test('observer: a broken log, a broken mode or nonsense input never changes or breaks the answer', () => {
  const obs = createRulesObserver({ getMode: () => { throw new Error('x'); }, record: () => { throw new Error('disk'); } });
  const seen = obs.consult({ point: 'ipc', kinds: ['credentials'], origin: 'local_typed', today: 'allow' });
  assert.equal(seen.mode, 'log');
  assert.equal(seen.effect, 'allow');
  const odd = obs.consult({ kinds: null, origin: 5, taint: {}, today: 'perhaps' });
  assert.equal(odd.effect, 'perhaps');
  assert.equal(odd.refusesMore, false);
  assert.doesNotThrow(() => obs.consult());
  // A bounded memory of disagreements.
  let written = 0;
  const small = createRulesObserver({ record: () => { written += 1; }, now: () => 0, maxKeys: 3 });
  for (let i = 0; i < 10; i += 1) small.consult({ point: `p${i}`, kinds: ['credentials'], origin: 'local_typed', today: 'allow' });
  small.consult({ point: 'p9', kinds: ['credentials'], origin: 'local_typed', today: 'allow' }); // remembered: left out
  small.consult({ point: 'p0', kinds: ['credentials'], origin: 'local_typed', today: 'allow' }); // forgotten: written again
  assert.equal(written, 11);
});

// Version 1: the table is enforced unless the file says exactly "log" (before, it only wrote down
// unless the file said exactly "enforce").
test('mode file: enforced by default; only exactly "log" turns it to writing down; missing, broken or anything else enforces', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'safety-rules-'));
  try {
    const file = path.join(dir, safety.FILE_NAME);
    assert.equal(safety.configure({ file }), 'enforce');
    fs.writeFileSync(file, '{"rules_mode":"enforce"}');
    assert.equal(safety.configure({ file }), 'enforce');
    fs.writeFileSync(file, '{"rules_mode":"log"}');
    assert.equal(safety.configure({ file }), 'log');
    for (const text of ['{"rules_mode":"off"}', '{"rules_mode":"LOG"}', '{"rules_mode":"Log "}', '{"rules_mode":""}', '{}', 'not json', '[]', 'null', '"log"']) {
      fs.writeFileSync(file, text);
      assert.equal(safety.configure({ file }), 'enforce', text);
    }
  } finally {
    safety.configure({});
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(safety.mode(), 'enforce');
  // Without a file, and for tests that set it by hand: anything but 'log' enforces.
  assert.equal(safety.setMode('off'), 'enforce');
  assert.equal(safety.setMode('log'), 'log');
  assert.equal(safety.setMode('enforce'), 'enforce');
});

test('enforced by default: with no settings file a phone cannot save a note or change the character; calls, chat and to-dos go through', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'safety-rules-'));
  try {
    assert.equal(safety.configure({ file: path.join(dir, safety.FILE_NAME) }), 'enforce');
    for (const kind of ['session', 'offer', 'ice', 'hangup', 'chat', 'todo']) assert.deepEqual(safety.checkDeviceRequest({ kind, body: {} }), { ok: true }, kind);
    for (const kind of ['note', 'character']) assert.deepEqual(safety.checkDeviceRequest({ kind, body: {} }), { ok: false, code: 'rules_refused' }, kind);
    assert.deepEqual(safety.checkDeviceRequest({ kind: 'approve', body: { approved: true } }), { ok: false, code: 'rules_refused' });
    assert.deepEqual(safety.checkDeviceRequest({ kind: 'approve', body: { approved: true }, device: { verified: true, permissions: ['talk', 'approve'] } }), { ok: true });
    assert.deepEqual(safety.checkDeviceRequest({ kind: 'approve', body: { approved: false } }), { ok: true });
  } finally {
    safety.configure({});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mode file: a UTF-8 BOM (Windows PowerShell 5.1) is read; the mode in use is announced once, and "log" with a warning', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'safety-rules-'));
  const said = [];
  const log = { info: (line) => said.push(['info', line]), warn: (line) => said.push(['warn', line]) };
  try {
    const file = path.join(dir, safety.FILE_NAME);
    const rec = recorder();
    assert.equal(safety.configure({ file, record: rec.record, log }), 'enforce');
    fs.writeFileSync(file, '﻿{"rules_mode":"enforce"}');
    assert.equal(safety.configure({ file, record: rec.record, log }), 'enforce');
    fs.writeFileSync(file, '﻿{"rules_mode":"log"}\r\n');
    assert.equal(safety.configure({ file, record: rec.record, log }), 'log');
    fs.writeFileSync(file, '{"rules_mode":"Log"}');
    assert.equal(safety.configure({ file, record: rec.record, log }), 'enforce');
    fs.writeFileSync(file, '{rules_mode: log}');
    assert.equal(safety.configure({ file, record: rec.record, log }), 'enforce');
    assert.deepEqual(rec.entries.map((e) => [e.logKind, e.area, e.point, e.mode, e.held]), [
      ['risky_action', 'safety_rules', 'config', 'enforce', 'missing'],
      ['risky_action', 'safety_rules', 'config', 'enforce', 'enforce'],
      ['risky_action', 'safety_rules', 'config', 'log', 'log'],
      ['risky_action', 'safety_rules', 'config', 'enforce', 'other'],
      ['risky_action', 'safety_rules', 'config', 'enforce', 'unreadable'],
    ]);
    // Writing down only is a warning, and so is a file that says neither word; neither is a quiet change.
    assert.deepEqual(said.map(([level]) => level), ['info', 'info', 'warn', 'warn', 'warn']);
    assert.match(said[1][1], /mode: enforce/);
    assert.match(said[2][1], /mode: log .*developer setting/);
    // Without a file (tests, before main configures) nothing is announced.
    const quiet = recorder();
    safety.configure({ record: quiet.record, log });
    assert.equal(quiet.entries.length, 0);
    assert.equal(said.length, 5);
    // A throwing console or log never changes the mode.
    fs.writeFileSync(file, '{"rules_mode":"enforce"}');
    const boom = () => { throw new Error('x'); };
    assert.equal(safety.configure({ file, record: boom, log: { info: boom, warn: boom } }), 'enforce');
  } finally {
    safety.configure({});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('phone call window: spoken asks during a checked phone call are judged as remote_phone (log-only)', () => {
  let t = 1_000_000;
  const rec = recorder();
  safety.configure({ record: rec.record, now: () => t });
  safety.setMode('enforce');
  try {
    const answer = { effect: 'allow', mode: 'log', reason: 'identity_off', who: '' };
    const spoken = { action: 'run_command', actions: ['run_command'], channel: 'voice', origin: 'spoken', tool: 'PowerShell' };
    // No call: a local run_command is allow in the table too, nothing written.
    assert.equal(safety.observeEngineAsk(spoken, answer), answer);
    assert.equal(rec.entries.length, 0);
    assert.equal(safety.phoneCallOpen(), false);
    // The phone's offer opens the window; the same ask is now the phone's and asks (written, not applied).
    assert.deepEqual(safety.checkDeviceRequest({ kind: 'offer', body: { callId: 'c1', sdp: 'x', target: 'pc' } }), { ok: true });
    assert.equal(safety.phoneCallOpen(), true);
    assert.equal(safety.observeEngineAsk(spoken, answer), answer);
    assert.equal(rec.entries.length, 1);
    assert.deepEqual(
      [rec.entries[0].point, rec.entries[0].origin, rec.entries[0].via, rec.entries[0].today, rec.entries[0].table, rec.entries[0].mode, rec.entries[0].applied],
      ['engine_tool', 'remote_phone', 'phone_call', 'allow', 'confirm', 'log', false],
    );
    // A credential from the phone: the table denies it (written down only).
    safety.observeEngineAsk({ action: 'credentials', origin: 'spoken', channel: 'voice', tool: 'keys' }, answer);
    assert.equal(rec.entries[1].table, 'deny');
    assert.equal(rec.entries[1].origin, 'remote_phone');
    // Typed and scheduled asks are not the phone's.
    safety.observeEngineAsk({ action: 'credentials', origin: 'typed', channel: 'typed' }, answer);
    assert.equal(rec.entries[2].origin, 'local_typed');
    assert.equal(rec.entries[2].via, undefined);
    safety.observeEngineAsk({ action: 'run_command', origin: 'scheduled', channel: 'voice' }, answer);
    assert.equal(rec.entries[3].origin, 'background');
    // A hangup for another call, or not from the phone, keeps it open; the phone's own hangup closes it.
    safety.checkDeviceRequest({ kind: 'hangup', body: { callId: 'other', from: 'phone' } });
    safety.checkDeviceRequest({ kind: 'hangup', body: { callId: 'c1', from: 'desktop' } });
    assert.equal(safety.phoneCallOpen(), true);
    safety.checkDeviceRequest({ kind: 'hangup', body: { callId: 'c1', from: 'phone' } });
    assert.equal(safety.phoneCallOpen(), false);
    // Without a hangup the window ends PHONE_CALL_MAX_MS after the last offer / ice of the call.
    safety.checkDeviceRequest({ kind: 'offer', body: { callId: 'c2' } });
    t += safety.PHONE_CALL_MAX_MS - 1;
    safety.checkDeviceRequest({ kind: 'ice', body: { callId: 'c2' } });
    t += safety.PHONE_CALL_MAX_MS;
    assert.equal(safety.phoneCallOpen(), true);
    t += 1;
    assert.equal(safety.phoneCallOpen(), false);
    // An offer without a call id opens nothing; a new configuration starts closed.
    safety.checkDeviceRequest({ kind: 'offer', body: {} });
    assert.equal(safety.phoneCallOpen(), false);
    safety.checkDeviceRequest({ kind: 'offer', body: { callId: 'c3' } });
    safety.configure({ record: rec.record, now: () => t });
    assert.equal(safety.phoneCallOpen(), false);
  } finally {
    safety.configure({});
  }
});

test('phone requests: log mode lets every checked request through and writes the table\'s answer', () => {
  withSafety('log', (rec) => {
    assert.deepEqual(safety.checkDeviceRequest({ kind: 'chat', body: {} }), { ok: true });
    assert.equal(rec.entries.length, 0);
    assert.deepEqual(safety.checkDeviceRequest({ kind: 'approve', body: { approved: true } }), { ok: true });
    assert.deepEqual(safety.checkDeviceRequest({ kind: 'character', body: {} }), { ok: true });
    assert.equal(rec.entries.length, 2);
    assert.deepEqual(rec.entries.map((e) => [e.point, e.kinds, e.origin, e.today, e.table]), [
      ['device', 'remote_control', 'remote_phone', 'allow', 'prove'],
      ['device', 'system_settings', 'remote_phone', 'allow', 'prove'],
    ]);
  });
});

test('phone requests: enforce refuses a remote yes and a character change, keeps talk and a "no"', () => {
  withSafety('enforce', () => {
    for (const kind of ['session', 'offer', 'ice', 'hangup', 'chat']) assert.deepEqual(safety.checkDeviceRequest({ kind, body: {} }), { ok: true }, kind);
    assert.deepEqual(safety.checkDeviceRequest({ kind: 'approve', body: { approved: false } }), { ok: true });
    assert.deepEqual(safety.checkDeviceRequest({ kind: 'approve', body: { approved: true } }), { ok: false, code: 'rules_refused' });
    assert.deepEqual(safety.checkDeviceRequest({ kind: 'character', body: {} }), { ok: false, code: 'rules_refused' });
    // `computer` is refused today (not_supported): the table does not change that answer.
    assert.deepEqual(safety.checkDeviceRequest({ kind: 'computer', body: {}, today: 'deny' }), { ok: true });
    assert.deepEqual(safety.checkDeviceRequest({ kind: 'teleport', body: {} }), { ok: false, code: 'rules_refused' });
  });
});

test('phone approval (R6): enforce accepts a signed yes from a device that holds approve, and nothing else', () => {
  const holds = { verified: true, permissions: ['talk', 'approve'] };
  withSafety('enforce', (rec) => {
    assert.deepEqual(safety.checkDeviceRequest({ kind: 'approve', body: { approved: true }, device: holds }), { ok: true });
    assert.equal(rec.entries.length, 0, 'the two gates agree: nothing to write down');
    // Not passed by the device gate, no approve permission, a malformed permission list: refused as before.
    for (const device of [null, undefined, {}, { verified: true }, { verified: true, permissions: ['talk'] }, { verified: false, permissions: ['approve'] },
      { verified: 'yes', permissions: ['approve'] }, { verified: true, permissions: 'approve' }]) {
      assert.deepEqual(safety.checkDeviceRequest({ kind: 'approve', body: { approved: true }, device }), { ok: false, code: 'rules_refused' }, JSON.stringify(device));
    }
    // The approve permission proves nothing about other kinds, and never lifts a refusal.
    assert.deepEqual(safety.checkDeviceRequest({ kind: 'character', body: {}, device: holds }), { ok: false, code: 'rules_refused' });
    assert.deepEqual(safety.checkDeviceRequest({ kind: 'teleport', body: { approved: true }, device: holds }), { ok: false, code: 'rules_refused' });
    assert.deepEqual(safety.checkDeviceRequest({ kind: 'approve', body: { approved: 'true' }, device: holds }), { ok: true }, 'not a literal yes: a no, which needs no proof');
    assert.equal(safety.rules.deviceToday('approve', { approved: true }, holds, 'deny'), 'deny');
  });
  withSafety('log', (rec) => {
    assert.deepEqual(safety.checkDeviceRequest({ kind: 'approve', body: { approved: true }, device: holds }), { ok: true });
    assert.equal(rec.entries.length, 0);
    assert.deepEqual(safety.checkDeviceRequest({ kind: 'approve', body: { approved: true }, device: { verified: true, permissions: ['talk'] } }), { ok: true });
    assert.deepEqual(rec.entries.map((e) => [e.kinds, e.today, e.table, e.applied]), [['remote_control', 'allow', 'prove', false]]);
  });
  const main = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  assert.match(main, /checkDeviceRequest\(\{[^\n]*device: \{ verified: true, permissions: result\.permissions \} \}\)/);
});

test('engine tool question: People\'s answer goes back untouched (value and promise); the table is written beside it', async () => {
  await withSafety('enforce', async (rec) => {
    const answer = { effect: 'allow', mode: 'log', reason: 'identity_off', who: '' };
    const ask = { action: 'delete_files', actions: ['delete_files', 'everyday'], channel: 'voice', origin: 'spoken', tool: 'PowerShell' };
    assert.equal(safety.observeEngineAsk(ask, answer), answer);
    const promised = Promise.resolve(answer);
    assert.equal(await safety.observeEngineAsk(ask, promised), answer);
    assert.equal(rec.entries.length, 1); // the second is the same disagreement within the minute
    assert.deepEqual([rec.entries[0].point, rec.entries[0].action, rec.entries[0].origin, rec.entries[0].today, rec.entries[0].table, rec.entries[0].applied], ['engine_tool', 'delete_files', 'local_voice', 'allow', 'confirm', false]);
    // Scheduled → background.
    safety.observeEngineAsk({ action: 'control_screen', origin: 'scheduled', channel: 'voice' }, answer);
    assert.equal(rec.entries[1].origin, 'background');
    assert.equal(rec.entries[1].table, 'deny');
    // A People answer that is enforced counts as today's.
    safety.observeEngineAsk({ action: 'delete_files', origin: 'typed', channel: 'typed' }, { effect: 'prove', mode: 'enforce', reason: 'proof_needed', who: '' });
    assert.equal(rec.entries[2].today, 'prove');
    assert.equal(rec.entries[2].verdict, 'looser');
    // A failure passes through as it was.
    const boom = new Error('gone');
    await assert.rejects(safety.observeEngineAsk(ask, Promise.reject(boom)), boom);
    assert.equal(safety.observeEngineAsk(null, undefined), undefined);
  });
});

test('People\'s ipc-gate: the table is only written down; mayRun answers exactly as before in both modes', () => {
  const svc = (answer) => ({ answerTool: () => answer });
  const quiet = { warn() {} };
  const cases = [
    [{ effect: 'allow', mode: 'log', reason: 'identity_off', who: '' }, {}, { ok: true }],
    [{ effect: 'deny', mode: 'log', reason: 'role_denies', who: '' }, {}, { ok: true }],
    [{ effect: 'confirm', mode: 'enforce', reason: 'role_rule', who: '' }, {}, { ok: false, reason: 'confirm_needed' }],
    [{ effect: 'confirm', mode: 'enforce', reason: 'role_rule', who: '' }, { ownYes: true }, { ok: true }],
    [{ effect: 'prove', mode: 'enforce', reason: 'proof_needed', who: '' }, {}, { ok: false, reason: 'prove_first' }],
  ];
  for (const mode of ['log', 'enforce']) {
    withSafety(mode, (rec) => {
      for (const [answer, extra, want] of cases) {
        assert.deepEqual(gate.mayRun({ getService: () => svc(answer), action: 'credentials', name: 'keys:show-saved', log: quiet, ...extra }), want);
      }
      // People off, a local key save: table says confirm, today allow → written down, not refused.
      const first = rec.entries.find((e) => e.point === 'ipc');
      assert.ok(first);
      assert.deepEqual([first.action, first.origin, first.today, first.table, first.applied], ['credentials', 'local_typed', 'allow', 'confirm', false]);
      // The channel's own yes counts as a confirm: no disagreement for that one.
      assert.ok(!rec.entries.some((e) => e.point === 'ipc' && e.today === 'confirm'));
    });
  }
});

test('main.js consults the table at the three points and configures it once', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  assert.equal((main.match(/require\('\.\/services\/safety'\)\.configure\(/g) || []).length, 1);
  assert.match(main, /require\('\.\/services\/safety'\)\.checkDeviceRequest\(\{ kind: result\.kind, body: result\.body/);
  assert.match(main, /const peopleAnswer = services\.voiceBeta\.onIdentityAsk; services\.voiceBeta\.onIdentityAsk = \(ask\) => require\('\.\/services\/safety'\)\.observeEngineAsk\(ask, peopleAnswer\(ask\)\); \}/);
  const ipcGate = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'services', 'identity', 'ipc-gate.js'), 'utf8');
  assert.match(ipcGate, /try \{ require\('\.\.\/safety'\)\.observeIpc\(\{ action, channel: ch, name, ownYes, answer \}\); \} catch/);
});

test('into the real security log: one chained risky_action entry per disagreement, no command text', () => {
  const { createSecurityLog } = require('../../electron/services/security-log');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'safety-log-'));
  try {
    const log = createSecurityLog({ dir, asDefault: false });
    safety.configure({ record: (kind, fields) => log.record(kind, fields) });
    safety.observeEngineAsk({ action: 'run_command', actions: ['run_command'], origin: 'scheduled', channel: 'voice', tool: 'PowerShell' }, { effect: 'allow', mode: 'log' });
    const entries = log.recent(10);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].kind, 'risky_action');
    assert.equal(entries[0].unknownKind, undefined);
    assert.deepEqual([entries[0].area, entries[0].point, entries[0].action, entries[0].origin, entries[0].today, entries[0].table], ['safety_rules', 'engine_tool', 'run_command', 'background', 'allow', 'confirm']);
    assert.equal(log.verify().intact, true);
  } finally {
    safety.configure({});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
