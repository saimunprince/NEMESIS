'use strict';
// R3-AI-8 (round 4): an ordinary Stop also answers the questions the APP itself asks (askUser: an email
// to send, an event to add, a Chrome click, a pin write) with no, closes their banners at once, and keeps
// a call of the stopped turn that has not started from starting. Only the stopped turn's questions: a
// work desk's, another turn's and a later turn's stay open. A late or stale Approve is never a yes.
// Stand-ins only: no engine, no window, no Chrome.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

require('./_ipc-electron-stub');

const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');
const turnStops = require('../../electron/services/turn-stops');

const tick = () => new Promise((resolve) => setImmediate(resolve));

function rig(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-r4stop-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mgr = new VoiceBetaManager({ userDataDir: dir });
  const sent = [];
  const posted = [];
  mgr.mainWindow = { isDestroyed: () => false, isFocused: () => true, flashFrame: () => {}, webContents: { send: (ch, p) => sent.push([ch, p]) } };
  mgr._request = async (method, route, body) => { posted.push([route, body]); return { status: 200, data: { ok: true, delivered: true } }; };
  const opened = () => sent.filter(([ch]) => ch === 'voice-beta:approve').map(([, p]) => p);
  const closed = () => sent.filter(([ch]) => ch === 'voice-beta:approve-closed').map(([, p]) => p.id);
  return { mgr, sent, posted, opened, closed };
}

/** A Chrome stand-in whose every action asks on the banner first, as chrome-control.js does. */
function askingChrome(mgr, ran) {
  mgr._chrome = {
    run: async (action) => {
      const yes = await mgr.askUser({ summary: `Chrome: ${action}?` });
      if (yes) ran.push(action);
      return yes ? { ok: true } : { ok: false, code: 'declined' };
    },
  };
}

test('Stop answers the page turn\'s open app question with no, closes its banner, and a later Approve is not a yes', async (t) => {
  const { mgr, opened, closed } = rig(t);
  const asked = mgr.askUser({ summary: 'Send the email to Rahim?' });
  const [ask] = opened();
  assert.ok(ask && ask.id);
  assert.deepEqual(mgr.stopPageTurn({ phase: 'stop' }), { ok: true, declined: 1 });
  assert.equal(await asked, false);
  assert.deepEqual(closed(), [ask.id]);
  const late = await mgr.answerApproval({ id: ask.id, approved: true });
  assert.equal(late.ok, false);
  assert.equal(late.code, 'unknown_approval');
});

test('Stop twice is safe: the second one has nothing left to answer', async (t) => {
  const { mgr } = rig(t);
  const asked = mgr.askUser({ summary: 'Add the event?' });
  assert.equal(mgr.stopPageTurn({ phase: 'stop' }).declined, 1);
  assert.deepEqual(mgr.stopPageTurn({ phase: 'stop' }), { ok: true, declined: 0 });
  assert.equal(await asked, false);
});

test('a question asked by a stopped page call that was still on its way is answered no without a banner; after it settled, questions show again', async (t) => {
  const { mgr, opened } = rig(t);
  mgr.stopPageTurn({ phase: 'stop' });
  assert.equal(await mgr.askUser({ summary: 'Send the email to Rahim?' }), false);
  assert.equal(opened().length, 0);
  assert.deepEqual(mgr.stopPageTurn({ phase: 'settled' }), { ok: true, declined: 0 });
  const next = mgr.askUser({ summary: 'Send the other email?' });
  assert.equal(opened().length, 1);
  await mgr.answerApproval({ id: opened()[0].id, approved: true });
  assert.equal(await next, true);
});

test('a page stop that is never followed by "settled" ends by itself, so later questions are asked again', async (t) => {
  const { mgr, opened } = rig(t);
  let now = 1000;
  mgr._turnStops = turnStops.createTurnStops({ now: () => now });
  mgr.stopPageTurn({ phase: 'stop' });
  assert.equal(await mgr.askUser({ summary: 'Too early?' }), false);
  now += turnStops.PAGE_STOP_MAX_MS + 1;
  void mgr.askUser({ summary: 'Later?' });
  assert.equal(opened().length, 1);
  mgr.declineOpenAsks();
});

