'use strict';
// Linux "in a call / busy" signals (electron/platform/busy-signals.js, adapters/linux/busy-signals.js)
// and the Linux drive list for the file policy (electron/platform/drives.js, adapters/linux/drives.js,
// fs-policy.js localMounts). Fake tool output and fake /proc/mounts only: these tests prove the
// parsing and the rules, not that any desktop answers this way.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { describe: describePc } = require('../../electron/platform/index');
const { RULES, resolveCapabilities } = require('../../electron/platform/capabilities');
const C = require('../../electron/platform/contract');
const busyLinux = require('../../electron/platform/adapters/linux/busy-signals');
const { createBusySignals } = require('../../electron/platform/busy-signals');
const drivesLinux = require('../../electron/platform/adapters/linux/drives');
const { localMountSource } = require('../../electron/platform/drives');
const { createFsPolicy } = require('../../electron/services/fs-policy');

const DESC = {
  windows: describePc({ platform: 'win32', arch: 'x64', env: {} }),
  macos: describePc({ platform: 'darwin', arch: 'arm64', env: {} }),
  gnome: describePc({ platform: 'linux', arch: 'x64', env: { XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'GNOME' } }),
  kde: describePc({ platform: 'linux', arch: 'x64', env: { XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'KDE' } }),
};
const tools = (list) => (n) => (list.includes(n) ? `/usr/bin/${n}` : '');
const OK = (stdout) => ({ code: 0, stdout, stderr: '', timedOut: false, missing: false });
const ERR = (stderr) => ({ code: 1, stdout: '', stderr, timedOut: false, missing: false });
function fakeRun(table) {
  const calls = [];
  const run = async (cmd, args = []) => {
    const line = [cmd, ...args].join(' ');
    calls.push(line);
    for (const [re, answer] of table) if (re.test(line)) return answer;
    return { code: -1, stdout: '', stderr: 'not found', timedOut: false, missing: true };
  };
  run.calls = calls;
  return run;
}

// pactl -f json list source-outputs, written for the test in pactl's shape.
const PACTL_OUTPUTS = JSON.stringify([
  { index: 1, corked: false, properties: { 'application.name': 'ZOOM VoiceEngine', 'application.process.binary': 'zoom', 'application.process.id': '4100' } },
  { index: 2, corked: true, properties: { 'application.process.binary': 'discord', 'application.process.id': '4200' } },
  { index: 3, corked: false, properties: { 'application.process.binary': 'obs', 'target.object': 'alsa_output.pci.analog-stereo.monitor', 'application.process.id': '4300' } },
  { index: 4, corked: false, properties: { 'application.process.binary': 'electron', 'application.process.id': '5001' } },
  { index: 5, corked: false, properties: { 'application.process.binary': 'zoom', 'application.process.id': '4101' } },
]);
// Process 5001 is a child of 5000 (this app); everything else is not ours.
const PARENTS = { 5001: 5000, 4100: 1, 4101: 1, 4200: 1, 4300: 1 };
const parent = (pid) => PARENTS[pid] || 0;

// ── busy signals ─────────────────────────────────────────────────────────────

test('busy: pactl streams give the apps on the microphone; paused, speaker-recording and our own streams are left out', () => {
  const apps = busyLinux.micAppsFromPactl(PACTL_OUTPUTS, new Set([5000]), parent);
  assert.deepEqual(apps, ['zoom']);
  assert.equal(busyLinux.micAppsFromPactl('not json', new Set(), parent), null);
  assert.equal(busyLinux.micAppsFromPactl('{}', new Set(), parent), null);
});

