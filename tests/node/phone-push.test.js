'use strict';
// Tests for electron/services/phone-push.js with a stubbed `web-push` module and a fake fetch.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const servicesDir = path.join(__dirname, '..', '..', 'electron', 'services');

// Stub web-push through the require cache before phone-push loads it.
const webpush = {
  generated: 0,
  sent: [],
  failFor: new Map(), // endpoint → error to throw
  generateVAPIDKeys() { this.generated += 1; return { publicKey: `pub${this.generated}`, privateKey: `priv${this.generated}` }; },
  async sendNotification(subscription, payload, options) {
    const err = this.failFor.get(subscription.endpoint);
    if (err) throw err;
    this.sent.push({ subscription, payload: JSON.parse(payload), options });
    return { statusCode: 201 };
  },
};
const webpushPath = require.resolve('web-push', { paths: [servicesDir] });
require.cache[webpushPath] = { id: webpushPath, filename: webpushPath, loaded: true, exports: webpush };
const { createPhonePush } = require('../../electron/services/phone-push');

const quietLog = { warn() {}, log() {}, error() {} };

function reset() {
  webpush.generated = 0;
  webpush.sent = [];
  webpush.failFor = new Map();
}

function fakeFetch(t, handler) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const call = { url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : undefined };
    calls.push(call);
    const reply = await handler(call);
    const status = reply?.status ?? 200;
    return { ok: status >= 200 && status < 300, status, json: async () => (reply && 'data' in reply ? reply.data : null) };
  };
  t.after(() => { globalThis.fetch = original; });
  return calls;
}

function account({ token = 'tok', signedIn = true, userId = 'u1' } = {}) {
  return {
    publicConfig: () => ({ url: 'https://proj.supabase.co', key: 'anon' }),
    token: async () => token,
    status: () => ({ signedIn, userId }),
  };
}

/** A small Supabase with push_keys and push_subscriptions tables. */
function supabase({ keys = [], phones = [] } = {}) {
  const state = { keys: [...keys], phones: [...phones] };
  const handler = (call) => {
    if (call.url.includes('/rest/v1/push_keys') && call.method === 'GET') return { data: state.keys };
    if (call.url.endsWith('/rest/v1/push_keys') && call.method === 'POST') {
      state.keys.push(call.body);
      return { status: 201, data: [call.body] };
    }
    if (call.url.includes('/rest/v1/push_subscriptions') && call.method === 'GET') return { data: state.phones };
    if (call.url.includes('/rest/v1/push_subscriptions') && call.method === 'DELETE') {
      const endpoint = decodeURIComponent(call.url.split('endpoint=eq.')[1]);
      state.phones = state.phones.filter((p) => p.endpoint !== endpoint);
      return { status: 204 };
    }
    throw new Error(`unexpected ${call.method} ${call.url}`);
  };
  return { state, handler };
}

const phone = (n) => ({ endpoint: `https://push.example/${n}`, p256dh: `p${n}`, auth: `a${n}` });

test('send: empty text and signed-out are refused before any network call', async (t) => {
  reset();
  const calls = fakeFetch(t, () => { throw new Error('no network expected'); });
  assert.deepEqual(await createPhonePush({ account: account(), log: quietLog }).send('   \n '), { ok: false, code: 'empty' });
  assert.deepEqual(await createPhonePush({ account: account({ token: null }), log: quietLog }).send('hi'), { ok: false, code: 'signed_out' });
  assert.deepEqual(await createPhonePush({ account: account({ signedIn: false }), log: quietLog }).send('hi'), { ok: false, code: 'signed_out' });
  assert.equal(calls.length, 0);
});

test('keys are created once, stored, and reused for later sends', async (t) => {
  reset();
  const db = supabase({ phones: [phone(1)] });
  const calls = fakeFetch(t, db.handler);
  const push = createPhonePush({ account: account(), log: quietLog });
  assert.deepEqual(await push.send('first'), { ok: true, sent: 1 });
  assert.deepEqual(await push.send('second'), { ok: true, sent: 1 });
  assert.equal(webpush.generated, 1);
  assert.deepEqual(db.state.keys, [{ public_key: 'pub1', private_key: 'priv1' }]);
  assert.equal(calls.filter((c) => c.url.includes('push_keys')).length, 2, 'one read + one insert, then cached');
  const { options, payload, subscription } = webpush.sent[1];
  assert.deepEqual(options.vapidDetails, { subject: 'mailto:support@jarvis.local', publicKey: 'pub1', privateKey: 'priv1' });
  assert.equal(payload.title, 'Jarvis');
  assert.equal(payload.body, 'second');
  assert.deepEqual(subscription, { endpoint: 'https://push.example/1', keys: { p256dh: 'p1', auth: 'a1' } });
});

