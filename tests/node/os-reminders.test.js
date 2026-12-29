const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  createOsReminders, reminderIdFromArgv, nextSlot, plan, taskXml, parseTaskList, taskName,
} = require('../../electron/services/os-reminders');
const { createReminderWatch } = require('../../electron/services/reminder-watch');

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const at = (y, mo, d, h, mi, s = 0) => new Date(y, mo - 1, d, h, mi, s).getTime();
const NOW = at(2026, 12, 3, 10, 0);
const oneShot = (id, cronExpr, createdAt = NOW - MIN, prompt = 'Call the bank') => ({ id, cron: cronExpr, prompt, recurring: false, createdAt });
const recurring = (id, cronExpr, createdAt = NOW - MIN) => ({ id, cron: cronExpr, prompt: 'Stand up', recurring: true, createdAt });

// A fake schtasks: keeps tasks in a Map, records every call and the XML it was given.
function fakeScheduler({ extra = [], failCreate = false } = {}) {
  const tasks = new Map();
  for (const name of extra) tasks.set(name, '<other/>');
  const calls = [];
  const runner = async (args) => {
    assert.ok(Array.isArray(args), 'runner always gets an argument array');
    calls.push(args);
    const [verb] = args;
    if (verb === '/Query') {
      const out = [...tasks.keys()].map((n) => `"${n}","12/3/2026 2:30:00 PM","Ready"`).join('\r\n');
      return { code: 0, stdout: out, stderr: '' };
    }
    if (verb === '/Create') {
      if (failCreate) return { code: 1, stdout: '', stderr: 'ERROR: Access is denied.' };
      const name = args[args.indexOf('/TN') + 1];
      const file = args[args.indexOf('/XML') + 1];
      const buf = fs.readFileSync(file);
      assert.deepEqual([...buf.subarray(0, 2)], [0xff, 0xfe], 'UTF-16 LE with BOM');
      tasks.set(name, buf.subarray(2).toString('utf16le'));
      return { code: 0, stdout: 'SUCCESS', stderr: '' };
    }
    if (verb === '/Delete') {
      const name = args[args.indexOf('/TN') + 1];
      if (!tasks.has(name)) return { code: 1, stdout: '', stderr: 'ERROR: not found' };
      tasks.delete(name);
      return { code: 0, stdout: 'SUCCESS', stderr: '' };
    }
    return { code: 1, stdout: '', stderr: 'unknown' };
  };
  return { tasks, calls, runner };
}

function setup(t, { items = [], platform = 'win32', scheduler = fakeScheduler(), launch } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'os-reminders-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ctx = { items, clock: NOW, scheduler, dir };
  ctx.svc = createOsReminders({
    readReminders: async () => (ctx.fail ? { ok: false, code: 'unreadable', items: [] } : { ok: true, items: ctx.items }),
    launch: launch || { command: 'C:\\Program Files\\Jarvis\\Jarvis.exe', args: [] },
    stateFile: path.join(dir, 'os-reminders.json'),
    runner: scheduler.runner,
    platform,
    tmpDir: dir,
    now: () => ctx.clock,
    log: { log() {}, warn() {} },
  });
  return ctx;
}

test('argv: --reminder=<id> is read only for a safe id', () => {
  assert.equal(reminderIdFromArgv(['Jarvis.exe', '--reminder=ab12-cd_3']), 'ab12-cd_3');
  assert.equal(reminderIdFromArgv(['Jarvis.exe', '--reminder=a b']), null);
  assert.equal(reminderIdFromArgv(['Jarvis.exe', '--reminder=x&calc']), null);
  assert.equal(reminderIdFromArgv(['Jarvis.exe', '--reminder=']), null);
  assert.equal(reminderIdFromArgv(['Jarvis.exe']), null);
  assert.equal(reminderIdFromArgv(null), null);
});

