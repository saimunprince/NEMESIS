'use strict';
// The phone page's side of trusted devices (phone/app.js, "this phone's link to the PC"), run
// against the PC's real gate (electron/services/devices): the phone's key and code, linking,
// a session, signed requests that pass, and the phone forgetting the link when it is revoked.
// Also: the page loads its account client from its own folder, not from another site (D01).
// Run: node --test tests/node/devices-phone-page.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createDeviceTrust, canonicalJson: pcCanonical } = require('../../electron/services/devices');
const { memoryStore, stillTimers } = require('./devices-phone-sim');

const ROOT = path.join(__dirname, '..', '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'phone', 'app.js'), 'utf8');
const PC = 'pc-12345678';

function slice(from, to) {
  const start = SOURCE.indexOf(from);
  const end = SOURCE.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `phone/app.js no longer has ${from}`);
  return SOURCE.slice(start, end);
}

const SECTION = slice("// ── this phone's link to the PC", "$('link-start').addEventListener");

function element() {
  return { hidden: true, textContent: '', classList: { toggle() {} }, addEventListener() {} };
}

/** The page's device code with browser parts replaced by stand-ins; `deliver` routes what it sends. */
function page(deliver) {
  const elements = new Map();
  const $ = (id) => { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); };
  const saved = new Map();
  const store = { get: (k) => (saved.has(k) ? saved.get(k) : null), set: (k, v) => saved.set(k, String(v)), drop: (k) => saved.delete(k) };
  const sent = [];
  const channel = { send: async (msg) => { sent.push(msg); await deliver(msg); return 'ok'; } };
  const notes = [];
  const ended = [];
  const factory = new Function(
    'store', 'channel', 'target', 'call', 'endCall', 'say', '$', 'ENDED', 'DEVICE', 'drawHome', 'currentPc', 'user', 'named',
    'crypto', 'indexedDB', 'navigator', 'TextEncoder', 'btoa', 'atob',
    `${SECTION}\nreturn { startLink, onEnrolReply, onEnrolled, onEnrolRefused, onSession, onRefused, onRevoked, onPermissions, sendSigned, ensureSession, canonicalJson, loadIdentity, allowed,
      get enrolling() { return enrolling; }, get linked() { return linked; }, get identity() { return identity; } };`,
  );
  const api = factory(
    store, channel, PC, null, (reason) => ended.push(reason), (_el, text) => notes.push(text), $,
    { revoked: 'revoked', not_linked: 'not linked', stale: 'stale' },
    { enrol: 'device-enrol', request: 'device-request' },
    () => {}, () => ({ deviceId: PC }), { id: 'user' }, (t) => t,
    crypto.webcrypto, { open() { throw new Error('no IndexedDB in this test'); } }, { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/131.0 Mobile Safari/537.36' },
    TextEncoder, (s) => Buffer.from(s, 'binary').toString('base64'), (s) => Buffer.from(s, 'base64').toString('binary'),
  );
  return { api, sent, notes, ended, $, store };
}

/** A PC with the real gate, wired to the page as useRemoteLink + deviceGate do. */
function pcAndPhone() {
  const events = [];
  const trust = createDeviceTrust({ store: memoryStore(), isSignedIn: () => true, isLocked: () => false, onEvent: (n, p) => events.push({ n, p }), log: { warn() {} }, timers: stillTimers });
  const pc = { trust, events, pcCode: '', verified: [] };
  let phone;
  const deliver = async ({ event, payload }) => {
    await new Promise((r) => setImmediate(r));
    if (event === 'device-enrol') {
      const r = trust.enrolBegin({ request: payload, target: PC });
      if (r.ok) {
        pc.pcCode = r.code;
        await phone.api.onEnrolReply(r.reply);
      } else if (r.deviceId) phone.api.onEnrolRefused({ deviceId: r.deviceId, target: PC, code: r.code });
      return;
    }
    if (event === 'device-request') {
      const r = await trust.verify({ envelope: payload, target: PC });
      pc.verified.push({ payload, r });
      if (!r.ok) return phone.api.onRefused({ deviceId: r.deviceId, target: PC, code: r.code, kind: r.kind });
      if (r.kind === 'session') phone.api.onSession({ deviceId: r.deviceId, target: PC, sessionId: r.session.id, expiresAt: r.session.expiresAt, permissions: r.permissions });
    }
  };
  phone = page(deliver);
  return { pc, phone };
}

