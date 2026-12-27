'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSystemReadings, DRIVES_TTL_MS, SLOW_MOUNT_SKIP_MS } = require('../../electron/services/system-readings');
const { createSystemMetrics, readGpuTemperature } = require('../../electron/services/system-metrics');
const platform = require('../../electron/platform/system-readings');

const DESC = { windows: { os: 'windows' }, linux: { os: 'linux' }, macos: { os: 'macos' }, unknown: { os: 'unknown' } };
const GB = 1024 ** 3;
const core = (user, idle) => ({ times: { user, nice: 0, sys: 0, irq: 0, idle } });
const tick = () => new Promise((resolve) => setImmediate(resolve));

function fakeOs(readings) {
  let i = 0;
  return { cpus: () => readings[Math.min(i++, readings.length - 1)], totalmem: () => 16 * GB, freemem: () => 4 * GB };
}

// ---- platform layer: network counters ------------------------------------------------------

const PROC_NET_DEV = [
  'Inter-|   Receive                                                |  Transmit',
  ' face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed',
  '    lo:  999999    1000    0    0    0     0          0         0   999999    1000    0    0    0     0       0          0',
  '  eth0: 1000000    2000    0    0    0     0          0         0   200000    1500    0    0    0     0       0          0',
  'wlp2s0:  500000     900    0    0    0     0          0         0    50000     400    0    0    0     0       0          0',
].join('\n');

const NETSTAT_E = [
  'Interface Statistics', '',
  '                           Received            Sent', '',
  'Bytes                    2214179044       949029884',
  'Unicast packets             2354252         1036144',
  'Unknown protocols                 0',
].join('\r\n');

const NETSTAT_IB = [
  'Name       Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll',
  'lo0        16384 <Link#1>                         90000     0   77777777    90000     0   77777777     0',
  'lo0        16384 127           127.0.0.1          90000     -   77777777    90000     -   77777777     -',
  'en0        1500  <Link#6>    aa:bb:cc:dd:ee:ff   500000     0  600000000   300000     0   40000000     0',
  'en0        1500  192.168.1     192.168.1.20      500000     -  600000000   300000     -   40000000     -',
  'utun0      1380  <Link#12>                           10     0       1000       12     0       2000     0',
  'awdl0*     1484  <Link#9>    aa:bb:cc:dd:ee:00        0     0          0        0     0          0     0',
].join('\n');

test('network counters: each system\'s text gives received and sent bytes, loopback left out', () => {
  assert.deepEqual(platform.parseProcNetDev(PROC_NET_DEV), { rxBytes: 1500000, txBytes: 250000 });
  assert.equal(platform.parseProcNetDev('nothing here'), null);
  assert.deepEqual(platform.parseNetstatE(NETSTAT_E), { rxBytes: 2214179044, txBytes: 949029884 });
  // A translated label does not matter: the first row with two numbers is the byte row.
  assert.deepEqual(platform.parseNetstatE('Empfangen Gesendet\r\nBytes (gesamt)   10   20\r\nPakete 1 2'), { rxBytes: 10, txBytes: 20 });
  assert.equal(platform.parseNetstatE(''), null);
  assert.deepEqual(platform.parseNetstatIb(NETSTAT_IB), { rxBytes: 600001000, txBytes: 40002000 });
  assert.equal(platform.parseNetstatIb('Name Mtu'), null);
});

test('network counters: the source per system; a program is run with fixed arguments, never a shell line', async () => {
  const linux = platform.networkCounters({ desc: DESC.linux, readFile: async (p) => { assert.equal(p, '/proc/net/dev'); return PROC_NET_DEV; } });
  assert.equal(linux.method, 'proc-net-dev');
  assert.deepEqual(await linux.read(), { rxBytes: 1500000, txBytes: 250000 });

  const ran = [];
  const run = (out) => async (file, args) => { ran.push([file, args]); return out; };
  const win = platform.networkCounters({ desc: DESC.windows, run: run(NETSTAT_E), env: { SystemRoot: 'X:\\Sys' } });
  assert.deepEqual(await win.read(), { rxBytes: 2214179044, txBytes: 949029884 });
  const winBare = platform.networkCounters({ desc: DESC.windows, run: run(NETSTAT_E), env: {} });
  await winBare.read();
  const mac = platform.networkCounters({ desc: DESC.macos, run: run(NETSTAT_IB) });
  assert.deepEqual(await mac.read(), { rxBytes: 600001000, txBytes: 40002000 });
  assert.deepEqual(ran, [['X:\\Sys\\System32\\netstat.exe', ['-e']], ['netstat.exe', ['-e']], ['/usr/sbin/netstat', ['-ib']]]);
  assert.ok(win.everyMs > linux.everyMs, 'a program is started less often than a file is read');
  assert.equal(platform.networkCounters({ desc: DESC.unknown }), null);
});