test('existing keys on the server are used, not regenerated', async (t) => {
  reset();
  const db = supabase({ keys: [{ public_key: 'P', private_key: 'S' }], phones: [phone(1)] });
  fakeFetch(t, db.handler);
  const result = await createPhonePush({ account: account(), log: quietLog }).send('hello');
  assert.deepEqual(result, { ok: true, sent: 1 });
  assert.equal(webpush.generated, 0);
  assert.equal(webpush.sent[0].options.vapidDetails.publicKey, 'P');
});

test('insert lost a race → reads the other PC\'s keys', async (t) => {
  reset();
  let reads = 0;
  fakeFetch(t, (call) => {
    if (call.url.includes('push_keys') && call.method === 'GET') {
      reads += 1;
      return { data: reads === 1 ? [] : [{ public_key: 'theirs', private_key: 'x' }] };
    }
    if (call.url.includes('push_keys')) return { status: 201, data: [] }; // ignore-duplicates: nothing returned
    return { data: [phone(1)] };
  });
  assert.deepEqual(await createPhonePush({ account: account(), log: quietLog }).send('hi'), { ok: true, sent: 1 });
  assert.equal(webpush.sent[0].options.vapidDetails.publicKey, 'theirs');
});

test('send: no phone on the account → no_phone', async (t) => {
  reset();
  fakeFetch(t, supabase().handler);
  assert.deepEqual(await createPhonePush({ account: account(), log: quietLog }).send('hi'), { ok: false, code: 'no_phone' });
});

test('send: 404 / 410 subscriptions are removed; other errors are kept', async (t) => {
  reset();
  const db = supabase({ phones: [phone(1), phone(2), phone(3), phone(4)] });
  const calls = fakeFetch(t, db.handler);
  webpush.failFor.set('https://push.example/1', Object.assign(new Error('gone'), { statusCode: 410 }));
  webpush.failFor.set('https://push.example/2', Object.assign(new Error('missing'), { statusCode: 404 }));
  webpush.failFor.set('https://push.example/3', Object.assign(new Error('busy'), { statusCode: 500 }));
  const result = await createPhonePush({ account: account(), log: quietLog }).send('hi');
  assert.deepEqual(result, { ok: true, sent: 1 });
  const deletes = calls.filter((c) => c.method === 'DELETE').map((c) => c.url);
  assert.deepEqual(deletes, [
    `https://proj.supabase.co/rest/v1/push_subscriptions?endpoint=eq.${encodeURIComponent('https://push.example/1')}`,
    `https://proj.supabase.co/rest/v1/push_subscriptions?endpoint=eq.${encodeURIComponent('https://push.example/2')}`,
  ]);
  assert.deepEqual(db.state.phones.map((p) => p.endpoint), ['https://push.example/3', 'https://push.example/4']);
});

test('send: every phone failing → not_delivered', async (t) => {
  reset();
  fakeFetch(t, supabase({ phones: [phone(1)] }).handler);
  webpush.failFor.set('https://push.example/1', Object.assign(new Error('gone'), { statusCode: 410 }));
  assert.deepEqual(await createPhonePush({ account: account(), log: quietLog }).send('hi'), { ok: false, code: 'not_delivered' });
});

test('send: text is flattened and clipped to 300 characters; custom title', async (t) => {
  reset();
  fakeFetch(t, supabase({ phones: [phone(1)] }).handler);
  await createPhonePush({ account: account(), log: quietLog }).send(`a\n\n b ${'x'.repeat(500)}`, { title: 'Reminder' });
  const { payload } = webpush.sent[0];
  assert.equal(payload.title, 'Reminder');
  assert.equal(payload.body.length, 300);
  assert.ok(payload.body.startsWith('a b x'));
});

test('send: key lookup failing → network', async (t) => {
  reset();
  fakeFetch(t, () => ({ status: 500, data: { message: 'down' } }));
  assert.deepEqual(await createPhonePush({ account: account(), log: quietLog }).send('hi'), { ok: false, code: 'network' });
});

test('prepare: makes keys for a signed-in account; false when signed out or failing', async (t) => {
  reset();
  fakeFetch(t, supabase().handler);
  assert.equal(await createPhonePush({ account: account(), log: quietLog }).prepare(), true);
  assert.equal(webpush.generated, 1);
  assert.equal(await createPhonePush({ account: account({ token: null }), log: quietLog }).prepare(), false);
});

test('keys are re-read when the account changes', async (t) => {
  reset();
  const db = supabase({ keys: [{ public_key: 'P', private_key: 'S' }] });
  const calls = fakeFetch(t, db.handler);
  let userId = 'u1';
  const acct = { ...account(), status: () => ({ signedIn: true, userId }) };
  const push = createPhonePush({ account: acct, log: quietLog });
  await push.prepare();
  await push.prepare();
  userId = 'u2';
  await push.prepare();
  assert.equal(calls.filter((c) => c.url.includes('push_keys')).length, 2);
});
