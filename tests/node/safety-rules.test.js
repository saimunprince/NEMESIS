'use strict';
// S05 / T-047: the one risk-based permission table (electron/services/safety/rules.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const rules = require('../../electron/services/safety/rules');
const roles = require('../../electron/services/identity/roles');
const protocol = require('../../electron/services/devices/protocol');

const S = rules.STRICTNESS;
const atLeast = (effect, floor) => S[effect] >= S[floor];
const EVERYDAY = ['talk', 'everyday'];
const HARMLESS = ['talk', 'everyday', 'own_memory'];

test('every kind has a row, with a risk and an effect for every origin', () => {
  assert.deepEqual([...rules.KINDS].sort(), [...roles.ACTIONS].sort());
  assert.deepEqual(Object.keys(rules.ROWS).sort(), [...rules.KINDS].sort());
  for (const kind of rules.KINDS) {
    const row = rules.ROWS[kind];
    assert.ok(rules.RISKS.includes(row.risk), `${kind}: risk`);
    assert.deepEqual(Object.keys(row.effects).sort(), [...rules.ORIGINS].sort(), `${kind}: origins`);
    for (const origin of rules.ORIGINS) assert.ok(rules.isEffect(row.effects[origin]), `${kind}/${origin}`);
  }
});

test('the kinds are the engine\'s kinds (identity_gate.py GUARD_ORDER)', () => {
  const text = fs.readFileSync(path.join(__dirname, '..', '..', 'jarvis-voice', 'jarvis_voice', 'identity_gate.py'), 'utf8');
  const names = {};
  for (const m of text.matchAll(/^([A-Z_]+) = "([a-z_]+)"/gm)) names[m[1]] = m[2];
  const order = /GUARD_ORDER = \(([\s\S]*?)\)/.exec(text)[1].split(',').map((s) => s.trim()).filter(Boolean);
  assert.deepEqual(order.map((n) => names[n]).sort(), [...rules.KINDS].sort());
});

test('safe defaults: harmless local stays fast, nobody reaches another person\'s data', () => {
  for (const kind of HARMLESS) {
    for (const origin of rules.LOCAL_ORIGINS) {
      const d = rules.decide(kind, { origin });
      assert.equal(d.effect, 'allow', `${kind}/${origin}`);
      assert.equal(d.dryRun, false);
    }
  }
  for (const origin of rules.ORIGINS) assert.equal(rules.decide('other_user_data', { origin }).effect, 'deny');
});

test('safe defaults: irreversible and sensitive kinds ask in every origin', () => {
  const asks = [...roles.SENSITIVE, 'payments', 'delete_files', 'install_software', 'system_settings', 'privileged_command'];
  for (const kind of asks) {
    for (const origin of rules.ORIGINS) {
      assert.ok(atLeast(rules.decide(kind, { origin }).effect, 'confirm'), `${kind}/${origin}`);
    }
  }
});

test('remote: always at least confirm for everything but talk and everyday', () => {
  for (const kind of rules.KINDS) {
    const effect = rules.decide(kind, { origin: 'remote_phone' }).effect;
    if (EVERYDAY.includes(kind)) assert.equal(effect, 'allow', kind);
    else assert.ok(atLeast(effect, 'confirm'), `${kind}: ${effect}`);
  }
  // A phone never reaches keys, permissions, people or privileged commands.
  for (const kind of ['credentials', 'change_permissions', 'manage_people', 'privileged_command']) {
    assert.equal(rules.decide(kind, { origin: 'remote_phone' }).effect, 'deny', kind);
  }
});

test('remote and background are never looser than the person at the PC', () => {
  for (const kind of rules.KINDS) {
    const local = rules.decide(kind, { origin: 'local_typed' }).effect;
    for (const origin of ['remote_phone', 'background']) {
      assert.ok(atLeast(rules.decide(kind, { origin }).effect, local), `${kind}/${origin}`);
    }
  }
});

test('background: never touches the screen (owner decision), asks for irreversible and sensitive kinds', () => {
  assert.equal(rules.decide('control_screen', { origin: 'background' }).effect, 'deny');
  assert.equal(rules.decide('control_screen', { origin: 'background', workflow: true, risk: 'low' }).effect, 'deny');
  for (const kind of rules.KINDS) {
    if (HARMLESS.includes(kind)) continue;
    assert.ok(atLeast(rules.decide(kind, { origin: 'background' }).effect, 'confirm'), kind);
  }
});

