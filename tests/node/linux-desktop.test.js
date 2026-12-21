'use strict';
// Linux desktop helpers: installed apps from .desktop entries, process-tree kill, autostart, media keys.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const linux = require('../../electron/services/linux-desktop');
const { parsePs, descendants, killTreePosix } = require('../../electron/services/process-tree');
const { LaunchAtLogin } = require('../../electron/services/launch-at-login');
const { runMediaControlLinux } = require('../../electron/services/media-browser');

const entry = (file, name, exec, generic = '') => ({ file: `/apps/${file}.desktop`, id: file, name, generic, exec });
const ENTRIES = [
  entry('org.gnome.TextEditor', 'Text Editor', 'gnome-text-editor %U'),
  entry('code', 'Visual Studio Code', '/usr/share/code/code %F', 'Text Editor'),
  entry('org.gnome.Nautilus', 'Files', 'nautilus --new-window %U'),
  entry('google-chrome', 'Google Chrome', '/usr/bin/google-chrome-stable %U', 'Web Browser'),
  entry('firefox_firefox', 'Firefox', 'env BAMF_DESKTOP_FILE_HINT=/x.desktop /snap/bin/firefox %u', 'Web Browser'),
  entry('org.gnome.Ptyxis', 'Terminal', 'ptyxis'),
  entry('app', 'Odd App', '"/opt/Odd App/run" --flag "two words" %%done'),
];
const find = (name) => linux.findDesktopApp(name, { entries: ENTRIES });

test('.desktop entry: only launchable apps, only the [Desktop Entry] section', () => {
  const text = '[Desktop Entry]\nType=Application\nName=Files\nExec=nautilus %U\n\n[Desktop Action new]\nName=New Window\nExec=nautilus --new-window\n';
  assert.deepStrictEqual(linux.parseDesktopEntry(text), { Type: 'Application', Name: 'Files', Exec: 'nautilus %U' });
  assert.strictEqual(linux.parseDesktopEntry('[Desktop Entry]\nName=x\nExec=y\nNoDisplay=true\n'), null);
  assert.strictEqual(linux.parseDesktopEntry('[Desktop Entry]\nName=x\nExec=y\nHidden=true\n'), null);
  assert.strictEqual(linux.parseDesktopEntry('[Desktop Entry]\nType=Link\nName=x\nExec=y\n'), null);
  assert.strictEqual(linux.parseDesktopEntry('[Desktop Entry]\nName=x\n'), null);
});

test('Exec line becomes program + arguments without a shell', () => {
  assert.deepStrictEqual(linux.execToArgv('gnome-text-editor %U'), ['gnome-text-editor']);
  assert.deepStrictEqual(linux.execToArgv('"/opt/Odd App/run" --flag "two words" %%done'), ['/opt/Odd App/run', '--flag', 'two words', '%done']);
  assert.deepStrictEqual(linux.execToArgv('sh -c "echo $HOME; rm -rf x"'), ['sh', '-c', 'echo $HOME; rm -rf x']);
  assert.deepStrictEqual(linux.execToArgv(''), []);
});

test('apps are found by launcher name, file id, kind, and Windows names people say', () => {
  assert.strictEqual(find('text editor').name, 'Text Editor');       // name beats another app's kind
  assert.strictEqual(find('Web Browser').name, 'Google Chrome');
  assert.strictEqual(find('code').name, 'Visual Studio Code');
  assert.strictEqual(find('vs code').name, 'Visual Studio Code');
  assert.strictEqual(find('notepad').name, 'Text Editor');
  assert.strictEqual(find('File Explorer').name, 'Files');
  assert.strictEqual(find('cmd').name, 'Terminal');
  assert.strictEqual(find('chrome.exe').name, 'Google Chrome');
  assert.deepStrictEqual(find('firefox').argv, ['env', 'BAMF_DESKTOP_FILE_HINT=/x.desktop', '/snap/bin/firefox']);
});

