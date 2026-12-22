// Plan R6 "Teach by showing": electron/services/teach/recorder.js (main process) and the recording
// sign on the overlay (computer-overlay.js setRecording, overlay-marks.js recordingForHud).
// No real helper, hooks or HUD: a stand-in child plays the helper's JSON lines.

const test = require('node:test');
// Several tests here wait on helpers and a HUD that never answer, behind unref'd timers: one interval
// for the whole file keeps the event loop alive, or node:test cancels the tests after the first.
const fileKeepAlive = setInterval(() => {}, 1000);
require('node:test').after(() => clearInterval(fileKeepAlive));
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter, once } = require('events');
const { PassThrough } = require('stream');

const { createTeachRecorder, SETTINGS_FILE, DIR, MAX_DRAFTS } = require('../../electron/services/teach/recorder');
const { ComputerOverlay } = require('../../electron/services/computer-overlay');
const { cleanRecording, recordingForHud } = require('../../electron/services/overlay-marks');

const STEPS = [
  { kind: 'click', app: 'explorer.exe', window: 'Desktop', name: 'New', role: 'MenuItem', button: 'left', double: false },
  { kind: 'type', app: 'explorer.exe', window: 'Desktop', name: 'Name', role: 'Edit', text: 'Reports 2026', password: false, dropped: 0 },
  { kind: 'type', app: 'chrome.exe', window: 'Sign in', name: 'Password', role: 'Edit', text: 'hunter2', password: true, dropped: 0 },
  { kind: 'key', app: 'explorer.exe', window: 'Desktop', name: 'Name', role: 'Edit', keys: 'Return', repeat: 1 },
];

function fakeHelper({ ready = true, steps = STEPS, exitOnStop = true } = {}) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.pid = 4242;
  child.killed = 0;
  child.written = [];
  child.kill = () => { child.killed += 1; setImmediate(() => child.emit('exit', null, 'SIGTERM')); };
  child.stdin = {
    on() {},
    write(line) {
      child.written.push(line);
      if (line.trim() === 'stop' && exitOnStop) {
        child.stdout.write(`${JSON.stringify({ event: 'done', steps, notes: { own: 1, private: 0, password: 1, dropped: 0, over: 0 } })}\n`);
        setTimeout(() => child.emit('exit', 0, null), 5);
      }
      return true;
    },
  };
  if (ready) setImmediate(() => child.stdout.write(`${JSON.stringify({ event: 'ready' })}\n`));
  return child;
}

function setup(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'teach-'));
  const signs = [];
  const holds = [];
  const events = [];
  const logLines = [];
  const saved = [];
  let child = null;
  const overlay = {
    setRecording: (rec) => { signs.push(rec); return opts.sign !== false; },
    showRecording: async (rec, timeoutMs) => { signs.push(rec); overlay.waitedMs = timeoutMs; return opts.sign !== false; },
  };
  const recorder = createTeachRecorder({
    userDataDir: dir,
    available: () => opts.available !== false,
    isLocked: () => opts.locked === true,
    overlay,
    emergencyStop: { hold: (h) => holds.push(['hold', h]), release: (h) => holds.push(['release', h]) },
    spawnHelper: (o) => { child = fakeHelper(opts.helper); child.opts = o; return child; },
    getLibrary: () => ({ save: (args) => { saved.push(args); return opts.saveFails ? { ok: false, error: 'nope' } : { ok: true, skill: { name: args.name } }; } }),
    confirm: async (info) => { events.push(['confirm', info]); return opts.confirm !== false; },
    notify: (p) => events.push(['notify', p]),
    record: (f) => logLines.push(f),
    killTree: () => {},
    log: { log() {}, warn() {} },
    appPid: 777,
    maxRecordMs: opts.maxRecordMs || 60000,
    ...(opts.overlay ? { overlay: opts.overlay } : {}),
    ...(opts.signWaitMs ? { signWaitMs: opts.signWaitMs } : {}),
  });
  return { dir, recorder, overlay, signs, holds, events, logLines, saved, child: () => child };
}

const enable = (r) => assert.equal(r.setEnabled(true).ok, true);

test('off by default: nothing starts until the switch is on; the switch is saved', async () => {
  const { recorder, dir } = setup();
  assert.equal(recorder.state().enabled, false);
  assert.deepEqual(await recorder.start(), { ok: false, code: 'off' });
  enable(recorder);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, SETTINGS_FILE), 'utf8')), { enabled: true });
  assert.equal(recorder.setEnabled('yes').ok, false);
});

