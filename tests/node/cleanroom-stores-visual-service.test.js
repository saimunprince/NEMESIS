'use strict';
// Clean-room stage 1 (docs/cleanroom/stores.md, section "visual-memory/service"): the one door the
// IPC handlers use. Black-box over a real notes service in a temp folder, a fake nativeImage and
// a fake clipboard. The face store's vault is replaced through the documented `faces.vault` seam.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { VisualMemoryService, bytesFrom } = require('../../electron/services/visual-memory/service');
const { FileMemoryService } = require('../../electron/services/file-memory/service');

const DAY1 = new Date(2026, 10, 23, 10, 0).getTime();

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-cr-vmsvc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** nativeImage stand-in: any buffer not starting with "BAD" is a 100×80 picture. */
const nativeImage = {
  createFromBuffer: (buf) => {
    if (buf.subarray(0, 3).toString() === 'BAD') throw new Error('unreadable');
    return image(100, 80);
  },
  createFromBitmap: (data, size) => image(size.width, size.height),
};
function image(w, h) {
  return {
    isEmpty: () => false,
    getSize: () => ({ width: w, height: h }),
    resize: (o) => image(o.width, o.height),
    toBitmap: () => Buffer.alloc(w * h * 4),
    toJPEG: (q) => Buffer.from([0xff, 0xd8, 0xff, q, w, h]),
  };
}

function fakeVault() {
  return {
    check: () => ({ ok: true }),
    seal: async (text) => JSON.stringify({ enc: 'test-v1', data: Buffer.from(text).toString('base64') }),
    open: async (parsed) => Buffer.from(parsed.data, 'base64').toString('utf8'),
    isSealed: (parsed) => Boolean(parsed && parsed.enc === 'test-v1'),
  };
}

function setup(t, { owner = 'u-1', enabled = true, clipboard = null } = {}) {
  const dir = tmp(t);
  let clock = DAY1;
  let who = owner;
  const fileMemory = new FileMemoryService({ rootDir: path.join(dir, 'Memory'), ownerProvider: () => who, enabled, watch: false, legacy: {} });
  t.after(() => fileMemory.close());
  const svc = new VisualMemoryService({ fileMemory, facesRoot: path.join(dir, 'Faces'), ownerProvider: () => who, nativeImage, clipboard, now: () => clock, log: () => {} });
  return { svc, dir, fileMemory, setOwner: (o) => { who = o; }, advance: (ms) => { clock += ms; } };
}

const PNG_B64 = Buffer.from('png-bytes').toString('base64');
const templates = () => [Array.from({ length: 128 }, (_, i) => (i === 0 ? 1 : 0))];

test('bytesFrom: Buffer, base64 or a data: URL; anything else is null', () => {
  assert.deepEqual(bytesFrom(Buffer.from('a')), Buffer.from('a'));
  assert.deepEqual(bytesFrom(Buffer.from('hi').toString('base64')), Buffer.from('hi'));
  assert.deepEqual(bytesFrom(`data:image/png;base64,${Buffer.from('hi').toString('base64')}`), Buffer.from('hi'));
  assert.equal(bytesFrom('not base64 at all!'), null);
  assert.equal(bytesFrom(''), null);
  assert.equal(bytesFrom('===='), null, 'decodes to nothing');
  assert.equal(bytesFrom(42), null);
  assert.equal(bytesFrom(null), null);
});

test('status: signed in, signed out and switched off', (t) => {
  assert.deepEqual(setup(t).svc.status(), { ok: true, reason: undefined, photos: 0, face: { known: false } });
  assert.deepEqual(setup(t, { owner: '' }).svc.status(), { ok: false, reason: 'signed_out', photos: 0, face: { known: false } });
  assert.deepEqual(setup(t, { enabled: false }).svc.status(), { ok: false, reason: 'disabled', photos: 0, face: { known: false } });
});

test('signed out: every picture call answers plainly', async (t) => {
  const { svc } = setup(t, { owner: '' });
  assert.deepEqual(await svc.savePhoto({ image: { data: PNG_B64 }, title: 'x' }), { ok: false, text: 'They need to sign in to Jarvis before Memory can be used.' });
  assert.deepEqual(svc.listPhotos(), { ok: false, reason: 'signed_out', photos: [] });
  const off = { ok: false, text: 'Memory is not available.' };
  assert.deepEqual(svc.thumbnail('photo-memory/a.md'), off);
  assert.deepEqual(svc.openPhoto('photo-memory/a.md'), off);
  assert.deepEqual(await svc.updatePhoto('photo-memory/a.md', {}), off);
  assert.deepEqual(await svc.forgetPhoto('photo-memory/a.md'), off);
  assert.deepEqual(await svc.faceStatus(), { ok: false, reason: 'signed_out', self: null });
});