// ---- platform layer: volumes ----------------------------------------------------------------

const MOUNTS = [
  'sysfs /sys sysfs rw 0 0',
  '/dev/nvme0n1p2 / ext4 rw,relatime 0 0',
  '/dev/nvme0n1p1 /boot/efi vfat rw 0 0',
  '/dev/nvme0n1p3 /home btrfs rw,subvol=/@home 0 0',
  '/dev/nvme0n1p3 /home/.snapshots btrfs rw,subvol=/@snap 0 0',
  'tmpfs /run tmpfs rw 0 0',
  '/dev/loop3 /snap/core/1 squashfs ro 0 0',
  '/dev/sda1 /run/media/someone/USB\\040Stick vfat rw 0 0',
  '//nas/share /mnt/nas cifs rw 0 0',
  '/dev/sde1 /mnt/wsl/disk ext4 rw 0 0',
  '/dev/sdd1 /mnt/backup/ xfs rw 0 0',
].join('\n');

test('volumes: Linux lists local file systems once per device, without system mounts', async () => {
  const list = await platform.volumes({ desc: DESC.linux, readFile: async (p) => { assert.equal(p, '/proc/mounts'); return MOUNTS; } }).list();
  assert.deepEqual(list.map((v) => [v.name, v.mount]), [['/', '/'], ['home', '/home'], ['USB Stick', '/run/media/someone/USB Stick'], ['backup', '/mnt/backup']]);
});

test('volumes: Windows offers every letter (none assumed); macOS reads / and /Volumes', async () => {
  const win = await platform.volumes({ desc: DESC.windows }).list();
  assert.equal(win.length, 26);
  assert.deepEqual(win[0], { name: 'A:', mount: 'A:\\' });
  assert.deepEqual(win[25], { name: 'Z:', mount: 'Z:\\' });

  const mac = await platform.volumes({
    desc: DESC.macos,
    readdir: async (p) => { assert.equal(p, '/Volumes'); return ['Macintosh HD', 'Backup', '.hidden', 'Gone']; },
    realpath: async (p) => { if (p.endsWith('Gone')) throw new Error('ENOENT'); return p === '/Volumes/Macintosh HD' ? '/' : p; },
  }).list();
  assert.deepEqual(mac, [{ name: 'Macintosh HD', mount: '/' }, { name: 'Backup', mount: '/Volumes/Backup' }]);
  const bare = await platform.volumes({ desc: DESC.macos, readdir: async () => { throw new Error('EACCES'); } }).list();
  assert.deepEqual(bare, [{ name: '/', mount: '/' }]);
  assert.deepEqual(await platform.volumes({ desc: DESC.unknown }).list(), []);
});

// ---- service: readings ----------------------------------------------------------------------

test('readings: first call has no cpu numbers; the second has the total and one per core', () => {
  const r = createSystemReadings({ os: fakeOs([[core(100, 900), core(100, 900)], [core(150, 950), core(100, 1000)]]), now: () => 5 });
  const first = r.readings();
  assert.deepEqual(first.cpu, { percent: null, cores: null });
  assert.deepEqual(first.memory, { totalBytes: 16 * GB, usedBytes: 12 * GB });
  assert.equal(first.gpu, null);
  assert.deepEqual(first.network, { online: null, downBytesPerSec: null, upBytesPerSec: null });
  const second = r.readings();
  assert.deepEqual(second.cpu, { percent: 25, cores: [50, 0] });
  // No time passed on any core: unknown, not zero.
  assert.deepEqual(r.readings().cpu, { percent: null, cores: [null, null] });
});

test('readings: a changed core count gives no numbers for that step', () => {
  const r = createSystemReadings({ os: fakeOs([[core(1, 1)], [core(2, 2), core(2, 2)], [core(3, 5), core(2, 4)]]) });
  r.readings();
  assert.deepEqual(r.readings().cpu, { percent: null, cores: null });
  assert.deepEqual(r.readings().cpu.cores, [25, 0]);
});