test('refuses without the system, behind the lock, or when the sign cannot be shown', async () => {
  let s = setup({ available: false });
  enable(s.recorder);
  assert.equal((await s.recorder.start()).code, 'not_available');
  s = setup({ locked: true });
  enable(s.recorder);
  assert.equal((await s.recorder.start()).code, 'locked');
  s = setup({ sign: false });
  enable(s.recorder);
  assert.equal((await s.recorder.start()).code, 'no_sign');
  assert.equal(s.child(), null);   // no sign, no helper: a recording is never invisible
});

test('a recording: sign first, emergency stop held, steps counted, kept as a draft on stop', async () => {
  const s = setup();
  enable(s.recorder);
  const started = await s.recorder.start();
  assert.equal(started.ok, true);
  assert.equal(s.signs[0].steps, 0);
  assert.ok(s.signs[0].since > 0);
  assert.deepEqual(s.holds[0], ['hold', 'teach']);
  assert.equal(s.child().opts.appPid, 777);
  assert.equal((await s.recorder.start()).code, 'busy');
  await new Promise((r) => setImmediate(r));
  s.child().stdout.write(`${JSON.stringify({ event: 'count', steps: 3 })}\n`);
  await new Promise((r) => setImmediate(r));
  assert.equal(s.recorder.state().recording.steps, 3);
  assert.equal(s.signs.at(-1).steps, 3);
  const stopped = await s.recorder.stop('user');
  assert.equal(stopped.ok, true);
  assert.equal(stopped.steps, 4);
  assert.deepEqual(s.child().written, ['stop\n']);
  assert.equal(s.signs.at(-1), null);                            // the sign goes
  assert.deepEqual(s.holds.at(-1), ['release', 'teach']);
  assert.equal(s.recorder.state().recording, null);
  const drafts = s.recorder.state().drafts;
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].id, stopped.draftId);
  // The file on disk never holds a password, even one the helper wrongly sent.
  const onDisk = fs.readFileSync(path.join(s.dir, DIR, `${stopped.draftId}.json`), 'utf8');
  assert.ok(!onDisk.includes('hunter2'));
  assert.ok(s.logLines.some((l) => l.what === 'teach_start'));
  assert.ok(s.logLines.some((l) => l.what === 'teach_stop' && l.kept === 'yes'));
  assert.ok(!JSON.stringify(s.logLines).includes('Reports 2026'));
});

test('the draft masks typed text; reveal shows one step; approve saves through the library and deletes the recording', async () => {
  const s = setup();
  enable(s.recorder);
  await s.recorder.start();
  const { draftId } = await s.recorder.stop();
  const view = s.recorder.getDraft(draftId);
  assert.equal(view.ok, true);
  assert.ok(!JSON.stringify(view).includes('Reports 2026'));
  assert.equal(view.steps[1].chars, 12);
  assert.deepEqual(s.recorder.reveal(draftId, 1), { ok: true, text: 'Reports 2026' });
  assert.equal(s.recorder.reveal(draftId, 2).code, 'no_text');   // the password step
  assert.equal(s.recorder.getDraft('../../etc').code, 'not_found');

  const result = await s.recorder.approve({ id: draftId, name: 'new-folder', steps: [{ index: 1, keepText: true }] });
  assert.equal(result.ok, true);
  assert.equal(result.recordingDeleted, true);
  assert.equal(s.saved.length, 1);
  assert.ok(s.saved[0].body.includes('Reports 2026'));
  assert.ok(!s.saved[0].body.includes('hunter2'));
  assert.equal(s.events.find(([k]) => k === 'confirm')[1].name, 'new-folder');
  assert.equal(fs.existsSync(path.join(s.dir, DIR, `${draftId}.json`)), false);
  assert.equal(s.recorder.state().drafts.length, 0);
});

test('approve: cancelled in the dialog or refused by the library keeps the recording', async () => {
  for (const opts of [{ confirm: false }, { saveFails: true }]) {
    const s = setup(opts);
    enable(s.recorder);
    await s.recorder.start();
    const { draftId } = await s.recorder.stop();
    const result = await s.recorder.approve({ id: draftId, name: 'x' });
    assert.equal(result.ok, false);
    assert.equal(result.code, opts.confirm === false ? 'cancelled' : 'not_saved');
    assert.equal(s.recorder.state().drafts.length, 1);
  }
});