test('busy: pw-dump is read when pactl gives nothing', async () => {
  const dump = JSON.stringify([
    { type: 'PipeWire:Interface:Node', info: { state: 'running', props: { 'media.class': 'Stream/Input/Audio', 'application.process.binary': 'teams', 'application.process.id': '7000' } } },
    { type: 'PipeWire:Interface:Node', info: { state: 'idle', props: { 'media.class': 'Stream/Input/Audio', 'application.process.binary': 'slack' } } },
    { type: 'PipeWire:Interface:Node', info: { state: 'running', props: { 'media.class': 'Stream/Output/Audio', 'application.process.binary': 'firefox' } } },
  ]);
  assert.deepEqual(busyLinux.micAppsFromPwDump(dump, new Set(), () => 0), ['teams']);
  const run = fakeRun([[/^pw-dump/, OK(dump)], [/IsInhibited/, OK('(false,)\n')]]);
  const adapter = busyLinux.createAdapter({ run, which: tools(['pw-dump', 'gdbus']), own: new Set([5000]), parent: () => 0 });
  const r = await adapter.read();
  assert.deepEqual(r.mic, ['teams']);
  assert.equal(r.sources.mic, 'pw-dump');
});

test('busy: the screen kept awake from GNOME\'s session manager; elsewhere it is not read, and the source says so', async () => {
  const gnome = busyLinux.createAdapter({ run: fakeRun([[/^pactl/, OK('[]')], [/IsInhibited 8$/, OK('(true,)\n')]]), which: tools(['pactl', 'gdbus']), parent });
  const a = await gnome.read();
  assert.equal(a.display, true);
  assert.equal(a.sources.display, 'gnome-session');
  assert.deepEqual(a.mic, []);

  const kde = busyLinux.createAdapter({ run: fakeRun([[/^pactl/, OK('[]')], [/IsInhibited/, ERR('Error: GDBus.Error:org.freedesktop.DBus.Error.ServiceUnknown: The name org.gnome.SessionManager was not provided by any .service files')]]), which: tools(['pactl', 'gdbus']), parent });
  const b = await kde.read();
  assert.equal(b.display, false);
  assert.match(b.sources.display, /^unavailable: org\.gnome\.SessionManager does not answer/);

  const bare = busyLinux.createAdapter({ run: fakeRun([]), which: tools([]), parent });
  const c = await bare.read();
  assert.deepEqual(c.mic, []);
  assert.match(c.sources.mic, /^unavailable: Neither pactl nor pw-dump/);
  assert.match(c.sources.display, /^unavailable: gdbus is not on PATH/);
});

test('busy: only read-only tools are started, without a shell', async () => {
  const run = fakeRun([[/^pactl/, OK(PACTL_OUTPUTS)], [/IsInhibited/, OK('(false,)\n')]]);
  await busyLinux.createAdapter({ run, which: tools(['pactl', 'gdbus']), own: new Set([5000]), parent }).read();
  for (const line of run.calls) assert.match(line, /^(pactl -f json list source-outputs|gdbus call --session --dest org\.gnome\.SessionManager .*IsInhibited 8)$/, line);
});

test('busy: the parent lookup reads /proc/<pid>/stat after the last bracket', () => {
  const stat = '4242 (my (odd) app) S 1717 4242 4242 0 -1 4194560';
  assert.equal(busyLinux.parentOf(4242, () => stat), 1717);
  assert.equal(busyLinux.parentOf(4242, () => { throw new Error('gone'); }), 0);
  assert.equal(busyLinux.isOurs(5001, new Set([5000]), parent), true);
  assert.equal(busyLinux.isOurs(4100, new Set([5000]), parent), false);
});

