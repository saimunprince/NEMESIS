'use strict';
// The phone page's call setup and photo send (phone/app.js), run on stand-ins for the browser:
// a second tap while dialing starts nothing, a hang-up while dialing releases the microphone, and
// a photo whose call ends mid-send is dropped instead of throwing or going into another call.
// Run: node --test tests/node/phone-page-call.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', '..', 'phone', 'app.js'), 'utf8');

function slice(from, to) {
  const start = SOURCE.indexOf(from);
  const end = SOURCE.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `phone/app.js no longer has ${from}`);
  return SOURCE.slice(start, end);
}

const PARTS = [
  slice('async function startCall() {', 'async function onAnswer('),
  slice('function endCall(', '// ── the emblem'),
  slice("$('photo-file').addEventListener('change'", 'function onPhotoReply('),
].join('\n');

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

function element() {
  const handlers = {};
  return {
    handlers,
    hidden: true,
    textContent: '',
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {} },
    setAttribute() {},
    querySelector: () => ({ textContent: '' }),
    addEventListener(type, fn) { handlers[type] = fn; },
    play: () => Promise.resolve(),
  };
}

/** Load the call code with every browser dependency replaced by a controllable stand-in. */
function page() {
  const elements = new Map();
  const $ = (id) => { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); };
  const env = {
    mics: [],          // pending getUserMedia calls: { gate, stream }
    relays: [],        // pending relayServers calls
    peers: [],
    sent: [],
    shrinks: [],
  };
  const getUserMedia = () => {
    const gate = deferred();
    const stream = { stopped: 0, getTracks() { return [{ stop: () => { stream.stopped += 1; } }]; }, getAudioTracks() { return this.getTracks(); } };
    env.mics.push({ gate, stream });
    return gate.promise.then(() => stream);
  };
  const relayServers = () => { const gate = deferred(); env.relays.push(gate); return gate.promise; };
  class RTCPeerConnection {
    constructor() {
      this.closed = false;
      this.channel = { readyState: 'open', bufferedAmount: 0, sentItems: [], send(item) { this.sentItems.push(item); }, close() { this.readyState = 'closed'; } };
      env.peers.push(this);
    }
    addTrack() {}
    createDataChannel() { return this.channel; }
    createOffer() { return Promise.resolve({ sdp: 'v=0' }); }
    setLocalDescription() { return Promise.resolve(); }
    close() { this.closed = true; }
  }
  const factory = new Function(
    '$', 'say', 'navigator', 'relayServers', 'RTCPeerConnection', 'crypto', 'currentPc', 'send', 'setPhase', 'document',
    'drawHome', 'tuneVoice', 'startMeter', 'stopMeter', 'onPhotoReply', 'shrink', 'EVENT', 'PHOTO_CHANNEL', 'PHOTO_MAX_BYTES',
    'PHOTO_CHUNK', 'ENDED', 'orb', 'target',
    `let call = null; let dialing = null;\n${PARTS}\nreturn { startCall, endCall, get call() { return call; }, get dialing() { return dialing; } };`,
  );
  let ids = 0;
  const api = factory(
    $, (el, text) => { el.textContent = text || ''; }, { mediaDevices: { getUserMedia } }, relayServers, RTCPeerConnection,
    { randomUUID: () => `id${++ids}` }, () => true, (event, payload) => { env.sent.push({ event, payload }); return Promise.resolve(); },
    () => {}, { body: { classList: { add() {}, remove() {} } } }, () => {}, (sdp) => sdp, () => {}, () => {}, () => {},
    (file) => { const gate = deferred(); env.shrinks.push(gate); return gate.promise; },
    { offer: 'earbud-offer', hangup: 'earbud-hangup', ice: 'earbud-ice' }, 'jarvis-photo', 3 * 1024 * 1024, 16 * 1024,
    { ended: 'Call ended.' }, { phase: 'off' }, 'pc1',
  );
  return { api, env, $ };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('a second tap while dialing starts no second call', async () => {
  const { api, env } = page();
  const first = api.startCall();
  const second = api.startCall();
  await tick();
  assert.equal(env.mics.length, 1, 'only one microphone request');
  env.mics[0].gate.resolve();
  await tick();
  env.relays[0].resolve([]);
  await Promise.all([first, second]);
  assert.equal(env.peers.length, 1);
  assert.ok(api.call);
  assert.equal(api.dialing, null);
  assert.equal(env.sent.filter((s) => s.event === 'earbud-offer').length, 1);
});

