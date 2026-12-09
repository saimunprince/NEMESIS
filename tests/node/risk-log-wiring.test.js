'use strict';
// P4 wiring: routine runs and computer-control tasks land in the tamper-evident security log.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createSecurityLog, resetDefaultLog } = require('../../electron/services/security-log');
const { createRoutines } = require('../../electron/services/routines');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

test('a routine run is recorded as a risky_action (no prompt text), and the chain stays intact', async () => {
  const log = createSecurityLog({ dir: tmp('risklog-') });
  const svc = createRoutines({
    userDataDir: tmp('risk-routines-'),
    runBrain: async () => ({ ok: true, text: 'Sunny.' }),
    checkPage: async () => ({ ok: true, first: true, hash: 'h', text: 'a', title: 'P' }),
    notify: () => ({ ok: true, status: 'delivered' }),
    emit: () => true,
    isLocked: () => false,
    confirmOffPc: async () => false,
    log: { log() {}, warn() {} },
    timers: { setInterval: () => null, clearInterval() {}, setTimeout, clearTimeout },
  });
  const { routine } = await svc.create({ kind: 'prompt', name: 'Morning', prompt: 'secret plan for Rahim', schedule: { type: 'daily', time: '08:00' }, delivery: { desktop: true, chat: false, phone: false } }, { source: 'page' });
  await svc.runNow(routine.id);
  await svc.idle();
  const risky = log.recent(10).filter((e) => e.kind === 'risky_action');
  assert.equal(risky.length, 1);
  assert.equal(risky[0].area, 'routine');
  assert.equal(risky[0].id, routine.id);
  assert.equal(risky[0].trigger, 'manual');
  assert.equal(risky[0].outcome, 'ok');
  assert.ok(!JSON.stringify(risky[0]).includes('Rahim'), 'never the prompt');
  assert.equal(log.verify().intact, true);
  resetDefaultLog();
});

test('computer-manager records task start and finish (never the task text)', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../electron/services/computer-manager.js'), 'utf8');
  assert.match(src, /recordRisk\('computer', \{ what: 'task_started'/);
  assert.match(src, /recordRisk\('computer', \{ what: 'task_finished'/);
  const started = src.split('\n').find((l) => l.includes("what: 'task_started'"));
  assert.ok(!/task: text|text,/.test(started), 'the task text is not logged');
});