test('discard deletes; too many drafts refuse a new recording', async () => {
  const s = setup();
  enable(s.recorder);
  const ids = [];
  for (let i = 0; i < MAX_DRAFTS; i += 1) {
    await s.recorder.start();
    ids.push((await s.recorder.stop()).draftId);
  }
  assert.equal((await s.recorder.start()).code, 'too_many');
  assert.deepEqual(s.recorder.discard(ids[0]), { ok: true });
  assert.equal(s.recorder.state().drafts.length, MAX_DRAFTS - 1);
  assert.equal(s.recorder.discard('nope').code, 'bad_request');
});

test('emergency stop, the switch going off, a lost sign and the time limit all end a recording', async () => {
  let s = setup();
  enable(s.recorder);
  await s.recorder.start();
  assert.equal((await s.recorder.emergency('emergency')).ok, true);
  assert.equal(s.recorder.state().recording, null);
  assert.deepEqual(await s.recorder.emergency(), { ok: true, recording: false });

  s = setup();
  enable(s.recorder);
  await s.recorder.start();
  s.recorder.setEnabled(false);
  await once(s.child(), 'exit');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(s.recorder.state().recording, null);

  s = setup();
  enable(s.recorder);
  await s.recorder.start();
  s.overlay.onRecordingLost();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(s.recorder.state().recording, null);
  assert.ok(s.events.some(([k, p]) => k === 'notify' && p.phase === 'stopped' && p.reason === 'sign_lost'));

  s = setup({ maxRecordMs: 20 });
  enable(s.recorder);
  await s.recorder.start();
  await new Promise((r) => setTimeout(r, 80));
  assert.ok(s.events.some(([k, p]) => k === 'notify' && p.phase === 'stopped' && p.reason === 'time'));
});

test('a helper that never stops is killed; a helper that fails keeps nothing', async (t) => {
  // Something here never answers and the code's wait timers are unref'd: keep the event loop alive, or
  // node:test cancels the rest of the file.
  const keepAlive = setInterval(() => {}, 1000);
  t.after(() => clearInterval(keepAlive));
  const s = setup({ helper: { exitOnStop: false } });
  enable(s.recorder);
  await s.recorder.start();
  const t0 = Date.now();
  const stopped = await s.recorder.stop();
  assert.ok(Date.now() - t0 >= 3000);
  assert.equal(s.child().killed, 1);
  assert.equal(stopped.draftId, null);

  const f = setup({ helper: { ready: false, exitOnStop: false } });
  enable(f.recorder);
  await f.recorder.start();
  f.child().stdout.write(`${JSON.stringify({ event: 'fatal', code: 'hooks', message: 'x' })}\n`);
  await new Promise((r) => setImmediate(r));
  f.child().emit('exit', 3, null);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(f.recorder.state().recording, null);
  assert.ok(f.events.some(([k, p]) => k === 'notify' && p.phase === 'stopped' && p.problem === 'hooks'));
  assert.equal(f.recorder.state().drafts.length, 0);
});

test('IPC: bad arguments are refused before anything runs', async () => {
  const s = setup();
  const handlers = new Map();
  s.recorder.registerIpc({ handle: (ch, fn) => handlers.set(ch, fn) });
  assert.deepEqual([...handlers.keys()].sort(), ['teach:approve', 'teach:discard', 'teach:draft', 'teach:get-state', 'teach:reveal', 'teach:set-enabled', 'teach:start', 'teach:stop']);
  assert.equal((await handlers.get('teach:approve')(null, { id: 'x', name: 5 })).code, 'bad_request');
  assert.equal((await handlers.get('teach:approve')(null, { id: 'x', name: 'n', steps: 'all' })).code, 'bad_request');
  assert.equal((await handlers.get('teach:reveal')(null, { id: 'x', index: '1' })).code, 'bad_request');
  assert.equal((await handlers.get('teach:draft')(null, {})).code, 'bad_request');
  assert.equal((await handlers.get('teach:get-state')(null)).enabled, false);
});

// ── The sign on the overlay ─────────────────────────────────────────────

