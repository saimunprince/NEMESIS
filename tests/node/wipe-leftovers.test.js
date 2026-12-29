'use strict';
// "Delete all my data" leaves nothing of the app's own outside the profile:
//   - the reminder timers (Linux systemd user units, macOS launch agents) are removed by the wipe
//     itself at the next start, also when the running app could not remove them before it quit;
//   - a temp copy of the old memory database (os.tmpdir()/jarvis-memory-move-*), which a hard kill
//     in the middle of the memory move leaves behind, is removed by the wipe, and by the next start.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const extras = require('../../electron/platform/wipe-extras');
const wipe = require('../../electron/services/data-wipe');
const migrate = require('../../electron/services/file-memory/migrate');

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-wipe-left-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const put = (file, text = 'x') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };
const quiet = { log() {}, warn() {} };

test('the names match the ones the reminder schedulers write', () => {
  const osr = require('../../electron/services/os-reminders');
  const mac = require('../../electron/platform/adapters/macos/launchd-reminders');
  assert.equal(extras.SYSTEMD_UNIT.test(`${osr.UNIT_PREFIX}abc_1-2.timer`), true);
  assert.equal(extras.SYSTEMD_UNIT.test(`${osr.UNIT_PREFIX}abc_1-2.service`), true);
  assert.equal(extras.LAUNCH_AGENT.test(mac.plistName('abc_1-2')), true);
  assert.equal(extras.SYSTEMD_UNIT.test('jarvis-reminder-../x.timer'), false);
  assert.equal(extras.SYSTEMD_UNIT.test('other-reminder-a.timer'), false);
  assert.equal(extras.LAUNCH_AGENT.test('com.other.app.reminder-a.plist'), false);
});

test('Linux: the reminder units and their enable links are removed, other units stay', (t) => {
  const home = tmp(t);
  const unitDir = path.join(home, '.config', 'systemd', 'user');
  const ours = [
    put(path.join(unitDir, 'jarvis-reminder-r1.timer')), put(path.join(unitDir, 'jarvis-reminder-r1.service')),
    put(path.join(unitDir, 'timers.target.wants', 'jarvis-reminder-r1.timer')),
  ];
  const other = put(path.join(unitDir, 'backup.timer'));
  const calls = [];
  const spawn = (cmd, args) => { calls.push([cmd, ...args]); return { status: 1 }; }; // systemctl refuses: the files still go
  const res = extras.removeReminderSchedules({ platform: 'linux', env: {}, homeDir: home, spawn });
  assert.deepEqual(res, { ok: true, removed: 3, left: [] });
  for (const f of ours) assert.equal(fs.existsSync(f), false, f);
  assert.equal(fs.existsSync(other), true);
  assert.deepEqual(calls[0], ['systemctl', '--user', 'disable', '--now', 'jarvis-reminder-r1.timer']);
  assert.deepEqual(calls.at(-1), ['systemctl', '--user', 'daemon-reload']);
});

test('Linux: XDG_CONFIG_HOME is followed; nothing there means no command is run', (t) => {
  const home = tmp(t);
  const cfg = path.join(home, 'cfg');
  const f = put(path.join(cfg, 'systemd', 'user', 'jarvis-reminder-a.timer'));
  const calls = [];
  assert.equal(extras.removeReminderSchedules({ platform: 'linux', env: { XDG_CONFIG_HOME: cfg }, homeDir: home, spawn: (...a) => { calls.push(a); return { status: 0 }; } }).removed, 1);
  assert.equal(fs.existsSync(f), false);
  calls.length = 0;
  assert.deepEqual(extras.removeReminderSchedules({ platform: 'linux', env: {}, homeDir: home, spawn: (...a) => { calls.push(a); return { status: 0 }; } }), { ok: true, removed: 0, left: [] });
  assert.deepEqual(calls, []);
});

test('macOS: the launch agents are taken out and removed, other agents stay; a spawn that throws does not stop it', (t) => {
  const home = tmp(t);
  const dir = path.join(home, 'Library', 'LaunchAgents');
  const ours = put(path.join(dir, 'com.jarvis.desktop.reminder-r1.plist'));
  const other = put(path.join(dir, 'com.other.app.plist'));
  const calls = [];
  const res = extras.removeReminderSchedules({ platform: 'darwin', env: {}, homeDir: home, uid: 501, spawn: (cmd, args) => { calls.push([cmd, ...args]); throw new Error('ENOENT'); } });
  assert.deepEqual(res, { ok: true, removed: 1, left: [] });
  assert.equal(fs.existsSync(ours), false);
  assert.equal(fs.existsSync(other), true);
  assert.deepEqual(calls, [['/bin/launchctl', 'bootout', 'gui/501/com.jarvis.desktop.reminder-r1']]);
});

