'use strict';
// People in the voice manager: the rules switch and the speaker switch sent to the engine (with the
// start stage and the retries until the engine confirms), the answer to the engine's question before a
// tool call, every speaker event handed to the identity service, a new engine run told to main, quick
// commands asked in main (with the engine's open and closing notes), and one enrolment recording.
// The engine is a stand-in: `_request` is replaced, nothing is started.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');
const { identityAsk, identityGateOf, voiceEvidence, quickContext, stretchPair } = require('../../electron/services/voice-beta/identity');
const { createQuickGate, quickKind } = require('../../electron/services/voice-beta/identity-quick');

function manager(t, { running = true, reply } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-vb-identity-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => 'g-test' });
  const sent = [];
  mgr._request = async (method, route, body) => {
    sent.push({ method, route, body });
    const answer = typeof reply === 'function' ? reply(route, body) : reply;
    if (answer instanceof Error) throw answer;
    return answer || { status: 200, data: { ok: true } };
  };
  if (running) { mgr.child = { pid: 1 }; mgr.port = 5999; }
  return { mgr, sent };
}

test('the rules switch is kept while no engine runs and sent in the right shape when one does', async (t) => {
  const stopped = manager(t, { running: false });
  assert.deepEqual(await stopped.mgr.setIdentityGate({ enabled: true, mode: 'enforce' }), { ok: false, code: 'engine_stopped' });
  assert.deepEqual(stopped.sent, []);
  assert.deepEqual(stopped.mgr._identityGate, { enabled: true, mode: 'enforce' }, 'kept for the next engine start');
  assert.equal(stopped.mgr.identityStartStage(), 'enforce', 'and the next engine starts in it');

  const { mgr, sent } = manager(t, { reply: (route, body) => ({ status: 200, data: { ok: true, enabled: body.enabled, mode: body.mode } }) });
  assert.deepEqual(await mgr.setIdentityGate({ enabled: 1, mode: 'anything else' }), { ok: true, enabled: true, mode: 'log' });
  assert.deepEqual(sent, [{ method: 'POST', route: '/beta/identity', body: { enabled: true, mode: 'log' } }]);
  assert.deepEqual(await mgr.setIdentityGate({ enabled: false }), { ok: true, enabled: false, mode: 'log' });
  assert.deepEqual(sent[1].body, { enabled: false, mode: 'log' });
  assert.deepEqual(mgr.getStatus().identityGate, { enabled: false, mode: 'log', confirmed: true, failing: false, attempts: 1 });
});

test('an engine that refuses or cannot be reached is reported, not thrown', async (t) => {
  const refused = manager(t, { reply: { status: 400, data: { ok: false, code: 'bad_request' } } });
  assert.deepEqual(await refused.mgr.setIdentityGate({ enabled: true, mode: 'log' }), { ok: false, code: 'bad_request' });
  refused.mgr._stopIdentityRetry();
  const down = manager(t, { reply: Object.assign(new Error('gone'), { code: 'engine_unreachable' }) });
  assert.deepEqual(await down.mgr.setIdentityGate({ enabled: true, mode: 'log' }), { ok: false, code: 'engine_unreachable' });
  down.mgr._stopIdentityRetry();
  assert.deepEqual(await down.mgr.setSpeakerPrints(true), { ok: false, code: 'engine_unreachable' });
});

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

test('voice-07: the stage is pushed again with backoff until the engine confirms it', async (t) => {
  let calls = 0;
  // The first two pushes fail (engine busy), the third is answered with the stage it holds.
  const { mgr, sent } = manager(t, { reply: (route, body) => (++calls < 3 ? Object.assign(new Error('busy'), { code: 'engine_unreachable' }) : { status: 200, data: { ok: true, enabled: body.enabled, mode: body.mode } }) });
  t.after(() => mgr._stopIdentityRetry());
  mgr._identityRetryMs = 5;
  assert.deepEqual(await mgr.setIdentityGate({ enabled: true, mode: 'enforce' }), { ok: false, code: 'engine_unreachable' });
  assert.equal(mgr.getStatus().identityGate.confirmed, false);
  for (let i = 0; i < 40 && !mgr.getStatus().identityGate.confirmed; i += 1) await tick(5);
  assert.equal(sent.length, 3);
  assert.ok(sent.every((s) => s.route === '/beta/identity' && s.body.enabled === true && s.body.mode === 'enforce'));
  assert.deepEqual(mgr.getStatus().identityGate, { enabled: true, mode: 'enforce', confirmed: true, failing: false, attempts: 3 });
});

