'use strict';
// Backend probes (electron/platform/probes/linux.js, probes/macos.js, backends.js) and the
// capability answers they refine. Fake runners only: these tests prove the probes read the tools'
// output correctly and keep the contract; they do not prove any desktop answers this way.
// The recorded outputs below follow the formats of gdbus, busctl and pactl; they were written for
// the tests, not captured on a machine.
const test = require('node:test');
const assert = require('node:assert/strict');

const C = require('../../electron/platform/contract');
const { describe: describePc } = require('../../electron/platform/index');
const dbus = require('../../electron/platform/probes/dbus');
const linux = require('../../electron/platform/probes/linux');
const { probeMacPermissions, permissionOnboardingText, PERMISSION_GUIDE } = require('../../electron/platform/probes/macos');
const { probeBackends } = require('../../electron/platform/backends');
const { resolveCapabilities } = require('../../electron/platform/capabilities');
const { secretsStatus } = require('../../electron/platform/probes/secrets');
const { makeRunner } = require('../../electron/platform/probes/run');

const GDBUS_PORTAL = `node /org/freedesktop/portal/desktop {
  interface org.freedesktop.DBus.Properties {
    methods:
      Get(in  s interface_name,
          in  s property_name,
          out v value);
    signals:
    properties:
  };
  interface org.freedesktop.portal.Screenshot {
    methods:
      Screenshot(in  s parent_window,
                 in  a{sv} options,
                 out o handle);
    signals:
    properties:
      readonly u version = 2;
  };
  interface org.freedesktop.portal.ScreenCast {
    methods:
    signals:
    properties:
      readonly u AvailableSourceTypes = 7;
      readonly u AvailableCursorModes = 7;
      readonly u version = 5;
  };
  interface org.freedesktop.portal.RemoteDesktop {
    properties:
      readonly u AvailableDeviceTypes = 7;
      readonly u version = 2;
  };
  interface org.freedesktop.portal.GlobalShortcuts {
    properties:
      readonly u version = 1;
  };
};
`;

const BUSCTL_PORTAL = `NAME                                   TYPE      SIGNATURE RESULT/VALUE FLAGS
org.freedesktop.DBus.Introspectable    interface -         -            -
.Introspect                            method    -         s            -
org.freedesktop.portal.Screenshot      interface -         -            -
.PickColor                             method    sa{sv}    o            -
.Screenshot                            method    sa{sv}    o            -
.version                               property  u         2            emits-change
org.freedesktop.portal.ScreenCast      interface -         -            -
.AvailableSourceTypes                  property  u         3            emits-change
.version                               property  u         4            emits-change
`;

const WLR_PORTAL = `node /org/freedesktop/portal/desktop {
  interface org.freedesktop.portal.Screenshot {
    properties:
      readonly u version = 2;
  };
  interface org.freedesktop.portal.ScreenCast {
    properties:
      readonly u version = 4;
  };
};
`;

const PACTL_PIPEWIRE = `Server String: /run/user/1000/pulse/native
Library Protocol Version: 35
Server Protocol Version: 35
Is Local: yes
Client Index: 52
Tile Size: 65472
User Name: someone
Host Name: pc
Server Name: PulseAudio (on PipeWire 1.2.7)
Server Version: 15.0.0
Default Sample Specification: float32le 2ch 48000Hz
`;
const PACTL_SOURCES = `48\talsa_output.pci-0000_00_1f.3.analog-stereo.monitor\tPipeWire\ts32le 2ch 48000Hz\tSUSPENDED
49\talsa_input.pci-0000_00_1f.3.analog-stereo\tPipeWire\ts32le 2ch 48000Hz\tSUSPENDED
`;
const GI_ALL = JSON.stringify({ gi: true, version: '3.48.2', typelibs: { GLib: true, Gio: true, Atspi: true } });

const OK = (stdout) => ({ code: 0, stdout, stderr: '', timedOut: false, missing: false });
const ERR = (stderr, code = 1) => ({ code, stdout: '', stderr, timedOut: false, missing: false });
const TIMEOUT = { code: -1, stdout: '', stderr: '', timedOut: true, missing: false };