test('a local shell command keeps the owner\'s no-question path (3 Nov 2026) until taint, a workflow or a high step', () => {
  assert.equal(rules.decide('run_command', { origin: 'local_voice' }).effect, 'allow');
  assert.equal(rules.decide('run_command', { origin: 'local_voice', taint: 'untrusted' }).effect, 'confirm');
  assert.equal(rules.decide('run_command', { origin: 'local_voice', taint: 'screen' }).effect, 'confirm');
  assert.equal(rules.decide('run_command', { origin: 'local_voice', workflow: true }).effect, 'confirm');
  assert.equal(rules.decide('run_command', { origin: 'local_voice', risk: 'high' }).effect, 'confirm');
});

test('taint (SA-02): untrusted content makes every kind but talk, everyday and own memory ask; the screen alone leaves screen control', () => {
  for (const kind of rules.KINDS) {
    for (const origin of rules.ORIGINS) {
      const plain = rules.decide(kind, { origin }).effect;
      const untrusted = rules.decide(kind, { origin, taint: 'untrusted' }).effect;
      const screen = rules.decide(kind, { origin, taint: 'screen' }).effect;
      assert.ok(atLeast(untrusted, plain) && atLeast(screen, plain), `${kind}/${origin}: taint never loosens`);
      assert.ok(atLeast(untrusted, screen), `${kind}/${origin}: untrusted at least the screen's`);
      if (!HARMLESS.includes(kind)) assert.ok(atLeast(untrusted, 'confirm'), `${kind}/${origin}`);
    }
  }
  assert.equal(rules.decide('control_screen', { origin: 'local_voice', taint: 'screen' }).effect, 'allow');
  assert.equal(rules.decide('control_screen', { origin: 'local_voice', taint: 'untrusted' }).effect, 'confirm');
  assert.equal(rules.decide('everyday', { origin: 'local_voice', taint: 'untrusted' }).effect, 'allow');
});

test('workflow contract: steps carry { kind, risk }; dry-run for medium and high, high asked every time', () => {
  const low = rules.decide('everyday', { origin: 'local_voice', workflow: true, risk: 'low' });
  assert.deepEqual([low.effect, low.risk, low.dryRun], ['allow', 'low', false]);
  const medium = rules.decide('change_files', { origin: 'local_voice', workflow: true });
  assert.deepEqual([medium.effect, medium.risk, medium.dryRun], ['allow', 'medium', true]);
  const raised = rules.decide('control_screen', { origin: 'local_voice', workflow: true, risk: 'medium' });
  assert.deepEqual([raised.effect, raised.risk, raised.dryRun], ['allow', 'medium', true]);
  const high = rules.decide('control_screen', { origin: 'local_typed', workflow: true, risk: 'high' });
  assert.deepEqual([high.effect, high.risk, high.dryRun], ['confirm', 'high', true]);
  // A step's risk never lowers the kind's.
  const lowered = rules.decide('delete_files', { origin: 'local_typed', workflow: true, risk: 'low' });
  assert.deepEqual([lowered.risk, lowered.dryRun], ['high', true]);
  // Not a workflow: never a dry-run.
  for (const kind of rules.KINDS) assert.equal(rules.decide(kind, { origin: 'local_typed', risk: 'high' }).dryRun, false);
  // A denied step is not dry-run: it does not run at all.
  assert.equal(rules.decide('other_user_data', { origin: 'local_typed', workflow: true }).dryRun, false);
  // Every workflow step of medium or high risk is dry-run unless denied.
  for (const kind of rules.KINDS) {
    for (const origin of rules.ORIGINS) {
      for (const risk of [undefined, ...rules.RISKS]) {
        const d = rules.decide(kind, { origin, workflow: true, risk });
        assert.equal(d.dryRun, d.risk !== 'low' && d.effect !== 'deny', `${kind}/${origin}/${risk}`);
        if (d.risk === 'high') assert.ok(atLeast(d.effect, 'confirm'), `${kind}/${origin}/${risk}: high asks`);
      }
    }
  }
});

