'use strict';
// Tests for electron/services/billing.js: the payment page config and the licence access check.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createBilling, pageConfig } = require('../../electron/services/billing');

const quietLog = { warn() {}, log() {}, error() {} };

/** Replace global fetch with a router; returns the list of calls made. */
function fakeFetch(t, handler) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const call = { url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: init.body };
    calls.push(call);
    const reply = await handler(call);
    const status = reply?.status ?? 200;
    return { ok: status >= 200 && status < 300, status, json: async () => (reply && 'data' in reply ? reply.data : null) };
  };
  t.after(() => { globalThis.fetch = original; });
  return calls;
}

function fakeAccount({ token = 'tok', signedIn = true, email = 'a@b.co' } = {}) {
  return {
    publicConfig: () => ({ url: 'https://proj.supabase.co', key: 'anon' }),
    token: async () => token,
    status: () => ({ signedIn, email, userId: 'u1' }),
  };
}

function fakeAppConfig(values = {}) {
  return { get: (key) => values[key] };
}

const base = () => ({ approved: true, email: '', source: 'local' });

function billing({ account = fakeAccount(), config = {}, device = { id: 'pc-1', name: 'Desk' } } = {}) {
  return createBilling({ account, appConfig: fakeAppConfig(config), base, device: () => device, log: quietLog });
}

/** Supabase routes for a signed-in user with a licence and some device rows. */
function server({ licence = [{ kind: 'lifetime', devices: 2 }], devices = [], licenceStatus = 200 } = {}) {
  return (call) => {
    if (call.url.includes('/rest/v1/licences')) return { status: licenceStatus, data: licence };
    if (call.url.includes('/rest/v1/licence_devices') && call.method === 'GET') return { data: devices };
    if (call.url.includes('/rest/v1/licence_devices')) return { status: 201, data: null };
    throw new Error(`unexpected ${call.method} ${call.url}`);
  };
}

// ── pageConfig ──────────────────────────────────────────────────────────────

test('pageConfig: nothing usable → null', () => {
  assert.equal(pageConfig(null), null);
  assert.equal(pageConfig('x'), null);
  assert.equal(pageConfig({ price: '500', methods: [] }), null);
  // No price: every method is dropped.
  assert.equal(pageConfig({ methods: [{ id: 'bkash', number: '017' }] }), null);
  // A method without a number is dropped.
  assert.equal(pageConfig({ price: '500', methods: [{ id: 'bkash' }] }), null);
  // Only disabled methods → nothing to show.
  assert.equal(pageConfig({ price: '500', methods: [{ id: 'bkash', number: '017', enabled: false }] }), null);
});

test('pageConfig: builds the payment screen shape', () => {
  const page = pageConfig({
    price: ' 1500 ৳ ',
    notice: 'Approved within a day',
    methods: [
      { id: 'BKash!', number: '01700000000', type: 'Send money', name: 'Shop', reference: 'JARVIS' },
      { id: 'nagad', label: 'My Nagad', number: '01800000000', total: '1520', enabled: false },
    ],
  });
  assert.deepEqual(page.card, { enabled: false });
  assert.equal(page.whatsappNumber, '');
  assert.deepEqual(page.notice, { text: 'Approved within a day', tone: 'info' });
  assert.equal(page.methods.length, 2);
  const [bkash, nagad] = page.methods;
  assert.equal(bkash.id, 'bkash'); // lower-cased, symbols removed
  assert.equal(bkash.tabLabel, 'bKash'); // default label for a known method
  assert.equal(bkash.total, '1500 ৳'); // falls back to the price
  assert.equal(bkash.enabled, true);
  assert.deepEqual(bkash.fields.map((f) => f.label), ['bKash number', 'Payment type', 'Account name', 'Reference']);
  assert.equal(bkash.fields[0].copyId, 'bkash-number');
  assert.equal(bkash.fields[3].copyId, 'bkash-ref');
  assert.equal(nagad.tabLabel, 'My Nagad');
  assert.equal(nagad.total, '1520');
  assert.equal(nagad.enabled, false);
});

test('pageConfig: strips control characters, caps methods at 8, no notice → null', () => {
  const methods = Array.from({ length: 12 }, (_, i) => ({ id: `m${i}`, number: `0${i}\n\t` }));
  const page = pageConfig({ price: '10', methods });
  assert.equal(page.methods.length, 8);
  assert.equal(page.methods[0].fields[0].value, '00');
  assert.equal(page.notice, null);
});