test('Windows and an unknown home: nothing to do', () => {
  assert.deepEqual(extras.removeReminderSchedules({ platform: 'win32', homeDir: 'C:\\Users\\x', spawn: () => { throw new Error('never'); } }), { ok: true, removed: 0, left: [] });
  assert.deepEqual(extras.removeReminderSchedules({ platform: 'linux', env: {}, homeDir: '', spawn: () => { throw new Error('never'); } }), { ok: true, removed: 0, left: [] });
});

test('the wipe runs the schedule remover and reports what it could not remove', (t) => {
  const userDataDir = tmp(t);
  wipe.requestWipe(userDataDir);
  let ran = 0;
  const res = wipe.runPendingWipe({ userDataDir }, { log: quiet, removeSchedules: () => { ran += 1; return { ok: false, removed: 0, left: ['jarvis-reminder-r1.timer'] }; } });
  assert.equal(ran, 1);
  assert.deepEqual(res.failed.map((f) => f.path), ['jarvis-reminder-r1.timer']);
  // No marker: the remover is never called.
  wipe.runPendingWipe({ userDataDir }, { log: quiet, removeSchedules: () => { ran += 1; return { ok: true }; } });
  assert.equal(ran, 1);
});

test('the wipe removes a left-over temp copy of the old memory database', (t) => {
  const root = tmp(t);
  const userDataDir = path.join(root, 'profile');
  const tmpDir = path.join(root, 'tmp');
  const stale = put(path.join(tmpDir, 'jarvis-memory-move-abc123', 'memory.db'), 'every old conversation');
  const other = put(path.join(tmpDir, 'someone-else', 'file.txt'));
  fs.mkdirSync(userDataDir);
  assert.ok(wipe.describeTargets({ userDataDir, tmpDir }).some((x) => x.path === path.dirname(stale)), 'listed for the page');
  wipe.requestWipe(userDataDir);
  const res = wipe.runPendingWipe({ userDataDir, tmpDir }, { log: quiet });
  assert.deepEqual(res.failed, []);
  assert.equal(fs.existsSync(path.dirname(stale)), false);
  assert.equal(fs.existsSync(other), true);
});

test('a start clears a temp copy that a killed run left, and leaves one that is in use', (t) => {
  const tmpDir = tmp(t);
  const dead = 2 ** 22 + 12345; // no such process
  const killed = put(path.join(tmpDir, `jarvis-memory-move-${dead}-a1b2c3`, 'memory.db'));
  const live = put(path.join(tmpDir, `jarvis-memory-move-${process.ppid}-d4e5f6`, 'memory.db'));
  const oldStyle = put(path.join(tmpDir, 'jarvis-memory-move-zzzzzz', 'memory.db'));
  const oldStyleFresh = put(path.join(tmpDir, 'jarvis-memory-move-yyyyyy', 'memory.db'));
  const long = new Date(Date.now() - 3600 * 1000);
  fs.utimesSync(path.dirname(oldStyle), long, long);
  const other = put(path.join(tmpDir, 'jarvis-other', 'x'));
  const removed = migrate.clearStaleScratch({ tmp: tmpDir });
  assert.equal(removed, 2);
  assert.equal(fs.existsSync(killed), false, 'the run that made it is gone');
  assert.equal(fs.existsSync(oldStyle), false, 'an old one without a process number, long untouched');
  assert.equal(fs.existsSync(live), true, 'its process is alive');
  assert.equal(fs.existsSync(oldStyleFresh), true);
  assert.equal(fs.existsSync(other), true);
});

test('main.js hands the wipe the schedule remover and the temp folder', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  assert.match(main, /removeSchedules: real \? \(\) => extras\.removeReminderSchedules\(\{ homeDir: home \}\) : undefined/);
  assert.match(main, /runPendingWipe\(\{[\s\S]{0,700}tmpDir: real \? require\('os'\)\.tmpdir\(\) : ''/);
});