test('D01: the page loads its account client from its own folder, pinned; nothing from esm.sh or any other site', () => {
  const html = fs.readFileSync(path.join(ROOT, 'phone', 'index.html'), 'utf8');
  assert.doesNotMatch(SOURCE, /esm\.sh|from\s+['"]https?:/);
  assert.doesNotMatch(html, /<script[^>]+src=["']https?:/i);
  assert.match(html, /<script src="\.\/vendor\/supabase-js-2\.120\.1\.umd\.js"><\/script>\s*<script type="module" src="\.\/app\.js">/);
  // The vendored file is the one recorded (sha256 of dist/umd/supabase.js in the npm tarball of
  // @supabase/supabase-js 2.120.1, whose sha512 matched the registry's integrity on 19 Dec 2026).
  const bytes = fs.readFileSync(path.join(ROOT, 'phone', 'vendor', 'supabase-js-2.120.1.umd.js'));
  assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), 'cd6b2c20154d569a06b18f3e73493db0e2d59b2ae44dd8317a046a8613ca5246');
  assert.ok(fs.existsSync(path.join(ROOT, 'phone', 'vendor', 'supabase-js-2.120.1.LICENSE.txt')));
  // And the PC serves it on the Wi-Fi link.
  assert.match(fs.readFileSync(path.join(ROOT, 'electron', 'services', 'phone-server.js'), 'utf8'), /'vendor\/supabase-js-2\.120\.1\.umd\.js'/);
});

test('D01: every local file the page loads is in the hosting pack and on the Wi-Fi link', (t) => {
  const os = require('os');
  const { execFileSync } = require('child_process');
  const html = fs.readFileSync(path.join(ROOT, 'phone', 'index.html'), 'utf8');
  const loads = [...html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="\.\/([^"]+)"/g)].map((m) => m[1]);
  assert.ok(loads.includes('vendor/supabase-js-2.120.1.umd.js') && loads.includes('app.js'));
  // Run the real pack tool on a copy (its own folder, a stand-in cloud.json), never in the repo.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-phone-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'tools'));
  fs.mkdirSync(path.join(dir, 'electron'));
  fs.copyFileSync(path.join(ROOT, 'tools', 'pack-phone.js'), path.join(dir, 'tools', 'pack-phone.js'));
  fs.cpSync(path.join(ROOT, 'phone'), path.join(dir, 'phone'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'electron', 'cloud.json'), JSON.stringify({ supabaseUrl: 'https://example.invalid', publishableKey: 'test' }));
  execFileSync(process.execPath, [path.join(dir, 'tools', 'pack-phone.js')], { cwd: dir, stdio: 'pipe' });
  const zip = fs.readFileSync(path.join(dir, 'release', 'phone-site.zip'));
  const names = [];
  for (let at = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])); at >= 0; at = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), at + 46)) {
    names.push(zip.toString('utf8', at + 46, at + 46 + zip.readUInt16LE(at + 28)));
  }
  for (const name of loads) assert.ok(names.includes(name), `the hosting pack leaves out ${name}`);
  assert.ok(names.includes('vendor/supabase-js-2.120.1.LICENSE.txt'), 'the licence goes with the vendored client');
  const server = fs.readFileSync(path.join(ROOT, 'electron', 'services', 'phone-server.js'), 'utf8');
  for (const name of loads) assert.ok(server.includes(`'${name}'`), `the Wi-Fi link does not serve ${name}`);
});

test("the page's canonical JSON is the PC's", () => {
  const { phone } = pcAndPhone();
  const samples = [
    { v: 1, ts: 1766140000000, sessionId: 'B'.repeat(22), kind: 'hangup', deviceId: 'A'.repeat(22), counter: 5, body: { target: 'pc-1', callId: 'c1' } },
    { b: 'a\u0001"\\/é\n', a: [1, null, true, { z: 1, Z: 2 }], gone: undefined },
    { body: { candidates: [{ candidate: 'candidate:1 1 udp 2122260223 192.168.1.2 54321 typ host', sdpMid: '0', sdpMLineIndex: 0 }] } },
  ];
  for (const s of samples) assert.equal(phone.api.canonicalJson(s), pcCanonical(s));
  assert.throws(() => phone.api.canonicalJson({ n: 0.5 }));
});