function overlayWith() {
  const sent = [];
  const fakeChild = {
    stdout: { on() {} }, stderr: { on() {} }, on() {}, pid: 1,
    stdin: { on() {}, writable: true, write: (line) => { sent.push(JSON.parse(line)); return true; } },
  };
  const overlay = new ComputerOverlay({
    lookSign: { setSteady() {} },
    spawnProcess: () => fakeChild,
    runtime: { resolveLaunch: () => ({ python: 'py', env: {} }), resolveOverlayScript: () => path.join('x', 'overlay_hud.py') },
  });
  overlay._ensureProcess = function () { if (!this.child) { this.child = fakeChild; this.ready = true; } };
  return { overlay, sent };
}

test('overlay: the recording sign goes to the HUD process and survives a finished agent task', () => {
  const { overlay, sent } = overlayWith();
  const since = Date.now() - 5000;
  assert.equal(overlay.setRecording({ since, steps: 2 }), true);
  const line = sent.filter((m) => m.cmd === 'recording').at(-1);
  assert.equal(line.recording.steps, 2);
  assert.ok(line.recording.elapsed_ms >= 5000 && line.recording.elapsed_ms < 7000);
  overlay._hideNow();                                   // an agent task's end
  assert.deepEqual(overlay.getRecording(), { since, steps: 2 });
  assert.equal(overlay.setRecording(null), true);
  assert.equal(sent.filter((m) => m.cmd === 'recording').at(-1).recording, null);
  assert.equal(overlay.setRecording({ since: 'soon' }), false);
  overlay.destroy();
});

test('overlay: no HUD process means no sign (and the recorder will not record)', () => {
  const { overlay } = overlayWith();
  overlay._ensureProcess = function () {};
  assert.equal(overlay.setRecording({ since: Date.now(), steps: 0 }), false);
  assert.equal(overlay.getRecording(), null);
});

test('overlay: the HUD process ending while recording tells the recorder', () => {
  const { overlay } = overlayWith();
  let lost = 0;
  overlay.onRecordingLost = () => { lost += 1; };
  overlay.setRecording({ since: Date.now(), steps: 0 });
  overlay._onExit(overlay.child, 'exit 1');
  assert.equal(lost, 1);
  assert.equal(overlay.getRecording(), null);
});

// A real ComputerOverlay with a stand-in HUD process: its stdout is fed by the test (ready, answers).
function realHud() {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.pid = 4243;
  child.kill = () => {};
  const sent = [];
  child.stdin.on('data', (d) => { for (const line of String(d).split('\n')) if (line.trim()) sent.push(JSON.parse(line)); });
  const overlay = new ComputerOverlay({
    lookSign: { setSteady() {} },
    spawnProcess: () => child,
    runtime: { resolveLaunch: () => ({ python: 'py', env: {} }), resolveOverlayScript: () => path.join('x', 'overlay_hud.py') },
  });
  overlay._ensureProcess = function () {
    if (this.child) return;
    this.child = child;
    this.ready = false;
    require('readline').createInterface({ input: child.stdout }).on('line', (line) => this._onLine(child, line));
  };
  const say = (msg) => child.stdout.write(`${JSON.stringify(msg)}\n`);
  return { overlay, child, sent, say };
}
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

test('sign: a HUD that never says ready records nothing (time-out), and no hooks start', async () => {
  const hud = realHud();
  const s = setup({ overlay: hud.overlay, signWaitMs: 60 });
  enable(s.recorder);
  const pendingStart = s.recorder.start();
  await tick(10);
  assert.equal(s.recorder.state().recording.ready, false);     // the page shows "Starting…", with Stop
  assert.equal(s.child(), null);                               // not yet: the sign is not on screen
  const result = await pendingStart;
  assert.deepEqual(result, { ok: false, code: 'no_sign' });
  assert.equal(s.child(), null);                               // the helper (hooks) never started
  assert.equal(hud.overlay.getRecording(), null);
  assert.equal(s.recorder.state().recording, null);
  hud.overlay.destroy();
});

