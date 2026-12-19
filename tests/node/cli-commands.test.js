'use strict';
// Commands from a second start (electron/services/cli-commands.js, docs/ROAMIES_IDEAS_PLAN.md R13).
// All fakes: no app, no window, no real second start.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createCliCommands, actionFromArgv, ACTIONS, REPEAT_MS, FILE } = require('../../electron/services/cli-commands');

const quiet = { log: () => {}, warn: () => {} };

function setup({ enabled = false, actions, clock = { t: 10_000 } } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-cli-'));
  if (enabled) fs.writeFileSync(path.join(dir, FILE), JSON.stringify({ enabled: true }));
  const ran = [];
  const shown = [];
  const all = actions || Object.fromEntries(['talk', 'show', 'stop'].map((a) => [a, () => ran.push(a)]));
  const cli = createCliCommands({ userDataDir: dir, actions: all, showMain: () => shown.push('show'), now: () => clock.t, log: quiet });
  return { dir, cli, ran, shown, clock };
}

const exe = 'C:\\Program Files\\Jarvis\\Jarvis.exe';

test('reads only the five exact flags; the first one wins; everything else is ignored', () => {
  assert.deepEqual(ACTIONS, ['talk', 'ask', 'area', 'show', 'stop']);
  assert.equal(actionFromArgv([exe, '--talk']), 'talk');
  assert.equal(actionFromArgv([exe, '--allow-file-access-from-files', '--original-process-start-time=1', '--STOP']), 'stop');
  assert.equal(actionFromArgv(['electron', '.', '--area', '--talk']), 'area');
  assert.equal(actionFromArgv([exe]), null);
  assert.equal(actionFromArgv([exe, '--talk=now', '--talky', '-talk', 'talk', '--ask-anything', '--run=calc.exe']), null);
  // argv[0] is the program itself, never a command.
  assert.equal(actionFromArgv(['--talk']), null);
  assert.equal(actionFromArgv('--talk'), null);
  assert.equal(actionFromArgv(null), null);
  assert.equal(actionFromArgv([exe, 42, {}, '--show']), 'show');
});

test('off by default: a second start only brings the window forward, as before', () => {
  const { cli, ran, shown } = setup();
  assert.equal(cli.state().enabled, false);
  assert.deepEqual(cli.handle([exe, '--talk']), { done: 'show', why: 'off' });
  assert.deepEqual(cli.handle([exe]), { done: 'show', why: 'no_command' });
  assert.deepEqual(ran, []);
  assert.deepEqual(shown, ['show', 'show']);
});

test('--stop works with the switch off (it only stops)', () => {
  const { cli, ran, shown } = setup();
  assert.deepEqual(cli.handle([exe, '--stop']), { done: 'stop' });
  assert.deepEqual(ran, ['stop']);
  assert.deepEqual(shown, []);
});

test('switched on, each command runs its own action and nothing else', () => {
  const { cli, ran, shown, clock } = setup({ enabled: true });
  for (const a of ['talk', 'show', 'stop']) {
    clock.t += REPEAT_MS + 1;
    assert.deepEqual(cli.handle([exe, `--${a}`]), { done: a });
  }
  assert.deepEqual(ran, ['talk', 'show', 'stop']);
  assert.deepEqual(shown, []);
  // No command on the line: the old behaviour.
  assert.deepEqual(cli.handle([exe, 'C:\\some\\file.txt']), { done: 'show', why: 'no_command' });
});

test('a command this version cannot run does nothing and says so in the log only', () => {
  const { cli, ran, shown } = setup({ enabled: true });
  assert.deepEqual(cli.handle([exe, '--ask']), { done: 'none', why: 'not_available', action: 'ask' });
  assert.deepEqual(cli.handle([exe, '--area']), { done: 'none', why: 'not_available', action: 'area' });
  assert.deepEqual(ran, []);
  assert.deepEqual(shown, []);
  const avail = Object.fromEntries(cli.state().commands.map((c) => [c.name, c.available]));
  assert.deepEqual(avail, { talk: true, ask: false, area: false, show: true, stop: true });
});

test('another part of the app can supply ask / area later; unknown names are refused', () => {
  const { cli, clock } = setup({ enabled: true });
  const got = [];
  assert.equal(cli.setAction('area', () => got.push('area')), true);
  assert.equal(cli.setAction('run', () => got.push('run')), false);
  assert.equal(cli.setAction('__proto__', () => got.push('x')), false);
  assert.deepEqual(cli.handle([exe, '--area']), { done: 'area' });
  clock.t += REPEAT_MS + 1;
  assert.deepEqual(cli.handle([exe, '--run']), { done: 'show', why: 'no_command' });
  assert.deepEqual(got, ['area']);
  cli.setAction('area', null);
  clock.t += REPEAT_MS + 1;
  assert.equal(cli.handle([exe, '--area']).why, 'not_available');
});

test('the same command again within REPEAT_MS is dropped (a key that repeats does not toggle twice)', () => {
  const { cli, ran, clock } = setup({ enabled: true });
  assert.deepEqual(cli.handle([exe, '--talk']), { done: 'talk' });
  clock.t += REPEAT_MS - 1;
  assert.equal(cli.handle([exe, '--talk']).why, 'repeat');
  clock.t += 2;
  assert.deepEqual(cli.handle([exe, '--talk']), { done: 'talk' });
  assert.deepEqual(ran, ['talk', 'talk']);
});