test('busy: the resolver offers the Linux adapter only with a sound-server tool; Windows needs none; never "Verified"', async () => {
  const rule = (desc, list) => RULES['session.busy']({ desc, which: tools(list) });
  assert.equal(rule(DESC.windows, []).status, 'Implemented but not manually verified');
  assert.equal(rule(DESC.gnome, ['pactl']).status, 'Partially supported');
  assert.equal(rule(DESC.kde, ['pw-dump']).status, 'Partially supported');
  assert.equal(rule(DESC.gnome, []).status, 'Requires dependency');
  assert.equal(rule(DESC.macos, []).status, 'Pending');
  assert.ok(C.CAPABILITIES.includes('session.busy'));

  const win = createBusySignals({ desc: DESC.windows, which: tools([]), adapters: { linux: () => { throw new Error('must not load'); } } });
  assert.equal(win.supported, false, 'Windows reads these in its own focus watcher');
  const none = createBusySignals({ desc: DESC.gnome, which: tools([]) });
  assert.equal(none.supported, false);
  assert.match(none.reason, /^unavailable: .*pactl or pw-dump/);
  const off = await none.read();
  assert.deepEqual(off.mic, []);
  assert.equal(off.display, false);

  const run = fakeRun([[/^pactl/, OK(PACTL_OUTPUTS)], [/IsInhibited/, OK('(true,)\n')]]);
  const live = createBusySignals({ desc: DESC.gnome, which: tools(['pactl', 'gdbus']), options: { run, own: new Set([5000]), parent } });
  assert.equal(live.supported, true);
  const r = await live.read();
  assert.deepEqual(r.mic, ['zoom']);
  assert.equal(r.display, true);

  // A broken adapter is an empty answer with the reason, never a throw.
  const broken = createBusySignals({ desc: DESC.gnome, which: tools(['pactl']), adapters: { linux: () => ({ createAdapter: () => ({ read: async () => { throw new Error('boom'); } }) }) } });
  const b = await broken.read();
  assert.deepEqual(b.mic, []);
  assert.match(b.sources.mic, /^unavailable: boom/);
});

// ── drives ───────────────────────────────────────────────────────────────────

const MOUNTS = [
  'sysfs /sys sysfs rw,nosuid,nodev,noexec,relatime 0 0',
  'proc /proc proc rw,nosuid,nodev,noexec,relatime 0 0',
  '/dev/nvme0n1p2 / ext4 rw,relatime 0 0',
  '/dev/nvme0n1p1 /boot/efi vfat rw,relatime 0 0',
  '/dev/sda1 /media/someone/USB\\040Stick vfat rw,nosuid,nodev,relatime,uid=1000 0 0',
  '/dev/sdb1 /run/media/someone/Data ext4 rw,nosuid,nodev,relatime 0 0',
  '/dev/sdc1 /media/other/Theirs exfat rw 0 0',
  '/dev/sr0 /media/someone/DVD iso9660 ro 0 0',
  '//nas/share /mnt/nas cifs rw 0 0',
  'nas:/export /mnt/nfs nfs4 rw 0 0',
  '/dev/sdd1 /mnt/backup btrfs rw 0 0',
  'none /mnt/wsl tmpfs rw 0 0',
  'C:\\134 /mnt/wslg/drive 9p rw 0 0',
  '/dev/sde1 /mnt/wsl/disk ext4 rw 0 0',
  '/dev/sdf1 /media/someone ext4 rw 0 0',
  '/dev/sdg1 /media/someone/Win ntfs3 rw 0 0',
].join('\n');

test('drives: /proc/mounts gives this user\'s local drives only', () => {
  const list = drivesLinux.parseMounts(MOUNTS, 'someone');
  assert.deepEqual(list.map((m) => m.mount), ['/media/someone/USB Stick', '/run/media/someone/Data', '/mnt/backup', '/media/someone/Win']);
  assert.equal(list[0].fsType, 'vfat');
  // A user name that is not a plain name gives only /mnt.
  assert.deepEqual(drivesLinux.parseMounts(MOUNTS, '../x').map((m) => m.mount), ['/mnt/backup']);
  assert.equal(drivesLinux.unescapeMount('a\\040b\\011c'), 'a b\tc');
});