test('voice-07: an engine that answers ok but holds another stage is not confirmed, and the status says so while enforcing', async (t) => {
  // The engine answers but keeps the rules off: the push is not taken as done.
  const { mgr, sent } = manager(t, { reply: { status: 200, data: { ok: true, enabled: false, mode: 'log' } } });
  t.after(() => mgr._stopIdentityRetry());
  mgr._identityRetryMs = 2;
  const warned = [];
  t.mock.method(console, 'warn', (...a) => warned.push(a.join(' ')));
  await mgr.setIdentityGate({ enabled: true, mode: 'enforce' });
  for (let i = 0; i < 60 && sent.length < 4; i += 1) await tick(5);
  const st = mgr.getStatus().identityGate;
  assert.equal(st.confirmed, false);
  assert.equal(st.failing, true);
  assert.ok(sent.length >= 3);
  assert.ok(warned.some((w) => /not confirmed the enforced rules/.test(w)));
  // A new wish stops the old retries; an engine that went away is not retried (the next one starts in the stage).
  const before = sent.length;
  mgr.child = null;
  await tick(30);
  assert.ok(sent.length - before <= 1);
});

test('voice-07: a new engine starts in the stage of the identity service (off when there is none)', async (t) => {
  const { mgr } = manager(t, { running: false });
  assert.equal(mgr.identityStartStage(), 'off', 'nothing known: off, as before People');
  mgr.identityGateSource = () => ({ enabled: true, mode: 'enforce' });
  assert.equal(mgr.identityStartStage(), 'enforce');
  assert.deepEqual(mgr._identityGate, { enabled: true, mode: 'enforce' });
  mgr.identityGateSource = () => ({ enabled: true, mode: 'log' });
  assert.equal(mgr.identityStartStage(), 'log');
  mgr.identityGateSource = () => ({ enabled: false, mode: 'enforce' });
  assert.equal(mgr.identityStartStage(), 'off');
  // A source that breaks keeps the last stage known: never off by accident.
  mgr._identityGate = { enabled: true, mode: 'enforce' };
  mgr.identityGateSource = () => { throw new Error('store closed'); };
  assert.equal(mgr.identityStartStage(), 'enforce');
});

test('voice-07: the spawn hands the engine its start stage in the environment', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../electron/services/voice-beta-manager.js'), 'utf8');
  assert.match(src, /env\.JARVIS_IDENTITY_GATE = this\.identityStartStage\(\);/);
  assert.match(src, /if \(this\._identityGate\) void this\._syncIdentityGate\(\);/, 'pushed again (and retried) once the engine is ready');
});

test('identityGateOf: gateState first (a broken store answers enforce there), then the older questions, else off', () => {
  assert.deepEqual(identityGateOf({ gateState: () => ({ enabled: true, mode: 'enforce' }), isEnabled: () => false }), { enabled: true, mode: 'enforce' });
  assert.deepEqual(identityGateOf({ isEnabled: () => true, policyMode: () => 'enforce' }), { enabled: true, mode: 'enforce' });
  assert.deepEqual(identityGateOf({ isEnabled: () => true, policyMode: () => 'log' }), { enabled: true, mode: 'log' });
  assert.deepEqual(identityGateOf(null), { enabled: false, mode: 'log' });
  assert.deepEqual(identityGateOf({ gateState: () => { throw new Error('x'); }, isEnabled: () => false }), { enabled: false, mode: 'log' });
});

