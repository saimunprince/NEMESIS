'use strict';
// Clean-room stage 1 (docs/cleanroom/ipc-misc.md, "visual-memory:*"): black-box tests that add to
// tests/node/ipc-visual-memory.test.js: no service, the face channels' shaping and limits, and
// error texts that never carry numbers or messages.
// Run: node --test tests/node/cleanroom-ipc-visual-memory-handlers.test.js
const test = require('node:test');
const assert = require('node:assert/strict');

const { invoke, handlers } = require('./_ipc-electron-stub');
const { registerVisualMemoryHandlers, MAX_IMAGE_CHARS } = require('../../electron/main/ipc/visual-memory-handlers');

const mainContents = { id: 'main' };
const calls = [];
const svc = new Proxy({}, {
  get(_t, prop) {
    if (prop === 'then') return undefined;
    return (...args) => {
      calls.push([prop, ...args]);
      if (prop === 'faceStatus') { const e = new Error('vector [0.1, 0.2] broke'); e.code = 'EBADVEC'; throw e; }
      if (prop === 'listPhotos') throw new Error('secret message');
      return { ok: true, prop };
    };
  },
});
let current = svc;
let mainWin = { isDestroyed: () => false, webContents: mainContents };
registerVisualMemoryHandlers({ getVisualMemoryService: () => current, getMainWindow: () => mainWin });

const CHANNELS = [
  'visual-memory:photos', 'visual-memory:thumb', 'visual-memory:open', 'visual-memory:save', 'visual-memory:forget',
  'visual-memory:face-status', 'visual-memory:face-identify', 'visual-memory:face-photo',
  'visual-memory:face-enroll', 'visual-memory:face-rename', 'visual-memory:face-forget',
];
const vec = (n = 128) => Array.from({ length: n }, (_, i) => String(i / 10));

test('registers the eleven visual-memory channels', () => {
  for (const ch of CHANNELS) assert.ok(handlers.has(ch), ch);
});

test('no service: every channel answers not_initialised', async () => {
  current = null;
  try {
    for (const ch of CHANNELS) assert.deepEqual(await invoke(ch, {}, mainContents), { ok: false, reason: 'not_initialised' }, ch);
  } finally { current = svc; }
});

test('face enroll / rename / forget: main window only; the others may be used from any window', async () => {
  calls.length = 0;
  for (const ch of ['visual-memory:face-enroll', 'visual-memory:face-rename', 'visual-memory:face-forget']) {
    assert.deepEqual(await invoke(ch, {}, { id: 'player' }), { ok: false, reason: 'forbidden' }, ch);
  }
  mainWin = null;
  assert.deepEqual(await invoke('visual-memory:face-forget', {}, mainContents), { ok: false, reason: 'forbidden' });
  mainWin = { isDestroyed: () => true, webContents: mainContents };
  assert.deepEqual(await invoke('visual-memory:face-forget', {}, mainContents), { ok: false, reason: 'forbidden' });
  mainWin = { isDestroyed: () => false, webContents: mainContents };
  assert.equal(calls.length, 0);
  assert.deepEqual(await invoke('visual-memory:face-photo', { side: 100 }, { id: 'player' }), { ok: true, prop: 'facePhoto' });
  assert.deepEqual(await invoke('visual-memory:face-identify', { frames: [] }, { id: 'player' }), { ok: true, prop: 'identify' });
});

