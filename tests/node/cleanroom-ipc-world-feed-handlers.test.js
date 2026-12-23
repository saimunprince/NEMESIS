'use strict';
// Clean-room stage 1 (docs/cleanroom/ipc-misc.md, "world-feed:get / world-feed:open"): black-box
// tests of the World Feed IPC channels and their thumbnail maker, with a fake ipcMain, a fake
// nativeImage and a pre-written cache file (so no network is used).
// Run: node --test tests/node/cleanroom-ipc-world-feed-handlers.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const stub = require('./_ipc-electron-stub');

const { invoke, electronStub, handlers, opened } = stub;
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-cr-wf-'));
electronStub.app.getPath = (name) => (name === 'userData' ? userData : os.tmpdir());
const fetches = [];
electronStub.net = { fetch: async (url) => { fetches.push(String(url)); throw new Error('no network in tests'); } };

const NOW = Date.now();
const URL_OK = 'https://www.reuters.com/world/kept-story-for-the-cache';
fs.writeFileSync(path.join(userData, 'world-feed.json'), JSON.stringify({
  version: 1,
  fetchedAt: NOW - 60_000,
  lastAttemptAt: NOW - 60_000,
  nextRefreshAt: NOW + 3_600_000,
  lastError: null,
  items: [{
    id: 'x', title: 'A headline that is long enough to keep', url: URL_OK, source: 'Reuters',
    domain: 'reuters.com', publishedAt: NOW - 3_600_000, image: null, country: null, topic: 'world',
  }],
}));

const { registerWorldFeedHandlers, makeThumbnail } = require('../../electron/main/ipc/world-feed-handlers');

registerWorldFeedHandlers();
test.after(() => fs.rmSync(userData, { recursive: true, force: true }));

function sender() {
  const s = { sent: [], destroyed: false, listeners: {} };
  s.isDestroyed = () => s.destroyed;
  s.send = (ch, payload) => s.sent.push([ch, payload]);
  s.once = (ev, fn) => { s.listeners[ev] = fn; };
  return s;
}

test('registers world-feed:get and world-feed:open', () => {
  assert.ok(handlers.has('world-feed:get'));
  assert.ok(handlers.has('world-feed:open'));
});

test('get: a non-object or prototype-key argument is "Invalid request"', async () => {
  for (const bad of ['force', 5, [true], JSON.parse('{"__proto__":{"a":1}}')]) {
    assert.deepEqual(await invoke('world-feed:get', bad, sender()), { ok: false, error: 'Invalid request' });
  }
});

test('get: answers the cached snapshot (no network while it is fresh) and subscribes the window', async () => {
  const s = sender();
  const snap = await invoke('world-feed:get', undefined, s);
  assert.equal(snap.ok, true);
  assert.equal(snap.items.length, 1);
  assert.equal(snap.items[0].url, URL_OK);
  assert.deepEqual(Object.keys(snap.items[0]).sort(), ['country', 'domain', 'id', 'image', 'publishedAt', 'source', 'title', 'topic', 'url']);
  assert.equal(snap.attribution, 'GDELT Project');
  assert.equal(snap.attributionUrl, 'https://www.gdeltproject.org/');
  assert.equal(snap.stale, false);
  assert.equal(typeof snap.refreshing, 'boolean');
  assert.equal(typeof s.listeners.destroyed, 'function', 'the window is forgotten when it is destroyed');
  assert.equal(fetches.length, 0);
  // `force` is read as a boolean; a truthy non-boolean is allowed.
  const again = await invoke('world-feed:get', { force: 0 }, s);
  assert.equal(again.ok, true);
});

test('open: only a link that is in the current feed opens, in the system browser', async () => {
  opened.urls.length = 0;
  assert.deepEqual(await invoke('world-feed:open', URL_OK), { ok: true });
  assert.deepEqual(opened.urls, [URL_OK]);
});