test('unknown values are read the safe way', () => {
  const unknownKind = rules.decide('format_disk', { origin: 'local_typed' });
  assert.equal(unknownKind.effect, 'deny');
  assert.ok(unknownKind.notes.includes('unknown_kind'));
  assert.equal(rules.decide(undefined).effect, 'deny');
  assert.equal(rules.decide({}, null).effect, 'deny');
  // Unknown origin: the strictest of all origins.
  for (const kind of rules.KINDS) {
    const strictest = rules.ORIGINS.map((o) => rules.ROWS[kind].effects[o]).reduce(rules.stricter);
    assert.equal(rules.decide(kind, { origin: 'martian' }).effect, strictest, kind);
    assert.equal(rules.decide(kind).effect, strictest, kind);
  }
  // Unknown taint: untrusted. Unknown risk: high.
  assert.equal(rules.decide('change_files', { origin: 'local_typed', taint: 'weird' }).effect, 'confirm');
  assert.equal(rules.decide('everyday', { origin: 'local_typed', risk: 'extreme' }).effect, 'confirm');
  assert.equal(rules.decide('everyday', { origin: 'local_typed', workflow: true, risk: 'extreme' }).dryRun, true);
});

test('decideAll: the strictest answer over every kind, risk and dry-run over all', () => {
  const d = rules.decideAll(['everyday', 'delete_files', 'change_files'], { origin: 'local_typed', workflow: true });
  assert.equal(d.effect, 'confirm');
  assert.equal(d.kind, 'delete_files');
  assert.equal(d.risk, 'high');
  assert.equal(d.dryRun, true);
  assert.deepEqual(d.kinds, ['everyday', 'delete_files', 'change_files']);
  assert.equal(rules.decideAll([], { origin: 'local_typed' }).effect, 'deny');
  assert.equal(rules.decideAll('everyday', { origin: 'local_typed' }).effect, 'allow');
  assert.equal(rules.decideAll(['everyday', 'other_user_data'], { origin: 'local_typed', workflow: true }).dryRun, false);
});

test('decide is pure: the same answer every time, frozen, the table unchanged', () => {
  const before = JSON.stringify(rules.toJSON());
  const a = rules.decide('change_files', { origin: 'remote_phone', taint: 'untrusted', workflow: true, risk: 'high' });
  const b = rules.decide('change_files', { origin: 'remote_phone', taint: 'untrusted', workflow: true, risk: 'high' });
  assert.deepEqual(a, b);
  assert.ok(Object.isFrozen(a) && Object.isFrozen(rules.ROWS) && Object.isFrozen(rules.ROWS.change_files.effects));
  assert.throws(() => { 'use strict'; rules.ROWS.change_files.effects.remote_phone = 'allow'; });
  assert.equal(JSON.stringify(rules.toJSON()), before);
});

test('log-only never changes today\'s outcome; enforce never allows what today refuses', () => {
  for (const kind of rules.KINDS) {
    for (const origin of rules.ORIGINS) {
      for (const taint of rules.TAINTS) {
        const table = rules.decide(kind, { origin, taint }).effect;
        for (const today of rules.EFFECTS) {
          assert.equal(rules.outcome('log', today, table), today);
          assert.equal(rules.refusesMore('log', today, table), false);
          const enforced = rules.outcome('enforce', today, table);
          assert.ok(atLeast(enforced, today), `${kind}/${origin}/${taint}/${today}`);
          assert.ok(atLeast(enforced, table));
          assert.equal(rules.refusesMore('enforce', today, table), S[table] > S[today]);
        }
      }
    }
  }
  // Anything but 'enforce' is log.
  assert.equal(rules.outcome('off', 'allow', 'deny'), 'allow');
  assert.equal(rules.outcome(undefined, 'allow', 'deny'), 'allow');
  assert.equal(rules.compare('allow', 'confirm'), 'stricter');
  assert.equal(rules.compare('deny', 'confirm'), 'looser');
  assert.equal(rules.compare('prove', 'prove'), 'same');
  assert.equal(rules.compare('maybe', 'prove'), 'unknown');
});

test('phone request kinds map to table kinds; only an approve "yes" is remote control', () => {
  for (const kind of protocol.KINDS) assert.ok(rules.isKind(rules.deviceKind(kind, { approved: true })), kind);
  assert.equal(rules.deviceKind('chat'), 'talk');
  assert.equal(rules.deviceKind('approve', { approved: false }), 'talk');
  assert.equal(rules.deviceKind('approve', { approved: true }), 'remote_control');
  assert.equal(rules.deviceKind('approve', { approved: 'yes' }), 'talk');
  assert.equal(rules.deviceKind('character'), 'system_settings');
  assert.equal(rules.deviceKind('computer'), 'remote_control');
  assert.equal(rules.deviceKind('teleport'), '');
  assert.equal(rules.decide(rules.deviceKind('teleport'), { origin: 'remote_phone' }).effect, 'deny');
});