test('sign: the helper starts only after the HUD answers that the sign is drawn', async () => {
  const hud = realHud();
  const s = setup({ overlay: hud.overlay, signWaitMs: 2000 });
  enable(s.recorder);
  const pendingStart = s.recorder.start();
  await tick(5);
  assert.equal(hud.sent.filter((m) => m.cmd === 'recording').length, 0);   // not ready: nothing sent yet
  hud.say({ event: 'ready' });
  await tick(5);
  const cmd = hud.sent.filter((m) => m.cmd === 'recording').at(-1);
  assert.ok(cmd && Number.isInteger(cmd.seq) && cmd.recording.steps === 0);
  assert.equal(s.child(), null);                               // the command alone is not enough
  hud.say({ event: 'recording', seq: cmd.seq - 1, shown: true });   // an answer to an older command
  await tick(5);
  assert.equal(s.child(), null);
  hud.say({ event: 'recording', seq: cmd.seq, shown: true });
  const result = await pendingStart;
  assert.equal(result.ok, true);
  assert.ok(s.child());
  assert.equal(s.holds[0][0], 'hold');
  await s.recorder.stop();
  assert.equal(hud.sent.filter((m) => m.cmd === 'recording').at(-1).recording, null);
  hud.overlay.destroy();
});

test('sign: the HUD saying the sign is not shown, or going away, refuses the recording', async () => {
  let hud = realHud();
  let s = setup({ overlay: hud.overlay, signWaitMs: 2000 });
  enable(s.recorder);
  let pendingStart = s.recorder.start();
  hud.say({ event: 'ready' });
  await tick(5);
  hud.say({ event: 'recording', seq: hud.sent.filter((m) => m.cmd === 'recording').at(-1).seq, shown: false });
  assert.deepEqual(await pendingStart, { ok: false, code: 'no_sign' });
  assert.equal(s.child(), null);
  hud.overlay.destroy();

  hud = realHud();
  s = setup({ overlay: hud.overlay, signWaitMs: 2000 });
  enable(s.recorder);
  pendingStart = s.recorder.start();
  await tick(5);
  hud.overlay._onExit(hud.child, 'exit 1');                    // the HUD died in its start-up
  assert.deepEqual(await pendingStart, { ok: false, code: 'no_sign' });
  assert.equal(s.child(), null);
});

test('sign: Stop, the emergency stop or the switch while waiting for the sign start nothing', async () => {
  for (const how of ['stop', 'emergency', 'off']) {
    const hud = realHud();
    const s = setup({ overlay: hud.overlay, signWaitMs: 2000 });
    enable(s.recorder);
    const pendingStart = s.recorder.start();
    await tick(5);
    assert.equal((await s.recorder.start()).code, 'busy');
    if (how === 'stop') assert.deepEqual(await s.recorder.stop(), { ok: true, draftId: null, steps: 0 });
    if (how === 'emergency') await s.recorder.emergency('emergency');
    if (how === 'off') s.recorder.setEnabled(false);
    assert.deepEqual(await pendingStart, { ok: false, code: 'cancelled' });
    hud.say({ event: 'ready' });                                 // a late HUD changes nothing
    await tick(5);
    assert.equal(s.child(), null, how);
    assert.equal(hud.overlay.getRecording(), null, how);
    assert.equal(s.recorder.state().recording, null, how);
    hud.overlay.destroy();
  }
});

test('overlay: a later answer that the sign is not shown ends a running recording', async () => {
  const hud = realHud();
  let lost = 0;
  hud.overlay.onRecordingLost = () => { lost += 1; };
  const shown = hud.overlay.showRecording({ since: Date.now(), steps: 0 }, 2000);
  hud.say({ event: 'ready' });
  await tick(5);
  hud.say({ event: 'recording', seq: hud.sent.at(-1).seq, shown: true });
  assert.equal(await shown, true);
  assert.equal(hud.overlay.setRecording({ since: Date.now(), steps: 3 }), true);
  await tick(5);
  hud.say({ event: 'recording', seq: hud.sent.at(-1).seq, shown: false });   // e.g. no screen to draw on
  await tick(5);
  assert.equal(lost, 1);
  assert.equal(hud.overlay.getRecording(), null);
  hud.overlay.destroy();
});

test('overlay-marks: recording helpers clean and count', () => {
  assert.equal(cleanRecording(null), null);
  assert.equal(cleanRecording({ since: -1 }), null);
  assert.deepEqual(cleanRecording({ since: 10, steps: 3.5 }), { since: 10, steps: 0 });
  assert.deepEqual(recordingForHud({ since: 1000, steps: 4 }, 3500), { elapsed_ms: 2500, steps: 4 });
  assert.deepEqual(recordingForHud({ since: 5000, steps: 1 }, 1000), { elapsed_ms: 0, steps: 1 });
  assert.equal(recordingForHud(null), null);
});