test('face-enroll: only 128-number prints, at most 12, as numbers; name, photo and memory shaped', async () => {
  calls.length = 0;
  const templates = [vec(), vec(127), 'x', ...Array.from({ length: 14 }, () => vec())];
  await invoke('visual-memory:face-enroll', {
    templates, name: 'N'.repeat(100), photo: 'data:image/jpeg;base64,AA',
    memory: { title: 'T'.repeat(200), story: 'S'.repeat(2000), feeling: 'F'.repeat(100) },
  }, mainContents);
  const [, arg] = calls[0];
  assert.equal(arg.templates.length, 10); // the first 12 entries, minus the two that are not 128-number lists
  assert.equal(typeof arg.templates[0][1], 'number');
  assert.equal(arg.name.length, 80);
  assert.equal(arg.photo, 'data:image/jpeg;base64,AA');
  assert.deepEqual([arg.memory.title.length, arg.memory.story.length, arg.memory.feeling.length], [120, 1200, 80]);
  calls.length = 0;
  await invoke('visual-memory:face-enroll', { templates: 'x', photo: 5, memory: 'm' }, mainContents);
  assert.deepEqual(calls[0][1], { templates: [], name: '', photo: null, memory: null });
  calls.length = 0;
  await invoke('visual-memory:face-enroll', { photo: 'a'.repeat(MAX_IMAGE_CHARS + 1) }, mainContents);
  assert.equal(calls[0][1].photo, null);
});

test('face-identify: up to 4 frames of up to 4 faces with a 128-number print each', async () => {
  calls.length = 0;
  const face = { embedding: vec(), clear: true, extra: 'dropped' };
  const frames = [[face, { embedding: vec(5) }, face, face, face, face], 'bad', [], [face], [face]];
  await invoke('visual-memory:face-identify', { frames });
  const got = calls[0][1];
  assert.equal(got.length, 4);
  assert.equal(got[0].length, 3); // 4 faces looked at, one dropped for a short print
  assert.deepEqual(Object.keys(got[0][0]), ['embedding', 'clear']);
  assert.equal(got[0][0].clear, true);
  assert.deepEqual(got[1], []);
  calls.length = 0;
  await invoke('visual-memory:face-identify', { frames: 'x' });
  assert.deepEqual(calls[0][1], []);
});

test('save: people as a list (20 of 80) or one string (800); text fields clipped', async () => {
  calls.length = 0;
  await invoke('visual-memory:save', {
    image: { clipboard: true }, title: 't'.repeat(300), story: 's'.repeat(9000),
    people: Array.from({ length: 25 }, () => 'p'.repeat(100)), feeling: 'f'.repeat(300), source: 'camera-and-more-text',
  });
  const a = calls[0][1];
  assert.deepEqual(a.image, { clipboard: true });
  assert.deepEqual([a.title.length, a.story.length, a.feeling.length, a.source.length], [200, 8000, 200, 20]);
  assert.equal(a.people.length, 20);
  assert.equal(a.people[0].length, 80);
  calls.length = 0;
  await invoke('visual-memory:save', { people: 'q'.repeat(900), image: { nothing: true } });
  assert.equal(calls[0][1].people.length, 800);
  assert.deepEqual(calls[0][1].image, {});
});

test('rename keeps 80 characters; thumb and face-photo sizes are 1..800 or the default', async () => {
  calls.length = 0;
  await invoke('visual-memory:face-rename', { name: 'r'.repeat(90) }, mainContents);
  await invoke('visual-memory:face-photo', { side: 5000 });
  await invoke('visual-memory:face-photo', { side: -3 });
  await invoke('visual-memory:thumb', { path: 'a.jpg', side: '300' });
  assert.equal(calls[0][1].length, 80);
  assert.equal(calls[1][1], 800);
  assert.equal(calls[2][1], undefined);
  assert.deepEqual(calls[3].slice(1), ['a.jpg', 300]);
});

test('service errors give only a short error code (never a message or numbers)', async () => {
  assert.deepEqual(await invoke('visual-memory:face-status'), { ok: false, reason: 'error', text: 'EBADVEC' });
  assert.deepEqual(await invoke('visual-memory:photos'), { ok: false, reason: 'error', text: 'error' });
});

test('a non-object payload or prototype keys are bad_input with a plain text', async () => {
  assert.deepEqual(await invoke('visual-memory:photos', 'x'), { ok: false, reason: 'bad_input', text: 'That request was not valid.' });
  const r = await invoke('visual-memory:save', { image: { data: 'a'.repeat(MAX_IMAGE_CHARS + 1) } });
  assert.deepEqual(r, { ok: false, reason: 'bad_input', text: 'That picture is too large to keep (over 40 MB).' });
});
