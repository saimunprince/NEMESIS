'use strict';
// Clean-room stage 1 (docs/cleanroom/stores.md, section "visual-memory/faces"): the face store
// over an injected vault. Encryption itself (face-vault.js) is out of scope and faked here; the
// at-rest rules are covered by privacy-gaps.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { FaceStore, facesRootFor, prepareTemplates, SELF, MATCH_THRESHOLD, UNKNOWN_BELOW } = require('../../electron/services/visual-memory/faces');

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-cr-faces-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A see-through vault: same envelope rules, no real encryption. */
function fakeVault({ ok = true, sealError = null } = {}) {
  return {
    check: () => (ok ? { ok: true } : { ok: false, code: 'secure_storage_unavailable' }),
    seal: async (text) => { if (sealError) throw sealError; return JSON.stringify({ enc: 'test-v1', data: Buffer.from(text).toString('base64') }); },
    open: async (parsed) => Buffer.from(parsed.data, 'base64').toString('utf8'),
    isSealed: (parsed) => Boolean(parsed && parsed.enc === 'test-v1'),
  };
}

const unit = (i) => { const v = new Array(128).fill(0); v[i] = 1; return v; };
/** A unit vector whose cosine with unit(0) is `c` (and with unit(1) is sqrt(1-c²)). */
const at = (c) => { const v = new Array(128).fill(0); v[0] = c; v[1] = Math.sqrt(1 - c * c); return v; };

function store(t, opts = {}) {
  let clock = 1000;
  const dir = opts.dir || tmp(t);
  const s = new FaceStore({ rootDir: dir, ownerProvider: () => (opts.owner === undefined ? 'acct1' : opts.owner), now: () => clock, vault: opts.vault || fakeVault(), log: () => {} });
  s.tick = (ms) => { clock += ms; };
  return s;
}

const body = (s) => {
  const env = JSON.parse(fs.readFileSync(s.filePath(), 'utf8'));
  return JSON.parse(Buffer.from(env.data, 'base64').toString('utf8'));
};

test('constants and paths', (t) => {
  assert.equal(SELF, 'self');
  assert.equal(MATCH_THRESHOLD, 0.5);
  assert.equal(UNKNOWN_BELOW, 0.3);
  assert.equal(facesRootFor(path.join('C:', 'AD')), path.join('C:', 'AD', 'Jarvis', 'Faces'));
  const s = store(t);
  assert.equal(s.filePath(), path.join(s.rootDir, 'acct1.json'));
  assert.equal(s.photoPath(), path.join(s.rootDir, 'acct1-self.jpg'));
  assert.equal(s.photoPath('../p 2!'), path.join(s.rootDir, 'acct1-p2.jpg'), 'only letters, digits and dashes of the id');
  assert.equal(s.photoPath('!!'), '');
  for (const owner of ['', 'a b', 'a.b', 'x'.repeat(81), '../x']) {
    const o = store(t, { owner });
    assert.equal(o.filePath(), '', JSON.stringify(owner));
    assert.equal(o.photoPath(), '');
  }
});

test('prepareTemplates: 1 to 12 vectors of 128 numbers, all of one person, unit length, 6 decimals', () => {
  assert.deepEqual(prepareTemplates([]), { ok: false, reason: 'bad_input' });
  assert.deepEqual(prepareTemplates('x'), { ok: false, reason: 'bad_input' });
  assert.deepEqual(prepareTemplates(Array.from({ length: 13 }, () => unit(0))), { ok: false, reason: 'bad_input' });
  assert.deepEqual(prepareTemplates([new Array(127).fill(1)]), { ok: false, reason: 'bad_input' });
  assert.deepEqual(prepareTemplates([new Array(128).fill(0)]), { ok: false, reason: 'bad_input' }, 'zero length');
  assert.deepEqual(prepareTemplates([[...unit(0).slice(1), NaN]]), { ok: false, reason: 'bad_input' });
  assert.deepEqual(prepareTemplates([unit(0), at(0.29)]), { ok: false, reason: 'incoherent' });
  const ok = prepareTemplates([new Array(128).fill(3), new Array(128).fill(2)]);
  assert.equal(prepareTemplates([unit(0), at(0.31)]).ok, true, 'each one at least 0.3 like the first');
  assert.equal(ok.ok, true);
  assert.equal(ok.templates[0][0], Math.round((1 / Math.sqrt(128)) * 1e6) / 1e6);
  assert.equal(prepareTemplates(Array.from({ length: 12 }, () => unit(5))).ok, true);
});

