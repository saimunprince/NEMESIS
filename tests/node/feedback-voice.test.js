'use strict';
// Voice notes sent with feedback (electron/services/api-bridge.js). Supabase is a fake fetch:
// nothing leaves this PC.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { createApiBridge, readVoice } = require('../../electron/services/api-bridge');

const PROJECT = { url: 'https://proj.supabase.co', key: 'public-key' };
// QA-SEC-11: a request with no Origin needs the token main adds to the app's own requests.
const BRIDGE = 'b'.repeat(48);
const USER = '1b2c3d4e-0000-4abc-8def-0123456789ab';
const SOUND = Buffer.from('not really sound, but bytes all the same');
const note = (extra = {}) => ({ rating: 4, message: 'hello', audio: SOUND.toString('base64'), audio_mime: 'audio/webm;codecs=opus', audio_seconds: 12.34, ...extra });

/** A bridge on a real local port, with Supabase replaced by `answer(url, init)`. */
async function setup(t, { on = true, token = 'user-jwt', userId = USER, answer = () => ({ ok: true, status: 200 }) } = {}) {
  const calls = [];
  const logged = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const r = await answer(String(url), init);
    return { ok: r.ok, status: r.status, json: async () => r.json ?? {} };
  };
  const log = { warn: (...parts) => logged.push(parts.join(' ')) };
  const bridge = createApiBridge({
    account: { publicConfig: () => PROJECT, token: async () => token, status: () => ({ signedIn: Boolean(token), userId: token ? userId : '' }) },
    appConfig: { get: (key) => (key === 'feedback_voice' ? on : undefined) },
    appVersion: '1.0.0', billing: null, log, bridgeToken: BRIDGE,
  });
  const server = http.createServer((q, s) => { if (!bridge(q, s)) { s.writeHead(404); s.end(); } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { globalThis.fetch = original; server.close(); });
  const send = (body) => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: server.address().port, method: 'POST', path: '/__api/submit-feedback', headers: { 'content-type': 'application/json', 'x-jarvis-bridge': BRIDGE } }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data) }));
    });
    r.on('error', reject);
    r.end(JSON.stringify(body));
  });
  const uploads = () => calls.filter((c) => c.url.includes('/storage/v1/'));
  const rows = () => calls.filter((c) => c.url.includes('/rest/v1/feedback')).map((c) => JSON.parse(c.init.body));
  return { send, calls, uploads, rows, logged };
}

test('accepted: the sound goes to the private bucket, in the user’s own folder, and the row carries its path', async (t) => {
  const s = await setup(t);
  const res = await s.send(note());
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { success: true, voiceStored: true });
  assert.equal(s.uploads().length, 1);
  const up = s.uploads()[0];
  const m = up.url.match(/^https:\/\/proj\.supabase\.co\/storage\/v1\/object\/feedback-voice\/1b2c3d4e-0000-4abc-8def-0123456789ab\/([0-9a-f]{48})\.webm$/);
  assert.ok(m, up.url);
  assert.equal(up.init.method, 'POST');
  assert.equal(up.init.headers['Content-Type'], 'audio/webm');
  assert.equal(up.init.headers['x-upsert'], 'false');
  assert.equal(up.init.headers.Authorization, 'Bearer user-jwt');
  assert.ok(Buffer.isBuffer(up.init.body) && up.init.body.equals(SOUND));
  assert.equal(s.rows().length, 1);
  assert.equal(s.rows()[0].voice_path, `${USER}/${m[1]}.webm`);
  // The same shape supabase/feedback-voice.sql checks (policy and column constraint).
  const sql = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'supabase', 'feedback-voice.sql'), 'utf8');
  const shape = sql.match(/voice_path ~ '([^']+)'/)[1];
  assert.match(s.rows()[0].voice_path, new RegExp(shape));
  assert.ok(sql.includes(`(storage.foldername(name))[1] = auth.uid()::text`));
  assert.equal('user_id' in s.rows()[0], false, 'the server fills user_id from the sign-in');
  assert.equal(s.rows()[0].voice_seconds, 12.3);
  assert.equal(s.rows()[0].message, 'hello');
  assert.equal('audio' in s.rows()[0], false);
});