test('nextSlot: future one-shot inside 7 days, past / far / near-now ones are skipped', () => {
  assert.equal(nextSlot(oneShot('a', '30 14 3 12 *'), NOW), at(2026, 12, 3, 14, 30));
  assert.equal(nextSlot(oneShot('a', '30 9 3 12 *'), NOW), null, 'already past');
  assert.equal(nextSlot(oneShot('a', '0 9 20 12 *'), NOW), null, 'beyond 7 days');
  assert.equal(nextSlot(oneShot('a', '0 10 3 12 *'), NOW + 10 * 1000), null, 'right now: the running app handles it');
  assert.equal(nextSlot(oneShot('a', 'not a cron'), NOW), null);
});

test('nextSlot: recurring → only the next slot, and none after its 7-day life', () => {
  assert.equal(nextSlot(recurring('r', '0 9 * * *'), NOW), at(2026, 12, 4, 9, 0));
  const old = recurring('r', '0 9 * * *', NOW - 6.9 * DAY);
  assert.equal(nextSlot(old, NOW), null, 'tomorrow 9:00 is past the 7-day life');
});

test('plan skips unsafe ids and duplicates', () => {
  const wanted = plan([
    oneShot('ok1', '30 14 3 12 *'),
    oneShot('bad id', '30 14 3 12 *'),
    oneShot('x"y', '30 14 3 12 *'),
    oneShot('ok1', '0 15 3 12 *'),
    null,
  ], NOW);
  assert.deepEqual([...wanted.keys()], ['ok1']);
});

test('taskXml: only the id goes on the command line; paths are XML-escaped; local time trigger', () => {
  const xml = taskXml({ id: 'abc', slot: at(2026, 12, 3, 14, 30), launch: { command: 'C:\\A & B\\Jarvis.exe', args: ['C:\\dev app\\'] } });
  assert.match(xml, /<StartBoundary>2026-12-03T14:30:00<\/StartBoundary>/);
  assert.match(xml, /<EndBoundary>2026-12-03T16:30:00<\/EndBoundary>/);
  assert.match(xml, /<Command>C:\\A &amp; B\\Jarvis.exe<\/Command>/);
  assert.match(xml, /<Arguments>&quot;C:\\dev app\\&quot; --reminder=abc<\/Arguments>/);
  assert.match(xml, /<ExecutionTimeLimit>PT0S<\/ExecutionTimeLimit>/);
  assert.match(xml, /<LogonType>InteractiveToken<\/LogonType>/);
  assert.throws(() => taskXml({ id: 'a b', slot: NOW, launch: { command: 'x' } }));
  assert.throws(() => taskXml({ id: 'a', slot: NOW, launch: { command: 'x', args: ['he said "hi"'] } }));
});

test('parseTaskList keeps only \\Jarvis\\reminder-<id>', () => {
  const csv = [
    '"\\Jarvis\\reminder-a1","x","Ready"',
    '"\\jarvis\\REMINDER-b2","x","Ready"',
    '"\\Jarvis\\other","x","Ready"',
    '"\\Microsoft\\Windows\\reminder-c3","x","Ready"',
    '"\\reminder-d4","x","Ready"',
    '"\\Jarvis\\reminder-bad id","x","Ready"',
    'INFO: no tasks',
  ].join('\r\n');
  assert.deepEqual(parseTaskList(csv).sort(), ['a1', 'b2']);
});

test('sync registers upcoming reminders and the reminder text never reaches schtasks', async (t) => {
  const secret = 'Pay rent "now" & tell Ali <3';
  const ctx = setup(t, { items: [oneShot('a1', '30 14 3 12 *', NOW - MIN, secret), recurring('r1', '0 9 * * *'), oneShot('past', '0 8 3 12 *')] });
  const res = await ctx.svc.sync();
  assert.equal(res.ok, true);
  assert.deepEqual(res.created.sort(), ['a1', 'r1']);
  assert.deepEqual([...ctx.scheduler.tasks.keys()].sort(), [taskName('a1'), taskName('r1')]);
  const all = JSON.stringify(ctx.scheduler.calls) + [...ctx.scheduler.tasks.values()].join('');
  assert.ok(!all.includes('Pay rent'), 'text not in args or XML');
  assert.match(ctx.scheduler.tasks.get(taskName('a1')), /--reminder=a1</);
  // Temp XML files are cleaned up.
  assert.deepEqual(fs.readdirSync(ctx.dir).filter((f) => f.endsWith('.xml')), []);
});