test('savePhoto: from base64, a data URL, the clipboard or a picture file; then list, open, update, forget', async (t) => {
  const clip = { readImage: () => ({ isEmpty: () => false, toPNG: () => Buffer.from('clip-png') }) };
  const { svc, dir } = setup(t, { clipboard: clip });
  const a = await svc.savePhoto({ image: { data: PNG_B64 }, title: 'Garden', story: 'Roses.', people: ['Ammi'], feeling: 'calm', source: 'panel' });
  assert.equal(a.ok, true, a.text);
  assert.equal(a.path, '/memories/photo-memory/2026-11-23-garden.md');
  const b = await svc.savePhoto({ image: { data: `data:image/png;base64,${PNG_B64}` }, title: 'Data url' });
  assert.equal(b.ok, true);
  const c = await svc.savePhoto({ image: { clipboard: true }, title: 'From clipboard', source: 'clipboard' });
  assert.equal(c.ok, true);
  const file = path.join(dir, 'pic.png');
  fs.writeFileSync(file, 'png');
  const d = await svc.savePhoto({ image: { path: `  ${file} ` }, title: 'From file', source: 'attachment' });
  assert.equal(d.ok, true, d.text);

  const listed = svc.listPhotos();
  assert.equal(listed.ok, true);
  assert.equal(listed.photos.length, 4);
  assert.equal(svc.status().photos, 4);
  const rel = 'photo-memory/2026-11-23-garden.md';
  assert.equal(svc.thumbnail(rel, 200).ok, true);
  const opened = svc.openPhoto(rel);
  assert.equal(opened.ok, true);
  assert.ok(opened.dataUrl.startsWith('data:image/jpeg;base64,'));
  assert.deepEqual(await svc.updatePhoto(rel, { body: 'New story.' }), { ok: true, text: 'Saved.' });
  assert.deepEqual(await svc.updatePhoto(rel), { ok: true, text: 'Saved.' }, 'no patch: nothing changes but it still answers');
  assert.deepEqual(await svc.forgetPhoto(rel), { ok: true, text: 'Forgotten.' });
  assert.equal(svc.listPhotos().photos.length, 3);
});

test('savePhoto: picture source refusals, with the exact texts', async (t) => {
  const { svc, dir } = setup(t, { clipboard: { readImage: () => ({ isEmpty: () => true }) } });
  const save = (image) => svc.savePhoto({ image, title: 'x' });
  assert.deepEqual(await save({ clipboard: true }), { ok: false, text: 'The clipboard holds no picture. Copy one first.' });
  assert.deepEqual(await setup(t).svc.savePhoto({ image: { clipboard: true }, title: 'x' }), { ok: false, text: 'The clipboard holds no picture. Copy one first.' }, 'no clipboard at all');
  const throwing = setup(t, { clipboard: { readImage: () => { throw new Error('x'); } } });
  assert.deepEqual(await throwing.svc.savePhoto({ image: { clipboard: true }, title: 'x' }), { ok: false, text: 'The clipboard holds no picture. Copy one first.' });
  assert.deepEqual(await save({ path: 'relative/pic.png' }), { ok: false, text: 'That picture path is not usable.' });
  assert.deepEqual(await save({ path: path.join(dir, 'a\0.png') }), { ok: false, text: 'That picture path is not usable.' });
  assert.deepEqual(await save({ path: path.join(dir, 'notes.txt') }), { ok: false, text: 'Jarvis keeps JPG or PNG pictures only, and that file is neither.' });
  assert.deepEqual(await save({ path: path.join(dir, 'Faces', 'u-1-self.jpg') }), { ok: false, text: 'Using that file is not allowed.' });
  assert.deepEqual(await save({ path: path.join(dir, 'FACES', 'other.png') }), { ok: false, text: 'Using that file is not allowed.' }, 'compared without case');
  assert.deepEqual(await save({ path: path.join(dir, 'missing.jpg') }), { ok: false, text: 'No picture exists at that path on this computer.' });
  fs.mkdirSync(path.join(dir, 'folder.jpg'));
  assert.deepEqual(await save({ path: path.join(dir, 'folder.jpg') }), { ok: false, text: 'That path does not point to a picture file.' });
  const big = path.join(dir, 'big.jpg');
  fs.writeFileSync(big, '');
  fs.truncateSync(big, 40 * 1024 * 1024 + 1);
  assert.deepEqual(await save({ path: big }), { ok: false, text: 'That picture is too large to keep (over 40 MB).' });
  assert.deepEqual(await save({ data: '***' }), { ok: false, text: 'No picture came with the request, so nothing was saved.' });
  assert.deepEqual(await save({}), { ok: false, text: 'No picture came with the request, so nothing was saved.' });
  assert.deepEqual(await save(undefined), { ok: false, text: 'No picture came with the request, so nothing was saved.' });
  assert.deepEqual(await svc.savePhoto({ image: { data: Buffer.from('BAD').toString('base64') }, title: 'x' }), { ok: false, text: 'Reading that picture failed. Use a JPG or PNG.' });
  assert.deepEqual(await svc.savePhoto(), { ok: false, text: 'No picture came with the request, so nothing was saved.' });
});