test("on a desktop that prefixes its own apps (COSMIC), its app wins over a shorter or kind match", () => {
  const list = [
    entry('qt5ct', 'Qt5 Settings', 'qt5ct'),
    entry('com.system76.CosmicSettings', 'COSMIC Settings', 'cosmic-settings'),
    entry('code', 'Visual Studio Code', '/usr/share/code/code %F', 'Text Editor'),
    entry('com.system76.CosmicEdit', 'COSMIC Text Editor', 'cosmic-edit %F'),
  ];
  const on = (name, desktop) => linux.findDesktopApp(name, { entries: list, desktop })?.name;
  assert.strictEqual(on('settings', 'COSMIC'), 'COSMIC Settings');
  assert.strictEqual(on('control panel', 'pop:COSMIC'), 'COSMIC Settings');
  assert.strictEqual(on('text editor', 'COSMIC'), 'COSMIC Text Editor');
  assert.strictEqual(on('notepad', 'COSMIC'), 'COSMIC Text Editor');
  // Elsewhere nothing changes: the kind and the shortest partial name decide as before.
  assert.strictEqual(on('settings', 'GNOME'), 'Qt5 Settings');
  assert.strictEqual(on('text editor', ''), 'Visual Studio Code');
});

test('paths, commands and unknown names open nothing', () => {
  for (const name of ['/usr/bin/rm', 'rm -rf /; x', '../x', 'a|b', '$(reboot)', 'no such app', '', 'x'.repeat(200)]) {
    assert.strictEqual(find(name), null, name);
  }
});

test('openApplication starts the app detached, with no shell', async () => {
  const calls = [];
  const start = (cmd, args, options) => {
    calls.push({ cmd, args, options });
    const handlers = {};
    const child = { once: (ev, fn) => { handlers[ev] = fn; return child; }, unref() {} };
    setImmediate(() => handlers.spawn && handlers.spawn());
    return child;
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-apps-'));
  fs.mkdirSync(path.join(tmp, 'applications'));
  fs.writeFileSync(path.join(tmp, 'applications', 'calc.desktop'), '[Desktop Entry]\nType=Application\nName=Calculator\nExec=gnome-calculator %U\n');
  const saved = { ...process.env };
  process.env.XDG_DATA_HOME = tmp;
  process.env.XDG_DATA_DIRS = tmp;
  try {
    const hit = linux.findDesktopApp('calculator', { dirs: [path.join(tmp, 'applications')] });
    assert.deepStrictEqual(hit.argv, ['gnome-calculator']);
    const miss = await linux.openApplication('definitely not installed 12345', { start });
    assert.match(miss.error, /Could not find/);
    assert.strictEqual(calls.length, 0);
  } finally {
    process.env.XDG_DATA_HOME = saved.XDG_DATA_HOME || '';
    process.env.XDG_DATA_DIRS = saved.XDG_DATA_DIRS || '';
    if (!saved.XDG_DATA_HOME) delete process.env.XDG_DATA_HOME;
    if (!saved.XDG_DATA_DIRS) delete process.env.XDG_DATA_DIRS;
  }
});

test('focused window: the active one with a title', () => {
  const windows = [{ title: '', active: true }, { title: 'Notes', active: true }, { title: 'Other', active: false }];
  assert.strictEqual(linux.pickActive(windows).title, 'Notes');
  assert.strictEqual(linux.pickActive([{ title: 'x', active: false }]), null);
});

test('process tree: children are killed before parents', () => {
  const table = parsePs('  10   1\n  11  10\n  12  11\n  13  10\n  99   1\n garbage\n');
  assert.deepStrictEqual(descendants(10, table), [12, 11, 13]);
  const killed = [];
  const count = killTreePosix(10, { kill: (pid) => { if (pid === 13) throw new Error('gone'); killed.push(pid); }, run: () => '10 1\n11 10\n12 11\n13 10\n' });
  assert.deepStrictEqual(killed, [12, 11, 10]);
  assert.strictEqual(count, 3);
  assert.strictEqual(killTreePosix(1, { kill: () => { throw new Error('must not be called'); }, run: () => '' }), 0);
  assert.strictEqual(killTreePosix('abc', { kill: () => {}, run: () => '' }), 0);
});

test('start at sign-in on Linux writes and removes an autostart entry', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-autostart-'));
  const quiet = { log() {}, warn() {} };
  const login = new LaunchAtLogin({ app: {}, userDataDir: dir, isPackaged: true, platform: 'linux', execPath: '/opt/Jarvis App/jarvis', autostartDir: dir, env: {}, log: quiet });
  assert.deepStrictEqual(login.getState(), { supported: true, enabled: false, blockedBySystem: false, dev: false });
  assert.strictEqual(login.setEnabled(true).ok, true);
  const text = fs.readFileSync(path.join(dir, 'jarvis.desktop'), 'utf8');
  assert.match(text, /^Exec="\/opt\/Jarvis App\/jarvis" --jarvis-startup$/m);
  assert.strictEqual(login.getState().enabled, true);
  // The desktop's own switch (GNOME Tweaks) turned it off: shown as blocked, not silently re-enabled.
  fs.writeFileSync(path.join(dir, 'jarvis.desktop'), text + 'Hidden=true\n');
  assert.deepStrictEqual({ enabled: login.getState().enabled, blocked: login.getState().blockedBySystem }, { enabled: false, blocked: true });
  assert.strictEqual(login.setEnabled(false).ok, true);
  assert.strictEqual(fs.existsSync(path.join(dir, 'jarvis.desktop')), false);
  // An AppImage is started from its own file, not from the temporary mount.
  const appimage = new LaunchAtLogin({ app: {}, userDataDir: dir, isPackaged: true, platform: 'linux', execPath: '/tmp/.mount_x/jarvis', autostartDir: dir, env: { APPIMAGE: '/home/me/Jarvis.AppImage' }, log: quiet });
  assert.match(appimage.autostartEntry(), /^Exec="\/home\/me\/Jarvis\.AppImage" --jarvis-startup$/m);
});

