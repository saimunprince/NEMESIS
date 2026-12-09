// B7 + B8 in voice-beta-manager.js: the user's added speech languages reach the engine, and the meeting
// notes' speech path / summary waiter. Keys are fakes; the engine is a stand-in; nothing leaves the PC.
// Run: node --test tests/node/voice-languages-meeting.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

const KEY = 'AIzaFAKEmain0000000000000000000000000000';

function manager(appKey = KEY) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-b78-'));
  const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => appKey });
  return { mgr, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('speech languages: saved, shown and sent to the engine (both routes)', () => {
  const { mgr, done } = manager();
  try {
    assert.deepEqual(mgr.getConfig().speechLanguages, []);
    assert.equal(mgr.saveConfig({ speechLanguages: ['hi-IN', 'xx-XX'] }).code, 'bad_speech_languages');
    assert.equal(mgr.saveConfig({ speechLanguages: ['hi-IN', 'hi-IN'] }).code, 'bad_speech_languages');
    assert.equal(mgr.saveConfig({ speechLanguages: ['hi-IN', 'ur-PK', 'ar-EG', 'ta-IN'] }).code, 'bad_speech_languages');
    const saved = mgr.saveConfig({ mode: 'custom', provider: 'anthropic', keys: { anthropic: 'sk-ant-test' }, speechLanguages: ['hi-IN', 'ur-PK'] });
    assert.equal(saved.ok, true);
    assert.deepEqual(saved.speechLanguages, ['hi-IN', 'ur-PK']);
    const custom = mgr._enginePayload(mgr._read(), { id: 'jarvis', prompt: 'x' });
    assert.deepEqual(custom.extra_languages, ['hi-IN', 'ur-PK']);
    const cloud = mgr._enginePayload(mgr._read(), { id: 'jarvis', prompt: 'x' }, { url: 'https://g.example', token: 't', brain_model: 'm', brain_provider: 'anthropic' });
    assert.deepEqual(cloud.extra_languages, ['hi-IN', 'ur-PK']);
    assert.equal(mgr.saveConfig({ speechLanguages: [] }).ok, true);
    assert.deepEqual(mgr._enginePayload(mgr._read(), { id: 'jarvis', prompt: 'x' }).extra_languages, []);
  } finally {
    done();
  }
});

test('meeting route follows the speech setting', () => {
  const { mgr, done } = manager();
  try {
    mgr.saveConfig({ mode: 'custom', provider: 'anthropic', keys: { anthropic: 'sk-ant-test' } });
    assert.equal(mgr.meetingRoute().route, 'google');
    assert.equal(mgr.meetingRoute().brain, 'anthropic');
    mgr.saveConfig({ speech: 'offline' });
    assert.equal(mgr.meetingRoute().route, 'offline');
    mgr.saveConfig({ speech: 'auto' });
    assert.equal(mgr.meetingRoute().route, 'auto');
  } finally {
    done();
  }
  const noKey = manager('');
  try {
    noKey.mgr.saveConfig({ mode: 'custom', provider: 'anthropic', keys: { anthropic: 'sk-ant-test' } });
    const r = noKey.mgr.meetingRoute();
    assert.equal(r.route, '');
    assert.equal(r.code, 'gemini_key_missing');
    noKey.mgr.saveConfig({ speech: 'auto' });
    assert.equal(noKey.mgr.meetingRoute().route, 'offline');
  } finally {
    noKey.done();
  }
});

test('meeting piece: only the speech key and path go to the engine', async () => {
  const { mgr, done } = manager();
  try {
    mgr.saveConfig({ mode: 'custom', provider: 'anthropic', keys: { anthropic: 'sk-ant-test' }, speechLanguages: ['ar-EG'] });
    const sent = [];
    mgr._ensureEngine = async () => {};
    mgr._request = async (method, route, body) => { sent.push({ method, route, body }); return { status: 200, data: { ok: true, text: 'hello', route: 'google' } }; };
    assert.equal((await mgr.meetingTranscribe({ audio: 'AAAA', rate: 11025 })).code, 'bad_request');
    const res = await mgr.meetingTranscribe({ audio: 'AAAA', rate: 16000 });
    assert.deepEqual(res, { ok: true, text: 'hello', route: 'google', silent: false });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].route, '/meeting/transcribe');
    const cfg = sent[0].body.config;
    assert.equal(cfg.keys.gemini, KEY);
    assert.equal(cfg.keys.anthropic, undefined);
    assert.ok(!JSON.stringify(sent[0].body).includes('sk-ant-test'));
    assert.deepEqual(cfg.extra_languages, ['ar-EG']);
    mgr._request = async () => ({ status: 409, data: { ok: false, code: 'rate_limit' } });
    assert.deepEqual(await mgr.meetingTranscribe({ audio: 'AAAA', rate: 16000 }), { ok: false, code: 'rate_limit' });
  } finally {
    done();
  }
});

test('meeting summary: the drawer run is answered to its waiter, never sent to the window', async () => {
  const { mgr, done } = manager();
  try {
    const toWindow = [];
    mgr._sendVisual = (e) => toWindow.push(e);
    mgr.visualRun = async ({ run, kind }) => {
      assert.equal(kind, 'meeting');
      setImmediate(() => {
        mgr._onVisual({ run, kind: 'delta', text: '## Summary\n' });
        mgr._onVisual({ run, kind: 'delta', text: 'Ship it.' });
        mgr._onVisual({ run, kind: 'done', status: 'done' });
      });
      return { ok: true, run };
    };
    const res = await mgr.meetingSummary({ system: 's', prompt: 'p' });
    assert.deepEqual(res, { ok: true, text: '## Summary\nShip it.' });
    assert.deepEqual(toWindow, []);
    mgr.visualRun = async () => ({ ok: false, code: 'brain_not_claude' });
    assert.deepEqual(await mgr.meetingSummary({ system: 's', prompt: 'p' }), { ok: false, code: 'brain_not_claude' });
  } finally {
    done();
  }
});
