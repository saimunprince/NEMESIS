'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSystemMetrics, cpuTimes, cpuPercent, readBattery, readApp, readActiveApp, BATTERY_TTL_MS } = require('../../electron/services/system-metrics');

const core = (user, idle) => ({ times: { user, nice: 0, sys: 0, irq: 0, idle } });

function fakeOs(readings) {
  let i = 0;
  return {
    cpus: () => readings[Math.min(i++, readings.length - 1)],
    totalmem: () => 16 * 1024 ** 3,
    freemem: () => 4 * 1024 ** 3,
    homedir: () => '/home/u',
  };
}

test('cpu percent is the busy share between two readings', () => {
  const a = cpuTimes([core(100, 900), core(100, 900)]);
  const b = cpuTimes([core(150, 950), core(150, 950)]);
  assert.equal(cpuPercent(a, b), 50);
  assert.equal(cpuPercent(null, b), null);
  assert.equal(cpuPercent(a, a), null, 'no time passed');
});

test('first sample has no cpu number; the second one does', async () => {
  const metrics = createSystemMetrics({ os: fakeOs([[core(100, 900)], [core(125, 975)]]) });
  const first = await metrics.sample();
  assert.equal(first.ok, true);
  assert.equal(first.cpu.percent, null);
  assert.equal(first.cpu.cores, 1);
  const second = await metrics.sample();
  assert.equal(second.cpu.percent, 25);
});

test('memory is measured; what has no source is null, never a guess', async () => {
  const metrics = createSystemMetrics({ os: fakeOs([[core(1, 1)]]) });
  const s = await metrics.sample();
  assert.deepEqual(s.memory, { totalBytes: 16 * 1024 ** 3, usedBytes: 12 * 1024 ** 3 });
  assert.equal(s.gpu, null);
  assert.equal(s.disk, null);
  assert.equal(s.battery, null);
  assert.equal(s.network, null);
  assert.equal(s.app, null);
  assert.equal(s.activeApp, null);
});

test('disk, app usage, network and the active app come from their sources', async () => {
  const metrics = createSystemMetrics({
    os: fakeOs([[core(1, 1)]]),
    statfs: async (p) => { assert.equal(p, '/home/u'); return { bsize: 4096, blocks: 1000, bavail: 250 }; },
    appMetrics: () => [{ cpu: { percentCPUUsage: 1.26 }, memory: { workingSetSize: 1000 } }, { cpu: { percentCPUUsage: 2 }, memory: { workingSetSize: 24 } }],
    online: () => true,
    focus: () => ({ app: 'Code', title: 'secret.txt', private: false }),
  });
  const s = await metrics.sample();
  assert.deepEqual(s.disk, { totalBytes: 4096000, freeBytes: 1024000 });
  assert.deepEqual(s.app, { cpuPercent: 3.3, memoryBytes: 1024 * 1024, processes: 2 });
  assert.deepEqual(s.network, { online: true });
  assert.equal(s.activeApp, 'Code');
  assert.equal(JSON.stringify(s).includes('secret.txt'), false, 'a window title never leaves main');
});

test('a private window is not named and a failing source gives null', async () => {
  assert.equal(readActiveApp({ app: 'Bank', private: true }), null);
  assert.equal(readActiveApp({ app: '' }), null);
  const metrics = createSystemMetrics({
    os: fakeOs([[core(1, 1)]]),
    statfs: async () => { throw new Error('no such drive'); },
    appMetrics: () => { throw new Error('gone'); },
    online: () => { throw new Error('x'); },
    focus: () => { throw new Error('x'); },
  });
  const s = await metrics.sample();
  assert.equal(s.disk, null);
  assert.equal(s.app, null);
  assert.equal(s.network, null);
  assert.equal(s.activeApp, null);
});

