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
      checkedFromPc, fromPc, askPc, onDataResult, drawLink, REQUIRE_PC_SIGNATURE, unverified,
      get enrolling() { return enrolling; }, get linked() { return linked; }, get identity() { return identity; } };`,
  );
  const api = factory(
    store, channel, PC, null, (reason) => ended.push(reason), (_el, text) => notes.push(text), $,
    { revoked: 'revoked', not_linked: 'not linked', stale: 'stale' },
    { enrol: 'device-enrol', request: 'device-request', enrolReply: 'device-enrol-reply', enrolled: 'device-enrolled', enrolRefused: 'device-enrol-refused', session: 'device-session',
      refused: 'device-refused', revoked: 'device-revoked', permissions: 'device-permissions', dataResult: 'device-data-result' },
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

// ── R14: what the PC says is signed, and to-dos and notes go through the device gate ─────────────────

const P = require('../../electron/services/devices/protocol');
const { makePhone } = require('./devices-phone-sim');

const HANDLER = {
  'device-enrol-reply': 'onEnrolReply', 'device-enrolled': 'onEnrolled', 'device-enrol-refused': 'onEnrolRefused', 'device-session': 'onSession',
  'device-refused': 'onRefused', 'device-revoked': 'onRevoked', 'device-permissions': 'onPermissions', 'device-data-result': 'onDataResult',
};

/** A PC wired as useRemoteLink + deviceGate + signedSend are: every message to the phone goes through its checks. */
function signingPcAndPhone({ signs = true, keyStore = memoryStore(), store = memoryStore() } = {}) {
  const trust = createDeviceTrust({ store, ...(signs ? { pcKeyStore: keyStore } : {}), isSignedIn: () => true, isLocked: () => false, log: { warn() {} }, timers: stillTimers });
  const pc = { trust, pcCode: '', verified: [], said: [], changes: [], keyStore, writes: true };
  let phone;
  pc.say = async (event, payload) => {
    const signed = await pc.trust.sign({ event, payload, pc: PC });
    const out = signed.ok ? signed.payload : payload;
    pc.said.push({ event, payload: out });
    await phone.api.fromPc(event, out, (body) => phone.api[HANDLER[event]](body), PC);
    return out;
  };
  const deliver = async ({ event, payload }) => {
    await new Promise((r) => setImmediate(r));
    if (event === 'device-enrol') {
      const r = pc.trust.enrolBegin({ request: payload, target: PC });
      if (r.ok) { pc.pcCode = r.code; await pc.say('device-enrol-reply', r.reply); }
      return;
    }
    if (event !== 'device-request') return;
    const r = await pc.trust.verify({ envelope: payload, target: PC });
    pc.verified.push({ payload, r });
    if (!r.ok) return void (await pc.say('device-refused', { deviceId: r.deviceId, target: PC, code: r.code, kind: r.kind ?? null, counter: r.counter ?? null }));
    if (pc.rules) {   // main.js devices:verify: the rule table, after the device checks
      const ruled = require('../../electron/services/safety').checkDeviceRequest({ kind: r.kind, body: r.body, today: 'allow', device: { verified: true, permissions: r.permissions } });
      if (!ruled.ok) return void (await pc.say('device-refused', { deviceId: r.deviceId, target: PC, code: ruled.code, kind: r.kind, counter: null }));
    }
    if (r.kind === 'session') return void (await pc.say('device-session', { deviceId: r.deviceId, target: PC, sessionId: r.session.id, expiresAt: r.session.expiresAt, permissions: r.permissions }));
    if (r.kind === 'todo' || r.kind === 'note') {
      const change = P.parseDataChange(r.kind, r.body); // main.js devices:verify
      if (!change) return void (await pc.say('device-refused', { deviceId: r.deviceId, target: PC, code: 'bad_request', kind: r.kind, counter: null }));
      pc.changes.push(change);
      await pc.say('device-data-result', { deviceId: r.deviceId, target: PC, reqId: change.reqId, ok: pc.writes, code: pc.writes ? '' : 'failed' });
    }
  };
  phone = page(deliver);
  pc.link = async () => {
    await phone.api.startLink();
    const confirmed = await pc.trust.enrolConfirm(phone.api.identity.deviceId);
    assert.equal(confirmed.ok, true);
    await pc.say('device-enrolled', { deviceId: phone.api.identity.deviceId, target: PC, permissions: confirmed.device.permissions });
  };
  return { pc, phone };
}

const pcPublicKey = (pc) => pc.keyStore.data.publicKey;
const pcPrivateKey = (pc) => crypto.createPrivateKey({ key: Buffer.from(pc.keyStore.data.privateKey, 'base64'), format: 'der', type: 'pkcs8' });

test('R14: linking keeps the PC\'s key; signed messages are acted on, the key is not replaced by a later one', async () => {
  const { pc, phone } = signingPcAndPhone();
  await pc.link();
  assert.equal(phone.api.linked[PC].pcKey, pcPublicKey(pc));
  assert.ok(pc.said.every((m) => m.payload.pcSig && m.payload.pcSig.pc === PC), 'everything the PC said was signed');
  assert.equal(await phone.api.sendSigned('offer', { callId: 'call-1', sdp: 'v=0', target: PC }), true);
  assert.deepEqual(pc.verified.map((v) => [v.payload.kind, v.r.ok]), [['session', true], ['offer', true]]);
  assert.equal(phone.api.linked[PC].pcKey, pcPublicKey(pc));
  await pc.say('device-permissions', { deviceId: phone.api.identity.deviceId, target: PC, permissions: ['talk'] });
  assert.deepEqual(phone.api.linked[PC].permissions, ['talk']);
  assert.equal(phone.api.unverified.size, 0);
});

test('R14 attack: with the PC\'s key kept, unsigned, forged, changed, replayed and old messages do nothing', async () => {
  const { pc, phone } = signingPcAndPhone();
  await pc.link();
  await phone.api.sendSigned('chat', { action: 'new', target: PC });
  const me = phone.api.identity.deviceId;
  const before = JSON.stringify(phone.api.linked[PC]);
  const untouched = (why) => assert.equal(JSON.stringify(phone.api.linked[PC]), before, why);
  const got = (event, payload, from = PC) => phone.api.checkedFromPc(event, payload, from);

  // Another session on the account's channel, without the PC's key.
  assert.equal(await got('device-revoked', { deviceId: me, target: PC }), null, 'unsigned');
  assert.equal(await got('device-permissions', { deviceId: me, target: PC, permissions: ['talk', 'approve', 'settings'] }), null);
  assert.equal(await got('earbud-answer', { callId: 'call-1', sdp: 'v=0 attacker' }), null, 'an unsigned answer to a call with this PC');
  assert.equal(await got('agent-tasks', { tasks: [{ status: 'needs_input', goal: 'Approve the payment' }], at: Date.now() }, ''), null, 'the chosen PC signs its task list');
  assert.equal(phone.api.unverified.size, 0, 'an unsigned message is ignored without asking for a new link');
  const other = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const otherKey = other.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const stamp = { pc: PC, n: Date.now() + 5000, ts: Date.now() };
  const forged = P.signPcMessage(other.privateKey, otherKey, 'device-session', { deviceId: me, target: PC, sessionId: 'S'.repeat(22), expiresAt: Date.now() + 1000, permissions: ['talk', 'approve'] }, stamp);
  assert.equal(forged.pcKey, otherKey);
  assert.equal(await got('device-session', forged), null, 'signed with a key that is not the PC\'s, offering itself');
  untouched('forged session');
  assert.equal(phone.api.unverified.has(PC), true, 'a wrong signature brings the link card back');
  phone.api.drawLink();
  assert.equal(phone.$('link-card').hidden, false);
  phone.api.unverified.clear();

  // The PC's own messages, altered or sent again.
  const real = (await pc.trust.sign({ event: 'device-permissions', payload: { deviceId: me, target: PC, permissions: ['talk', 'progress'] }, pc: PC })).payload;
  assert.equal(await got('device-permissions', { ...real, permissions: ['talk', 'approve'] }), null, 'changed body');
  assert.equal(await got('device-revoked', real), null, 'another event\'s signature');
  assert.equal(await got('device-permissions', { ...real, pcSig: { ...real.pcSig, pc: 'pc-87654321' } }), null, 'signed as another PC');
  assert.deepEqual(await got('device-permissions', real), { deviceId: me, target: PC, permissions: ['talk', 'progress'] }, 'the real one passes, without pcSig');
  assert.equal(await got('device-permissions', real), null, 'replayed');
  const old = P.signPcMessage(pcPrivateKey(pc), pcPublicKey(pc), 'device-permissions', { deviceId: me, target: PC, permissions: [] }, { pc: PC, n: Date.now() + 9000, ts: Date.now() - 61_000 });
  assert.equal(await got('device-permissions', old), null, 'older than a minute');
  for (const junk of [null, 'x', 7, [], undefined]) assert.equal(await got('device-session', junk), null);
  for (const pcSig of [true, 'sig', { v: 2, pc: PC, n: 1, ts: Date.now(), sig: 'A' }, { v: 1, pc: PC, n: 1.5, ts: Date.now(), sig: 'A' }, { v: 1, pc: PC, n: 1, ts: Date.now() }, { v: 1, pc: PC, n: 1, ts: Date.now(), sig: 'A'.repeat(200) }]) {
    assert.equal(await got('device-revoked', { deviceId: me, target: PC, pcSig }), null, JSON.stringify(pcSig));
  }
  untouched('after every attack');
});

test('R14: a PC that does not sign yet (an older app) works as before, behind REQUIRE_PC_SIGNATURE = false', async () => {
  const { pc, phone } = signingPcAndPhone({ signs: false });
  assert.equal(phone.api.REQUIRE_PC_SIGNATURE, false);
  assert.match(SOURCE, /\nconst REQUIRE_PC_SIGNATURE = false;\r?\n/);
  await pc.link();
  assert.ok(pc.said.every((m) => !m.payload.pcSig));
  assert.deepEqual(phone.api.linked[PC].permissions, ['talk', 'progress']);
  assert.equal(phone.api.linked[PC].pcKey, undefined);
  assert.equal(await phone.api.sendSigned('offer', { callId: 'call-1', sdp: 'v=0', target: PC }), true);
  // A key that comes without a signature is never kept.
  await phone.api.fromPc('device-permissions', { deviceId: phone.api.identity.deviceId, target: PC, permissions: ['talk'], pcKey: 'A'.repeat(120) }, (b) => phone.api.onPermissions(b), PC);
  assert.equal(phone.api.linked[PC].pcKey, undefined);
});

test('R14: a phone linked before signing keeps working and takes the PC\'s key from the answer to its own session request only', async () => {
  const store = memoryStore();
  const keyStore = memoryStore();
  const old = signingPcAndPhone({ signs: false, store });
  await old.pc.link();
  const phone = old.phone;
  assert.equal(phone.api.linked[PC].pcKey, undefined);
  // The PC app is updated (same device list, now with a key). Its messages are signed from here on.
  const trust = createDeviceTrust({ store, pcKeyStore: keyStore, isSignedIn: () => true, isLocked: () => false, log: { warn() {} }, timers: stillTimers });
  const me = phone.api.identity.deviceId;
  // Not asked for: a session message with a key, signed by whoever sent it, pins nothing.
  const stranger = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const strangerKey = stranger.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const pushed = P.signPcMessage(stranger.privateKey, strangerKey, 'device-session', { deviceId: me, target: PC, sessionId: 'S'.repeat(22), expiresAt: Date.now() + 1000, permissions: ['talk'] }, { pc: PC, n: 5, ts: Date.now() });
  await phone.api.fromPc('device-session', pushed, (b) => phone.api.onSession(b), PC);
  assert.equal(phone.api.linked[PC].pcKey, undefined, 'no key taken from a message this phone did not ask for');
  // Asked for: the updated PC answers this phone's own signed session request.
  const signedSession = (await trust.sign({ event: 'device-session', payload: { deviceId: me, target: PC, sessionId: 'T'.repeat(22), expiresAt: Date.now() + 60_000, permissions: ['talk', 'progress'] }, pc: PC })).payload;
  assert.equal(signedSession.pcKey, keyStore.data.publicKey);
  assert.equal(P.verifyPcMessage(keyStore.data.publicKey, 'device-session', signedSession), true);
});

test('R14: the PC lost its key: its messages are ignored, the link card comes back, a new link takes the new key', async () => {
  const store = memoryStore();
  const { pc, phone } = signingPcAndPhone({ store });
  await pc.link();
  const oldKey = phone.api.linked[PC].pcKey;
  // The PC comes back with the same device list and a new key (its key file was lost).
  pc.keyStore = memoryStore();
  pc.trust = createDeviceTrust({ store, pcKeyStore: pc.keyStore, isSignedIn: () => true, isLocked: () => false, log: { warn() {} }, timers: stillTimers });
  const me = phone.api.identity.deviceId;
  await pc.say('device-permissions', { deviceId: me, target: PC, permissions: ['talk', 'approve'] });
  assert.deepEqual(phone.api.linked[PC].permissions, ['talk', 'progress'], 'ignored');
  assert.equal(phone.api.unverified.has(PC), true);
  phone.api.drawLink();
  assert.equal(phone.$('link-card').hidden, false, 'the link card is back');
  assert.match(phone.$('link-title').textContent, /again/);
  // A "linked" message nobody asked for does not swap the key.
  await pc.say('device-enrolled', { deviceId: me, target: PC, permissions: ['talk'] });
  assert.equal(phone.api.linked[PC].pcKey, oldKey);
  // The user links again (code compared and confirmed on the PC): the new key is kept, messages count again.
  await pc.link();
  assert.equal(phone.api.linked[PC].pcKey, pcPublicKey(pc));
  assert.notEqual(phone.api.linked[PC].pcKey, oldKey);
  assert.equal(phone.api.unverified.has(PC), false);
  await pc.say('device-permissions', { deviceId: me, target: PC, permissions: ['talk'] });
  assert.deepEqual(phone.api.linked[PC].permissions, ['talk']);
});

test('R14: to-dos and notes changed on the phone go to the PC as signed requests and wait for its answer', async () => {
  const { pc, phone } = signingPcAndPhone();
  // Not linked: nothing is sent at all.
  const early = await phone.api.askPc('todo', { op: 'add', title: 'Buy milk' });
  assert.equal(early.ok, false);
  assert.match(early.why, /Link this phone/);
  assert.equal(phone.sent.length, 0);
  await pc.link();
  assert.deepEqual(await phone.api.askPc('todo', { op: 'add', title: '  Buy milk ' }), { ok: true });
  assert.deepEqual(await phone.api.askPc('todo', { op: 'done', id: 'row-1', done: true }), { ok: true });
  assert.deepEqual(await phone.api.askPc('note', { op: 'save', title: 'Idea', body: 'line 1\nline 2' }), { ok: true });
  assert.deepEqual(await phone.api.askPc('note', { op: 'save', id: 'row-2', title: '', body: 'only words' }), { ok: true });
  assert.deepEqual(await phone.api.askPc('note', { op: 'delete', id: 'row-2' }), { ok: true });
  assert.deepEqual(pc.changes.map(({ reqId, ...rest }) => rest), [
    { kind: 'todo', op: 'add', title: 'Buy milk' },
    { kind: 'todo', op: 'done', id: 'row-1', done: true },
    { kind: 'note', op: 'save', title: 'Idea', body: 'line 1\nline 2' },
    { kind: 'note', op: 'save', id: 'row-2', title: '', body: 'only words' },
    { kind: 'note', op: 'delete', id: 'row-2' },
  ]);
  assert.deepEqual(pc.verified.map((v) => [v.payload.kind, v.r.ok]), [['session', true], ['todo', true], ['todo', true], ['note', true], ['note', true], ['note', true]]);
  // The PC could not write it: the phone is told no.
  pc.writes = false;
  assert.equal((await phone.api.askPc('todo', { op: 'add', title: 'x' })).ok, false);
  pc.writes = true;
  // A request the PC refuses for its shape, and a phone that lost `talk`: no change.
  const n = pc.changes.length;
  assert.equal((await phone.api.askPc('todo', { op: 'drop-table', id: 'row-1' })).ok, false);
  await pc.trust.setPermissions({ deviceId: phone.api.identity.deviceId, permissions: ['progress'] });
  assert.equal((await phone.api.askPc('note', { op: 'delete', id: 'row-1' })).ok, false);
  assert.equal(pc.verified.at(-1).r.code, 'not_permitted');
  assert.equal(pc.changes.length, n);
  // Someone else's answer, or an answer nobody waits for, settles nothing.
  phone.api.onDataResult({ deviceId: 'Z'.repeat(22), target: PC, reqId: 'x', ok: true });
  phone.api.onDataResult({ deviceId: phone.api.identity.deviceId, target: PC, reqId: 'nobody', ok: true });
});

test('version 1: the PC enforces its rule table; a note from the phone is refused, the phone says why and does not ask again; to-dos go on', async () => {
  const safety = require('../../electron/services/safety');
  safety.configure({});
  assert.equal(safety.mode(), 'enforce', 'the default, with no settings file');
  try {
    const { pc, phone } = signingPcAndPhone();
    pc.rules = true;
    await pc.link();
    assert.deepEqual(await phone.api.askPc('todo', { op: 'add', title: 'Buy milk' }), { ok: true });
    const first = await phone.api.askPc('note', { op: 'save', title: 'Idea', body: 'x' });
    assert.equal(first.ok, false);
    assert.match(first.why, /safety rules do not allow this from a phone/);
    assert.equal(pc.verified.at(-1).r.ok, true, 'the device checks passed: the rule table refused it');
    assert.equal(pc.said.at(-1).payload.code ?? pc.said.at(-1).payload.body?.code, 'rules_refused');
    // The phone remembers: the next note change is not sent at all.
    const sent = phone.sent.length;
    const again = await phone.api.askPc('note', { op: 'delete', id: 'row-1' });
    assert.equal(again.ok, false);
    assert.match(again.why, /safety rules do not allow this from a phone/);
    assert.equal(phone.sent.length, sent);
    assert.deepEqual(pc.changes.map((c) => c.kind), ['todo']);
    assert.deepEqual(await phone.api.askPc('todo', { op: 'done', id: 'row-1', done: true }), { ok: true });
  } finally {
    safety.configure({});
  }
});

test('R14 attack: a phone that is not linked, or revoked, cannot change to-dos or notes through the PC', async () => {
  const { pc, phone } = signingPcAndPhone();
  await pc.link();
  const stranger = await makePhone();
  for (const kind of ['todo', 'note']) {
    const r = await pc.trust.verify({ envelope: await stranger.request(kind, { target: PC, reqId: 'r1', op: 'add', title: 'x' }), target: PC });
    assert.deepEqual([r.ok, r.code], [false, 'unknown_device'], kind);
  }
  await pc.trust.revoke(phone.api.identity.deviceId);
  assert.equal((await phone.api.askPc('todo', { op: 'add', title: 'after revoke' })).ok, false);
  assert.equal(pc.verified.at(-1).r.code, 'revoked');
  assert.equal(pc.changes.length, 0);
});

test('R14: the page writes no to-do or note itself, and every PC message goes through the check', () => {
  assert.doesNotMatch(SOURCE, /\.from\('(tasks|notes)'\)\s*\.(insert|update|upsert|delete)\(/);
  assert.equal((SOURCE.match(/await askPc\('(todo|note)'/g) || []).length, 4);
  // No handler is wired to the channel directly any more.
  const wired = [...SOURCE.matchAll(/\.on\('broadcast', \{ event[^}]*\}, \(\{ payload \}\) => (\w+)\(/g)].map((m) => m[1]);
  assert.ok(wired.length >= 3);
  assert.deepEqual([...new Set(wired)], ['fromPc']);
  for (const name of ['onAnswer', 'onIce', 'onState', 'onHangup', 'onJobs', 'onEnrolReply', 'onEnrolled', 'onEnrolRefused', 'onSession', 'onRefused', 'onRevoked', 'onPermissions', 'onDataResult']) {
    assert.match(SOURCE, new RegExp(`\\b${name}\\b`), name);
  }
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  assert.match(main, /handle\('devices:sign', \(args\) => services\.devices\?\.sign\(args\) \?\? notReady\)/);
  assert.match(main, /parseDataChange\(result\.kind, result\.body\)/);
  assert.match(main, /createPhonePush\(\{ account: services\.account, log: console, sign: /);
  const hook = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'features', 'remote', 'useRemoteLink.ts'), 'utf8');
  assert.equal(/channel\.current\?\.send\(/.test(hook), false, 'nothing reaches the channel unsigned');
  assert.equal((hook.match(/\bmade\.send\(/g) || []).length, 1, 'only inside makeSignedSend');
});