test('enroll: refusals in order (signed out, bad input, not protected, full)', async (t) => {
  assert.deepEqual(await store(t, { owner: '' }).enroll({ templates: [unit(0)] }), { ok: false, reason: 'signed_out' });
  assert.deepEqual(await store(t).enroll({ templates: [] }), { ok: false, reason: 'bad_input' });
  const locked = store(t, { vault: fakeVault({ ok: false }) });
  assert.deepEqual(await locked.enroll({ templates: [unit(0)], photo: Buffer.from([1]) }), { ok: false, reason: 'not_protected' });
  assert.deepEqual(fs.readdirSync(locked.rootDir), []);
  const coded = Object.assign(new Error('x'), { code: 'secure_storage_unprotected' });
  assert.deepEqual(await store(t, { vault: fakeVault({ sealError: coded }) }).enroll({ templates: [unit(0)] }), { ok: false, reason: 'not_protected' });
  assert.deepEqual(await store(t, { vault: fakeVault({ sealError: new Error('disk') }) }).enroll({ templates: [unit(0)] }), { ok: false, reason: 'save_failed' });

  const full = store(t);
  const people = Array.from({ length: 24 }, (_, i) => ({ id: `p${i}`, name: `P${i}`, templates: [unit(i)] }));
  fs.writeFileSync(full.filePath(), JSON.stringify({ version: 1, people }));
  assert.deepEqual(await full.enroll({ templates: [unit(100)] }), { ok: false, reason: 'full' });
  assert.equal((await full.enroll({ id: 'p3', templates: [unit(100)] })).ok, true, 'replacing one of the 24 is fine');
});

test('enroll: the sealed file, the photo, the status (never the numbers)', async (t) => {
  const s = store(t);
  const res = await s.enroll({ templates: [unit(0), at(0.9)], name: '  Asha\u0001 K ', photo: Buffer.from([0xff, 0xd8, 0xff, 1]) });
  assert.equal(res.ok, true);
  const self = { id: 'self', name: 'Asha K', relation: 'self', templates: 2, photo: true, createdAt: 1000, updatedAt: 1000 };
  assert.deepEqual(res.status, { ok: true, people: [self], self });
  assert.deepEqual([...fs.readFileSync(s.photoPath())], [0xff, 0xd8, 0xff, 1]);
  const env = JSON.parse(fs.readFileSync(s.filePath(), 'utf8'));
  assert.equal(env.enc, 'test-v1', 'written only as the vault envelope');
  assert.ok(fs.readFileSync(s.filePath(), 'utf8').endsWith('}\n'));
  const inner = body(s);
  assert.equal(inner.version, 1);
  assert.equal(typeof inner.about, 'string');
  assert.equal(inner.people.length, 1);
  assert.deepEqual(Object.keys(inner.people[0]).sort(), ['createdAt', 'id', 'memory', 'name', 'photo', 'relation', 'templates', 'updatedAt']);
  assert.equal(inner.people[0].templates[1][0], 0.9);

  s.tick(500);
  const again = await s.enroll({ templates: [unit(0)] });
  assert.equal(again.status.self.name, 'Asha K', 'a new enroll without a name keeps the old name');
  assert.equal(again.status.self.photo, true, 'and the old photo');
  assert.equal(again.status.self.createdAt, 1500, 'created again');
  fs.unlinkSync(s.photoPath());
  assert.equal((await s.status()).self.photo, false, 'photo: only when the file is there');
  assert.equal(await s.hasFaces(), true);
  assert.deepEqual(await store(t, { owner: '' }).status(), { ok: false, reason: 'signed_out', people: [], self: null });
});

