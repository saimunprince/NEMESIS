'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createNotifyCenter, validatePartial, inWindow, MAX_HELD } = require('../../electron/services/notify-center');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'notify-test-'));
}
const at = (h, m = 0) => new Date(2026, 0, 15, h, m, 0, 0).getTime();
const silent = { warn() {}, log() {} };

function setup({ time = at(12), files = {} } = {}) {
  const dir = tmpDir();
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  const clock = { t: time };
  const shown = [];
  const phone = [];
  const nc = createNotifyCenter({
    userDataDir: dir,
    showNotification: (n) => shown.push(n),
    sendToPhone: (text) => { phone.push(text); return Promise.resolve(); },
    now: () => clock.t,
    log: silent,
  });
  return { dir, clock, shown, phone, nc };
}

test('defaults when no file', () => {
  const { nc } = setup();
  assert.deepEqual(nc.getSettings(), { quietHours: { enabled: false, start: '22:00', end: '07:00' }, phoneAlerts: false, hardwareAlerts: true });
});

test('quiet window crosses midnight', () => {
  const d = (h, m) => new Date(2026, 0, 15, h, m);
  assert.equal(inWindow(d(23, 0), '22:00', '07:00'), true);
  assert.equal(inWindow(d(2, 30), '22:00', '07:00'), true);
  assert.equal(inWindow(d(7, 0), '22:00', '07:00'), false);
  assert.equal(inWindow(d(21, 59), '22:00', '07:00'), false);
  assert.equal(inWindow(d(13, 0), '12:00', '14:00'), true);
  assert.equal(inWindow(d(15, 0), '12:00', '14:00'), false);
  assert.equal(inWindow(d(15, 0), '10:00', '10:00'), false);
});

test('isQuiet respects enabled flag', () => {
  const { nc } = setup({ time: at(23) });
  assert.equal(nc.isQuiet(), false);
  nc.setSettings({ quietHours: { enabled: true } });
  assert.equal(nc.isQuiet(), true);
  assert.equal(nc.isQuiet(new Date(at(12))), false);
});

test('delivers normally and applies per-key cooldown', () => {
  const { nc, clock, shown } = setup();
  assert.equal(nc.notify({ key: 'a', title: 'A' }).status, 'delivered');
  assert.equal(nc.notify({ key: 'a', title: 'A' }).status, 'cooldown');
  assert.equal(nc.notify({ key: 'b', title: 'B' }).status, 'delivered');
  clock.t += 29 * 60 * 1000;
  assert.equal(nc.notify({ key: 'a', title: 'A' }).status, 'cooldown');
  clock.t += 2 * 60 * 1000;
  assert.equal(nc.notify({ key: 'a', title: 'A' }).status, 'delivered');
  assert.equal(shown.length, 3);
});

test('rejects missing key or title', () => {
  const { nc, shown } = setup();
  assert.equal(nc.notify({ title: 'x' }).ok, false);
  assert.equal(nc.notify({ key: 'x' }).ok, false);
  assert.equal(nc.notify(null).ok, false);
  assert.equal(shown.length, 0);
});

test('quiet hours hold normal alerts, urgent passes, held flushed after the window', () => {
  const { nc, clock, shown } = setup({ time: at(23) });
  nc.setSettings({ quietHours: { enabled: true, start: '22:00', end: '07:00' } });
  assert.equal(nc.notify({ key: 'n1', title: 'Normal 1' }).status, 'held');
  assert.equal(nc.notify({ key: 'n2', title: 'Normal 2' }).status, 'held');
  assert.equal(nc.notify({ key: 'u', title: 'Urgent', priority: 'urgent' }).status, 'delivered');
  assert.deepEqual(shown.map((s) => s.title), ['Urgent']);
  assert.equal(nc.flushHeld(), 0); // still quiet
  clock.t = at(7, 1) + 24 * 3600 * 1000;
  assert.equal(nc.flushHeld(), 2);
  assert.deepEqual(shown.map((s) => s.title), ['Urgent', 'Normal 1', 'Normal 2']);
  assert.equal(nc.heldCount(), 0);
});

test('held queue is capped and a long backlog becomes one summary', () => {
  const { nc, clock, shown } = setup({ time: at(1) });
  nc.setSettings({ quietHours: { enabled: true } });
  for (let i = 0; i < MAX_HELD + 5; i++) nc.notify({ key: `k${i}`, title: `T${i}` });
  assert.equal(nc.heldCount(), MAX_HELD);
  clock.t = at(9);
  nc.notify({ key: 'after', title: 'After' }); // a new alert flushes the backlog first
  assert.equal(shown.length, 2);
  assert.match(shown[0].title, new RegExp(`^${MAX_HELD} alerts`));
  assert.equal(shown[1].title, 'After');
});