test('open: anything else is refused with the same words and nothing opens', async () => {
  opened.urls.length = 0;
  const refused = { ok: false, error: 'Link is not in the current feed' };
  const bad = [
    'https://www.reuters.com/world/another-story-not-in-feed', // valid https, not in the feed
    'http://www.reuters.com/world/kept-story-for-the-cache',    // http
    'https://user:pw@www.reuters.com/world/kept-story-for-the-cache',
    'javascript:alert(1)', 'file:///C:/Windows/win.ini', '', ' ', 42, null, undefined, { url: URL_OK },
    `https://www.reuters.com/${'a'.repeat(2050)}`,
    `${URL_OK} `,
  ];
  for (const url of bad) assert.deepEqual(await invoke('world-feed:open', url), refused, String(url).slice(0, 60));
  assert.deepEqual(opened.urls, []);
});

test('open: a failing system browser is a reply with the error text', async () => {
  const real = electronStub.shell.openExternal;
  electronStub.shell.openExternal = async () => { throw new Error('no browser'); };
  try {
    assert.deepEqual(await invoke('world-feed:open', URL_OK), { ok: false, error: 'no browser' });
  } finally { electronStub.shell.openExternal = real; }
});

function fakeImage(width, height, log, { emptyAfterCrop = false, jpeg = Buffer.from('JPEGDATA') } = {}) {
  const img = (w, h, empty = false) => ({
    isEmpty: () => empty,
    getSize: () => ({ width: w, height: h }),
    crop: (r) => { log.push(['crop', r]); return img(r.width, r.height, emptyAfterCrop); },
    resize: (o) => { log.push(['resize', o]); return img(o.width, o.height); },
    toJPEG: (q) => { log.push(['jpeg', q]); return jpeg; },
  });
  return img(width, height);
}

test('thumbnail: centre crop to 13:9, 260x180 JPEG at quality 72, as a data URL', () => {
  const log = [];
  const real = electronStub.nativeImage.createFromBuffer;
  electronStub.nativeImage.createFromBuffer = () => fakeImage(1300, 600, log);
  try {
    const url = makeThumbnail(Buffer.from('x'));
    assert.equal(url, `data:image/jpeg;base64,${Buffer.from('JPEGDATA').toString('base64')}`);
    assert.deepEqual(log[0], ['crop', { x: 216, y: 0, width: 867, height: 600 }]);
    assert.deepEqual(log[1], ['resize', { width: 260, height: 180, quality: 'good' }]);
    assert.deepEqual(log[2], ['jpeg', 72]);
    // A tall picture is cut top and bottom instead.
    log.length = 0;
    electronStub.nativeImage.createFromBuffer = () => fakeImage(400, 1000, log);
    makeThumbnail(Buffer.from('x'));
    assert.deepEqual(log[0], ['crop', { x: 0, y: 361, width: 400, height: 277 }]);
  } finally { electronStub.nativeImage.createFromBuffer = real; }
});

test('thumbnail: an unreadable, empty or zero-size picture gives null', () => {
  const real = electronStub.nativeImage.createFromBuffer;
  try {
    electronStub.nativeImage.createFromBuffer = () => ({ isEmpty: () => true });
    assert.equal(makeThumbnail(Buffer.from('x')), null);
    electronStub.nativeImage.createFromBuffer = () => fakeImage(0, 100, []);
    assert.equal(makeThumbnail(Buffer.from('x')), null);
    electronStub.nativeImage.createFromBuffer = () => fakeImage(100, 100, [], { emptyAfterCrop: true });
    assert.equal(makeThumbnail(Buffer.from('x')), null);
    electronStub.nativeImage.createFromBuffer = () => fakeImage(100, 100, [], { jpeg: Buffer.alloc(0) });
    assert.equal(makeThumbnail(Buffer.from('x')), null);
  } finally { electronStub.nativeImage.createFromBuffer = real; }
});