test('a page stop leaves a work desk\'s question (asked through an engine call of another turn) open', async (t) => {
  const { mgr, opened } = rig(t);
  const ran = [];
  askingChrome(mgr, ran);
  mgr._engineLine({ event: 'chrome', id: 'c1', action: 'click', turn: 'w-desk1' });
  await tick();
  assert.equal(opened().length, 1);
  assert.deepEqual(mgr.stopPageTurn({ phase: 'stop' }), { ok: true, declined: 0 });
  await mgr.answerApproval({ id: opened()[0].id, approved: true });
  await tick();
  assert.deepEqual(ran, ['click']);
});

test('the engine\'s "turn stopped" answers only that turn\'s app questions; another turn\'s stays and can be approved', async (t) => {
  const { mgr, opened, closed, posted } = rig(t);
  const ran = [];
  askingChrome(mgr, ran);
  mgr._engineLine({ event: 'chrome', id: 'c1', action: 'buy', turn: 'v-aaa111' });
  mgr._engineLine({ event: 'chrome', id: 'c2', action: 'open', turn: 'w-bbb222' });
  await tick();
  const [mine, other] = opened();
  mgr._engineLine({ event: 'turn', state: 'stopped', id: 'v-aaa111' });
  await tick(); await tick();
  assert.deepEqual(closed(), [mine.id]);
  assert.deepEqual(posted.filter(([route]) => route === '/chrome/result').map(([, b]) => [b.id, b.result.ok, b.result.code]), [['c1', false, 'declined']]);
  // An Approve pressed on the stale banner after the stop is not a yes.
  assert.equal((await mgr.answerApproval({ id: mine.id, approved: true })).ok, false);
  await mgr.answerApproval({ id: other.id, approved: true });
  await tick(); await tick();
  assert.deepEqual(ran, ['open']);
});

test('a call of the stopped turn that reaches the app after the stop is not started', async (t) => {
  const { mgr, posted, opened } = rig(t);
  const ran = [];
  mgr._chrome = { run: async (action) => { ran.push(action); return { ok: true }; } };
  mgr._webAgent = { run: async (action) => { ran.push(action); return { ok: true }; }, close() {} };
  mgr._engineLine({ event: 'turn', state: 'stopped', id: 'v-aaa111' });
  mgr._engineLine({ event: 'chrome', id: 'c9', action: 'click', turn: 'v-aaa111' });
  mgr._engineLine({ event: 'browser', id: 'b9', action: 'open', turn: 'v-aaa111' });
  mgr._engineLine({ event: 'memory', id: 'm9', action: 'remember', args: { text: 'x' }, turn: 'v-aaa111' });
  await tick(); await tick();
  assert.deepEqual(ran, []);
  assert.deepEqual(posted.map(([route, b]) => [route, b.id, b.result.ok, b.result.code]).sort(), [
    ['/browser/result', 'b9', false, 'stopped'], ['/chrome/result', 'c9', false, 'stopped'], ['/memory/result', 'm9', false, 'stopped'],
  ]);
  assert.equal(opened().length, 0);
  // The next turn has a new id: its calls run.
  mgr._engineLine({ event: 'chrome', id: 'c10', action: 'click', turn: 'v-ccc333' });
  await tick(); await tick();
  assert.deepEqual(ran, ['click']);
});

test('a call of the stopped turn that was already running asks after the stop: answered no, no banner; a call with no turn is asked as before', async (t) => {
  const { mgr, opened } = rig(t);
  const ran = [];
  let go;
  const gate = new Promise((resolve) => { go = resolve; });
  mgr._chrome = {
    run: async (action) => {
      await gate;                                         // still reading the page when the stop arrives
      const yes = await mgr.askUser({ summary: `Chrome: ${action}?` });
      if (yes) ran.push(action);
      return { ok: yes };
    },
  };
  mgr._engineLine({ event: 'chrome', id: 'c1', action: 'buy', turn: 'v-aaa111' });
  mgr._engineLine({ event: 'chrome', id: 'c2', action: 'open' });
  await tick();
  mgr._engineLine({ event: 'turn', state: 'stopped', id: 'v-aaa111' });
  go();
  await tick(); await tick();
  assert.deepEqual(opened().map((a) => a.summary), ['Chrome: open?']);
  assert.deepEqual(ran, []);
  mgr.declineOpenAsks();
});