test('media keys on Linux go through playerctl', async () => {
  const fake = (state) => (cmd, args, _options, done) => {
    state.calls.push(args.join(' '));
    if (state.missing) { const err = new Error('nope'); err.code = 'ENOENT'; return done(err, ''); }
    const [a, b, c, d] = args;
    if (a === '--list-all') return done(null, state.players.map((p) => p.name).join('\n'));
    const player = state.players.find((p) => p.name === b);
    if (c === 'status') return done(null, player.status);
    if (c === 'metadata' && d === 'title') return done(null, player.title);
    if (c === 'pause') player.status = 'Paused';
    if (c === 'play') player.status = 'Playing';
    if (c === 'next') player.title = 'Next song';
    return done(null, '');
  };
  let state = { calls: [], players: [{ name: 'firefox', status: 'Playing', title: 'Song A' }, { name: 'vlc', status: 'Paused', title: 'Film' }] };
  assert.deepStrictEqual(await runMediaControlLinux('pause', '', fake(state)), { ok: true, action: 'pause', title: 'Song A', app: 'firefox' });
  assert.strictEqual(state.players[0].status, 'Paused');
  assert.strictEqual((await runMediaControlLinux('pause', '', fake(state))).already, 'paused');
  assert.strictEqual((await runMediaControlLinux('resume', 'film', fake(state))).app, 'vlc');
  assert.strictEqual((await runMediaControlLinux('next', 'film', fake(state))).title, 'Next song');
  state = { calls: [], players: [{ name: 'a', status: 'Playing', title: '' }, { name: 'b', status: 'Playing', title: '' }] };
  assert.deepStrictEqual(await runMediaControlLinux('quiet', '', fake(state)), { ok: true, action: 'quiet', paused: 2 });
  assert.strictEqual((await runMediaControlLinux('pause', '', fake({ calls: [], players: [] }))).reason, 'none');
  assert.strictEqual((await runMediaControlLinux('pause', '', fake({ calls: [], players: [], missing: true }))).reason, 'unsupported');
  assert.strictEqual((await runMediaControlLinux('explode', '', fake({ calls: [], players: [] }))).reason, 'error');
});