/** A runner answering by the first matching [regex, answer] over "cmd arg arg". Records every call. */
function fakeRun(table) {
  const calls = [];
  const run = async (cmd, args = []) => {
    const line = [cmd, ...args].join(' ');
    calls.push(line);
    for (const [re, answer] of table) if (re.test(line)) return typeof answer === 'function' ? answer(line) : answer;
    return { code: -1, stdout: '', stderr: `${cmd}: not found`, timedOut: false, missing: true };
  };
  run.calls = calls;
  return run;
}

const GNOME_MACHINE = [
  [/^gdbus introspect .*org\.freedesktop\.portal\.Desktop/, OK(GDBUS_PORTAL)],
  [/NameHasOwner org\.a11y\.Bus/, OK('(true,)\n')],
  [/org\.a11y\.Status IsEnabled/, OK('(<true>,)\n')],
  [/NameHasOwner org\.freedesktop\.secrets/, OK('(true,)\n')],
  [/NameHasOwner org\.kde\.kwalletd/, OK('(false,)\n')],
  [/NameHasOwner org\.kde\.StatusNotifierWatcher/, OK('(true,)\n')],
  [/^\/usr\/bin\/python3 -I -c/, OK(`${GI_ALL}\n`)],
  [/^pactl info/, OK(PACTL_PIPEWIRE)],
  [/^pactl list short sources/, OK(PACTL_SOURCES)],
];