test('the question before a tool call: the app decides, and only clean fields of the shared interface reach it', async (t) => {
  const { mgr, sent } = manager(t);
  mgr._identityGate = { enabled: true, mode: 'enforce' };
  const asked = [];
  mgr.onIdentityAsk = (ask) => { asked.push(ask); return { effect: 'confirm', mode: 'enforce', reason: 'role_denies', who: 'p_owner' }; };

  await mgr._answerIdentity({ event: 'identity_ask', id: 'q1', action: 'delete_files', actions: ['run_command', 'delete_files'], channel: 'typed', origin: 'typed', tool: 'PowerShell', stretches: [1, 2], who: 'x', command: 'rm secret' });
  assert.deepEqual(asked, [{ action: 'delete_files', actions: ['run_command', 'delete_files'], channel: 'typed', origin: 'typed', tool: 'PowerShell', stretches: null, who: '' }]);
  assert.deepEqual(sent, [{ method: 'POST', route: '/beta/identity/answer', body: { id: 'q1', effect: 'confirm', mode: 'enforce', reason: 'role_denies', who: 'p_owner' } }]);

  // Anything that is not "typed" is the voice channel; over-long fields are cut; an older engine (no actions, no origin) still works.
  await mgr._answerIdentity({ id: 'q2', action: 'a'.repeat(200), channel: 'phone', tool: 't'.repeat(300) });
  assert.equal(asked[1].channel, 'voice');
  assert.equal(asked[1].origin, 'spoken');
  assert.ok(asked[1].action.length <= 40 && asked[1].tool.length <= 80);
  assert.deepEqual(asked[1].actions, [asked[1].action]);
  assert.equal(asked[1].stretches, null);

  // A spoken request keeps its stretches; a scheduled one its who.
  await mgr._answerIdentity({ id: 'q3', action: 'everyday', channel: 'voice', origin: 'spoken', tool: 'Read', stretches: [4, 9] });
  assert.deepEqual(asked[2].stretches, [4, 9]);
  await mgr._answerIdentity({ id: 'q4', action: 'everyday', channel: 'voice', origin: 'scheduled', tool: 'Read', stretches: [4, 9], who: 'p_mitu' });
  assert.deepEqual([asked[3].origin, asked[3].stretches, asked[3].who], ['scheduled', null, 'p_mitu']);
  for (const bad of [[9, 4], [-1, 2], [1.5, 2], [1], '1-2', null]) {
    await mgr._answerIdentity({ id: 'qb', action: 'everyday', origin: 'spoken', stretches: bad });
    assert.equal(asked.at(-1).stretches, null, JSON.stringify(bad));
  }
});

test('the answer is awaited (answerToolAsync), with its reason and who', async (t) => {
  const { mgr, sent } = manager(t);
  mgr._identityGate = { enabled: true, mode: 'enforce' };
  mgr.onIdentityAsk = async () => { await tick(5); return { effect: 'deny', mode: 'enforce', reason: 'speaker_unclear', who: '' }; };
  await mgr._answerIdentity({ id: 'q1', action: 'payments', channel: 'voice', origin: 'spoken', tool: 'x', stretches: [3, 3] });
  assert.deepEqual(sent[0].body, { id: 'q1', effect: 'deny', mode: 'enforce', reason: 'speaker_unclear', who: '' });
});