test('each note gets its own random name', async (t) => {
  const s = await setup(t);
  await s.send(note());
  await s.send(note({ audio_mime: 'audio/mp4' }));
  const [a, b] = s.uploads().map((c) => c.url.split('/').pop());
  assert.notEqual(a.split('.')[0], b.split('.')[0]);
  assert.match(b, /\.m4a$/);
});

test('signed out: nothing is uploaded (the public key is never the bearer), the words still go', async (t) => {
  const s = await setup(t, { token: null });
  const res = await s.send(note());
  assert.deepEqual(res.body, { success: true, voiceStored: false, voiceReason: 'signed_out' });
  assert.equal(s.uploads().length, 0);
  assert.equal(s.rows().length, 1);
  assert.equal('voice_path' in s.rows()[0], false);
  // A token without a usable user id counts as signed out too.
  const odd = await setup(t, { userId: '../other' });
  assert.equal((await odd.send(note())).body.voiceReason, 'signed_out');
  assert.equal(odd.uploads().length, 0);
  // A voice note alone, signed out: a plain error, not a false "sent".
  const alone = await s.send(note({ rating: 0, message: '' }));
  assert.equal(alone.body.success, false);
  assert.match(alone.body.error, /Sign in/);
});

test('bucket missing (SQL not run): the words go, the answer says bucket_missing, the log says what to run', async (t) => {
  const s = await setup(t, { answer: (url) => (url.includes('/storage/') ? { ok: false, status: 400, json: { statusCode: '404', error: 'Bucket not found', message: 'Bucket not found' } } : { ok: true, status: 201 }) });
  const res = await s.send(note());
  assert.deepEqual(res.body, { success: true, voiceStored: false, voiceReason: 'bucket_missing' });
  assert.equal(s.rows().length, 1);
  assert.ok(s.logged.some((l) => l.includes('feedback-voice.sql')));
  const alone = await s.send(note({ rating: 0, message: '' }));
  assert.equal(alone.body.success, false);
  assert.match(alone.body.error, /not set up/);
});

test('row-level security refuses the voice row: the words go again without it', async (t) => {
  const s = await setup(t, {
    answer: (url, init) => {
      if (url.includes('/storage/')) return { ok: true, status: 200 };
      return 'voice_path' in JSON.parse(init.body) ? { ok: false, status: 403, json: { code: '42501' } } : { ok: true, status: 201 };
    },
  });
  const res = await s.send(note());
  assert.deepEqual(res.body, { success: true, voiceStored: false, voiceReason: 'voice_refused' });
  assert.equal(s.rows().length, 2);
});

test('a voice note alone (no words, no rating) is accepted when voice is on', async (t) => {
  const s = await setup(t);
  const res = await s.send(note({ rating: 0, message: '' }));
  assert.deepEqual(res.body, { success: true, voiceStored: true });
});

test('too large: refused before anything is sent', async (t) => {
  const s = await setup(t);
  const big = Buffer.alloc(2 * 1024 * 1024 + 1, 1).toString('base64');
  const res = await s.send(note({ audio: big }));
  assert.equal(res.status, 400);
  assert.equal(res.body.success, false);
  assert.match(res.body.error, /too large/);
  assert.equal(s.calls.length, 0);
});

test('wrong kind of file, too long, no length, unreadable: refused, nothing sent', async (t) => {
  const s = await setup(t);
  for (const extra of [
    { audio_mime: 'video/webm' }, { audio_mime: 'audio/wav' }, { audio_mime: 'text/html' }, { audio_mime: '' }, { audio_mime: 'constructor' },
    { audio_seconds: 120.5 }, { audio_seconds: 0 }, { audio_seconds: 'abc' }, { audio_seconds: undefined },
    { audio: '<script>' }, { audio: { not: 'text' } },
  ]) {
    const res = await s.send(note(extra));
    assert.equal(res.status, 400, JSON.stringify(extra));
    assert.equal(res.body.success, false);
    assert.ok(res.body.error.length > 10);
  }
  assert.equal(s.calls.length, 0);
});

test('readVoice: exactly 2 MB and 120 s pass; the three kinds map to a file ending', () => {
  const edge = readVoice({ audio: Buffer.alloc(2 * 1024 * 1024, 1).toString('base64'), audio_mime: 'audio/ogg', audio_seconds: 120 });
  assert.equal(edge.ok, true);
  assert.equal(edge.ext, 'ogg');
  assert.equal(readVoice({ audio: `data:audio/webm;base64,${SOUND.toString('base64')}`, audio_mime: 'AUDIO/WEBM', audio_seconds: 1 }).ext, 'webm');
});