test('a question asked through an engine call that names no turn is nobody\'s: neither stop answers it', async (t) => {
  const { mgr, opened } = rig(t);
  const ran = [];
  askingChrome(mgr, ran);
  mgr._engineLine({ event: 'chrome', id: 'c1', action: 'open' });
  await tick();
  assert.deepEqual(mgr.stopPageTurn({ phase: 'stop' }), { ok: true, declined: 0 });
  mgr._engineLine({ event: 'turn', state: 'stopped', id: 'v-aaa111' });
  assert.equal(mgr._localAsks.size, 1);
  await mgr.answerApproval({ id: opened()[0].id, approved: true });
  await tick();
  assert.deepEqual(ran, ['open']);
});

test('a write that was already running when the stop arrived finishes and its result is sent back', async (t) => {
  const { mgr, posted } = rig(t);
  const saved = [];
  let go;
  const gate = new Promise((resolve) => { go = resolve; });
  mgr._runMemory = async (action, args) => { await gate; saved.push(args.text); return { ok: true }; };
  mgr._engineLine({ event: 'memory', id: 'm1', action: 'remember', args: { text: 'teal' }, turn: 'v-aaa111' });
  await tick();
  mgr._engineLine({ event: 'turn', state: 'stopped', id: 'v-aaa111' });
  go();
  await tick(); await tick();
  assert.deepEqual(saved, ['teal']);
  assert.deepEqual(posted, [['/memory/result', { id: 'm1', result: { ok: true } }]]);
});

test('the engine\'s own question of the stopped turn leaves the banner at once; another turn\'s stays', async (t) => {
  const { mgr, closed } = rig(t);
  const mine = 'a'.repeat(32);
  const other = 'b'.repeat(32);
  mgr._engineLine({ event: 'approve', id: mine, summary: 'Delete 40 files?', timeout: 60, turn: 'v-aaa111' });
  mgr._engineLine({ event: 'approve', id: other, summary: 'Send the report?', timeout: 60, turn: 'w-bbb222' });
  assert.equal(mgr._approvals.size(), 2);
  mgr._engineLine({ event: 'turn', state: 'stopped', id: 'v-aaa111' });
  assert.deepEqual(closed(), [mine]);
  assert.equal(mgr._approvals.size(), 1);
  // The engine already answered it no; an Approve from the stale banner is not forwarded.
  assert.deepEqual(await mgr.answerApproval({ id: mine, approved: true }), { ok: false, code: 'unknown_approval' });
  assert.equal((await mgr.answerApproval({ id: other, approved: true })).ok, true);
});

test('an Approve that is being checked when the stop arrives is not a yes; one given before the stop stands', async (t) => {
  const { mgr, opened } = rig(t);
  const first = mgr.askUser({ summary: 'Send the email to Rahim?' });
  const id = opened()[0].id;
  // The handler checks the gesture (it asks the engine for the input age) before it answers: the stop lands in between.
  const answering = (async () => { await tick(); return mgr.answerApproval({ id, approved: true }); })();
  mgr.stopPageTurn({ phase: 'stop' });
  assert.equal(await first, false);
  assert.equal((await answering).ok, false);
  mgr.stopPageTurn({ phase: 'settled' });
  const second = mgr.askUser({ summary: 'Add the event?' });
  await mgr.answerApproval({ id: opened()[1].id, approved: true });
  mgr.stopPageTurn({ phase: 'stop' });
  assert.equal(await second, true);
});

test('a turn id that is not one is ignored, and the list of stopped turns stays short', (t) => {
  const { mgr } = rig(t);
  const stops = turnStops.createTurnStops();
  for (const bad of [undefined, null, '', 7, {}, 'a b', 'x'.repeat(41), '<v>']) {
    assert.equal(stops.stop(bad), false);
    assert.equal(stops.isStopped(bad), false);
  }
  for (let i = 0; i < turnStops.MAX_STOPPED + 10; i += 1) stops.stop(`v-${i}`);
  assert.equal(stops.isStopped('v-0'), false);
  assert.equal(stops.isStopped(`v-${turnStops.MAX_STOPPED + 9}`), true);
  assert.doesNotThrow(() => mgr._engineLine({ event: 'turn', state: 'stopped', id: { bad: true } }));
  assert.doesNotThrow(() => mgr._engineLine({ event: 'turn', state: 'started', id: 'v-1' }));
});

