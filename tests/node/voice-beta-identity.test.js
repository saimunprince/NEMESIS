'use strict';
// People in the voice manager: the rules switch and the speaker switch sent to the engine, the
// answer to the engine's question before a tool call, and one enrolment recording.
// The engine is a stand-in: `_request` is replaced, nothing is started.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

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

  const { mgr, sent } = manager(t, { reply: { status: 200, data: { ok: true, enabled: true } } });
  assert.deepEqual(await mgr.setIdentityGate({ enabled: 1, mode: 'anything else' }), { ok: true, enabled: true });
  assert.deepEqual(sent, [{ method: 'POST', route: '/beta/identity', body: { enabled: true, mode: 'log' } }]);
  assert.deepEqual(await mgr.setIdentityGate({ enabled: false }), { ok: true, enabled: true });
  assert.deepEqual(sent[1].body, { enabled: false, mode: 'log' });
});

test('an engine that refuses or cannot be reached is reported, not thrown', async (t) => {
  const refused = manager(t, { reply: { status: 400, data: { ok: false, code: 'bad_request' } } });
  assert.deepEqual(await refused.mgr.setIdentityGate({ enabled: true, mode: 'log' }), { ok: false, code: 'bad_request' });
  const down = manager(t, { reply: Object.assign(new Error('gone'), { code: 'engine_unreachable' }) });
  assert.deepEqual(await down.mgr.setIdentityGate({ enabled: true, mode: 'log' }), { ok: false, code: 'engine_unreachable' });
  assert.deepEqual(await down.mgr.setSpeakerPrints(true), { ok: false, code: 'engine_unreachable' });
});

test('the question before a tool call: the app decides, and only clean fields reach it', async (t) => {
  const { mgr, sent } = manager(t);
  mgr._identityGate = { enabled: true, mode: 'enforce' };
  const asked = [];
  mgr.onIdentityAsk = (ask) => { asked.push(ask); return { effect: 'confirm', mode: 'enforce' }; };

  await mgr._answerIdentity({ event: 'identity_ask', id: 'q1', action: 'delete_files', channel: 'typed', tool: 'PowerShell', command: 'rm secret' });
  assert.deepEqual(asked, [{ action: 'delete_files', channel: 'typed', tool: 'PowerShell' }]);
  assert.deepEqual(sent, [{ method: 'POST', route: '/beta/identity/answer', body: { id: 'q1', effect: 'confirm', mode: 'enforce' } }]);

  // Anything that is not "typed" is the voice channel; over-long fields are cut.
  await mgr._answerIdentity({ id: 'q2', action: 'a'.repeat(200), channel: 'phone', tool: 't'.repeat(300) });
  assert.equal(asked[1].channel, 'voice');
  assert.ok(asked[1].action.length <= 40 && asked[1].tool.length <= 80);
});

test('no answer from the app means deny, and a question without an id is dropped', async (t) => {
  const { mgr, sent } = manager(t);
  mgr._identityGate = { enabled: true, mode: 'enforce' };

  await mgr._answerIdentity({ id: 'q1', action: 'everyday', channel: 'voice', tool: 'Read' });
  assert.deepEqual(sent[0].body, { id: 'q1', effect: 'deny', mode: 'enforce' }, 'nobody to ask');

  mgr.onIdentityAsk = () => { throw new Error('service closed'); };
  await mgr._answerIdentity({ id: 'q2', action: 'everyday', channel: 'voice', tool: 'Read' });
  assert.deepEqual(sent[1].body, { id: 'q2', effect: 'deny', mode: 'enforce' });

  mgr.onIdentityAsk = () => ({ effect: 5 });
  await mgr._answerIdentity({ id: 'q3', action: 'everyday', channel: 'voice', tool: 'Read' });
  assert.deepEqual(sent[2].body, { id: 'q3', effect: 'deny', mode: 'enforce' }, 'a malformed answer is not passed on');

  // The stage the app answers with is normalised: anything but "enforce" is "log".
  mgr.onIdentityAsk = () => ({ effect: 'allow', mode: 'whatever' });
  await mgr._answerIdentity({ id: 'q4', action: 'everyday', channel: 'voice', tool: 'Read' });
  assert.deepEqual(sent[3].body, { id: 'q4', effect: 'allow', mode: 'log' });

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