test('readings: the gpu comes from the metrics service\'s cached read, with a temperature only when the driver gives one', async () => {
  assert.equal(readGpuTemperature({ controllers: [{ model: 'AMD' }] }), null);
  assert.equal(readGpuTemperature({ controllers: [{ temperatureGpu: 51.6 }, { temperatureGpu: 64.2 }, { temperatureGpu: 0 }] }), 64);
  let probes = 0;
  const metrics = createSystemMetrics({ os: fakeOs([[core(1, 1)]]), gpu: async () => { probes += 1; return { controllers: [{ model: 'NVIDIA RTX', utilizationGpu: 37.4, temperatureGpu: 61 }] }; } });
  const r = createSystemReadings({ os: fakeOs([[core(1, 1)]]), gpu: () => metrics.gpuReading(), online: () => true });
  assert.equal(r.readings().gpu, null); // the probe is not waited for
  await tick();
  const got = r.readings();
  assert.deepEqual(got.gpu, { name: 'NVIDIA RTX', percent: 37, temperatureC: 61 });
  assert.equal(got.network.online, true);
  assert.equal((await metrics.sample()).gpu.percent, 37);
  assert.equal(probes, 1, 'one probe serves both');

  const plain = createSystemMetrics({ os: fakeOs([[core(1, 1)]]), gpu: async () => ({ controllers: [{ model: 'AMD Radeon' }] }) });
  plain.gpuReading();
  await tick();
  assert.deepEqual(plain.gpuReading(), { name: 'AMD Radeon', percent: null, temperatureC: null });
  const broken = createSystemReadings({ os: fakeOs([[core(1, 1)]]), gpu: () => { throw new Error('x'); }, online: () => { throw new Error('y'); } });
  assert.equal(broken.readings().gpu, null);
  assert.equal(broken.readings().network.online, null);
});

test('readings: the network rate is the counter difference per second, read no more often than the source allows', async () => {
  let t = 0;
  let reads = 0;
  let counters = { rxBytes: 1000, txBytes: 500 };
  const r = createSystemReadings({ os: fakeOs([[core(1, 1)]]), now: () => t, network: { everyMs: 4000, read: async () => { reads += 1; return counters; } } });
  const rate = () => { const n = r.readings().network; return [n.downBytesPerSec, n.upBytesPerSec]; };

  assert.deepEqual(rate(), [null, null]);
  await tick();
  assert.deepEqual(rate(), [null, null], 'one read is not a rate');
  t = 2500;
  rate();
  await tick();
  assert.equal(reads, 1, 'asked again too soon: the program is not started');
  t = 5000;
  counters = { rxBytes: 1000 + 50000, txBytes: 500 + 10000 };
  rate();
  await tick();
  assert.equal(reads, 2);
  assert.deepEqual(rate(), [10000, 2000]);

  // A counter that went back (reset or wrap): no number for that step, then numbers again.
  t = 10000;
  counters = { rxBytes: 10, txBytes: 20000 };
  rate();
  await tick();
  assert.deepEqual(rate(), [null, null]);
  t = 15000;
  counters = { rxBytes: 5010, txBytes: 20000 };
  rate();
  await tick();
  assert.deepEqual(rate(), [1000, 0]);

  // After a long pause the old rate is not shown, and the first read back is a new start.
  t = 100000;
  assert.deepEqual(rate(), [null, null]);
  await tick();
  assert.deepEqual(rate(), [null, null]);
});

test('readings: no counter source, an empty read or a failing read give null rates', async () => {
  const none = createSystemReadings({ os: fakeOs([[core(1, 1)]]), network: null });
  assert.deepEqual(none.readings().network, { online: null, downBytesPerSec: null, upBytesPerSec: null });
  let t = 0;
  let mode = 'null';
  const r = createSystemReadings({ os: fakeOs([[core(1, 1)]]), now: () => t, network: { everyMs: 1000, read: async () => { if (mode === 'throw') throw new Error('no netstat'); return null; } } });
  for (const m of ['null', 'null', 'throw', 'throw']) {
    mode = m;
    r.readings();
    await tick();
    await tick();
    t += 1000;
    assert.equal(r.readings().network.downBytesPerSec, null);
  }
});

// ---- service: drives ------------------------------------------------------------------------

const stat = (totalGb, freeGb) => ({ bsize: 4096, blocks: (totalGb * GB) / 4096, bavail: (freeGb * GB) / 4096 });