test('billing.pageConfig() reads the "payment" app setting', () => {
  const b = billing({ config: { payment: { price: '5', methods: [{ id: 'upay', number: '1' }] } } });
  assert.equal(b.pageConfig().methods[0].tabLabel, 'Upay');
  assert.equal(billing().pageConfig(), null);
});

// ── access ──────────────────────────────────────────────────────────────────

test('access: licence not required and signed out → the free envelope, no network', async (t) => {
  const calls = fakeFetch(t, () => { throw new Error('no network expected'); });
  const result = await billing({ account: fakeAccount({ token: null, signedIn: false }) }).access();
  assert.equal(result.approved, true);
  assert.equal(result.source, 'local');
  assert.equal(typeof result.checkedAt, 'number');
  assert.equal(calls.length, 0);
});

test('access: licence required and signed out → locked with no_subscription', async (t) => {
  fakeFetch(t, () => { throw new Error('no network expected'); });
  const result = await billing({ account: fakeAccount({ token: null, signedIn: false, email: '' }), config: { licence_required: true } }).access();
  assert.equal(result.approved, false);
  assert.equal(result.reason, 'no_subscription');
  assert.equal(result.authoritative, true);
});

test('access: licence required, signed in, no licence row → no_subscription', async (t) => {
  fakeFetch(t, server({ licence: [] }));
  const result = await billing({ config: { licence_required: true } }).access();
  assert.equal(result.approved, false);
  assert.equal(result.reason, 'no_subscription');
  assert.equal(result.email, 'a@b.co');
});

test('access: licence required but the licence check fails (offline) → let in', async (t) => {
  fakeFetch(t, () => { throw new TypeError('fetch failed'); });
  const result = await billing({ config: { licence_required: true } }).access();
  assert.equal(result.approved, true);
  assert.equal(result.reason, undefined);
});

test('access: licence with a free slot → server-confirmed and this PC takes a slot', async (t) => {
  const calls = fakeFetch(t, server({ devices: [{ device_id: 'other', first_seen: '2026-01-01' }] }));
  const result = await billing({ config: { licence_required: true } }).access();
  assert.equal(result.approved, true);
  assert.equal(result.authoritative, true);
  assert.equal(result.source, 'server');
  assert.deepEqual(result.license, { byok: true, lifetime: true, kind: 'lifetime' });
  assert.deepEqual(result.devices, { used: 2, max: 2 });
  const upsert = calls.find((c) => c.method === 'POST');
  assert.ok(upsert, 'device row is upserted');
  assert.match(upsert.url, /on_conflict=user_id,device_id/);
  assert.equal(JSON.parse(upsert.body).device_id, 'pc-1');
  assert.equal(upsert.headers.Authorization, 'Bearer tok');
});

test('access: a PC that already holds a slot keeps it even when all slots are used', async (t) => {
  fakeFetch(t, server({ devices: [{ device_id: 'pc-1' }, { device_id: 'other' }] }));
  const result = await billing({ config: { licence_required: true } }).access();
  assert.equal(result.approved, true);
  assert.deepEqual(result.devices, { used: 2, max: 2 });
});

test('access: all slots used by other PCs and licence required → device_limit', async (t) => {
  const calls = fakeFetch(t, server({ devices: [{ device_id: 'a' }, { device_id: 'b' }] }));
  const result = await billing({ config: { licence_required: true } }).access();
  assert.equal(result.approved, false);
  assert.equal(result.reason, 'device_limit');
  assert.deepEqual(result.devices, { used: 2, max: 2 });
  assert.equal(calls.filter((c) => c.method === 'POST').length, 0, 'no slot is taken');
});

test('access: all slots used but licence not required → still allowed', async (t) => {
  fakeFetch(t, server({ devices: [{ device_id: 'a' }, { device_id: 'b' }] }));
  const result = await billing().access();
  assert.equal(result.approved, true);
  assert.equal(result.reason, undefined);
  assert.equal(result.source, 'server');
});

test('access: licence without a device count defaults to 3 slots', async (t) => {
  fakeFetch(t, server({ licence: [{ kind: 'lifetime' }], devices: [] }));
  const result = await billing({ config: { licence_required: true } }).access();
  assert.deepEqual(result.devices, { used: 1, max: 3 });
});

