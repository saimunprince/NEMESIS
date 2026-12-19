'use strict';
// tools/linux-diagnostics.js (pnpm diag:linux) and the in-app diagnostics hook for the backend
// probes. Fake runners only: an Arch machine and an Ubuntu machine as the tools would answer,
// written for the tests. A real run on each is owed (docs/CROSS_PLATFORM_TESTING.md section 10).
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

function machine({ manager, installed, osRelease }) {
  const tools = ['gdbus', 'python3', manager === 'pacman' ? 'pacman' : 'dpkg-query'];
  const files = ['/usr/bin/python3', ...tools.map((t) => `/usr/bin/${t}`)];
  const run = fakeRun([
    [/^gdbus introspect/, OK(PORTAL)],
    [/NameHasOwner org\.freedesktop\.secrets/, OK('(true,)')],
    [/NameHasOwner/, OK('(false,)')],
    [/python3 -I -c/, OK(JSON.stringify({ gi: true, version: '3.50', typelibs: { GLib: true, Gio: true, Atspi: true } }))],
    [/^pacman -Q jarvis-desktop$/, { code: 1, stdout: '', stderr: "error: package 'jarvis-desktop' was not found", timedOut: false, missing: false }],
    [/^pacman -Q /, (line, args) => ({ code: 1, stdout: args.slice(1).filter((n) => installed.includes(n)).map((n) => `${n} 1.0-1`).join('\n'), stderr: 'error: package was not found', timedOut: false, missing: false })],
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

test('parsers: os-release, pacman -Q, dpkg-query', () => {
  assert.deepEqual(diag.parseOsRelease('NAME="Arch Linux"\nID=arch\nPRETTY_NAME="Arch Linux"\n'), { NAME: 'Arch Linux', ID: 'arch', PRETTY_NAME: 'Arch Linux' });
  assert.deepEqual([...diag.parsePacmanQ('gtk3 1:3.24.43-4\nnss 3.105-1\n')], ['gtk3', 'nss']);
  assert.deepEqual([...diag.parseDpkgQuery('libgtk-3-0t64\tii \nlibnss3:amd64\tii \nsocat\tun \n')], ['libgtk-3-0t64', 'libnss3']);
  assert.equal(diag.packageManager((n) => (n === 'pacman' ? '/usr/bin/pacman' : '')), 'pacman');
  assert.equal(diag.packageManager((n) => (n === 'dpkg-query' ? '/usr/bin/dpkg-query' : '')), 'dpkg');
  assert.equal(diag.packageManager(() => ''), '');
});

test('package report: alternatives count, the install command names what is missing and is never run', () => {
  const arch = diag.packageReport('pacman', new Set(NEEDS.filter((n) => n.required).map((n) => n.arch[0]).filter((n) => n !== 'socat')));
  assert.deepEqual(arch.missingRequired, ['socat']);
  assert.equal(arch.installCommand, 'sudo pacman -S --needed socat');
  const deb = diag.packageReport('dpkg', new Set(['libgtk-3-0']));
  assert.equal(deb.needs.find((n) => n.id === 'gtk').found, 'libgtk-3-0', 'the pre-t64 name counts too');
  assert.match(deb.installCommand, /^sudo apt install /);
});

test('an Arch machine: probes, capabilities, packages and the Arch section; no keys asked', async () => {
  const installed = NEEDS.filter((n) => n.required).map((n) => n.arch[0]).filter((n) => n !== 'python-gobject');
  const m = machine({ manager: 'pacman', installed, osRelease: 'ID=arch\nPRETTY_NAME="Arch Linux"\n' });
  const report = await diag.collect(m);
  assert.equal(report.session.distribution.id, 'arch');
  assert.equal(report.session.environment, 'linux-wayland-portal');
  assert.equal(report.packages.manager, 'pacman');
  assert.deepEqual(report.packages.missingRequired, ['python-gobject']);
  assert.ok(report.arch, 'the Arch section is there');
  assert.equal(report.arch.jarvisPackage, '');
  assert.equal(report.probes.portals.success, true);
  assert.ok(!('secrets' in report.capabilities) && !('faceLock' in report.capabilities), 'key storage is answered inside the app only');
  const text = diag.render(report);
  assert.match(text, /== Arch ==/);
  assert.match(text, /sudo pacman -S --needed python-gobject/);
  assert.match(text, /verified/);
  for (const line of m.run.calls) assert.doesNotMatch(line, /^sudo|install|-S\b/, `the tool only asks: ${line}`);
});

test('an Ubuntu machine: dpkg names, no Arch section', async () => {
  const installed = NEEDS.filter((n) => n.required).map((n) => n.debian[0]);
  const m = machine({ manager: 'dpkg', installed, osRelease: 'ID=ubuntu\nVERSION_ID="26.04"\nPRETTY_NAME="Ubuntu 26.04 LTS"\n' });
  const report = await diag.collect(m);
  assert.equal(report.packages.manager, 'dpkg');
  assert.deepEqual(report.packages.missingRequired, []);
  assert.equal(report.arch, null);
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

// Repair R-02 (independent check, 19 Dec 2026): a package from `pnpm dist:arch` was read as "not
// installed", and its 0755 sandbox helper as broken.
test('Arch section: both package routes, both folders, and a 0755 helper when user namespaces work', async () => {
  const pacman = (stdout) => [/^pacman -Q /, { code: stdout.includes('jarvis-desktop') && stdout.includes('\njarvis ') ? 0 : 1, stdout, stderr: 'error: package was not found', timedOut: false, missing: false }];
  const stat = (mode, uid = 0) => () => ({ mode: 0o100000 | mode, uid });
  const unshare = (code) => [/^unshare --user true$/, { code, stdout: '', stderr: code ? 'unshare: unshare failed: Operation not permitted' : '', timedOut: false, missing: false }];
  const at = (p) => (x) => x === p;

  // pnpm dist:arch after this repair: jarvis-desktop in /opt/Jarvis, 0755, user namespaces work.
  let r = await diag.archSection({ run: fakeRun([pacman('jarvis-desktop 1.0.0-1\n'), unshare(0)]), exists: at('/opt/Jarvis/chrome-sandbox'), stat: stat(0o755) });
  assert.equal(r.jarvisPackage, 'jarvis-desktop 1.0.0-1');
  assert.deepEqual({ path: r.sandbox.path, mode: r.sandbox.mode, ok: r.sandbox.ok, userNamespaces: r.sandbox.userNamespaces }, { path: '/opt/Jarvis/chrome-sandbox', mode: '755', ok: true, userNamespaces: true });

  // The same helper when user namespaces are off: Chromium needs it setuid.
  r = await diag.archSection({ run: fakeRun([pacman('jarvis-desktop 1.0.0-1\n'), unshare(1)]), exists: at('/opt/Jarvis/chrome-sandbox'), stat: stat(0o755) });
  assert.equal(r.sandbox.ok, false);
  assert.match(r.sandbox.problem, /user namespaces are off/);

  // No unshare on PATH: the kernel switches are read instead.
  const proc = (files) => (p) => { if (p in files) return files[p]; throw new Error('ENOENT'); };
  r = await diag.archSection({ run: fakeRun([pacman('jarvis-desktop 1.0.0-1\n')]), exists: at('/opt/Jarvis/chrome-sandbox'), stat: stat(0o755), readFile: proc({ '/proc/sys/user/max_user_namespaces': '63431\n' }) });
  assert.equal(r.sandbox.ok, true);
  r = await diag.archSection({ run: fakeRun([pacman('jarvis-desktop 1.0.0-1\n')]), exists: at('/opt/Jarvis/chrome-sandbox'), stat: stat(0o755), readFile: proc({ '/proc/sys/kernel/unprivileged_userns_clone': '0\n', '/proc/sys/user/max_user_namespaces': '63431\n' }) });
  assert.equal(r.sandbox.ok, false);
  r = await diag.archSection({ run: fakeRun([pacman('jarvis-desktop 1.0.0-1\n')]), exists: at('/opt/Jarvis/chrome-sandbox'), stat: stat(0o755), readFile: proc({}) });
  assert.equal(r.sandbox.userNamespaces, null);
  assert.equal(r.sandbox.ok, false, 'cannot tell: not called fine');
  assert.match(r.sandbox.problem, /could not be told/);

  // The makepkg route: 4755 root-owned is fine whatever user namespaces do.
  r = await diag.archSection({ run: fakeRun([pacman('jarvis-desktop 1.0.0-1\n'), unshare(1)]), exists: at('/opt/Jarvis/chrome-sandbox'), stat: stat(0o4755) });
  assert.equal(r.sandbox.ok, true);

  // Not root-owned is never fine.
  r = await diag.archSection({ run: fakeRun([pacman('jarvis-desktop 1.0.0-1\n'), unshare(0)]), exists: at('/opt/Jarvis/chrome-sandbox'), stat: stat(0o4755, 1000) });
  assert.equal(r.sandbox.ok, false);
  assert.match(r.sandbox.problem, /not owned by root/);

  // An install from before the routes were joined: the package "jarvis" and the folder /opt/jarvis.
  r = await diag.archSection({ run: fakeRun([pacman('jarvis 1.0.0-1\n'), unshare(0)]), exists: at('/opt/jarvis/chrome-sandbox'), stat: stat(0o4755) });
  assert.equal(r.jarvisPackage, 'jarvis 1.0.0-1');
  assert.equal(r.sandbox.path, '/opt/jarvis/chrome-sandbox');
  assert.equal(r.sandbox.ok, true);

  // Nothing installed.
  r = await diag.archSection({ run: fakeRun([pacman('')]), exists: () => false, stat: stat(0) });
  assert.deepEqual(r, { jarvisPackage: '', sandbox: null });

  // The rendered line says why a helper is not fine.
  const report = { session: { distribution: { name: 'Arch Linux' }, sessionType: 'wayland', desktop: 'KDE', environment: 'linux-wayland-portal', arch: 'x64' }, probes: {}, capabilities: {}, packages: { manager: 'pacman', needs: [] }, arch: { jarvisPackage: 'jarvis-desktop 1.0.0-1', sandbox: { path: '/opt/Jarvis/chrome-sandbox', mode: '755', rootOwned: true, userNamespaces: false, ok: false, problem: 'mode 0755 but user namespaces are off, so Chromium needs it setuid: run sudo chmod 4755 on it, or reinstall the package' } } };
  assert.match(diag.render(report), /mode 755, root-owned, user namespaces off \(mode 0755 but user namespaces are off/);
});