test('second sync keeps unchanged tasks, re-registers a moved one, removes gone / fired ones', async (t) => {
  const ctx = setup(t, { items: [oneShot('a1', '30 14 3 12 *'), oneShot('b2', '0 16 3 12 *'), oneShot('c3', '0 17 3 12 *')] });
  await ctx.svc.sync();
  ctx.scheduler.calls.length = 0;

  ctx.items = [oneShot('a1', '30 14 3 12 *'), oneShot('b2', '15 16 3 12 *')]; // c3 removed, b2 moved
  const res = await ctx.svc.sync();
  assert.deepEqual(res.kept, ['a1']);
  assert.deepEqual(res.created, ['b2']);
  assert.deepEqual(res.removed, ['c3']);
  assert.ok(!ctx.scheduler.calls.some((a) => a[0] === '/Create' && a.includes(taskName('a1'))), 'a1 not rewritten');

  // a1's time passes (it fired): its task goes.
  ctx.clock = at(2026, 12, 3, 14, 31);
  const after = await ctx.svc.sync();
  assert.deepEqual(after.removed, ['a1']);
  assert.deepEqual([...ctx.scheduler.tasks.keys()], [taskName('b2')]);
});

test('tasks outside \\Jarvis\\reminder-* are never touched', async (t) => {
  const scheduler = fakeScheduler({ extra: ['\\Jarvis\\other', '\\Microsoft\\Windows\\reminder-x', '\\reminder-y', '\\Jarvis\\reminder-stale'] });
  const ctx = setup(t, { items: [], scheduler });
  const res = await ctx.svc.sync();
  assert.deepEqual(res.removed, ['stale']);
  assert.deepEqual([...scheduler.tasks.keys()].sort(), ['\\Jarvis\\other', '\\Microsoft\\Windows\\reminder-x', '\\reminder-y']);
  for (const args of scheduler.calls.filter((a) => a[0] === '/Delete')) assert.match(args[2], /^\\Jarvis\\reminder-[A-Za-z0-9_-]+$/);
});

test('a failed create is reported and retried on the next sync', async (t) => {
  const scheduler = fakeScheduler({ failCreate: true });
  const ctx = setup(t, { items: [oneShot('a1', '30 14 3 12 *')], scheduler });
  const res = await ctx.svc.sync();
  assert.equal(res.ok, false);
  assert.match(res.errors[0], /Access is denied/);
  scheduler.tasks.clear();
  const sched2 = fakeScheduler();
  // Same state file, working scheduler now.
  const svc2 = createOsReminders({
    readReminders: async () => ctx.items, launch: { command: 'J.exe' }, stateFile: path.join(ctx.dir, 'os-reminders.json'),
    runner: sched2.runner, platform: 'win32', tmpDir: ctx.dir, now: () => NOW, log: { log() {}, warn() {} },
  });
  assert.deepEqual((await svc2.sync()).created, ['a1']);
});

test('a system with no scheduler (not Windows, Linux or macOS): does nothing', async (t) => {
  const ctx = setup(t, { platform: 'freebsd', items: [oneShot('a1', '30 14 3 12 *')] });
  const res = await ctx.svc.sync();
  assert.equal(res.supported, false);
  assert.equal(ctx.scheduler.calls.length, 0);
});

test('overlapping syncs run one at a time', async (t) => {
  const ctx = setup(t, { items: [oneShot('a1', '30 14 3 12 *')] });
  await Promise.all([ctx.svc.sync(), ctx.svc.sync(), ctx.svc.sync()]);
  await new Promise((r) => setTimeout(r, 20));
  const creates = ctx.scheduler.calls.filter((a) => a[0] === '/Create');
  assert.equal(creates.length, 1, 'the queued sync keeps the existing task');
});