test('drives: the resolver gives no mount source on Windows (letters), one on Linux, and an honest reason without /proc/mounts', () => {
  assert.equal(localMountSource({ desc: DESC.windows }), null);
  assert.equal(localMountSource({ desc: DESC.macos }), null);
  const src = localMountSource({ desc: DESC.gnome, exists: (p) => p === '/proc/mounts', options: { readFile: () => MOUNTS, user: 'someone' } });
  assert.equal(src.supported, true);
  assert.equal(src.lookup().length, 4);
  const none = localMountSource({ desc: DESC.gnome, exists: () => false, options: { readFile: () => MOUNTS, user: 'someone' } });
  assert.equal(none.supported, false);
  assert.match(none.reason, /^unavailable: \/proc\/mounts cannot be read/);
  assert.deepEqual(none.lookup(), []);
  assert.equal(RULES['files.localDrives']({ desc: DESC.gnome, exists: () => false }).status, 'Requires dependency');
  assert.equal(RULES['files.localDrives']({ desc: DESC.windows }).status, 'Implemented but not manually verified');
  assert.equal(RULES['files.localDrives']({ desc: DESC.macos }).status, 'Pending');
  const all = resolveCapabilities({ desc: DESC.gnome, secrets: { available: true, backend: 'gnome_libsecret', protected: true }, exists: () => true }).capabilities;
  assert.equal(all['files.localDrives'].status, 'Implemented but not manually verified');
  for (const answer of Object.values(all)) assert.notEqual(answer.status, 'Verified');
});

test('fs-policy: reads inside a mounted drive are allowed; deny roots, secrets and system folders of the drive stay refused', () => {
  // The real name of the temp folder: the read filter takes real paths (it does no disk access), and on
  // a Windows PC whose temp path has an 8.3 short name (RUNNER~1 on the CI runner) the short and the
  // long spelling of the same folder are not one inside the other.
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-mounts-')));
  try {
    const home = path.join(tmp, 'home');
    const usb = path.join(tmp, 'media', 'USB');
    const other = path.join(tmp, 'elsewhere');
    for (const d of [home, usb, other, path.join(usb, 'Windows'), path.join(usb, 'Users', 'x', 'AppData'), path.join(usb, 'photos')]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(usb, 'photos', 'a.jpg'), 'x');
    fs.writeFileSync(path.join(usb, '.env'), 'x');
    fs.writeFileSync(path.join(usb, 'Windows', 'win.ini'), 'x');
    fs.writeFileSync(path.join(usb, 'Users', 'x', 'AppData', 'k'), 'x');
    fs.writeFileSync(path.join(other, 'b.txt'), 'x');
    let lookups = 0;
    const policy = createFsPolicy({
      writeRoots: [home], readRoots: [home], denyRoots: [],
      localMounts: { supported: true, lookup: () => { lookups += 1; return [{ mount: usb }]; } },
    });
    assert.ok(policy.check(path.join(usb, 'photos', 'a.jpg'), 'read').path);
    assert.throws(() => policy.check(path.join(usb, '.env'), 'read'), (e) => e.code === 'denied');
    assert.throws(() => policy.check(path.join(usb, 'Windows', 'win.ini'), 'read'), (e) => e.code === 'system_refused');
    assert.throws(() => policy.check(path.join(usb, 'Users', 'x', 'AppData', 'k'), 'read'), (e) => e.code === 'system_refused');
    assert.throws(() => policy.check(path.join(other, 'b.txt'), 'read'), (e) => e.code === 'outside_allowed');
    const filter = policy.readFilter();
    assert.equal(filter(path.join(usb, 'photos', 'a.jpg')), true);
    assert.equal(filter(path.join(usb, 'Windows', 'win.ini')), false);
    assert.equal(filter(path.join(other, 'b.txt')), false);
    assert.equal(lookups, 1, 'the mount list is kept, not read for every file');

    // A source that is not supported, or a lookup that throws, opens nothing.
    for (const localMounts of [{ supported: false, lookup: () => [{ mount: usb }] }, { supported: true, lookup: () => { throw new Error('no /proc'); } }, null]) {
      const p = createFsPolicy({ writeRoots: [home], readRoots: [home], denyRoots: [], localMounts });
      assert.throws(() => p.check(path.join(usb, 'photos', 'a.jpg'), 'read'), (e) => e.code === 'outside_allowed');
    }
    // A deny root inside a mount wins.
    const denied = createFsPolicy({ writeRoots: [home], readRoots: [home], denyRoots: [path.join(usb, 'photos')], localMounts: { supported: true, lookup: () => [{ mount: usb }] } });
    assert.throws(() => denied.check(path.join(usb, 'photos', 'a.jpg'), 'read'), (e) => e.code === 'denied');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