test('upload fails: the words are kept, the answer says the note was not', async (t) => {
  const s = await setup(t, { answer: (url) => (url.includes('/storage/') ? { ok: false, status: 403 } : { ok: true, status: 201 }) });
  const res = await s.send(note());
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { success: true, voiceStored: false, voiceReason: 'upload_failed' });
  assert.equal(s.rows().length, 1);
  assert.equal('voice_path' in s.rows()[0], false);
});

test('upload fails with nothing but a voice note: an error, not a false "sent"', async (t) => {
  const s = await setup(t, { answer: (url) => { if (url.includes('/storage/')) throw new Error('offline'); return { ok: true, status: 201 }; } });
  const res = await s.send(note({ rating: 0, message: '' }));
  assert.equal(res.body.success, false);
  assert.equal(s.rows().length, 0);
});

test('columns missing: the words go in again without them, voiceStored false', async (t) => {
  const s = await setup(t, {
    answer: (url, init) => {
      if (url.includes('/storage/')) return { ok: true, status: 200 };
      return 'voice_path' in JSON.parse(init.body) ? { ok: false, status: 400, json: { code: 'PGRST204', message: "Could not find the 'voice_path' column" } } : { ok: true, status: 201 };
    },
  });
  const res = await s.send(note());
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { success: true, voiceStored: false, voiceReason: 'voice_columns_missing' });
  assert.equal(s.rows().length, 2);
  assert.equal('voice_path' in s.rows()[1], false);
  assert.equal(s.rows()[1].message, 'hello');
});

test('row refused for another reason: an error, never voiceStored true', async (t) => {
  const s = await setup(t, { answer: (url) => (url.includes('/storage/') ? { ok: true, status: 200 } : { ok: false, status: 500, json: { code: 'XX000' } }) });
  const res = await s.send(note());
  assert.equal(res.status, 502);
  assert.equal(res.body.success, false);
  assert.equal(res.body.voiceStored, undefined);
});

test('voice not switched on by the owner: nothing is uploaded, the words still go', async (t) => {
  const s = await setup(t, { on: false });
  const res = await s.send(note({ audio_mime: 'anything/at-all' })); // not even looked at
  assert.deepEqual(res.body, { success: true, voiceStored: false, voiceReason: 'voice_off' });
  assert.equal(s.uploads().length, 0);
  assert.equal(s.rows().length, 1);
  // A bridge made without the owner's settings (older main.js) behaves the same.
  const bridge = createApiBridge({ account: { publicConfig: () => PROJECT, token: async () => null }, appVersion: '1', billing: null, log: { warn() {} } });
  assert.equal(typeof bridge, 'function');
});

test('feedback without a voice note is unchanged: one row, plain success', async (t) => {
  const s = await setup(t);
  const res = await s.send({ rating: 5, message: 'nice' });
  assert.deepEqual(res.body, { success: true });
  assert.equal(s.uploads().length, 0);
  assert.equal(s.rows().length, 1);
});

test('the log never carries the sound, the token or the key', async (t) => {
  const s = await setup(t, { answer: (url) => (url.includes('/storage/') ? { ok: false, status: 500 } : { ok: false, status: 400, json: { code: 'PGRST204' } }) });
  await s.send(note());
  const t2 = await setup(t, { answer: (url) => (url.includes('/storage/') ? { ok: true, status: 200 } : { ok: false, status: 400, json: { code: 'PGRST204' } }) });
  await t2.send(note());
  const all = [...s.logged, ...t2.logged].join('\n');
  assert.ok(all.length > 0);
  for (const secret of [SOUND.toString('base64'), 'user-jwt', 'public-key']) assert.equal(all.includes(secret), false);
});

test('the feedback row is sent with a time limit, so a stalled server cannot leave the dialog sending for ever', async (t) => {
  const s = await setup(t, { on: false });
  await s.send({ rating: 5, message: 'fine' });
  const insert = s.calls.find((c) => c.url.includes('/rest/v1/feedback'));
  assert.ok(insert, 'row sent');
  assert.ok(insert.init.signal instanceof AbortSignal, 'insert has an abort signal');
});