// reminder-watch side: the launch by the Windows task.
function watchSetup(t, items, clock) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'os-rem-watch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stateFile = path.join(dir, 'reminder-watch.json');
  fs.writeFileSync(stateFile, JSON.stringify({ version: 1, baseline: 0, fired: {} }));
  const ctx = { clock, sent: [] };
  ctx.watch = createReminderWatch({
    readReminders: async () => ({ ok: true, items }),
    isSessionLive: async () => false,
    notify: async (n) => { ctx.sent.push(n); },
    stateFile,
    now: () => ctx.clock,
    log: { log() {}, warn() {} },
    graceMs: 90 * 1000,
  });
  return ctx;
}

test('fireNow(id) shows the reminder at once (no grace) and only once', async (t) => {
  const items = [oneShot('a1', '30 14 3 12 *'), oneShot('b2', '30 14 3 12 *')];
  const ctx = watchSetup(t, items, at(2026, 12, 3, 14, 30, 5));
  await ctx.watch.tick();
  assert.equal(ctx.sent.length, 0, 'normal tick waits for grace');
  await ctx.watch.fireNow('a1');
  assert.deepEqual(ctx.sent.map((n) => n.key), [`reminder:a1:${at(2026, 12, 3, 14, 30)}`]);
  await ctx.watch.fireNow('a1');
  await ctx.watch.tick();
  assert.equal(ctx.sent.length, 1, 'already-fired id ignored; b2 still waits');
  ctx.clock = at(2026, 12, 3, 14, 32);
  await ctx.watch.tick();
  assert.equal(ctx.sent.length, 2, 'b2 after grace');
});

test('fireNow for an id not due yet (or unknown) shows nothing', async (t) => {
  const ctx = watchSetup(t, [oneShot('a1', '30 14 3 12 *')], at(2026, 12, 3, 14, 0));
  await ctx.watch.fireNow('a1');
  await ctx.watch.fireNow('zzz');
  assert.equal(ctx.sent.length, 0);
});

test('Linux: a reminder becomes a systemd user timer pair, re-timed when it moves, removed when it goes', async (t) => {
  const fs = require('fs');
  const { linuxUnits } = require('../../electron/services/os-reminders');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'osrem-linux-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const unitDir = path.join(dir, 'systemd', 'user');
  const calls = [];
  let items = [oneShot('a1', '30 14 3 12 *')];
  const svc = createOsReminders({
    readReminders: async () => ({ ok: true, items }),
    launch: { command: '/opt/My Apps/Jarvis.AppImage', args: [] },
    stateFile: path.join(dir, 'os-reminders.json'),
    platform: 'linux', unitDir, now: () => NOW, log: { log() {}, warn() {} },
    systemctl: async (args) => { calls.push(args.join(' ')); return { code: 0, stdout: '', stderr: '' }; },
  });
  const first = await svc.sync();
  assert.equal(first.supported, true);
  assert.deepEqual(first.created, ['a1']);
  const timer = fs.readFileSync(path.join(unitDir, 'jarvis-reminder-a1.timer'), 'utf8');
  const service = fs.readFileSync(path.join(unitDir, 'jarvis-reminder-a1.service'), 'utf8');
  assert.match(timer, /^OnCalendar=\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/m);
  assert.match(timer, /^Persistent=true$/m);
  assert.match(service, /^ExecStart="\/opt\/My Apps\/Jarvis\.AppImage" "--reminder=a1"$/m);
  assert.deepEqual(calls, ['daemon-reload', 'enable jarvis-reminder-a1.timer', 'restart jarvis-reminder-a1.timer']);

  calls.length = 0;
  assert.deepEqual((await svc.sync()).kept, ['a1']);
  assert.deepEqual(calls, []);

  items = [];
  assert.deepEqual((await svc.sync()).removed, ['a1']);
  assert.equal(fs.existsSync(path.join(unitDir, 'jarvis-reminder-a1.timer')), false);
  assert.equal(fs.existsSync(path.join(unitDir, 'jarvis-reminder-a1.service')), false);
  assert.ok(calls.includes('disable --now jarvis-reminder-a1.timer'));

  // Characters systemd would expand are made literal; a bad id never reaches a unit file.
  const odd = linuxUnits({ id: 'x', slot: NOW, launch: { command: '/a/50%/$HOME/"q"', args: [] } });
  assert.match(odd.service, /ExecStart="\/a\/50%%\/\$\$HOME\/\\"q\\"" "--reminder=x"/);
  assert.throws(() => linuxUnits({ id: 'a b; rm', slot: NOW, launch: { command: '/x' } }), /bad reminder id/);
});