test('drives: each listed volume is sized with statfs; the ones that fail are left out; the answer is cached', async () => {
  let t = 0;
  let lists = 0;
  const asked = [];
  const r = createSystemReadings({
    os: fakeOs([[core(1, 1)]]),
    now: () => t,
    volumes: { list: async () => { lists += 1; return (await platform.volumes({ desc: DESC.windows }).list()); } },
    statfs: async (p) => {
      asked.push(p);
      if (p === 'C:\\') return stat(500, 120);
      if (p === 'E:\\') return stat(64, 64);
      if (p === 'F:\\') return { bsize: 4096, blocks: 0, bavail: 0 }; // an empty card reader
      const err = new Error('ENOENT'); err.code = 'ENOENT'; throw err;
    },
  });
  const both = await Promise.all([r.drives(), r.drives()]);
  assert.equal(lists, 1, 'two callers share one pass');
  assert.equal(both[0].ok, true);
  assert.deepEqual(both[0].drives, [
    { name: 'C:', mount: 'C:\\', totalBytes: 500 * GB, freeBytes: 120 * GB },
    { name: 'E:', mount: 'E:\\', totalBytes: 64 * GB, freeBytes: 64 * GB },
  ]);
  assert.equal(asked.length, 26);
  t = DRIVES_TTL_MS - 1;
  await r.drives();
  assert.equal(lists, 1);
  t = DRIVES_TTL_MS + 1;
  await r.drives();
  assert.equal(lists, 2);
});

test('drives: Linux and macOS volume lists go through the same sizing', async () => {
  const linux = createSystemReadings({
    os: fakeOs([[core(1, 1)]]),
    volumes: platform.volumes({ desc: DESC.linux, readFile: async () => MOUNTS }),
    statfs: async (p) => (p === '/' ? stat(200, 50) : p === '/home' ? stat(800, 300) : Promise.reject(new Error('EACCES'))),
  });
  assert.deepEqual((await linux.drives()).drives, [
    { name: '/', mount: '/', totalBytes: 200 * GB, freeBytes: 50 * GB },
    { name: 'home', mount: '/home', totalBytes: 800 * GB, freeBytes: 300 * GB },
  ]);
  const mac = createSystemReadings({
    os: fakeOs([[core(1, 1)]]),
    volumes: platform.volumes({ desc: DESC.macos, readdir: async () => ['Macintosh HD', 'Backup'], realpath: async (p) => (p === '/Volumes/Macintosh HD' ? '/' : p) }),
    statfs: async (p) => (p === '/' ? stat(1000, 400) : stat(2000, 1500)),
  });
  assert.deepEqual((await mac.drives()).drives.map((d) => [d.name, d.mount, d.freeBytes / GB]), [['Macintosh HD', '/', 400], ['Backup', '/Volumes/Backup', 1500]]);
});

test('drives: a volume whose statfs hangs is left out and not asked again for a while', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let clock = 0;
  const asked = [];
  const r = createSystemReadings({
    os: fakeOs([[core(1, 1)]]),
    now: () => clock,
    volumes: { list: async () => [{ name: 'ok', mount: '/ok' }, { name: 'dead', mount: '/dead' }] },
    statfs: (p) => { asked.push(p); return p === '/ok' ? Promise.resolve(stat(10, 5)) : new Promise(() => {}); },
  });
  const first = r.drives();
  await tick();
  t.mock.timers.tick(2000);
  assert.deepEqual((await first).drives.map((d) => d.name), ['ok']);
  clock = DRIVES_TTL_MS + 1;
  await r.drives();
  assert.deepEqual(asked, ['/ok', '/dead', '/ok']);
  clock += SLOW_MOUNT_SKIP_MS;
  const later = r.drives();
  await tick();
  t.mock.timers.tick(2000);
  await later;
  assert.deepEqual(asked.slice(3), ['/ok', '/dead']);
});

test('drives: no volume source, or a list that fails, is a refusal, not an empty list', async () => {
  assert.deepEqual(await createSystemReadings({ os: fakeOs([[core(1, 1)]]) }).drives(), { ok: false, code: 'unavailable' });
  const failing = createSystemReadings({ os: fakeOs([[core(1, 1)]]), volumes: { list: async () => { throw new Error('EACCES'); } }, statfs: async () => stat(1, 1) });
  assert.deepEqual(await failing.drives(), { ok: false, code: 'unavailable' });
});