test('no answer from the app means deny, and a question without an id is dropped', async (t) => {
  const { mgr, sent } = manager(t);
  mgr._identityGate = { enabled: true, mode: 'enforce' };

  await mgr._answerIdentity({ id: 'q1', action: 'everyday', channel: 'voice', tool: 'Read' });
  assert.deepEqual(sent[0].body, { id: 'q1', effect: 'deny', mode: 'enforce', reason: 'store_fault', who: '' }, 'nobody to ask');

  mgr.onIdentityAsk = () => { throw new Error('service closed'); };
  await mgr._answerIdentity({ id: 'q2', action: 'everyday', channel: 'voice', tool: 'Read' });
  assert.deepEqual(sent[1].body, { id: 'q2', effect: 'deny', mode: 'enforce', reason: 'store_fault', who: '' });

  mgr.onIdentityAsk = async () => { throw new Error('rejected'); };
  await mgr._answerIdentity({ id: 'q2b', action: 'everyday', channel: 'voice', tool: 'Read' });
  assert.equal(sent[2].body.effect, 'deny');

  mgr.onIdentityAsk = () => ({ effect: 5 });
  await mgr._answerIdentity({ id: 'q3', action: 'everyday', channel: 'voice', tool: 'Read' });
  assert.deepEqual(sent[3].body, { id: 'q3', effect: 'deny', mode: 'enforce', reason: 'store_fault', who: '' }, 'a malformed answer is not passed on');

  mgr.onIdentityAsk = () => ({ effect: 'whatever', mode: 'enforce' });
  await mgr._answerIdentity({ id: 'q3b', action: 'everyday', channel: 'voice', tool: 'Read' });
  assert.equal(sent[4].body.effect, 'deny', 'an effect outside allow/confirm/prove/deny is a deny');

  // The stage the app answers with is normalised: anything but "enforce" is "log".
  mgr.onIdentityAsk = () => ({ effect: 'allow', mode: 'whatever' });
  await mgr._answerIdentity({ id: 'q4', action: 'everyday', channel: 'voice', tool: 'Read' });
  assert.deepEqual(sent[5].body, { id: 'q4', effect: 'allow', mode: 'log', reason: '', who: '' });

  const before = sent.length;
  await mgr._answerIdentity({ action: 'everyday' });
  await mgr._answerIdentity({ id: '', action: 'everyday' });
  assert.equal(sent.length, before);
});

test('an engine that stopped while the answer was on its way does not throw', async (t) => {
  const { mgr } = manager(t, { reply: new Error('socket closed') });
  mgr.onIdentityAsk = () => ({ effect: 'allow', mode: 'log' });
  await assert.doesNotReject(mgr._answerIdentity({ id: 'q1', action: 'everyday', channel: 'voice', tool: 'Read' }));
});

