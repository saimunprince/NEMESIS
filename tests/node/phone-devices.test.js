'use strict';
// Tests for the phone list (devices / revoke), the task broadcast and the task feed in
// electron/services/phone-push.js, with a stubbed `web-push` module and a fake fetch.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const servicesDir = path.join(__dirname, '..', '..', 'electron', 'services');
const webpushPath = require.resolve('web-push', { paths: [servicesDir] });
require.cache[webpushPath] = { id: webpushPath, filename: webpushPath, loaded: true, exports: { generateVAPIDKeys() { throw new Error('not used'); }, async sendNotification() {} } };
const { createPhonePush, createPhoneTaskFeed, friendlyName, deviceId, phoneTask } = require('../../electron/services/phone-push');

const quietLog = { warn() {}, log() {}, error() {} };
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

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

/** push_subscriptions with a given set of columns: selecting any other column is a 400, like PostgREST. */
function table(rows, columns = ['endpoint', 'p256dh', 'auth', 'label', 'created_at', 'user_agent', 'last_seen']) {
  const state = { rows: [...rows] };
  const handler = (call) => {
    if (!call.url.includes('/rest/v1/push_subscriptions')) throw new Error(`unexpected ${call.method} ${call.url}`);
    const query = new URL(call.url).searchParams;
    if (call.method === 'GET') {
      const wanted = query.get('select').split(',');
      if (wanted.some((c) => !columns.includes(c))) return { status: 400, data: { code: '42703', message: 'column does not exist' } };
      return { data: state.rows.map((r) => Object.fromEntries(wanted.map((c) => [c, r[c]]))) };
    }
    if (call.method === 'DELETE') {
      const endpoint = query.get('endpoint').replace(/^eq\./, '');
      state.rows = state.rows.filter((r) => r.endpoint !== endpoint);
      return { status: 204 };
    }
    throw new Error(`unexpected ${call.method}`);
  };
  return { state, handler };
}

const row = (n, extra = {}) => ({ endpoint: `https://push.example/${n}`, p256dh: `p${n}`, auth: `a${n}`, label: 'Android', created_at: '2026-11-20T10:00:00Z', ...extra });

test('friendlyName: device and browser from the user agent, saved label as fallback', () => {
  assert.equal(friendlyName(ANDROID, 'Android'), 'Android phone · Chrome');
  assert.equal(friendlyName(IPHONE, 'iPhone'), 'iPhone · Safari');
  assert.equal(friendlyName('Mozilla/5.0 (Linux; Android 13; SM-S901B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/23.0 Chrome/115.0 Mobile Safari/537.36'), 'Android phone · Samsung Internet');
  assert.equal(friendlyName('', 'iPhone'), 'iPhone');
  assert.equal(friendlyName(null, null), 'Phone');
});

test('devices: every row with a friendly label, a stable id, and no endpoint', async (t) => {
  const db = table([row(1, { user_agent: ANDROID, last_seen: '2026-12-01T08:00:00Z' }), row(2, { label: 'iPhone', user_agent: IPHONE, created_at: '2026-10-03T10:00:00Z' })]);
  const calls = fakeFetch(t, db.handler);
  const result = await createPhonePush({ account: account(), log: quietLog }).devices();
  assert.equal(result.ok, true);
  assert.deepEqual(result.devices, [
    { id: deviceId('https://push.example/1'), name: 'Android phone · Chrome', label: 'Android phone · Chrome · added 20 Nov 2026', addedAt: '2026-11-20T10:00:00Z', lastSeenAt: '2026-12-01T08:00:00Z' },
    { id: deviceId('https://push.example/2'), name: 'iPhone · Safari', label: 'iPhone · Safari · added 3 Oct 2026', addedAt: '2026-10-03T10:00:00Z', lastSeenAt: null },
  ]);
  assert.match(result.devices[0].id, /^[0-9a-f]{16}$/);
  assert.ok(!JSON.stringify(result).includes('push.example'), 'endpoints stay on the PC side');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers.Authorization, 'Bearer tok', 'the user\'s own token: RLS limits it to their rows');
  assert.equal(calls[0].headers.apikey, 'anon');
});