test('Linux: other files in the unit folder are never touched', async (t) => {
  const fs = require('fs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'osrem-linux-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const unitDir = path.join(dir, 'systemd', 'user');
  fs.mkdirSync(unitDir, { recursive: true });
  fs.writeFileSync(path.join(unitDir, 'backup.timer'), 'x');
  fs.writeFileSync(path.join(unitDir, 'jarvis-reminder-old1.timer'), 'x');
  fs.writeFileSync(path.join(unitDir, 'jarvis-reminder-old1.service'), 'x');
  const svc = createOsReminders({
    readReminders: async () => ({ ok: true, items: [] }), launch: { command: '/x' }, stateFile: path.join(dir, 's.json'),
    platform: 'linux', unitDir, now: () => NOW, log: { log() {}, warn() {} }, systemctl: async () => ({ code: 0, stdout: '', stderr: '' }),
  });
  assert.deepEqual((await svc.sync()).removed, ['old1']);
  assert.deepEqual(fs.readdirSync(unitDir), ['backup.timer']);
});

test('removeAll (Delete all my data): every \\Jarvis\\reminder-* task goes and the state is emptied', async (t) => {
  const ctx = setup(t, { items: [oneShot('a1', '30 14 3 12 *'), oneShot('b2', '0 15 3 12 *')] });
  await ctx.svc.sync();
  assert.equal(ctx.scheduler.tasks.size, 2);
  const r = await ctx.svc.removeAll();
  assert.equal(r.ok, true);
  assert.deepEqual(r.removed.sort(), ['a1', 'b2']);
  assert.equal(ctx.scheduler.tasks.size, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(ctx.dir, 'os-reminders.json'), 'utf8')).tasks, {});
});

test('a failed read of the harness file removes no scheduled task', async (t) => {
  const ctx = setup(t, { items: [oneShot('a1', '30 14 3 12 *'), oneShot('b2', '0 16 3 12 *')] });
  await ctx.svc.sync();
  ctx.fail = true;
  const res = await ctx.svc.sync();
  assert.equal(res.ok, false);
  assert.deepEqual(res.removed, []);
  assert.equal(ctx.scheduler.tasks.size, 2);
});

// Production readiness (29 Dec 2026): "Delete all my data" removes the tasks, then the app quits, and the
// quit runs one last sync (main.js shutdownServices). The reminders file is emptied only by the next
// start, so that sync put every task back.
test('after removeAll, the sync on quit schedules nothing again', async (t) => {
  const ctx = setup(t, { items: [oneShot('a1', '30 14 3 12 *'), oneShot('b2', '0 15 3 12 *')] });
  await ctx.svc.sync();
  assert.equal(ctx.scheduler.tasks.size, 2);
  await ctx.svc.removeAll();
  ctx.svc.stop();
  const last = await ctx.svc.sync();                   // what shutdownServices does
  assert.equal(last.erased, true);
  assert.deepEqual(last.created, []);
  ctx.svc.start();
  ctx.svc.syncSoon();
  await new Promise((r) => setTimeout(r, 30));
  ctx.svc.stop();
  assert.equal(ctx.scheduler.tasks.size, 0, 'no task came back');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(ctx.dir, 'os-reminders.json'), 'utf8')).tasks, {});
});
