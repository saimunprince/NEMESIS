'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createHardwareMonitor, batteryRule, diskRule, cpuRule, memoryRule, tempRule,
} = require('../../electron/services/hardware-monitor');

const GB = 1024 ** 3;
const silent = { warn() {}, log() {} };

test('battery rule', () => {
  assert.equal(batteryRule({ hasBattery: true, percent: 50, isCharging: false }), null);
  assert.equal(batteryRule({ hasBattery: true, percent: 12, isCharging: true }), null);
  assert.equal(batteryRule({ hasBattery: true, percent: 12, acConnected: true }), null);
  assert.equal(batteryRule({ hasBattery: false, percent: 5 }), null);
  assert.equal(batteryRule({ hasBattery: true, percent: 0 }), null);
  assert.equal(batteryRule(null), null);
  assert.equal(batteryRule({}), null);
  const low = batteryRule({ hasBattery: true, percent: 15, isCharging: false });
  assert.equal(low.key, 'hw:battery');
  assert.equal(low.priority, 'normal');
  assert.equal(batteryRule({ hasBattery: true, percent: 7, isCharging: false }).priority, 'urgent');
});

test('disk rule: only fixed disks at or above 95%', () => {
  const alerts = diskRule([
    { fs: 'C:', mount: 'C:', type: 'NTFS', size: 500 * GB, use: 96.2, rw: true },
    { fs: 'D:', mount: 'D:', type: 'NTFS', size: 500 * GB, use: 50 },
    { fs: 'E:', mount: 'E:', type: 'CDFS', size: 4 * GB, use: 100 },
    { fs: 'F:', mount: 'F:', type: 'NTFS', size: 200 * GB, use: 99, rw: false },
    { fs: 'G:', mount: 'G:', type: 'FAT32', size: 0.5 * GB, use: 99 },
    { fs: '/dev/loop0', mount: '/snap/core/1', type: 'squashfs', size: 2 * GB, use: 100 },
    { mount: '/', type: 'ext4', size: 100 * GB, use: 95 },
    { mount: 'X:' },
    null,
  ]);
  assert.deepEqual(alerts.map((a) => a.key), ['hw:disk:C:', 'hw:disk:/']);
  assert.deepEqual(diskRule(undefined), []);
});

test('cpu rule needs 5 consecutive high checks', () => {
  let s = 0;
  const seen = [];
  for (const load of [95, 95, 95, 95]) { const r = cpuRule({ currentLoad: load }, s); s = r.streak; seen.push(r.alert); }
  assert.ok(seen.every((a) => a === null));
  let r = cpuRule({ currentLoad: 50 }, s);
  assert.equal(r.streak, 0);
  s = 0;
  for (let i = 0; i < 5; i++) { r = cpuRule({ currentLoad: 91 }, s); s = r.streak; }
  assert.equal(r.alert.key, 'hw:cpu');
  assert.equal(cpuRule({}, 3).streak, 3); // missing data keeps the streak
});

test('memory rule', () => {
  assert.equal(memoryRule({ total: 100, available: 10 }), null);
  assert.equal(memoryRule({ total: 100, available: 8 }).key, 'hw:memory');
  assert.equal(memoryRule({ total: 100, active: 93 }).key, 'hw:memory');
  assert.equal(memoryRule({ total: 0, available: 0 }), null);
  assert.equal(memoryRule({}), null);
});

test('temperature rule only when reported', () => {
  assert.equal(tempRule({ main: null, max: null }), null);
  assert.equal(tempRule({ main: -1 }), null);
  assert.equal(tempRule({ main: 70, max: 85 }), null);
  assert.equal(tempRule({ main: 70, max: 92 }).key, 'hw:temp');
  assert.equal(tempRule(undefined), null);
});

function fakeSi(state) {
  return {
    battery: async () => state.battery,
    fsSize: async () => state.disks,
    currentLoad: async () => ({ currentLoad: state.cpu }),
    mem: async () => state.mem,
    cpuTemperature: async () => state.temp,
  };
}

test('check() sends one alert per rule through the sink', async () => {
  const state = {
    battery: { hasBattery: true, percent: 5, isCharging: false },
    disks: [{ mount: 'C:', type: 'NTFS', size: 100 * GB, use: 97 }],
    cpu: 99,
    mem: { total: 100, available: 5 },
    temp: { main: 95 },
  };
  const sink = [];
  const mon = createHardwareMonitor({ si: fakeSi(state), notify: (a) => sink.push(a), log: silent });
  for (let i = 0; i < 4; i++) await mon.check();
  assert.ok(!sink.some((a) => a.key === 'hw:cpu'));
  await mon.check();
  const keys = new Set(sink.map((a) => a.key));
  assert.deepEqual([...keys].sort(), ['hw:battery', 'hw:cpu', 'hw:disk:C:', 'hw:memory', 'hw:temp']);
  assert.equal(sink.find((a) => a.key === 'hw:battery').priority, 'urgent');
});

test('check() never throws with broken or partial si', async () => {
  const sink = [];
  const broken = {
    battery: async () => { throw new Error('no battery api'); },
    fsSize: () => { throw new Error('sync throw'); },
    currentLoad: async () => null,
    // mem and cpuTemperature missing
  };
  const mon = createHardwareMonitor({ si: broken, notify: (a) => sink.push(a), log: silent });
  assert.deepEqual(await mon.check(), []);
  const mon2 = createHardwareMonitor({ si: () => { throw new Error('require failed'); }, notify: () => { throw new Error('sink'); }, log: silent });
  assert.deepEqual(await mon2.check(), []);
  const mon3 = createHardwareMonitor({ si: fakeSi({ mem: { total: 100, available: 1 } }), notify: () => { throw new Error('sink'); }, log: silent });
  assert.equal((await mon3.check()).length, 1);
});

test('isEnabled=false suppresses sending', async () => {
  const sink = [];
  const mon = createHardwareMonitor({ si: fakeSi({ mem: { total: 100, available: 1 } }), notify: (a) => sink.push(a), isEnabled: () => false, log: silent });
  const alerts = await mon.check();
  assert.equal(alerts.length, 1);
  assert.equal(sink.length, 0);
});

test('start/stop use the injected timer', async () => {
  const calls = { set: 0, clear: 0, fn: null, ms: 0 };
  const timers = {
    setInterval: (fn, ms) => { calls.set++; calls.fn = fn; calls.ms = ms; return { id: 1 }; },
    clearInterval: () => { calls.clear++; },
  };
  const sink = [];
  const mon = createHardwareMonitor({ si: fakeSi({ mem: { total: 100, available: 1 } }), notify: (a) => sink.push(a), intervalMs: 60000, timers, log: silent });
  mon.start();
  mon.start();
  assert.equal(calls.set, 1);
  assert.equal(calls.ms, 60000);
  calls.fn();
  await new Promise((r) => setImmediate(r));
  assert.equal(sink.length, 1);
  mon.stop();
  mon.stop();
  assert.equal(calls.clear, 1);
});