test('hanging up while the microphone is being asked for releases it and starts no call', async () => {
  const { api, env } = page();
  const dialing = api.startCall();
  await tick();
  api.endCall('hangup', true);
  env.mics[0].gate.resolve();
  await dialing;
  assert.equal(env.mics[0].stream.stopped, 1, 'microphone track stopped');
  assert.equal(env.peers.length, 0);
  assert.equal(env.relays.length, 0, 'relay list not fetched for a cancelled call');
  assert.equal(api.call, null);
  assert.equal(api.dialing, null);
});

test('hanging up while the relay list loads releases the microphone', async () => {
  const { api, env } = page();
  const dialing = api.startCall();
  env.mics[0].gate.resolve();
  await tick();
  api.endCall('hangup', true);
  env.relays[0].resolve([]);
  await dialing;
  assert.equal(env.mics[0].stream.stopped, 1);
  assert.equal(env.peers.length, 0);
  assert.equal(api.call, null);
  // A new tap afterwards dials normally.
  const again = api.startCall();
  env.mics[1].gate.resolve();
  await tick();
  env.relays[1].resolve([]);
  await again;
  assert.ok(api.call);
});

async function connected() {
  const ctx = page();
  const dialing = ctx.api.startCall();
  ctx.env.mics[0].gate.resolve();
  await tick();
  ctx.env.relays[0].resolve([]);
  await dialing;
  return ctx;
}

test('a photo whose call ends while it is being shrunk is dropped quietly', async () => {
  const { api, env, $ } = await connected();
  const channel = env.peers[0].channel;
  const sending = $('photo-file').handlers.change({ target: { files: [{}], value: 'x' } });
  await tick();
  api.endCall('ended', false);
  const endedNote = $('home-note').textContent;
  env.shrinks[0].resolve({ size: 10, arrayBuffer: async () => new ArrayBuffer(10) });
  await sending; // no TypeError
  assert.deepEqual(channel.sentItems, []);
  assert.equal($('home-note').textContent, endedNote, 'the call-ended note is left as it was');
});

test('a photo is never sent into a newer call', async () => {
  const { api, env, $ } = await connected();
  const sending = $('photo-file').handlers.change({ target: { files: [{}], value: 'x' } });
  await tick();
  api.endCall('hangup', true);
  const next = api.startCall();
  env.mics[1].gate.resolve();
  await tick();
  env.relays[1].resolve([]);
  await next;
  env.shrinks[0].resolve({ size: 10, arrayBuffer: async () => new ArrayBuffer(10) });
  await sending;
  assert.deepEqual(env.peers[0].channel.sentItems, []);
  assert.deepEqual(env.peers[1].channel.sentItems, []);
});

test('a photo in a live call is sent whole', async () => {
  const { env, $ } = await connected();
  const sending = $('photo-file').handlers.change({ target: { files: [{}], value: 'x' } });
  await tick();
  env.shrinks[0].resolve({ size: 20000, arrayBuffer: async () => new ArrayBuffer(20000) });
  await sending;
  const items = env.peers[0].channel.sentItems;
  assert.equal(items.length, 4); // header, two chunks, end
  assert.equal(JSON.parse(items[0]).t, 'photo');
  assert.equal(JSON.parse(items[3]).t, 'end');
});