test('devices: a table without the push-devices.sql columns still works (falls back)', async (t) => {
  const db = table([row(1)], ['endpoint', 'p256dh', 'auth', 'label', 'created_at']);
  const calls = fakeFetch(t, db.handler);
  const result = await createPhonePush({ account: account(), log: quietLog }).devices();
  assert.equal(result.ok, true);
  assert.equal(result.devices[0].label, 'Android · added 20 Nov 2026');
  assert.equal(result.devices[0].lastSeenAt, null);
  assert.equal(calls.length, 2);

  const bare = table([{ endpoint: 'https://push.example/9' }], ['endpoint', 'p256dh', 'auth']);
  fakeFetch(t, bare.handler);
  const oldest = await createPhonePush({ account: account(), log: quietLog }).devices();
  assert.deepEqual(oldest.devices.map((d) => d.label), ['Phone']);
});

test('devices: signed out → no network; 401 → signed_out; 500 → network', async (t) => {
  const calls = fakeFetch(t, () => ({ status: 401 }));
  assert.deepEqual(await createPhonePush({ account: account({ token: null }), log: quietLog }).devices(), { ok: false, code: 'signed_out' });
  assert.equal(calls.length, 0);
  assert.deepEqual(await createPhonePush({ account: account(), log: quietLog }).devices(), { ok: false, code: 'signed_out' });
  fakeFetch(t, () => ({ status: 500 }));
  assert.deepEqual(await createPhonePush({ account: account(), log: quietLog }).devices(), { ok: false, code: 'network' });
});

test('revoke: deletes only the chosen phone', async (t) => {
  const db = table([row(1), row(2)]);
  const calls = fakeFetch(t, db.handler);
  const push = createPhonePush({ account: account(), log: quietLog });
  assert.deepEqual(await push.revoke(deviceId('https://push.example/2')), { ok: true });
  assert.deepEqual(db.state.rows.map((r) => r.endpoint), ['https://push.example/1']);
  const del = calls.find((c) => c.method === 'DELETE');
  assert.equal(del.url, `https://proj.supabase.co/rest/v1/push_subscriptions?endpoint=eq.${encodeURIComponent('https://push.example/2')}`);
  assert.equal(del.headers.Authorization, 'Bearer tok');
});

test('revoke: unknown id, malformed id and signed out are refused without deleting', async (t) => {
  const db = table([row(1)]);
  const calls = fakeFetch(t, db.handler);
  const push = createPhonePush({ account: account(), log: quietLog });
  assert.deepEqual(await push.revoke('0123456789abcdef'), { ok: false, code: 'not_found' });
  assert.deepEqual(await push.revoke('https://push.example/1'), { ok: false, code: 'bad_request' });
  assert.deepEqual(await push.revoke(''), { ok: false, code: 'bad_request' });
  assert.deepEqual(await createPhonePush({ account: account({ signedIn: false }), log: quietLog }).revoke(deviceId('https://push.example/1')), { ok: false, code: 'signed_out' });
  assert.equal(calls.filter((c) => c.method === 'DELETE').length, 0);
  assert.equal(db.state.rows.length, 1);
});

test('phoneTask: only running / needs_input, small text fields, step counts', () => {
  assert.equal(phoneTask({ id: 'a', status: 'done' }), null);
  assert.equal(phoneTask({ id: 'a', status: 'paused' }), null);
  assert.deepEqual(phoneTask({ id: 'a', status: 'needs_input', agent: 'researcher', goal: 'Find\n flights', question: 'Which day?', progress: 'x', steps: [{ status: 'done' }, { status: 'running' }] }),
    { id: 'a', status: 'needs_input', agent: 'researcher', goal: 'Find flights', detail: 'Which day?', done: 1, total: 2 });
  assert.equal(phoneTask({ id: 'b', status: 'running', goal: 'g'.repeat(400) }).goal.length, 160);
});