test('CORE-01: every speaker event reaches observeVoice, printed or not, with all its fields', () => {
  assert.deepEqual(voiceEvidence({ event: 'speaker', seq: 7, ok: false, printed: false, probes: [], model: { name: 'campplus', version: '1' }, secs: 0.6, over_jarvis: false, reason: 'too_short', mixed: false }),
    { seq: 7, probes: [], model: { name: 'campplus', version: '1' }, overJarvis: false, printed: false, reason: 'too_short', mixed: false });
  assert.deepEqual(voiceEvidence({ seq: 8, printed: true, probes: [[0.1]], model: { name: 'm', version: '2' }, over_jarvis: true, reason: '', mixed: true }),
    { seq: 8, probes: [[0.1]], model: { name: 'm', version: '2' }, overJarvis: true, printed: true, reason: '', mixed: true });
  // An older engine: `ok` and a model name only.
  assert.deepEqual(voiceEvidence({ ok: true, probes: [[1]], model: 'campplus' }), { seq: null, probes: [[1]], model: { name: 'campplus', version: '' }, overJarvis: false, printed: true, reason: '', mixed: false });
  assert.deepEqual(voiceEvidence({ ok: false, reason: 'too_quiet' }).printed, false);

  // main.js hands every event on (it used to drop the unprinted ones) and asks the waiting answer.
  const main = fs.readFileSync(path.join(__dirname, '../../electron/main.js'), 'utf8');
  const line = main.split(/\r?\n/).find((l) => l.includes('services.voiceBeta.onSpeaker ='));
  assert.ok(line && line.includes('identityGlue.voiceEvidence(message)') && !/ok === true/.test(line), line);
  assert.match(main, /services\.voiceBeta\.onIdentityAsk = \(ask\) => \(typeof services\.identity\.answerToolAsync === 'function'/);
  assert.match(main, /services\.voiceBeta\.identityGateSource = \(\) => identityGlue\.identityGateOf\(services\.identity\)/);
});

test('identityAsk / quickContext / stretchPair keep only the shared fields', () => {
  assert.deepEqual(identityAsk({ action: 'everyday', channel: 'voice', origin: 'nonsense', stretches: [1, 1] }).origin, 'spoken');
  assert.deepEqual(quickContext({ origin: 'spoken', stretches: [2, 5], extra: 1, call: 'c1' }), { origin: 'spoken', stretches: [2, 5], call: 'c1' });
  assert.deepEqual(quickContext({ origin: 'typed', stretches: [2, 5] }), { origin: 'typed', stretches: null, call: '' });
  assert.deepEqual(quickContext({ done: true, call: 'c1', origin: 'spoken', stretches: [1, 1] }), { done: true, call: 'c1' });
  assert.equal(stretchPair([Number.MAX_SAFE_INTEGER + 1, Number.MAX_SAFE_INTEGER + 2]), null);
});

// ── A new engine run (review: voiceEngineStarted was never called) ──────────

test('a new engine run is told to main before its output is read, and the hook never breaks a start', (t) => {
  const { mgr } = manager(t, { running: false });
  assert.doesNotThrow(() => mgr._identityEngineStarts(), 'no hook set: nothing happens');
  let told = 0;
  mgr.onEngineStart = () => { told += 1; };
  mgr._identityEngineStarts();
  assert.equal(told, 1);
  t.mock.method(console, 'warn', () => {});
  mgr.onEngineStart = () => { throw new Error('service closed'); };
  assert.doesNotThrow(() => mgr._identityEngineStarts());

  // In the spawn: right where the start stage is put into the environment, before spawn() and the stdout reader.
  const src = fs.readFileSync(path.join(__dirname, '../../electron/services/voice-beta-manager.js'), 'utf8');
  const at = src.indexOf('this._identityEngineStarts();');
  assert.ok(at > src.indexOf('env.JARVIS_IDENTITY_GATE = this.identityStartStage();'), 'after the start stage');
  assert.ok(at < src.indexOf('child = spawn(runtime.python'), 'before the engine is spawned');
  assert.ok(at < src.indexOf("readline.createInterface({ input: child.stdout })"), 'before its output is read');

  // main.js: the hook tells the identity service and forgets an open quick note.
  const main = fs.readFileSync(path.join(__dirname, '../../electron/main.js'), 'utf8');
  assert.match(main, /services\.voiceBeta\.onEngineStart = \(\) => \{[\s\S]{0,200}services\.identity\?\.voiceEngineStarted\?\.\(\)[\s\S]{0,200}services\.quickGate\.reset\(\);/);
});

test('D1: after the new-run hook, a stretch number of the old run no longer judges the new run\'s request', () => {
  const { createFusion } = require('../../electron/services/identity/fusion');
  let now = 1000;
  const fusion = createFusion({ now: () => now });
  const identity = { voiceEngineStarted: () => fusion.newRun() };
  // Old run: stretch 1 was the Owner.
  fusion.observeVoice({ seq: 1, verdict: 'recognized', profileId: 'p_owner', printed: true, mixed: false });
  assert.equal(fusion.judgeTurn(1, 1).profileId, 'p_owner', 'the old run itself');
  // The engine idles out and is started again a minute later; main's hook runs (as main.js wires it).
  now += 60 * 1000;
  const mgr = new VoiceBetaManager({ userDataDir: os.tmpdir(), getAppGeminiKey: () => 'g' });
  mgr.onEngineStart = () => identity.voiceEngineStarted();
  mgr._identityEngineStarts();
  // A guest's first line in the new run is (1, 1), asked before that stretch's print arrived.
  const judged = fusion.judgeTurn(1, 1);
  assert.equal(judged.profileId, null);
  assert.deepEqual(judged.missing, [1], 'not heard yet in this run: the service waits, then nobody');
});

test('identity_quick from the engine reaches main, from the current engine only', async (t) => {
  const src = fs.readFileSync(path.join(__dirname, '../../electron/services/voice-beta-manager.js'), 'utf8');
  assert.match(src, /message\.event === 'identity_quick'[\s\S]{0,300}this\.onIdentityQuick\(quickContext\(message\)\)/);
});

// ── Quick commands (voice-14): main asks the rules before quick:run ─────────

function service({ stage = { enabled: true, mode: 'enforce' }, answer = { effect: 'allow', mode: 'enforce', reason: '', who: '' }, async = true } = {}) {
  const asked = [];
  const svc = {
    gateState: () => stage,
    answerTool: (ask) => { asked.push(['sync', ask]); return typeof answer === 'function' ? answer(ask) : answer; },
  };
  if (async) svc.answerToolAsync = async (ask) => { asked.push(['async', ask]); return typeof answer === 'function' ? answer(ask) : answer; };
  return { svc, asked };
}

test('quick commands: People off asks nothing and lets everything run', async () => {
  const { svc, asked } = service({ stage: { enabled: false, mode: 'log' } });
  const gate = createQuickGate({ getService: () => svc });
  assert.deepEqual(await gate.check({ action: 'open_site', id: 'gmail' }), { ok: true });
  assert.deepEqual(asked, []);
  assert.deepEqual(await createQuickGate({ getService: () => null }).check({ action: 'key', id: 'mute' }), { ok: true });
});

test('quick commands: a spoken one is judged by the stretches behind its line, with the kind that fits it', async () => {
  const { svc, asked } = service({ answer: (ask) => (ask.action === 'personal_accounts' ? { effect: 'deny', mode: 'enforce', reason: 'speaker_unclear', who: '' } : { effect: 'allow', mode: 'enforce', reason: '', who: 'p1' }) });
  const gate = createQuickGate({ getService: () => svc });
  gate.note({ origin: 'spoken', stretches: [12, 13] });
  assert.deepEqual(await gate.check({ action: 'key', id: 'volume_up' }), { ok: true });
  assert.deepEqual(asked[0], ['async', { action: 'everyday', actions: ['everyday'], channel: 'voice', origin: 'spoken', tool: 'quick_command:key:volume_up', stretches: [12, 13], who: '' }]);
  gate.note({ origin: 'spoken', stretches: [14, 14] });
  assert.deepEqual(await gate.check({ action: 'open_site', id: 'gmail' }), { ok: false, code: 'speaker_unclear' });
  assert.equal(asked[1][1].action, 'personal_accounts');
});

test('quick commands: with no note from the engine the person at the screen is asked (typed)', async () => {
  const { svc, asked } = service();
  const gate = createQuickGate({ getService: () => svc });
  assert.deepEqual(await gate.check({ action: 'open_app', id: 'notepad' }), { ok: true });
  assert.deepEqual([asked[0][1].channel, asked[0][1].origin, asked[0][1].stretches], ['typed', 'typed', null]);
  // A note is used once, and an old one is not used at all.
  let clock = 1000;
  const g2 = createQuickGate({ getService: () => svc, now: () => clock });
  g2.note({ origin: 'spoken', stretches: [1, 1] });
  clock += 60 * 1000;
  await g2.check({ action: 'key', id: 'mute' });
  assert.equal(asked[1][1].origin, 'typed');
});

test('quick commands: during a live conversation a late note is waited for briefly', async () => {
  const { svc, asked } = service();
  const gate = createQuickGate({ getService: () => svc, isTalking: () => true, sleep: (ms) => tick(ms) });
  const checking = gate.check({ action: 'key', id: 'mute' });
  setTimeout(() => gate.note({ origin: 'spoken', stretches: [5, 6] }), 20);
  assert.deepEqual(await checking, { ok: true });
  assert.deepEqual(asked[0][1].stretches, [5, 6]);
});

test('quick commands: a spoken line that was no quick command leaves nothing for a command typed after it', async () => {
  // Review: the Owner says a short line that is not a quick command; 3 s later a guest types "open gmail".
  let clock = 0;
  const { svc, asked } = service({ answer: (ask) => (ask.origin === 'spoken' && ask.stretches ? { effect: 'allow', mode: 'enforce', reason: '', who: 'p_owner' } : { effect: 'deny', mode: 'enforce', reason: 'role_denies', who: '' }) });
  const gate = createQuickGate({ getService: () => svc, isTalking: () => true, now: () => clock, sleep: async (ms) => { clock += ms; } });
  gate.note(quickContext({ origin: 'spoken', stretches: [4, 5], call: 'c1' }));
  gate.note(quickContext({ done: true, call: 'c1' })); // the page answered NOT_QUICK
  clock += 3000;
  assert.deepEqual(await gate.check({ action: 'open_site', id: 'gmail' }), { ok: false, code: 'not_allowed' });
  assert.deepEqual([asked[0][1].origin, asked[0][1].stretches], ['typed', null], 'judged as the person at the screen');

  // A closing note of another call leaves the open one alone; an older engine (no ids) closes whatever is open.
  gate.note(quickContext({ origin: 'spoken', stretches: [6, 6], call: 'c2' }));
  gate.note(quickContext({ done: true, call: 'c1' }));
  assert.deepEqual(await gate.check({ action: 'key', id: 'mute' }), { ok: true });
  assert.deepEqual(asked[1][1].stretches, [6, 6]);
  gate.note({ origin: 'spoken', stretches: [7, 7] });
  gate.note({ done: true });
  await gate.check({ action: 'key', id: 'mute' });
  assert.equal(asked[2][1].origin, 'typed');

  // A new engine run forgets an open note.
  gate.note(quickContext({ origin: 'spoken', stretches: [1, 1], call: 'c3' }));
  gate.reset();
  await gate.check({ action: 'key', id: 'mute' });
  assert.equal(asked[3][1].origin, 'typed');
});

test('quick commands: refusals while enforcing, nothing refused in the log stage', async () => {
  for (const [answer, code] of [
    [{ effect: 'prove', mode: 'enforce', reason: 'proof_needed' }, 'prove_first'],
    [{ effect: 'deny', mode: 'enforce', reason: 'role_denies' }, 'not_allowed'],
    [{ effect: 'confirm', mode: 'enforce', reason: '' }, 'confirm_needed'],
    [{ effect: 'deny', mode: 'enforce', reason: 'store_fault' }, 'store_fault'],
    [{ effect: 'deny', mode: 'log', reason: 'role_denies' }, 'not_allowed'], // the stage read says enforce: it binds
  ]) {
    const { svc } = service({ answer });
    assert.deepEqual(await createQuickGate({ getService: () => svc }).check({ action: 'key', id: 'mute' }), { ok: false, code }, JSON.stringify(answer));
  }
  const { svc, asked } = service({ stage: { enabled: true, mode: 'log' }, answer: { effect: 'deny', mode: 'log', reason: 'role_denies' } });
  assert.deepEqual(await createQuickGate({ getService: () => svc }).check({ action: 'key', id: 'mute' }), { ok: true });
  assert.equal(asked.length, 1, 'still asked, so the log stage records it');
});

test('quick commands: a service that breaks refuses only while enforcing; answerTool is used when there is no async one', async () => {
  const broken = { gateState: () => ({ enabled: true, mode: 'enforce' }), answerToolAsync: async () => { throw new Error('x'); } };
  const quiet = { warn: () => {} };
  assert.deepEqual(await createQuickGate({ getService: () => broken, log: quiet }).check({ action: 'key', id: 'mute' }), { ok: false, code: 'store_fault' });
  const brokenLog = { gateState: () => ({ enabled: true, mode: 'log' }), answerTool: () => { throw new Error('x'); } };
  assert.deepEqual(await createQuickGate({ getService: () => brokenLog, log: quiet }).check({ action: 'key', id: 'mute' }), { ok: true });
  const { svc, asked } = service({ async: false });
  await createQuickGate({ getService: () => svc }).check({ action: 'key', id: 'mute' });
  assert.equal(asked[0][0], 'sync');
  assert.equal(quickKind({ action: 'open_site', id: 'youtube' }), 'everyday');
  assert.equal(quickKind({ action: 'open_site', id: 'whatsapp' }), 'personal_accounts');
});

test('quick:run in main asks the quick gate before it runs anything', () => {
  const main = fs.readFileSync(path.join(__dirname, '../../electron/main.js'), 'utf8');
  assert.match(main, /handle\('quick:run', async \(arg\) => \{[\s\S]{0,400}await services\.quickGate\.check\(input\)[\s\S]{0,200}services\.quickActions\.run\(input\) : \{ ok: false, code: may\.code \}/);
  assert.match(main, /services\.voiceBeta\.onIdentityQuick = \(context\) => services\.quickGate\.note\(context\);/);
});

test('the speaker switch: kept while stopped, the engine answer passed on in plain fields', async (t) => {
  const stopped = manager(t, { running: false });
  assert.deepEqual(await stopped.mgr.setSpeakerPrints(true), { ok: false, code: 'engine_stopped' });
  assert.equal(stopped.mgr._speakerWanted, true);

  const { mgr, sent } = manager(t, { reply: { status: 200, data: { ok: true, enabled: true, available: true, model: 'campplus', extra: { nested: 1 } } } });
  assert.deepEqual(await mgr.setSpeakerPrints('yes'), { ok: true, enabled: true, available: true, model: 'campplus' });
  assert.deepEqual(sent, [{ method: 'POST', route: '/beta/speaker', body: { enabled: true } }]);
  await mgr.setSpeakerPrints(0);
  assert.deepEqual(sent[1].body, { enabled: false });
});

test('one enrolment recording: bad input is refused before anything is started', async (t) => {
  const { mgr, sent } = manager(t);
  let started = 0;
  mgr._ensureEngine = async () => { started += 1; };
  for (const bad of [undefined, {}, { pcm: '', sampleRate: 16000 }, { pcm: 5, sampleRate: 16000 }, { pcm: 'AAAA', sampleRate: '16000' }, { pcm: 'AAAA', sampleRate: 16000.5 }, { pcm: 'A'.repeat(1_400_001), sampleRate: 16000 }]) {
    assert.deepEqual(await mgr.speakerPrint(bad), { ok: false, code: 'bad_request' });
  }
  assert.equal(started, 0);
  assert.deepEqual(sent, []);
});

test('one enrolment recording: the print comes back, and each way it can fail has its own code', async (t) => {
  const answers = {
    '/beta/speaker': { status: 200, data: { ok: true, enabled: true, available: true, model: 'campplus' } },
    '/beta/speaker/embed': { status: 200, data: { ok: true, probes: [[0.1, 0.2]], model: 'campplus', quality: { secs: 4 } } },
  };
  const { mgr, sent } = manager(t, { reply: (route) => answers[route] });
  mgr._ensureEngine = async () => {};
  mgr._cancelIdleStop = () => {};
  let idled = 0;
  mgr._idleAfterVisual = () => { idled += 1; };

  assert.deepEqual(await mgr.speakerPrint({ pcm: 'AAAA', sampleRate: 16000 }), { ok: true, probes: [[0.1, 0.2]], model: 'campplus', quality: { secs: 4 } });
  assert.deepEqual(sent.map((s) => s.route), ['/beta/speaker', '/beta/speaker/embed']);
  assert.deepEqual(sent[1].body, { pcm: 'AAAA', sample_rate: 16000 });
  assert.equal(mgr._speakerWanted, true);

  answers['/beta/speaker/embed'] = { status: 200, data: { ok: false, reason: 'too_quiet', quality: { secs: 3 } } };
  assert.deepEqual(await mgr.speakerPrint({ pcm: 'AAAA', sampleRate: 16000 }), { ok: false, code: 'too_quiet', quality: { secs: 3 } });

  answers['/beta/speaker/embed'] = { status: 413, data: { code: 'too_large' } };
  assert.deepEqual(await mgr.speakerPrint({ pcm: 'AAAA', sampleRate: 16000 }), { ok: false, code: 'too_large' });

  answers['/beta/speaker'] = { status: 200, data: { ok: true, enabled: true, available: false, model: '' } };
  assert.deepEqual(await mgr.speakerPrint({ pcm: 'AAAA', sampleRate: 16000 }), { ok: false, code: 'no_model' });

  mgr._ensureEngine = async () => { throw Object.assign(new Error('no python'), { code: 'no_runtime' }); };
  assert.deepEqual(await mgr.speakerPrint({ pcm: 'AAAA', sampleRate: 16000 }), { ok: false, code: 'no_runtime' });
  assert.equal(idled, 5, 'the engine is let go to idle after every attempt');
});