test('linking: the phone shows the same code as the PC; after the confirm a session starts and a call goes through', async () => {
  const { pc, phone } = pcAndPhone();
  await phone.api.startLink();
  assert.equal(phone.sent[0].event, 'device-enrol');
  assert.equal(phone.sent[0].payload.name, 'Android phone · Chrome');
  assert.equal(phone.sent[0].payload.platform, 'web');
  assert.match(phone.api.enrolling.code, /^\d{6}$/);
  assert.equal(phone.api.enrolling.code, pc.pcCode, 'both screens show the same code');
  assert.equal(phone.$('link-code').textContent, `${pc.pcCode.slice(0, 3)} ${pc.pcCode.slice(3)}`);
  // Not linked until the user confirms on the PC.
  assert.equal(phone.api.linked[PC], undefined);
  const confirmed = await pc.trust.enrolConfirm(phone.api.identity.deviceId);
  assert.equal(confirmed.ok, true);
  phone.api.onEnrolled({ deviceId: phone.api.identity.deviceId, target: PC, permissions: confirmed.device.permissions });
  assert.deepEqual(phone.api.linked[PC].permissions, ['talk', 'progress']);
  assert.equal(phone.api.enrolling, null);
  // A call: the page asks for a session first, then sends the offer signed.
  const ok = await phone.api.sendSigned('offer', { callId: 'call-1', sdp: 'v=0', target: PC, iceServers: [{ urls: ['stun:stun.l.google.com:19302'] }] });
  assert.equal(ok, true);
  const kinds = pc.verified.map((v) => [v.payload.kind, v.r.ok]);
  assert.deepEqual(kinds, [['session', true], ['offer', true]]);
  // Counters only go up.
  const counters = pc.verified.map((v) => v.payload.counter);
  assert.ok(counters[1] > counters[0]);
  // What the page may do follows what the PC said.
  assert.equal(phone.api.allowed(PC, 'talk'), true);
  assert.equal(phone.api.allowed(PC, 'send_photo'), false);
});

test('the same signed offer sent again is refused as replayed; a changed one as a bad signature', async () => {
  const { pc, phone } = pcAndPhone();
  await phone.api.startLink();
  await pc.trust.enrolConfirm(phone.api.identity.deviceId);
  await phone.api.sendSigned('offer', { callId: 'call-1', sdp: 'v=0', target: PC });
  const offer = pc.verified.find((v) => v.payload.kind === 'offer').payload;
  assert.equal((await pc.trust.verify({ envelope: offer, target: PC })).code, 'replayed');
  const changed = { ...offer, counter: offer.counter + 1000, body: { ...offer.body, sdp: 'v=1' } };
  assert.equal((await pc.trust.verify({ envelope: changed, target: PC })).code, 'bad_signature');
});

test('a phone that is not linked gets nothing through, and is told it must link', async () => {
  const { pc, phone } = pcAndPhone();
  const ok = await phone.api.sendSigned('offer', { callId: 'call-1', sdp: 'v=0', target: PC });
  assert.equal(ok, false);
  assert.deepEqual(pc.verified.map((v) => [v.payload.kind, v.r.code]), [['session', 'unknown_device']]);
  assert.equal(phone.api.linked[PC], undefined);
});

test('revoked on the PC: the next request is refused and the phone forgets the link', async () => {
  const { pc, phone } = pcAndPhone();
  await phone.api.startLink();
  await pc.trust.enrolConfirm(phone.api.identity.deviceId);
  phone.api.onEnrolled({ deviceId: phone.api.identity.deviceId, target: PC, permissions: ['talk', 'progress'] });
  assert.equal(await phone.api.sendSigned('chat', { action: 'new', target: PC }), true);
  await pc.trust.revoke(phone.api.identity.deviceId);
  await phone.api.sendSigned('hangup', { callId: 'call-1', from: 'phone', target: PC });
  assert.equal(pc.verified.at(-1).r.code, 'revoked');
  assert.equal(phone.api.linked[PC], undefined);
});

test('a refusal while linking is shown (locked PC)', async () => {
  const trust = createDeviceTrust({ store: memoryStore(), isSignedIn: () => true, isLocked: () => true, log: { warn() {} }, timers: stillTimers });
  let phone;
  phone = page(async ({ event, payload }) => {
    if (event !== 'device-enrol') return;
    const r = trust.enrolBegin({ request: payload, target: PC });
    phone.api.onEnrolRefused({ deviceId: r.deviceId, target: PC, code: r.code });
  });
  await phone.api.startLink();
  assert.equal(phone.api.enrolling, null);
  assert.match(phone.notes.at(-1), /Unlock Jarvis on your PC/);
});