test('peekStatus: only what is already open, no reading', async (t) => {
  const dir = tmp(t);
  await store(t, { dir }).enroll({ templates: [unit(0)], name: 'A' });
  const fresh = store(t, { dir });
  assert.deepEqual(fresh.peekStatus(), { ok: true, people: [], self: null });
  await fresh.status();
  assert.equal(fresh.peekStatus().self.name, 'A');
});

test('reading an older file: bad people dropped, defaults filled, 24 at most, then sealed in place', async (t) => {
  const s = store(t);
  fs.writeFileSync(s.filePath(), JSON.stringify({ version: 1, people: [
    { id: 'self', name: 'Me', templates: [unit(0)], photo: true, memory: 'photo-memory/2026-11-23-x.md', createdAt: '5', updatedAt: 6 },
    { id: 'lock', name: 'From Face Lock', source: 'face-lock', templates: [unit(1)] },
    { id: '!!', templates: [unit(2)] },
    { id: 'nobody', templates: [] },
    { id: 'p9', name: 'Friend', templates: [unit(3), [1, 2]], memory: '../x.md' },
    null,
    ...Array.from({ length: 30 }, (_, i) => ({ id: `x${i}`, templates: [unit(10 + i)] })),
  ] }));
  const status = await s.status();
  assert.equal(status.people.length, 24);
  assert.deepEqual(status.people[0], { id: 'self', name: 'Me', relation: 'self', templates: 1, photo: false, createdAt: 5, updatedAt: 6 });
  assert.deepEqual(status.people[1], { id: 'p9', name: 'Friend', relation: 'other', templates: 1, photo: false, createdAt: 0, updatedAt: 0 });
  assert.equal(await s.memoryOf('self'), 'photo-memory/2026-11-23-x.md');
  assert.equal(await s.memoryOf('p9'), '', 'a memory path outside photo-memory is dropped');
  assert.equal(JSON.parse(fs.readFileSync(s.filePath(), 'utf8')).enc, 'test-v1', 'the plain file is sealed in its place');
  fs.writeFileSync(s.filePath(), '{broken');
  assert.deepEqual((await s.status()).people, [], 'a broken file is no face');
});

test('identify: known, unknown and unclear faces, per frame, at most 4 frames of 4 faces', async (t) => {
  const s = store(t);
  assert.deepEqual(await s.identify([[{ embedding: unit(0) }]]), { ok: true, enrolled: false, known: [], unknown: 0, unclear: 0, faces: 0 });
  await s.enroll({ templates: [unit(0)], name: 'Me' });
  await s.enroll({ id: 'p2', relation: 'friend', name: 'Bilal', templates: [unit(2)] });
  assert.deepEqual(await s.identify('x'), { ok: true, enrolled: true, known: [], unknown: 0, unclear: 0, faces: 0 });
  const face = (c, clear = true) => ({ embedding: at(c), clear });
  const res = await s.identify([
    [face(0.9123456), face(0.1)],
    [face(0.1), face(0.1), face(0.4)],
    [{ embedding: [1, 2, 3] }, null],
  ]);
  assert.deepEqual(res, { ok: true, enrolled: true, known: [{ id: 'self', name: 'Me', relation: 'self', score: 0.912 }], unknown: 2, unclear: 0, faces: 3 });
  const unclear = await s.identify([[face(0.2, false), face(0.45)]]);
  assert.deepEqual([unclear.unknown, unclear.unclear, unclear.faces], [0, 2, 2], 'a far face that was not clear is only unclear');
  const both = await s.identify([[{ embedding: unit(2), clear: true }, face(0.5)]]);
  assert.deepEqual(both.known.map((k) => [k.id, k.score]), [['self', 0.5], ['p2', 1]], 'self first, then by score');
  const turned = await s.identify([[face(0.95)], [face(0.1)]]);
  assert.equal(turned.unknown, 0, 'the same person turned away in another frame is not a stranger');
  const many = await s.identify(Array.from({ length: 6 }, () => Array.from({ length: 6 }, () => face(0.1))));
  assert.equal(many.faces, 4);
  assert.equal(many.unknown, 4);
});