test('phone only when phoneAlerts on and asked for or urgent', () => {
  const { nc, phone } = setup();
  nc.notify({ key: 'p1', title: 'P1', phone: true });
  nc.notify({ key: 'u1', title: 'U1', priority: 'urgent' });
  assert.equal(phone.length, 0);
  nc.setSettings({ phoneAlerts: true });
  nc.notify({ key: 'p2', title: 'P2', body: 'b', phone: true });
  nc.notify({ key: 'n2', title: 'N2' });
  nc.notify({ key: 'u2', title: 'U2', priority: 'urgent' });
  assert.deepEqual(phone, ['P2: b', 'U2']);
});

test('setSettings validates strictly and persists atomically', () => {
  const { nc, dir } = setup();
  assert.equal(nc.setSettings({ phoneAlerts: 'yes' }).ok, false);
  assert.equal(nc.setSettings({ bogus: 1 }).ok, false);
  assert.equal(nc.setSettings({ quietHours: { start: '25:00' } }).ok, false);
  assert.equal(nc.setSettings({ quietHours: { start: '7:00' } }).ok, false);
  assert.equal(nc.setSettings({ quietHours: { extra: true } }).ok, false);
  assert.equal(nc.setSettings([]).ok, false);
  assert.equal(nc.getSettings().phoneAlerts, false);
  const r = nc.setSettings({ quietHours: { enabled: true, start: '23:30' }, hardwareAlerts: false });
  assert.equal(r.ok, true);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'notify.json'), 'utf8'));
  assert.deepEqual(saved, { quietHours: { enabled: true, start: '23:30', end: '07:00' }, phoneAlerts: false, hardwareAlerts: false });
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.includes('.tmp')), []);
  assert.equal(validatePartial({ quietHours: { end: '06:15' } }).ok, true);
});

test('stored settings are loaded on start', () => {
  const { nc } = setup({ files: { 'notify.json': JSON.stringify({ quietHours: { enabled: true, start: '21:00', end: '06:00' }, phoneAlerts: true }) } });
  assert.deepEqual(nc.getSettings(), { quietHours: { enabled: true, start: '21:00', end: '06:00' }, phoneAlerts: true, hardwareAlerts: true });
});

test('corrupt file gives defaults and keeps a .bad copy', () => {
  const { nc, dir } = setup({ files: { 'notify.json': '{not json' } });
  assert.equal(nc.getSettings().quietHours.enabled, false);
  assert.equal(fs.readFileSync(path.join(dir, 'notify.json.bad'), 'utf8'), '{not json');
});

test('a throwing sink never breaks notify', () => {
  const dir = tmpDir();
  const nc = createNotifyCenter({
    userDataDir: dir,
    showNotification: () => { throw new Error('boom'); },
    sendToPhone: () => Promise.reject(new Error('net')),
    now: () => at(12),
    log: silent,
  });
  nc.setSettings({ phoneAlerts: true });
  assert.equal(nc.notify({ key: 'x', title: 'X', priority: 'urgent' }).status, 'delivered');
});

test('an alert that reached nothing reports failure and can be sent again at once', () => {
  const dir = tmpDir();
  let broken = true;
  const shown = [];
  const nc = createNotifyCenter({
    userDataDir: dir,
    showNotification: (n) => { if (broken) throw new Error('boom'); shown.push(n); },
    now: () => at(12),
    log: silent,
  });
  assert.deepEqual(nc.notify({ key: 'x', title: 'X', priority: 'urgent' }), { ok: false, error: 'not_delivered' });
  assert.deepEqual(nc.recent(), []);
  broken = false;
  assert.equal(nc.notify({ key: 'x', title: 'X', priority: 'urgent' }).status, 'delivered');
  assert.equal(shown.length, 1);
  assert.equal(nc.notify({ key: 'x', title: 'X', priority: 'urgent' }).status, 'cooldown');
});

test('keys whose cooldown is over are forgotten by the flush timer', () => {
  const dir = tmpDir();
  const clock = { t: at(12) };
  let beat = null;
  const nc = createNotifyCenter({
    userDataDir: dir,
    showNotification: () => {},
    now: () => clock.t,
    log: silent,
    cooldownMs: 10 * 60 * 1000,
    timers: { setInterval: (fn) => { beat = fn; return {}; }, clearInterval() {} },
  });
  nc.start();
  nc.notify({ key: 'old', title: 'Old' });
  clock.t += 6 * 60 * 1000;
  nc.notify({ key: 'new', title: 'New' });
  beat();
  assert.equal(nc.firedCount(), 2, 'both still inside the cooldown');
  clock.t += 5 * 60 * 1000;
  beat();
  assert.equal(nc.firedCount(), 1);
  assert.equal(nc.notify({ key: 'new', title: 'New' }).status, 'cooldown');
  assert.equal(nc.notify({ key: 'old', title: 'Old' }).status, 'delivered');
  nc.stop();
});

test('a desktop that cannot show notifications (the sink says false) is not counted as delivered', () => {
  const nc = createNotifyCenter({
    userDataDir: tmpDir(),
    showNotification: () => false,
    now: () => at(12),
    log: silent,
  });
  assert.deepEqual(nc.notify({ key: 'r', title: 'Reminder', priority: 'urgent' }), { ok: false, error: 'not_delivered' });
});