test('broadcastTasks: one private broadcast on the account\'s own channel', async (t) => {
  const calls = fakeFetch(t, () => ({ status: 202 }));
  const push = createPhonePush({ account: account({ userId: 'user-7' }), log: quietLog });
  const result = await push.broadcastTasks([{ id: 'a', status: 'running', goal: 'Write report', progress: 'Reading sources' }, { id: 'b', status: 'done', goal: 'old' }]);
  assert.deepEqual(result, { ok: true, sent: 1 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://proj.supabase.co/realtime/v1/api/broadcast');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].headers.Authorization, 'Bearer tok');
  const [message] = calls[0].body.messages;
  assert.equal(message.topic, 'remote-user-7');
  assert.equal(message.event, 'agent-tasks');
  assert.equal(message.private, true);
  assert.deepEqual(message.payload.tasks, [{ id: 'a', status: 'running', agent: '', goal: 'Write report', detail: 'Reading sources', done: 0, total: 0 }]);
});

test('broadcastTasks: signed out → nothing sent; server error → network', async (t) => {
  const calls = fakeFetch(t, () => ({ status: 403 }));
  assert.deepEqual(await createPhonePush({ account: account({ token: null }), log: quietLog }).broadcastTasks([]), { ok: false, code: 'signed_out' });
  assert.equal(calls.length, 0);
  assert.deepEqual(await createPhonePush({ account: account(), log: quietLog }).broadcastTasks([]), { ok: false, code: 'network' });
});

/** Manual timers for the feed. */
function clock() {
  const items = new Map();
  let next = 1;
  const add = (fn, ms, repeat) => { const id = next++; items.set(id, { fn, ms, repeat }); return id; };
  return {
    timers: { setTimeout: (fn, ms) => add(fn, ms, false), clearTimeout: (id) => items.delete(id), setInterval: (fn, ms) => add(fn, ms, true), clearInterval: (id) => items.delete(id) },
    /** Runs every timer that is due once (timeouts first). */
    fire(kind) {
      for (const [id, item] of [...items]) {
        if ((kind === 'timeout') === item.repeat) continue;
        if (!item.repeat) items.delete(id);
        item.fn();
      }
    },
    count: () => items.size,
  };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('task feed: bursts are merged, a heartbeat repeats while active, one empty list at the end', async () => {
  const sent = [];
  const c = clock();
  const feed = createPhoneTaskFeed({ send: (list) => sent.push(list.map((t) => `${t.id}:${t.status}`)), timers: c.timers });
  feed.update({ id: 'a', status: 'running' });
  feed.update({ id: 'b', status: 'queued' });
  feed.update({ id: 'a', status: 'needs_input' });
  c.fire('timeout'); await settle();
  assert.deepEqual(sent, [['a:needs_input']]);
  c.fire('interval'); await settle();
  assert.deepEqual(sent.at(-1), ['a:needs_input'], 'heartbeat repeats the list');
  feed.update({ id: 'a', status: 'done' });
  c.fire('timeout'); await settle();
  assert.deepEqual(sent.at(-1), [], 'told the phone nothing is running');
  assert.equal(c.count(), 0, 'heartbeat stopped');
  feed.update({ id: 'z', status: 'done' });
  c.fire('timeout'); await settle();
  assert.equal(sent.length, 3, 'no repeated empty lists');
});

test('task feed: clear() sends an empty list now; a failing send does not throw', async () => {
  const sent = [];
  const c = clock();
  const feed = createPhoneTaskFeed({ send: (list) => { sent.push(list.length); throw new Error('offline'); }, timers: c.timers });
  feed.update({ id: 'a', status: 'running' });
  feed.clear();
  await settle();
  assert.deepEqual(sent, [0]);
  feed.stop();
  assert.equal(c.count(), 0);
});