test('the notes service is asked again on every call (the People switch swaps it)', async (t) => {
  const { svc, dir } = setup(t);
  const other = new FileMemoryService({ rootDir: path.join(dir, 'Other'), ownerProvider: () => 'notes', watch: false, legacy: {} });
  t.after(() => other.close());
  let current = svc.fileMemory;
  Object.defineProperty(svc, 'fileMemory', { configurable: true, get: () => current });
  current = other;
  const res = await svc.savePhoto({ image: { data: PNG_B64 }, title: 'Elsewhere' });
  assert.equal(res.ok, true);
  assert.equal(fs.existsSync(path.join(dir, 'Other', 'notes', 'photo-memory', '2026-11-23-elsewhere.jpg')), true);
  assert.equal(svc.listPhotos().photos.length, 1);
});

test('faces: refused without a protected store; a bad photo is refused before anything', async (t) => {
  const { svc, dir } = setup(t);
  assert.deepEqual(await svc.enrollFace({ templates: templates(), name: 'A', photo: Buffer.from('BAD').toString('base64') }), { ok: false, reason: 'bad_photo' });
  const res = await svc.enrollFace({ templates: templates(), name: 'A', photo: PNG_B64 });
  assert.deepEqual(res, { ok: false, reason: 'not_protected' }, 'plain node: no safeStorage');
  assert.equal(fs.existsSync(path.join(dir, 'Faces')), false);
  assert.equal(svc.listPhotos().photos.length, 0, 'no album photo either');
  assert.deepEqual(svc.facePhoto(), { ok: false, text: 'There is no face photo yet.' });
  assert.deepEqual(await svc.faceStatus(), { ok: true, reason: undefined, self: null });
});

test('faces: a taught face also becomes one album photo a day', async (t) => {
  const { svc, dir, advance } = setup(t);
  svc.faces.vault = fakeVault();
  const first = await svc.enrollFace({ templates: templates(), name: 'Asha', photo: PNG_B64 });
  assert.equal(first.ok, true);
  assert.equal(first.album, true);
  assert.equal(first.status.self.name, 'Asha');
  assert.equal(first.status.self.photo, true);
  const facePhoto = path.join(dir, 'Faces', 'u-1-self.jpg');
  assert.deepEqual([...fs.readFileSync(facePhoto)].slice(0, 6), [0xff, 0xd8, 0xff, 85, 100, 80], 'upright JPEG of at most 1024 px');
  const note = path.join(dir, 'Memory', 'u-1', 'photo-memory', "2026-11-23-ashas-face.md");
  const text = fs.readFileSync(note, 'utf8');
  assert.match(text, /description: "Photo of Asha's face"\n/);
  assert.match(text, /from 23 Nov 2026, saved with the camera\./);
  assert.match(text, /\n\nAsha's own face, captured by the webcam so Jarvis can recognise Asha\.\n$/);
  assert.equal(await svc.faces.memoryOf('self'), 'photo-memory/2026-11-23-ashas-face.md');
  assert.deepEqual(svc.status().face, { known: true, name: 'Asha', photo: true, since: DAY1 });
  assert.equal(svc.facePhoto(120).ok, true);

  advance(60 * 60 * 1000);
  await svc.enrollFace({ templates: templates(), name: 'Asha', photo: PNG_B64 });
  assert.equal(svc.listPhotos().photos.length, 1, 'the same day: the old album photo is replaced');

  advance(24 * 60 * 60 * 1000);
  const day2 = await svc.enrollFace({ templates: templates(), photo: PNG_B64, memory: { title: ' The day we met ', story: 'First hello.', feeling: 'excited' } });
  assert.equal(day2.album, true);
  const photos = svc.listPhotos().photos;
  assert.equal(photos.length, 2, 'another day: a new photo, the old one stays');
  const met = fs.readFileSync(path.join(dir, 'Memory', 'u-1', 'photo-memory', '2026-11-24-the-day-we-met.md'), 'utf8');
  assert.match(met, /description: "Photo of The day we met with Asha — excited"\n/);
  assert.match(met, /\n\nFirst hello\.\n$/);
  assert.equal(await svc.faces.memoryOf('self'), 'photo-memory/2026-11-24-the-day-we-met.md');

  const plain = await svc.enrollFace({ templates: templates() });
  assert.equal(plain.ok, true);
  assert.equal(plain.album, undefined, 'no photo: no album step');
  assert.equal((await svc.identify([[{ embedding: templates()[0], clear: true }]])).known[0].id, 'self');
  assert.equal((await svc.renameFace('Asha K')).status.self.name, 'Asha K');
  const gone = await svc.forgetFace();
  assert.deepEqual(gone, { ok: true, status: { ok: true, people: [], self: null } });
  assert.equal(fs.existsSync(facePhoto), false);
  assert.equal(svc.listPhotos().photos.length, 2, 'album photos are memories: forgetting the face keeps them');
});

test('faces: no name gives the neutral album texts', async (t) => {
  const { svc, dir } = setup(t);
  svc.faces.vault = fakeVault();
  await svc.enrollFace({ templates: templates(), photo: PNG_B64 });
  const text = fs.readFileSync(path.join(dir, 'Memory', 'u-1', 'photo-memory', '2026-11-23-my-face.md'), 'utf8');
  assert.match(text, /description: "Photo of My face"\n/);
  assert.match(text, /\n\nTheir own face, captured by the webcam so Jarvis can recognise them\.\n$/);
});