test('the page\'s channel reaches the manager, takes only the two phases, and is never held or gated', async () => {
  const { handlers } = require('./_ipc-electron-stub');
  const calls = [];
  const mgr = { isAllowed: () => false, stopPageTurn: (a) => { calls.push(a); return { ok: true, declined: 0 }; } };
  require('../../electron/main/ipc/voice-beta-handlers').registerVoiceBetaHandlers({ getVoiceBetaManager: () => mgr });
  const handler = handlers.get('voice-beta:turn-stop');
  assert.equal(typeof handler, 'function');
  assert.deepEqual(await handler({}, { phase: 'stop' }), { ok: true, declined: 0 });
  assert.deepEqual(await handler({}, { phase: 'settled' }), { ok: true, declined: 0 });
  assert.equal((await handler({}, { phase: 'yes' })).ok, false);
  assert.equal((await handler({}, {})).ok, false);
  assert.deepEqual(calls, [{ phase: 'stop' }, { phase: 'settled' }]);
  assert.ok(require('../../electron/services/held-channels').WHILE_HELD.has('voice-beta:turn-stop'));
  const preload = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'preload.js'), 'utf8');
  assert.ok(preload.includes("'voice-beta:turn-stop',"));
});

test('a call of the stopped turn that was waiting in the app\'s own queue behind another does not start', async (t) => {
  const { mgr, posted } = rig(t);
  const { WebAgent } = require('../../electron/services/web-agent');
  const agent = new WebAgent({ electron: {}, lookup: async () => [] });
  const ran = [];
  let go;
  const gate = new Promise((resolve) => { go = resolve; });
  agent._run = async (action) => { ran.push(action); if (action === 'first') await gate; return { ok: true }; };
  mgr._webAgent = agent;
  mgr._engineLine({ event: 'browser', id: 'b1', action: 'first', turn: 'v-queue1' });
  mgr._engineLine({ event: 'browser', id: 'b2', action: 'second', turn: 'v-queue1' });
  mgr._engineLine({ event: 'browser', id: 'b3', action: 'third', turn: 'v-other2' });
  await tick();
  mgr._engineLine({ event: 'turn', state: 'stopped', id: 'v-queue1' });
  go();
  for (let i = 0; i < 6; i += 1) await tick();
  // The one already running finishes; the one queued behind it never starts; another turn's runs.
  assert.deepEqual(ran, ['first', 'third']);
  assert.deepEqual(posted.map(([, b]) => [b.id, b.result.ok, b.result.code]), [['b1', true, undefined], ['b2', false, 'stopped'], ['b3', true, undefined]]);
});

test('the Jarvis Browser\'s and Chrome control\'s queues check the stop the same way', async () => {
  const stops = turnStops.createTurnStops();
  // A job queued under a turn sees that turn stopped when its place in the queue comes.
  let seen = null;
  const queued = turnStops.inTurn('v-queue9', () => Promise.resolve().then(() => { seen = turnStops.currentStopped(stops); }));
  stops.stop('v-queue9');
  await queued;
  assert.equal(seen, true);
  assert.equal(turnStops.currentStopped(stops), false);
  for (const file of ['browser/automation.js', 'chrome-control.js', 'web-agent.js']) {
    const source = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'services', file), 'utf8');
    assert.match(source, /turnStops\.currentStopped\(\)/, file);
  }
});

test('main\'s own stop of the conversation (the lock, sign-out) answers the page\'s open questions with no; a desk\'s stays', async (t) => {
  const { mgr, opened } = rig(t);
  const ran = [];
  askingChrome(mgr, ran);
  const page = mgr.askUser({ summary: 'Send the email to Rahim?' });
  mgr._engineLine({ event: 'chrome', id: 'c1', action: 'open', turn: 'w-desk1' });
  await tick();
  assert.deepEqual(await mgr.interruptWork(), { ok: true, stopped: false });
  assert.equal(mgr._localAsks.size, 1);      // answered now, not when its time ran out
  assert.equal(await page, false);
  // Unlike the page's own Stop, nothing is held shut afterwards: the next question from a page is asked.
  const next = mgr.askUser({ summary: 'Add the event?' });
  assert.equal(opened().length, 3);
  mgr.declineOpenAsks();
  assert.equal(await next, false);
});