test('rename, setMemory, forget', async (t) => {
  const s = store(t);
  assert.deepEqual(await s.rename('self', 'X'), { ok: false, reason: 'not_found' });
  assert.equal(await s.setMemory('self', 'photo-memory/a.md'), false);
  await s.enroll({ templates: [unit(0)], name: 'Me', photo: Buffer.from([1]) });
  await s.enroll({ id: 'p2', templates: [unit(2)], name: 'B', photo: Buffer.from([2]) });
  s.tick(10);
  const renamed = await s.rename('self', ' Me\nToo ');
  assert.equal(renamed.ok, true);
  assert.equal(renamed.status.self.name, 'Me Too');
  assert.equal(renamed.status.self.updatedAt, 1010);
  assert.equal(await s.setMemory('self', 'photo-memory/2026-12-01-me.md'), true);
  assert.equal(await s.memoryOf('self'), 'photo-memory/2026-12-01-me.md');
  assert.equal(await s.setMemory('self', 'elsewhere/x.md'), true);
  assert.equal(await s.memoryOf('self'), '', 'a bad path is stored as empty');

  const one = await s.forget('p2');
  assert.equal(one.ok, true);
  assert.deepEqual(one.status.people.map((p) => p.id), ['self']);
  assert.equal(fs.existsSync(s.photoPath('p2')), false);
  assert.equal(fs.existsSync(s.photoPath('self')), true);
  const all = await s.forget();
  assert.deepEqual(all, { ok: true, status: { ok: true, people: [], self: null } });
  assert.deepEqual(fs.readdirSync(s.rootDir), [], 'the file and every photo are gone');
  assert.equal((await s.forget()).ok, true, 'forgetting nothing is fine');
});

// Production readiness (29 Dec 2026): a face file that cannot be opened read as "nobody", and the next
// enroll wrote a one-person file over it (every saved face was gone for good).
test('a face file that cannot be opened is kept aside before a new one replaces it', async (t) => {
  const s = store(t);
  assert.equal((await s.enroll({ templates: [unit(0)], name: 'Asha' })).ok, true);
  const file = s.filePath();
  const damaged = '{"enc":"test-v1","data":"not-base64-json';
  fs.writeFileSync(file, damaged);
  s.tick(5000);
  const fresh = store(t, { dir: s.rootDir });
  assert.deepEqual((await fresh.status()).people, [], 'it reads as nobody');
  const dir = path.dirname(file);
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.includes('.damaged-')), [], 'reading alone moves nothing');
  assert.equal((await fresh.enroll({ templates: [unit(1)], name: 'Bina' })).ok, true);
  const aside = fs.readdirSync(dir).filter((n) => n.startsWith(`${path.basename(file)}.damaged-`));
  assert.equal(aside.length, 1, 'the unreadable file is kept');
  assert.equal(fs.readFileSync(path.join(dir, aside[0]), 'utf8'), damaged);
  assert.equal(body(fresh).people.length, 1);
  assert.equal((await fresh.enroll({ templates: [unit(1)], name: 'Bina' })).ok, true);
  assert.equal(fs.readdirSync(dir).filter((n) => n.includes('.damaged-')).length, 1, 'a readable file is not set aside');
});

test('a file changed inside the same clock tick is read again (round 4: the cache goes by time and size)', async (t) => {
  const s = store(t);
  await s.enroll({ templates: [unit(0)], name: 'Me' });
  const when = new Date('2026-12-30T10:00:00Z'); // a whole second, so every file system keeps it exactly
  fs.utimesSync(s.filePath(), when, when);
  assert.equal((await s.status()).people.length, 1);
  fs.writeFileSync(s.filePath(), '{broken');
  fs.utimesSync(s.filePath(), when, when); // the same time as the file the store last saw
  assert.deepEqual((await s.status()).people, [], 'the changed file is read, not the remembered one');
});