test('one app catalog: the platform layer findApp is what linux-desktop and quick actions read', () => {
  const apps = require('../../electron/platform/apps');
  assert.strictEqual(linux.findDesktopApp, apps.findDesktopApp);
  assert.strictEqual(linux.ALIASES, apps.ALIASES);
  assert.strictEqual(apps.findApp('notepad', { os: 'linux', entries: ENTRIES }).name, 'Text Editor');
  // Windows and macOS read their own catalog (platform-apps.test.js), never the .desktop entries.
  assert.strictEqual(apps.findApp('notepad', { os: 'windows', entries: ENTRIES, apps: [] }), null);
  assert.strictEqual(apps.findApp('notepad', { os: 'macos', entries: ENTRIES, apps: [] }), null);
});

// ── The window list: the engine's screen helper in its read-only mode ──────────────────────────

function fakeReader(answers, seen) {
  const { EventEmitter } = require('events');
  return (python, args) => {
    seen.push([python, ...args]);
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stdin = new EventEmitter();
    child.stdin.write = (line) => { seen.push(JSON.parse(line)); setImmediate(() => child.stdout.emit('data', `${JSON.stringify(answers[1])}\n`)); };
    child.stdin.end = () => {};
    child.kill = () => {};
    setImmediate(() => child.stdout.emit('data', `${JSON.stringify(answers[0])}\n`));
    return child;
  };
}

test('listWindows reads through the screen helper\'s read-only mode (no screen sharing)', async () => {
  assert.strictEqual(path.basename(linux.screenHelperScript()), 'linux_screen_helper.py');
  const seen = [];
  const windows = [
    { pid: 7, index: 0, title: 'Notes', app: 'gnome-text-editor', active: true, iconified: false, showing: true },
    { pid: 3, index: 0, title: 'Main stage', app: 'gnome-shell', active: false, iconified: false, showing: true },
    { pid: 9, index: 1, title: '', app: 'firefox', active: false, iconified: false, showing: null },
    { pid: 9, index: 0, title: 'Bank', app: 'firefox', active: false, iconified: true, showing: false },
  ];
  const got = await linux.listWindows({ start: fakeReader([{ ready: true, reads: true }, { ok: true, windows }], seen), script: '/x/linux_screen_helper.py', exists: () => true });
  assert.deepStrictEqual(seen, [['/usr/bin/python3', '-I', '/x/linux_screen_helper.py', '--serve', '--reads'], { op: 'windows' }]);
  assert.deepStrictEqual(got, [
    { title: 'Notes', processName: 'gnome-text-editor', pid: 7, active: true, minimized: false, x: 0, y: 0, width: 0, height: 0 },
    { title: 'Bank', processName: 'firefox', pid: 9, active: false, minimized: true, x: 0, y: 0, width: 0, height: 0 },
  ]);
  assert.strictEqual(linux.pickActive(got).title, 'Notes');
});

test('listWindows gives the reader\'s reason when AT-SPI is not there', async () => {
  const start = fakeReader([{ ready: false, error: 'the accessibility service (AT-SPI) is not available' }], []);
  await assert.rejects(linux.listWindows({ start, script: '/x/h.py', exists: () => true }), /AT-SPI/);
  await assert.rejects(linux.listWindows({ start, script: null }), /missing/);
  await assert.rejects(linux.listWindows({ start, script: '/x/h.py', exists: () => false }), /not found/);
});