test('battery: a desktop reports none; a laptop value is cached', async () => {
  assert.equal(readBattery({ hasBattery: false, percent: 0 }), null);
  assert.deepEqual(readBattery({ hasBattery: true, percent: 41.6, isCharging: false, acConnected: true }), { percent: 42, charging: true });
  assert.equal(readApp([]), null);

  let calls = 0;
  let t = 1000;
  const metrics = createSystemMetrics({
    os: fakeOs([[core(1, 1)]]),
    battery: async () => { calls += 1; return { hasBattery: true, percent: 80, isCharging: false }; },
    now: () => t,
  });
  assert.equal((await metrics.sample()).battery, null, 'the first sample does not wait for the probe');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual((await metrics.sample()).battery, { percent: 80, charging: false });
  t += 5000;
  await metrics.sample();
  assert.equal(calls, 1, 'within the cache time the probe is not asked again');
  t += BATTERY_TTL_MS;
  await metrics.sample();
  await new Promise((r) => setImmediate(r));
  assert.equal(calls, 2);
});

test('a battery probe that throws is "no battery", not a crash', async () => {
  const metrics = createSystemMetrics({ os: fakeOs([[core(1, 1)]]), battery: async () => { throw new Error('wmi'); } });
  assert.equal((await metrics.sample()).battery, null);
  await new Promise((r) => setImmediate(r));
  assert.equal((await metrics.sample()).battery, null);
});

test('battery: a slow probe never holds a sample back', async () => {
  let finish;
  const metrics = createSystemMetrics({ os: fakeOs([[core(1, 1)], [core(2, 2)]]), battery: () => new Promise((resolve) => { finish = resolve; }) });
  const first = await metrics.sample();
  assert.equal(first.ok, true);
  assert.equal(first.battery, null);
  assert.equal((await metrics.sample()).battery, null, 'still unknown, and the probe is not started twice');
  finish({ hasBattery: true, percent: 55, isCharging: true });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual((await metrics.sample()).battery, { percent: 55, charging: true });
});

test('gpu: name always, load only where the driver reports it; never asked twice when it does not', async () => {
  const { readGpu, GPU_TTL_MS } = require('../../electron/services/system-metrics');
  assert.equal(readGpu(null), null);
  assert.equal(readGpu({ controllers: [] }), null);
  assert.deepEqual(readGpu({ controllers: [{ model: 'AMD Radeon(TM) Graphics', vram: 512 }] }), { name: 'AMD Radeon(TM) Graphics', percent: null });
  assert.deepEqual(readGpu({ controllers: [{ model: 'Intel UHD' }, { model: 'NVIDIA RTX', utilizationGpu: 37.4 }] }), { name: 'NVIDIA RTX', percent: 37 });

  const tick = () => new Promise((resolve) => setImmediate(resolve));
  let t = 1000;
  let calls = 0;
  const quiet = createSystemMetrics({ os: fakeOs([[core(1, 1)]]), now: () => t, gpu: async () => { calls += 1; return { controllers: [{ model: 'AMD Radeon' }] }; } });
  assert.equal((await quiet.sample()).gpu, null); // the probe is not waited for
  await tick();
  t += GPU_TTL_MS * 4;
  assert.deepEqual((await quiet.sample()).gpu, { name: 'AMD Radeon', percent: null });
  await tick();
  assert.equal(calls, 1);

  let load = 10;
  let asked = 0;
  const busy = createSystemMetrics({ os: fakeOs([[core(1, 1)]]), now: () => t, gpu: async () => { asked += 1; return { controllers: [{ model: 'NVIDIA', utilizationGpu: load }] }; } });
  await busy.sample();
  await tick();
  assert.deepEqual((await busy.sample()).gpu, { name: 'NVIDIA', percent: 10 });
  assert.equal(asked, 1); // inside the TTL
  load = 80;
  t += GPU_TTL_MS + 1;
  await busy.sample();
  await tick();
  assert.deepEqual((await busy.sample()).gpu, { name: 'NVIDIA', percent: 80 });
  assert.equal(asked, 2);

  const broken = createSystemMetrics({ os: fakeOs([[core(1, 1)]]), gpu: async () => { throw new Error('no wmi'); } });
  await broken.sample();
  await tick();
  assert.equal((await broken.sample()).gpu, null);
});