test('access: no device id → slot check skipped', async (t) => {
  const calls = fakeFetch(t, server());
  const result = await billing({ config: { licence_required: true }, device: { id: '', name: '' } }).access();
  assert.equal(result.approved, true);
  assert.deepEqual(result.devices, { used: 1, max: 2 });
  assert.equal(calls.some((c) => c.url.includes('licence_devices')), false);
});

// ── releaseDevice ───────────────────────────────────────────────────────────

test('releaseDevice: deletes this PC\'s slot (id URL-encoded)', async (t) => {
  const calls = fakeFetch(t, () => ({ status: 204 }));
  const result = await billing({ device: { id: 'pc 1/x', name: '' } }).releaseDevice();
  assert.deepEqual(result, { success: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'DELETE');
  assert.equal(calls[0].url, 'https://proj.supabase.co/rest/v1/licence_devices?device_id=eq.pc%201%2Fx');
});

test('releaseDevice: signed out or offline still succeeds', async (t) => {
  const calls = fakeFetch(t, () => { throw new TypeError('fetch failed'); });
  assert.deepEqual(await billing({ account: fakeAccount({ token: null }) }).releaseDevice(), { success: true });
  assert.equal(calls.length, 0);
  assert.deepEqual(await billing().releaseDevice(), { success: true });
});

// ── claims (input validation only; no upload) ───────────────────────────────

test('submitClaim: needs sign-in and an image', async (t) => {
  fakeFetch(t, () => { throw new Error('no network expected'); });
  const signedOut = await billing({ account: fakeAccount({ token: null }) }).submitClaim({ image: { data: 'aGk=' } });
  assert.equal(signedOut.code, 'sign_in_required');
  const noImage = await billing().submitClaim({});
  assert.equal(noImage.code, 'bad_image');
  const big = Buffer.alloc(4 * 1024 * 1024 + 1).toString('base64');
  const tooLarge = await billing().submitClaim({ image: { data: `data:image/png;base64,${big}` } });
  assert.equal(tooLarge.code, 'too_large');
});

test('claimStatus: maps the latest claim row', async (t) => {
  fakeFetch(t, () => ({ data: [{ ref: 'R1', status: 'weird', order_kind: 'plan', method: 'nagad', submitted_at: 'x' }] }));
  const result = await billing().claimStatus();
  assert.equal(result.success, true);
  assert.equal(result.claim.status, 'pending'); // unknown status → pending
  assert.deepEqual(result.claim.order, { kind: 'plan' });
  assert.equal(result.claim.methodLabel, 'Nagad');
});

test('submitClaim replace: the earlier pending claim is removed only after the new one is stored', async (t) => {
  const pending = [{ ref: 'OLD', status: 'pending', order_kind: 'lifetime', method: 'bkash', submitted_at: 'x' }];
  // The upload fails: the old claim must still be there.
  const failed = fakeFetch(t, (call) => {
    if (call.url.includes('/rest/v1/payment_claims') && call.method === 'GET') return { data: pending };
    if (call.url.includes('/storage/v1/object/payment-proofs/')) return { status: 500, data: { message: 'down' } };
    return { data: null };
  });
  const res = await billing().submitClaim({ image: { data: 'aGk=', mediaType: 'image/png' }, method: 'bkash', replace: true });
  assert.equal(res.success, false);
  assert.equal(res.code, 'upload_failed');
  assert.equal(failed.filter((c) => c.method === 'DELETE').length, 0, 'nothing was taken away');

  // The upload and the new row succeed: then the old one goes, after the insert.
  const ok = fakeFetch(t, (call) => {
    if (call.url.includes('/rest/v1/payment_claims') && call.method === 'GET') return { data: pending };
    if (call.url.includes('/rest/v1/payment_claims') && call.method === 'POST') return { status: 201, data: [{ ref: 'NEW', status: 'pending', order_kind: 'lifetime', method: 'bkash', submitted_at: 'y' }] };
    return { data: null };
  });
  const done = await billing().submitClaim({ image: { data: 'aGk=', mediaType: 'image/png' }, method: 'bkash', replace: true });
  assert.equal(done.success, true);
  const order = ok.filter((c) => c.url.includes('/rest/v1/payment_claims') && c.method !== 'GET').map((c) => c.method);
  assert.deepEqual(order, ['POST', 'DELETE']);
  assert.ok(ok.find((c) => c.method === 'DELETE').url.includes('ref=eq.OLD'));
});