test('the two lock requests of one start act once (same launch id); another start acts again', () => {
  const { cli, ran, clock } = setup({ enabled: true });
  const first = { launch: 'a1b2c3d4e5f60718' };
  assert.deepEqual(cli.handle([exe, '--talk'], first), { done: 'talk' });
  clock.t += 1500; // the second request comes after main.js waits 1.5 s
  assert.deepEqual(cli.handle([exe, '--talk'], first), { done: 'none', why: 'same_launch' });
  clock.t += 10;
  assert.deepEqual(cli.handle([exe, '--talk'], { launch: '0011223344556677' }), { done: 'talk' });
  assert.deepEqual(ran, ['talk', 'talk']);
  // A launch id that is not ours in shape is ignored (handled as no id).
  clock.t += REPEAT_MS + 1;
  assert.deepEqual(cli.handle([exe, '--show'], { launch: 'not hex!' }), { done: 'show' });
});

test('an action that throws or rejects is logged, never thrown to the second-instance handler', async () => {
  const warned = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-cli-'));
  const cli = createCliCommands({
    userDataDir: dir,
    actions: { talk: () => { throw new Error('boom'); }, stop: () => Promise.reject(new Error('late')) },
    log: { log: () => {}, warn: (...a) => warned.push(a.join(' ')) },
  });
  cli.setEnabled(true);
  assert.deepEqual(cli.handle([exe, '--talk']), { done: 'none', why: 'failed', action: 'talk' });
  assert.deepEqual(cli.handle([exe, '--stop']), { done: 'stop' });
  await new Promise((r) => setImmediate(r));
  assert.equal(warned.length, 2);
});

test('the switch is saved, read back, and only takes a boolean', () => {
  const { dir, cli } = setup();
  assert.equal(cli.setEnabled('yes').ok, false);
  assert.equal(cli.setEnabled(true).ok, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, FILE), 'utf8')), { enabled: true });
  const again = createCliCommands({ userDataDir: dir, log: quiet });
  assert.equal(again.state().enabled, true);
  fs.writeFileSync(path.join(dir, FILE), '{broken');
  assert.equal(createCliCommands({ userDataDir: dir, log: quiet }).state().enabled, false);
});

test('registerIpc answers the two Settings channels', async () => {
  const { cli } = setup();
  const handlers = new Map();
  cli.registerIpc({ handle: (channel, fn) => handlers.set(channel, fn) });
  assert.deepEqual([...handlers.keys()].sort(), ['cli-commands:get-state', 'cli-commands:set-enabled']);
  assert.equal((await handlers.get('cli-commands:set-enabled')({}, true)).state.enabled, true);
  assert.equal((await handlers.get('cli-commands:get-state')({})).enabled, true);
});

test('Settings gets the installed program path to write the commands with; none in development', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-cli-'));
  assert.equal(createCliCommands({ userDataDir: dir, log: quiet }).state().program, null);
  assert.equal(createCliCommands({ userDataDir: dir, program: '/opt/Jarvis/jarvis', log: quiet }).state().program, '/opt/Jarvis/jarvis');
  for (const bad of ['', '   ', 42, 'x'.repeat(2000)]) assert.equal(createCliCommands({ userDataDir: dir, program: bad, log: quiet }).state().program, null);
  const main = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  assert.match(main, /program: app\.isPackaged \? process\.execPath : null/);
});

test('main.js routes second starts through it; reminders keep their own path; nothing from argv is run', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  const block = main.slice(main.indexOf("app.on('second-instance'"), main.indexOf("app.on('second-instance'") + 400);
  assert.match(block, /reminderIdFromArgv\(argv\)/);
  assert.match(block, /services\.cliCommands\.handle\(argv, additionalData\)/);
  assert.match(main, /requestSingleInstanceLock\(SINGLE_INSTANCE_DATA\)[\s\S]{0,400}requestSingleInstanceLock\(SINGLE_INSTANCE_DATA\)/);
  // The talk and stop actions reuse the floating window's commands and the one emergency stop.
  assert.match(main, /talk: \(\) => \{ if \(!mainPageSend\('presence:command', \{ type: 'toggle' \}\)\) revealMain\(\); \}/);
  assert.match(main, /stop: \(\) => \{ mainPageSend\('presence:command', \{ type: 'stop-work' \}\); return services\.emergencyStop\?\.stopAll\('app'\); \}/);
  // --ask and --area reuse R8 / R2's own hotkey paths, which check their own switch and the lock.
  assert.match(main, /ask: \(\) => services\.ask\?\.bubble\?\.openAtPointer\?\.\(\)/);
  assert.match(main, /area: \(\) => services\.ask\?\.areaSelect\?\.open\?\.\('command'\)/);
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'services', 'cli-commands.js'), 'utf8');
  assert.doesNotMatch(src, /child_process|shell\.open|exec\(|spawn\(|eval\(|new Function/);
});
