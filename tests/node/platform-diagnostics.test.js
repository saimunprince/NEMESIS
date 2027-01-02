'use strict';
// tools/linux-diagnostics.js (pnpm diag:linux) and the in-app diagnostics hook for the backend
// probes. Fake runners only: an Ubuntu machine as the tools would answer, written for the tests.
// A real run is owed (docs/CROSS_PLATFORM_TESTING.md section 10).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const diag = require('../../tools/linux-diagnostics');
const { NEEDS } = require('../../electron/platform/linux-packages');

const ROOT = path.join(__dirname, '..', '..');
const OK = (stdout) => ({ code: 0, stdout, stderr: '', timedOut: false, missing: false });

function fakeRun(table) {
  const calls = [];
  const run = async (cmd, args = []) => {
    const line = [cmd, ...args].join(' ');
    calls.push(line);
    for (const [re, answer] of table) if (re.test(line)) return typeof answer === 'function' ? answer(line, args) : answer;
    return { code: 1, stdout: '', stderr: 'not found', timedOut: false, missing: true };
  };
  run.calls = calls;
  return run;
}

const PORTAL = 'node / {\n  interface org.freedesktop.portal.Screenshot {\n    properties:\n      readonly u version = 2;\n  };\n};\n';

function machine({ installed, osRelease }) {
  const tools = ['gdbus', 'python3', 'dpkg-query'];
  const files = ['/usr/bin/python3', ...tools.map((t) => `/usr/bin/${t}`)];
  const run = fakeRun([
    [/^gdbus introspect/, OK(PORTAL)],
    [/NameHasOwner org\.freedesktop\.secrets/, OK('(true,)')],
    [/NameHasOwner/, OK('(false,)')],
    [/python3 -I -c/, OK(JSON.stringify({ gi: true, version: '3.50', typelibs: { GLib: true, Gio: true, Atspi: true } }))],
    [/^dpkg-query -W/, (line, args) => ({ code: 1, stdout: args.slice(2).filter((n) => installed.includes(n)).map((n) => `${n}\tii `).join('\n'), stderr: '', timedOut: false, missing: false })],
  ]);
  return {
    platform: 'linux',
    env: { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0', PATH: '/usr/bin' },
    run,
    exists: (p) => files.includes(p.split('\\').join('/')),
    writable: () => false,
    readFile: () => osRelease,
    stat: () => { throw new Error('none'); },
  };
}

test('parsers: os-release, dpkg-query', () => {
  assert.deepEqual(diag.parseOsRelease('NAME="Ubuntu"\nID=ubuntu\nPRETTY_NAME="Ubuntu 26.04 LTS"\n'), { NAME: 'Ubuntu', ID: 'ubuntu', PRETTY_NAME: 'Ubuntu 26.04 LTS' });
  assert.deepEqual([...diag.parseDpkgQuery('libgtk-3-0t64\tii \nlibnss3:amd64\tii \nsocat\tun \n')], ['libgtk-3-0t64', 'libnss3']);
  assert.equal(diag.packageManager((n) => (n === 'pacman' ? '/usr/bin/pacman' : '')), '', 'a system without dpkg is not read');
  assert.equal(diag.packageManager((n) => (n === 'dpkg-query' ? '/usr/bin/dpkg-query' : '')), 'dpkg');
  assert.equal(diag.packageManager(() => ''), '');
});

test('package report: alternatives count, the install command names what is missing and is never run', () => {
  const most = diag.packageReport('dpkg', new Set(NEEDS.filter((n) => n.required).map((n) => n.debian[0]).filter((n) => n !== 'socat')));
  assert.deepEqual(most.missingRequired, ['socat']);
  assert.equal(most.installCommand, 'sudo apt install socat');
  const deb = diag.packageReport('dpkg', new Set(['libgtk-3-0']));
  assert.equal(deb.needs.find((n) => n.id === 'gtk').found, 'libgtk-3-0', 'the pre-t64 name counts too');
  assert.match(deb.installCommand, /^sudo apt install /);
});

test('an Ubuntu machine with one package missing: probes, capabilities, packages; no keys asked', async () => {
  const installed = NEEDS.filter((n) => n.required).map((n) => n.debian[0]).filter((n) => n !== 'python3-gi');
  const m = machine({ installed, osRelease: 'ID=ubuntu\nPRETTY_NAME="Ubuntu 26.04 LTS"\n' });
  const report = await diag.collect(m);
  assert.equal(report.session.distribution.id, 'ubuntu');
  assert.equal(report.session.environment, 'linux-wayland-portal');
  assert.equal(report.packages.manager, 'dpkg');
  assert.deepEqual(report.packages.missingRequired, ['python3-gi']);
  assert.equal(report.probes.portals.success, true);
  assert.ok(!('secrets' in report.capabilities) && !('faceLock' in report.capabilities), 'key storage is answered inside the app only');
  const text = diag.render(report);
  assert.match(text, /sudo apt install python3-gi/);
  assert.match(text, /verified/);
  for (const line of m.run.calls) assert.doesNotMatch(line, /^sudo|install|-S\b/, `the tool only asks: ${line}`);
});

test('an Ubuntu machine: dpkg names, no section for another system', async () => {
  const installed = NEEDS.filter((n) => n.required).map((n) => n.debian[0]);
  const m = machine({ installed, osRelease: 'ID=ubuntu\nVERSION_ID="26.04"\nPRETTY_NAME="Ubuntu 26.04 LTS"\n' });
  const report = await diag.collect(m);
  assert.equal(report.packages.manager, 'dpkg');
  assert.deepEqual(report.packages.missingRequired, []);
  assert.equal('arch' in report, false);
  assert.doesNotMatch(diag.render(report), /== Arch ==|pacman/);
  assert.match(diag.render(report), /Ubuntu 26\.04 LTS/);
});

test('the diagnostics export carries the backend probes (main.js)', () => {
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  assert.match(main, /'platform-backends': \(\) => require\('\.\/platform\/live'\)\.liveBackends\(\)/);
  const live = require('../../electron/platform/live');
  assert.equal(typeof live.liveBackends, 'function');
});

// Repair R-06 (independent check, 19 Dec 2026): the earlier test of this name read main.js only.
test('the platform-backends block goes through the export\'s redaction, and the probes only ask', async () => {
  const { buildBundle, renderBundle } = require('../../electron/services/diagnostics');
  const { probeBackends } = require('../../electron/platform/backends');
  const { describe: describePc } = require('../../electron/platform');
  const home = '/home/alicetester';
  const env = { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0', HOME: home, XDG_RUNTIME_DIR: '/run/user/1000', YDOTOOL_SOCKET: `${home}/.ydotool_socket` };
  const run = fakeRun([
    [/^gdbus introspect/, OK(PORTAL)],
    [/NameHasOwner/, OK('(true,)')],
    [/IsEnabled/, OK('(<true>,)')],
    // A Python in the home folder only: the gi probe names its path in the failure.
    [/python3 -I -c/, OK(JSON.stringify({ gi: true, version: '3.50', typelibs: { GLib: true, Gio: true, Atspi: true } }))],
    [/^pactl info/, OK('Server Name: PulseAudio (on PipeWire 1.2.7)\n')],
  ]);
  const facts = {
    desc: describePc({ platform: 'linux', arch: 'x64', env }),
    run,
    env,
    which: (n) => ({ python3: `${home}/.local/bin/python3`, gdbus: '/usr/bin/gdbus', pactl: '/usr/bin/pactl', ydotool: `${home}/.local/bin/ydotool` }[n] || ''),
    exists: (p) => p === `${home}/.ydotool_socket`,
    writable: () => false,
  };
  // Without redaction the home folder is in the probe results (the gi failure names the Python).
  const rawProbes = await probeBackends(facts);
  assert.match(JSON.stringify(rawProbes), /alicetester/, 'the fake really puts the home folder in a result');

  const bundle = await buildBundle({ home, probes: { 'platform-backends': () => probeBackends(facts) } });
  const block = bundle.services['platform-backends'];
  assert.ok(block && block.probes && block.probes.gi, 'the block is in the bundle');
  assert.match(block.probes.gi.errorMessage, /~\/\.local\/bin\/python3/, 'the home folder became ~');
  for (const text of [JSON.stringify(bundle), renderBundle(bundle, { home }), renderBundle(bundle, { home, format: 'txt' })]) {
    assert.doesNotMatch(text, /alicetester/);
  }
  for (const line of run.calls) {
    assert.match(line, /introspect|NameHasOwner|Properties\.Get|GetAddress|-I -c|^pactl (info|list short sources)/, line);
    assert.doesNotMatch(line, /CreateSession|SelectDevices|Start|BindShortcuts|Notify\b/, line);
  }
});