function facts({ session = 'wayland', table = GNOME_MACHINE, tools = ['gdbus', 'pactl', 'pw-record', 'python3'], files = ['/usr/bin/python3'], env = {}, writable = [] } = {}) {
  const envs = { wayland: { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0' }, x11: { XDG_SESSION_TYPE: 'x11', DISPLAY: ':0' } };
  const fullEnv = { ...envs[session], ...env };
  const desc = describePc({ platform: 'linux', arch: 'x64', env: fullEnv });
  return {
    desc,
    run: fakeRun(table),
    which: (n) => (tools.includes(n) ? `/usr/bin/${n}` : ''),
    exists: (p) => files.includes(p),
    writable: (p) => writable.includes(p),
    env: fullEnv,
  };
}

function assertContract(results) {
  for (const [id, r] of Object.entries(results)) assert.deepEqual(C.problems(r), [], `${id}: ${JSON.stringify(r)}`);
}

// ── parsers ──────────────────────────────────────────────────────────────────

test('portal introspection: gdbus and busctl output give the same interfaces and versions', () => {
  assert.deepEqual(dbus.parsePortalIntrospection(GDBUS_PORTAL), { Screenshot: 2, ScreenCast: 5, RemoteDesktop: 2, GlobalShortcuts: 1 });
  assert.deepEqual(dbus.parsePortalIntrospection(BUSCTL_PORTAL), { Screenshot: 2, ScreenCast: 4 });
  assert.deepEqual(dbus.parsePortalIntrospection(''), {});
  // Another property is never read as the version.
  assert.equal(dbus.parsePortalIntrospection(GDBUS_PORTAL).ScreenCast, 5);
});

test('bus answers: booleans and error kinds', () => {
  assert.equal(dbus.parseGdbusBool('(true,)'), true);
  assert.equal(dbus.parseGdbusBool('(<false>,)'), false);
  assert.equal(dbus.parseGdbusBool('nonsense'), null);
  assert.equal(dbus.parseBusctlBool('b true\n'), true);
  assert.equal(dbus.classifyBusError('Error: GDBus.Error:org.freedesktop.DBus.Error.ServiceUnknown: The name is not activatable'), 'not-provided');
  assert.equal(dbus.classifyBusError('Error connecting: Cannot autolaunch D-Bus without X11 $DISPLAY'), 'no-bus');
  assert.equal(dbus.classifyBusError('org.freedesktop.DBus.Error.AccessDenied'), 'denied');
  assert.equal(dbus.busTool((n) => (n === 'busctl' ? '/usr/bin/busctl' : '')), 'busctl');
  assert.equal(dbus.busTool(() => ''), '');
});

test('pactl info: PipeWire and PulseAudio are told apart', () => {
  assert.deepEqual(linux.parsePactlInfo(PACTL_PIPEWIRE), { server: 'pipewire', version: '1.2.7' });
  assert.deepEqual(linux.parsePactlInfo('Server Name: pulseaudio\nServer Version: 16.1\n'), { server: 'pulseaudio', version: '16.1' });
  assert.deepEqual(linux.parsePactlInfo(''), { server: '', version: '' });
  assert.equal(linux.countMonitors(PACTL_SOURCES), 1);
  assert.equal(linux.x11Socket(':0'), '/tmp/.X11-unix/X0');
  assert.equal(linux.x11Socket(':1.0'), '/tmp/.X11-unix/X1');
  assert.equal(linux.x11Socket('remote:0'), '');
});

// ── probes on a full GNOME-like Wayland machine ──────────────────────────────

test('every probe on a machine that has everything: ok, not-applicable, contract kept', async () => {
  const f = facts();
  const r = await linux.probeLinux(f);
  assert.deepEqual(Object.keys(r), [...linux.PROBE_IDS]);
  assertContract(r);
  for (const [id, x] of Object.entries(r)) {
    assert.equal(x.success, true, `${id}: ${x.errorMessage}`);
    assert.equal(x.verificationStatus, 'not-applicable', `${id}: a probe is a question, never "verified"`);
    assert.equal(x.capability, `probe.${id}`);
    assert.equal(x.platform, 'linux-wayland-portal');
  }
  assert.deepEqual(r.portals.result.interfaces.GlobalShortcuts, 1);
  assert.equal(r.gi.result.typelibs.Atspi, true);
  assert.deepEqual(r.a11y.result, { bus: true, enabled: true });
  assert.equal(r.audio.result.server, 'pipewire');
  assert.deepEqual(r.audio.result.recorders, ['pw-record']);
  assert.equal(r.secretService.result.secretService, true);
  assert.equal(r.input.result.usable, 'portal-remote-desktop');
  assert.equal(r.shortcuts.result.via, 'portal');
  assert.equal(r.capture.result.route, 'screenshot-portal');
});

test('probes only ask questions: no bus method that changes anything is called', async () => {
  const f = facts();
  await linux.probeLinux(f);
  for (const line of f.run.calls) {
    assert.match(line, /introspect|NameHasOwner|Properties\.Get|GetAddress|-I -c|^pactl (info|list short sources)/, line);
    assert.doesNotMatch(line, /CreateSession|SelectDevices|Start|BindShortcuts|Notify\b/, line);
  }
});

test('wlroots-like portal: no RemoteDesktop and no GlobalShortcuts are reported as missing, with a fix', async () => {
  const table = [[/^gdbus introspect/, OK(WLR_PORTAL)], ...GNOME_MACHINE.slice(1)];
  const f = facts({ table, env: { SWAYSOCK: '/run/user/1000/sway.sock' } });
  const r = await linux.probeLinux(f);
  assertContract(r);
  assert.equal(r.shortcuts.success, false);
  assert.equal(r.shortcuts.errorCode, 'DEPENDENCY_MISSING');
  assert.match(r.shortcuts.errorMessage, /GlobalShortcuts/);
  assert.equal(r.input.success, false);
  assert.ok(r.input.details.routes.find((x) => x.id === 'portal-remote-desktop').available === false);
  assert.equal(r.capture.success, true, 'the Screenshot portal is there');
});

test('no portal on the bus, no bus at all, a timeout: each is its own honest failure', async () => {
  const noPortal = facts({ table: [[/^gdbus introspect/, ERR('Error: GDBus.Error:org.freedesktop.DBus.Error.ServiceUnknown: The name org.freedesktop.portal.Desktop was not provided by any .service files')], ...GNOME_MACHINE.slice(1)] });
  let r = await linux.probePortals(noPortal);
  assert.equal(r.errorCode, 'DEPENDENCY_MISSING');
  assert.match(r.errorMessage, /xdg-desktop-portal/);
  const noBus = facts({ table: [[/^gdbus/, ERR('Error connecting: Cannot autolaunch D-Bus without X11 $DISPLAY')]] });
  r = await linux.probePortals(noBus);
  assert.equal(r.errorCode, 'DEPENDENCY_MISSING');
  assert.match(r.errorMessage, /session bus/);
  const slow = facts({ table: [[/^gdbus/, TIMEOUT]] });
  r = await linux.probePortals(slow);
  assert.equal(r.errorCode, 'TIMED_OUT');
  const noTool = facts({ tools: [] });
  r = await linux.probePortals(noTool);
  assert.equal(r.errorCode, 'DEPENDENCY_MISSING');
  assert.match(r.errorMessage, /libglib2\.0-bin|glib2/);
  for (const x of [r]) assert.deepEqual(C.problems(x), []);
});

test('busctl is used when gdbus is missing', async () => {
  const table = [[/^busctl --user introspect/, OK(BUSCTL_PORTAL)]];
  const f = facts({ table, tools: ['busctl'] });
  const r = await linux.probePortals(f);
  assert.equal(r.success, true);
  assert.equal(r.executionMethod.startsWith('busctl'), true);
  assert.deepEqual(r.result.interfaces, { Screenshot: 2, ScreenCast: 4 });
});

test('GI: missing PyGObject, missing helper Python, Atspi missing alone', async () => {
  const noGi = facts({ table: [[/python3 -I -c/, OK(JSON.stringify({ gi: false, version: '', typelibs: {} }))]] });
  let r = await linux.probeGi(noGi);
  assert.equal(r.errorCode, 'DEPENDENCY_MISSING');
  assert.match(r.errorMessage, /python3-gi|python-gobject/);
  const elsewhere = facts({ files: [], tools: ['python3'], table: [[/python3 -I -c/, OK(GI_ALL)]] });
  r = await linux.probeGi(elsewhere);
  assert.equal(r.success, false, 'the helpers start /usr/bin/python3 by its fixed path');
  assert.match(r.errorMessage, /\/usr\/bin\/python3/);
  const noAtspi = facts({ table: [[/python3 -I -c/, OK(JSON.stringify({ gi: true, version: '3.50', typelibs: { GLib: true, Gio: true, Atspi: false } }))]] });
  r = await linux.probeGi(noAtspi);
  assert.equal(r.success, true);
  assert.equal(r.result.typelibs.Atspi, false);
  const none = facts({ files: [], tools: [] });
  r = await linux.probeGi(none);
  assert.equal(r.errorCode, 'DEPENDENCY_MISSING');
});

test('audio: no sound server is a failure; pw-cli is asked when pactl is missing', async () => {
  let r = await linux.probeAudio(facts({ tools: [], table: [] }));
  assert.equal(r.errorCode, 'DEPENDENCY_MISSING');
  assert.match(r.errorMessage, /PipeWire|PulseAudio/);
  r = await linux.probeAudio(facts({ tools: ['pw-cli', 'arecord'], table: [[/^pw-cli info 0/, OK('\tid: 0\n\ttype: PipeWire:Interface:Core/4\n\t\tversion: "1.0.5"\n')]] }));
  assert.equal(r.success, true);
  assert.equal(r.result.server, 'pipewire');
  assert.equal(r.result.version, '1.0.5');
  assert.deepEqual(r.result.recorders, ['arecord']);
});

test('keyring on the bus: none is a failure; a keyring with a weak Electron store gives the EL-01 hint', async () => {
  const none = facts({ table: [[/NameHasOwner/, OK('(false,)')]] });
  let r = await linux.probeSecretService(none);
  assert.equal(r.errorCode, 'DEPENDENCY_MISSING');
  assert.match(r.errorMessage, /GNOME Keyring|KWallet/);
  const weak = { ...facts(), secrets: secretsStatus({ os: 'linux', encryptionAvailable: () => true, storageBackend: () => 'basic_text' }) };
  r = await linux.probeSecretService(weak);
  assert.equal(r.success, true);
  assert.equal(r.result.safeStorage.protected, false);
  assert.match(r.result.hint, /--password-store=gnome-libsecret/);
  const kde = facts({ table: [[/NameHasOwner org\.freedesktop\.secrets/, OK('(false,)')], [/NameHasOwner org\.kde\.kwalletd6/, OK('(true,)')]] });
  r = await linux.probeSecretService(kde);
  assert.equal(r.result.kwallet, 'org.kde.kwalletd6');
});

test('input on X11: the X socket decides; uinput is reported but never used (no code for it yet)', async () => {
  const x = facts({ session: 'x11', files: ['/usr/bin/python3', '/tmp/.X11-unix/X0', '/dev/uinput'], tools: ['gdbus', 'ydotool'], writable: ['/dev/uinput'] });
  let r = await linux.probeInput(x, { portals: null, gi: null });
  assert.equal(r.success, true);
  assert.equal(r.result.usable, 'x11-xtest');
  const uinput = r.result.routes.find((q) => q.id === 'uinput-ydotool');
  assert.equal(uinput.available, true);
  assert.equal(uinput.implemented, false);
  const gone = facts({ session: 'x11', files: [] });
  r = await linux.probeInput(gone, { portals: null, gi: null });
  assert.equal(r.success, false);
  assert.deepEqual(C.problems(r), []);
});

test('off Linux every Linux probe says it does not apply, and starts nothing', async () => {
  const f = { ...facts(), desc: describePc({ platform: 'win32', env: {}, arch: 'x64' }) };
  const r = await linux.probeLinux(f);
  assertContract(r);
  for (const x of Object.values(r)) assert.equal(x.errorCode, 'UNSUPPORTED_CAPABILITY');
  assert.deepEqual(f.run.calls, []);
});

// ── macOS permissions ────────────────────────────────────────────────────────

function fakePrefs(states, trusted) {
  const calls = [];
  return {
    calls,
    getMediaAccessStatus: (t) => { calls.push(`media:${t}`); return states[t]; },
    isTrustedAccessibilityClient: (prompt) => { calls.push(`ax:${prompt}`); return trusted; },
  };
}

test('macOS permissions: read without a prompt; missing ones listed with where to allow them', () => {
  const desc = describePc({ platform: 'darwin', env: {}, arch: 'arm64' });
  const prefs = fakePrefs({ microphone: 'granted', camera: 'not-determined', screen: 'denied' }, false);
  const r = probeMacPermissions({ desc, systemPreferences: prefs });
  assert.deepEqual(C.problems(r), []);
  assert.equal(r.success, true);
  assert.equal(r.verificationStatus, 'not-applicable');
  assert.deepEqual(r.result.missing.sort(), ['accessibility', 'camera', 'screen']);
  assert.equal(r.result.permissions.automation.state, 'cannot-check');
  assert.ok(prefs.calls.includes('ax:false'), 'never isTrustedAccessibilityClient(true): that opens a prompt');
  assert.ok(!prefs.calls.includes('ax:true'));
  for (const p of PERMISSION_GUIDE) assert.match(p.fix, /allow/i);
  const text = permissionOnboardingText(r.result).join('\n');
  assert.match(text, /Screen & System Audio Recording/);
  assert.match(text, /screen \(denied\)/);
});

test('macOS permissions: a throwing or odd systemPreferences is "unknown", never "granted"', () => {
  const desc = describePc({ platform: 'darwin', env: {}, arch: 'x64' });
  const prefs = { getMediaAccessStatus: () => { throw new Error('x'); }, isTrustedAccessibilityClient: () => 'yes' };
  const r = probeMacPermissions({ desc, systemPreferences: prefs });
  assert.equal(r.result.permissions.microphone.state, 'unknown');
  assert.equal(r.result.permissions.accessibility.state, 'unknown');
  const off = probeMacPermissions({ desc: describePc({ platform: 'linux', env: {}, arch: 'x64' }), systemPreferences: prefs });
  assert.equal(off.errorCode, 'UNSUPPORTED_CAPABILITY');
  const none = probeMacPermissions({ desc, systemPreferences: null });
  assert.equal(none.errorCode, 'DEPENDENCY_MISSING');
  assert.deepEqual(C.problems(none), []);
});

// ── backends.js and the capability rules ─────────────────────────────────────

test('probeBackends: Linux runs the eight probes, macOS the permissions, Windows nothing', async () => {
  const lin = await probeBackends(facts());
  assert.deepEqual(Object.keys(lin.probes), [...linux.PROBE_IDS]);
  const mac = await probeBackends({ desc: describePc({ platform: 'darwin', env: {}, arch: 'arm64' }), systemPreferences: fakePrefs({ microphone: 'granted', camera: 'granted', screen: 'granted' }, true) });
  assert.deepEqual(Object.keys(mac.probes), ['macPermissions']);
  assert.ok(mac.onboarding.length > 3);
  const win = await probeBackends({ desc: describePc({ platform: 'win32', env: {}, arch: 'x64' }) });
  assert.deepEqual(win.probes, {});
});

function caps(desc, backends) {
  const secrets = secretsStatus({ os: desc.os, encryptionAvailable: () => true, storageBackend: () => 'gnome_libsecret' });
  return resolveCapabilities({ desc, secrets, packaged: true, which: () => '/usr/bin/x', exists: () => true, backends }).capabilities;
}

test('capabilities: without probes the answers are as before; with probes a missing route lowers them', async () => {
  const gnome = facts();
  const before = caps(gnome.desc, null);
  assert.equal(before['input.desktop'].status, 'Requires permission');
  assert.equal(before['capture.screen'].status, 'Implemented but not manually verified');
  assert.equal(before['shortcuts.global'].status, 'Requires permission');

  const full = await probeBackends(gnome);
  const withAll = caps(gnome.desc, full.probes);
  assert.equal(withAll['input.desktop'].status, 'Requires permission', 'a route found does not raise an answer');
  assert.equal(withAll['capture.screen'].status, 'Implemented but not manually verified');
  assert.equal(withAll['shortcuts.global'].status, 'Requires permission');
  assert.match(withAll['shortcuts.global'].reason, /version 1/);

  const noPortal = facts({ table: [[/^gdbus introspect/, ERR('ServiceUnknown')], ...GNOME_MACHINE.slice(1)] });
  const bare = await probeBackends(noPortal);
  const lowered = caps(noPortal.desc, bare.probes);
  assert.equal(lowered['input.desktop'].status, 'Requires dependency');
  assert.equal(lowered['capture.screen'].status, 'Requires dependency');
  assert.equal(lowered['shortcuts.global'].status, 'Requires dependency');
  for (const id of ['input.desktop', 'capture.screen', 'shortcuts.global']) assert.match(lowered[id].fix, /Install/i, id);
});

// Repair R-04 (independent check, 19 Dec 2026): a portal question that did not get through is not
// evidence that the portal is missing. The first introspection D-Bus-starts xdg-desktop-portal,
// which can outlast the runner's limit, so a timeout is likely on a first export.
test('a portal check that timed out, was refused, found no bus or had no tool is passed on, never "install xdg-desktop-portal"', async () => {
  const DEPENDENT = ['input', 'shortcuts', 'capture'];
  const CAPS = ['input.desktop', 'capture.screen', 'shortcuts.global'];
  const healthyRest = GNOME_MACHINE.slice(1);
  const unprobed = caps(facts().desc, null);

  // A: the introspection times out, everything else is healthy.
  const slow = facts({ table: [[/^gdbus introspect/, TIMEOUT], ...healthyRest] });
  const a = await linux.probeLinux(slow);
  assertContract(a);
  assert.equal(a.portals.errorCode, 'TIMED_OUT');
  for (const id of DEPENDENT) {
    assert.equal(a[id].success, false, id);
    assert.equal(a[id].errorCode, 'TIMED_OUT', id);
    assert.doesNotMatch(a[id].errorMessage, /Install xdg-desktop-portal/, id);
    assert.equal(a[id].details.cause, 'timeout', id);
  }
  assert.ok(Array.isArray(a.input.details.routes), 'the routes found are still reported');
  const capsA = caps(slow.desc, a);
  for (const id of CAPS) assert.deepEqual(capsA[id], unprobed[id], `${id}: a timeout leaves the unprobed answer`);

  // B: the session bus refuses the question.
  const refused = facts({ table: [[/^gdbus introspect/, ERR('Error: GDBus.Error:org.freedesktop.DBus.Error.AccessDenied: Rejected')], ...healthyRest] });
  const b = await linux.probeLinux(refused);
  assertContract(b);
  for (const id of DEPENDENT) assert.equal(b[id].errorCode, 'PERMISSION_DENIED', id);
  const capsB = caps(refused.desc, b);
  for (const id of CAPS) {
    assert.equal(capsB[id].status, 'Requires permission', id);
    assert.doesNotMatch(capsB[id].fix, /Install xdg-desktop-portal/, id);
  }

  // C: no session bus at all: a real dependency, with the session fix, not the portal one.
  const noBus = facts({ table: [[/^gdbus/, ERR('Error connecting: Cannot autolaunch D-Bus without X11 $DISPLAY')], [/^\/usr\/bin\/python3 -I -c/, OK(`${GI_ALL}\n`)]] });
  const c = await linux.probeLinux(noBus);
  assertContract(c);
  for (const id of DEPENDENT) {
    assert.equal(c[id].errorCode, 'DEPENDENCY_MISSING', id);
    assert.match(c[id].errorMessage, /session bus/, id);
    assert.doesNotMatch(c[id].errorMessage, /Install xdg-desktop-portal/, id);
  }
  const capsC = caps(noBus.desc, c);
  for (const id of CAPS) {
    assert.equal(capsC[id].status, 'Requires dependency', id);
    assert.match(capsC[id].fix, /desktop session/, id);
  }

  // D: neither gdbus nor busctl: the check could not be made; the portal helpers do not need them.
  const noTool = facts({ tools: ['pactl', 'python3'] });
  const d = await linux.probeLinux(noTool);
  assertContract(d);
  for (const id of DEPENDENT) assert.doesNotMatch(d[id].errorMessage, /Install xdg-desktop-portal/, id);
  const capsD = caps(noTool.desc, d);
  for (const id of CAPS) assert.deepEqual(capsD[id], unprobed[id], `${id}: no bus tool leaves the unprobed answer`);

  // E: the portal answers but the helper Python times out: passed on, not "install PyGObject".
  const slowPython = facts({ table: [[/^\/usr\/bin\/python3 -I -c/, TIMEOUT], ...GNOME_MACHINE.filter(([re]) => !/python3/.test(String(re)))] });
  const e = await linux.probeLinux(slowPython);
  assertContract(e);
  assert.equal(e.gi.errorCode, 'TIMED_OUT');
  for (const id of ['input', 'capture']) {
    assert.equal(e[id].errorCode, 'TIMED_OUT', id);
    assert.doesNotMatch(e[id].errorMessage, /Install PyGObject/, id);
  }
  assert.equal(e.shortcuts.success, true, 'shortcuts do not use the helper Python');

  // The portal really missing still says to install it (unchanged).
  const absent = facts({ table: [[/^gdbus introspect/, ERR('Error: GDBus.Error:org.freedesktop.DBus.Error.ServiceUnknown: not provided')], ...healthyRest] });
  const f = await linux.probeLinux(absent);
  assert.equal(f.portals.details.cause, 'absent');
  for (const id of DEPENDENT) assert.match(f[id].errorMessage, /xdg-desktop-portal/, id);
  assert.equal(linux.unasked(f.portals), false);
  assert.equal(linux.unasked(a.portals), true);
});

test('capabilities: macOS permissions granted raise capture and input; never "Verified"', () => {
  const desc = describePc({ platform: 'darwin', env: {}, arch: 'arm64' });
  const granted = { macPermissions: probeMacPermissions({ desc, systemPreferences: fakePrefs({ microphone: 'granted', camera: 'granted', screen: 'granted' }, true) }) };
  const denied = { macPermissions: probeMacPermissions({ desc, systemPreferences: fakePrefs({ microphone: 'denied', camera: 'denied', screen: 'denied' }, false) }) };
  assert.equal(caps(desc, granted)['capture.screen'].status, 'Implemented but not manually verified');
  assert.equal(caps(desc, granted)['input.desktop'].status, 'Implemented but not manually verified');
  assert.equal(caps(desc, denied)['capture.screen'].status, 'Requires permission');
  assert.equal(caps(desc, null)['input.desktop'].status, 'Requires permission');
  for (const a of Object.values(caps(desc, granted))) assert.notEqual(a.status, 'Verified');
});

test('shortcuts.global answers in every environment', () => {
  const answers = {
    windows: describePc({ platform: 'win32', env: {}, arch: 'x64' }),
    macos: describePc({ platform: 'darwin', env: {}, arch: 'arm64' }),
    x11: describePc({ platform: 'linux', env: { XDG_SESSION_TYPE: 'x11' }, arch: 'x64' }),
    tty: describePc({ platform: 'linux', env: {}, arch: 'x64' }),
  };
  assert.equal(caps(answers.windows, null)['shortcuts.global'].status, 'Implemented but not manually verified');
  assert.equal(caps(answers.x11, null)['shortcuts.global'].status, 'Implemented but not manually verified');
  assert.equal(caps(answers.tty, null)['shortcuts.global'].status, 'Pending');
  assert.match(caps(answers.macos, null)['shortcuts.global'].reason, /never run on a Mac/);
});

// ── the real runner ──────────────────────────────────────────────────────────

test('the runner: a missing program and a timeout are answers, not throws', async () => {
  const run = makeRunner();
  const missing = await run('jarvis-no-such-program-xyz', []);
  assert.equal(missing.missing, true);
  assert.notEqual(missing.code, 0);
  const node = await run(process.execPath, ['-e', 'console.log(process.env.LC_ALL)']);
  assert.equal(node.code, 0);
  assert.equal(node.stdout.trim(), 'C', 'tool output in the C locale');
  const slow = await run(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { timeoutMs: 200 });
  assert.equal(slow.timedOut, true);
});

// ── tray host ────────────────────────────────────────────────────────────────

test('tray probe: a StatusNotifier host found, missing, or not asked, and what the tray rule makes of it', async () => {
  const found = await linux.probeTray(facts());
  assert.deepEqual(C.problems(found), []);
  assert.equal(found.success, true);
  assert.equal(found.verificationStatus, 'not-applicable');
  assert.equal(resolveCapabilities({ desc: facts().desc, secrets: { available: true, backend: 'gnome_libsecret', protected: true }, backends: { tray: found } }).capabilities.tray.status, 'Implemented but not manually verified');

  // GNOME without the AppIndicator extension: nobody owns the watcher name.
  const bare = facts({ table: [[/NameHasOwner org\.kde\.StatusNotifierWatcher/, OK('(false,)\n')]] });
  const missing = await linux.probeTray(bare);
  assert.deepEqual(C.problems(missing), []);
  assert.equal(missing.errorCode, 'DEPENDENCY_MISSING');
  assert.match(missing.errorMessage, /AppIndicator/);
  const rule = resolveCapabilities({ desc: bare.desc, secrets: { available: true, backend: 'gnome_libsecret', protected: true }, backends: { tray: missing } }).capabilities.tray;
  assert.equal(rule.status, 'Requires dependency');
  assert.match(rule.fix, /AppIndicator/);

  // No bus tool, or a timeout: says nothing about the host, so the unprobed answer stays.
  const noTool = await linux.probeTray(facts({ tools: [] }));
  assert.equal(noTool.details.cause, 'no-tool');
  const slow = await linux.probeTray(facts({ table: [[/StatusNotifierWatcher/, TIMEOUT]] }));
  for (const r of [noTool, slow]) {
    assert.equal(resolveCapabilities({ desc: facts().desc, secrets: { available: true, backend: 'gnome_libsecret', protected: true }, backends: { tray: r } }).capabilities.tray.status, 'Partially supported');
  }
  // Off Linux nothing is asked.
  const win = await linux.probeTray({ ...facts(), desc: describePc({ platform: 'win32', arch: 'x64', env: {} }) });
  assert.equal(win.errorCode, 'UNSUPPORTED_CAPABILITY');
});
