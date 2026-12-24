'use strict';
// Clean-room stage 1 (docs/cleanroom/stores.md, section "visual-memory/photos"): picture memories
// inside the notes folder. Black-box: a real notes store in a temp folder and a fake codec.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  PhotoMemory, PhotoError, FOLDER, IMAGE_NAME, slugify, indexLine, hookFromDescription, noteText, describe, splitNote, dateFromName,
} = require('../../electron/services/visual-memory/photos');
const { FileMemory } = require('../../electron/services/file-memory/store');

const SAVED = new Date(2026, 10, 23, 15, 30).getTime();
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-cr-photos-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fakeCodec({ encode, thumb } = {}) {
  const calls = { encode: 0, thumbnail: [] };
  return {
    calls,
    encode: (buf) => { calls.encode += 1; return encode ? encode(buf) : { ok: true, jpeg: JPEG, width: 4, height: 3 }; },
    thumbnail: (buf, side) => { calls.thumbnail.push(side); return thumb ? thumb(buf, side) : { ok: true, dataUrl: `data:image/jpeg;base64,${buf.toString('base64')}#${side || 0}` }; },
  };
}

function setup(t, codecOpts) {
  const store = new FileMemory({ dir: path.join(tmp(t), 'acct'), now: () => SAVED }).ensure();
  const codec = fakeCodec(codecOpts);
  const logs = [];
  const photos = new PhotoMemory({ codec, now: () => SAVED, log: (lvl, msg) => logs.push([lvl, msg]) });
  return { store, codec, photos, logs };
}

const BASE = '2026-11-23-ammis-60th-birthday';
const input = { image: Buffer.from('raw'), title: "  Ammi's 60th\nbirthday ", story: 'Cake first.\r\n\r\n\r\n\r\nThen songs.', people: 'Ammi, Abbu, Ammi', feeling: 'happy', source: 'camera' };

test('exports', () => {
  assert.equal(FOLDER, 'photo-memory');
  assert.ok(IMAGE_NAME.test('2026-11-23-x.jpg'));
  assert.ok(IMAGE_NAME.test('A.PNG') && IMAGE_NAME.test('a.webp') && IMAGE_NAME.test('a.jpeg'));
  for (const bad of ['../a.jpg', 'a/b.jpg', '.a.jpg', 'a.gif', '-a.jpg', `${'a'.repeat(152)}.jpg`]) assert.ok(!IMAGE_NAME.test(bad), bad);
  assert.ok(new PhotoError('x') instanceof Error);
});

test('helpers: slugify, describe, dateFromName, splitNote', () => {
  assert.equal(slugify("Ammi's 60th birthday!"), 'ammis-60th-birthday');
  assert.equal(slugify('Café — Été'), 'cafe-ete');
  assert.equal(slugify('امی کی سالگرہ'), 'photo');
  assert.equal(slugify(''), 'photo');
  assert.equal(slugify('a'.repeat(47) + ' bb'), 'a'.repeat(47), 'cut to 48, no dash at the end');
  assert.equal(describe({ title: 'Car', people: ['Ammi'], feeling: 'khush' }), 'Photo of Car with Ammi — khush');
  assert.equal(describe({ title: 'Car', people: [], feeling: '' }), 'Photo of Car');
  assert.equal(dateFromName('photo-memory/2026-11-23-x.md'), new Date(2026, 10, 23).getTime());
  assert.equal(dateFromName('2026-01-05-y.md'), new Date(2026, 0, 5).getTime());
  assert.equal(dateFromName('photo-memory/x.md'), 0);
  assert.deepEqual(splitNote('\ufeff---\r\na: b\r\n---\r\nbody'), { head: '---\na: b\n---\n', body: 'body' });
  assert.deepEqual(splitNote('no header'), { head: '', body: 'no header' });
});

test('helpers: indexLine and hookFromDescription', () => {
  assert.equal(indexLine('photo-memory/a.md', { title: 'Car [new] (red)', people: ['Ammi'], feeling: 'khush' }), '- [Car new red](photo-memory/a.md) — with Ammi — khush (photo)');
  assert.equal(indexLine('photo-memory/a.md', { title: '', story: 'First sentence. Second one.' }), '- [Photo](photo-memory/a.md) — First sentence. (photo)');
  assert.equal(indexLine('photo-memory/a.md', { title: 'T' }), '- [T](photo-memory/a.md) (photo)');
  assert.equal(indexLine('photo-memory/a.md', { title: 'T', hook: 'given hook', people: ['ignored'] }), '- [T](photo-memory/a.md) — given hook (photo)');
  const long = indexLine('photo-memory/a.md', { title: 'T', feeling: 'x'.repeat(80), people: ['y'.repeat(60), 'z'.repeat(60)] });
  assert.equal(long.length, 150);
  assert.ok(long.endsWith('… (photo)'));
  const noRoom = indexLine(`photo-memory/${'n'.repeat(120)}.md`, { title: 'A long enough title here', feeling: 'happy' });
  assert.ok(noRoom.endsWith(') (photo)'), 'under 8 characters of room: no hook');
  assert.equal(hookFromDescription('Photo of Car with Ammi — khush', 'Car'), 'with Ammi — khush');
  assert.equal(hookFromDescription('Photo of Cartoon day', 'Car'), 'Cartoon day', 'the title goes only as a whole word');
  assert.equal(hookFromDescription('photo of Car, at night', 'car'), 'at night');
  assert.equal(hookFromDescription('Car', 'Car'), '');
  assert.equal(hookFromDescription('Just words', 'Car'), 'Just words');
});

test('save: picture, note and index line, with the exact note text and reply', async (t) => {
  const { store, photos, logs } = setup(t);
  const events = [];
  store.on('changed', (e) => events.push(e));
  const res = await photos.save(store, input);
  assert.deepEqual(res, {
    ok: true,
    text: `Saved the photo memory "Ammi's 60th birthday" (/memories/photo-memory/${BASE}.md).`,
    path: `/memories/photo-memory/${BASE}.md`,
    image: `/memories/photo-memory/${BASE}.jpg`,
    title: "Ammi's 60th birthday",
  });
  const folder = path.join(store.dir, 'photo-memory');
  assert.deepEqual(fs.readdirSync(folder).sort(), [`${BASE}.jpg`, `${BASE}.md`]);
  assert.deepEqual(fs.readFileSync(path.join(folder, `${BASE}.jpg`)), JPEG, 'the codec output, byte for byte');
  assert.equal(fs.readFileSync(path.join(folder, `${BASE}.md`), 'utf8'), [
    '---',
    'name: ammis-60th-birthday',
    'description: "Photo of Ammi\'s 60th birthday with Ammi, Abbu — happy"',
    `image: ${BASE}.jpg`,
    'metadata:',
    '  node_type: memory',
    '  type: user',
    `  modified: ${new Date(SAVED).toISOString()}`,
    '---',
    '',
    `Photo memory from 23 Nov 2026, saved with the camera. Its picture, \`${BASE}.jpg\`, sits next to this note.`,
    '',
    "- What: Ammi's 60th birthday",
    '- Who: Ammi, Abbu',
    '- Feeling: happy',
    '',
    'Cake first.',
    '',
    'Then songs.',
    '',
  ].join('\n'));
  assert.equal(fs.readFileSync(store.indexPath, 'utf8'), `- [Ammi's 60th birthday](photo-memory/${BASE}.md) — with Ammi, Abbu — happy (photo)\n`);
  assert.deepEqual(events, [{ op: 'create', path: `/memories/photo-memory/${BASE}.md` }]);
  assert.deepEqual(logs, [['info', `[PhotoMemory] saved photo-memory/${BASE}.md (4×3)`]]);
});

test('save: the same title on the same day gets "-2"; sources and the plain note', async (t) => {
  const { store, photos } = setup(t);
  assert.equal((await photos.save(store, input)).ok, true);
  const second = await photos.save(store, { image: Buffer.from('x'), title: "Ammi's 60th birthday", source: 'upload' });
  assert.equal(second.path, `/memories/photo-memory/${BASE}-2.md`);
  const text = fs.readFileSync(path.join(store.dir, 'photo-memory', `${BASE}-2.md`), 'utf8');
  assert.match(text, /description: "Photo of Ammi's 60th birthday"\n/);
  assert.match(text, /from 23 Nov 2026, saved via the Memory panel\./, 'an unknown source counts as the panel');
  assert.match(text, /- What: Ammi's 60th birthday\n$/, 'no Who, Feeling or story lines when empty');
  const texts = { attachment: 'from a picture shared in chat', clipboard: 'from the clipboard', panel: 'via the Memory panel' };
  for (const [source, words] of Object.entries(texts)) {
    const r = await photos.save(store, { image: Buffer.from('x'), title: `t ${source}`, source });
    assert.match(fs.readFileSync(path.join(store.dir, 'photo-memory', `2026-11-23-t-${source}.md`), 'utf8'), new RegExp(`from 23 Nov 2026, saved ${words}\\.`), r.text);
  }
  const ppl = await photos.save(store, { image: Buffer.from('x'), title: 'Crowd', people: Array.from({ length: 15 }, (_, i) => `P${i}`) });
  assert.match(fs.readFileSync(path.join(store.dir, 'photo-memory', '2026-11-23-crowd.md'), 'utf8'), /- Who: P0, P1, P2, P3, P4, P5, P6, P7, P8, P9, P10, P11\n/, ppl.text);
});

test('save: refusals; nothing is written', async (t) => {
  const reasons = { too_big: 'That picture is too large to keep (over 40 MB).', empty: 'No picture came with the request, so nothing was saved.', unreadable: 'Reading that picture failed. Use a JPG or PNG.', encode_failed: 'Reading that picture failed. Use a JPG or PNG.' };
  for (const [reason, text] of Object.entries(reasons)) {
    const { store, photos } = setup(t, { encode: () => ({ ok: false, reason }) });
    assert.deepEqual(await photos.save(store, { image: Buffer.from('x'), title: 'x' }), { ok: false, text });
    assert.equal(fs.existsSync(path.join(store.dir, 'photo-memory')), false);
  }
  const { store, photos, codec } = setup(t);
  assert.deepEqual(await photos.save(store, { image: Buffer.from('x'), title: '  \n ' }), { ok: false, text: 'Give the photo memory a short title saying what it shows.' });
  assert.deepEqual(await photos.save(store, null), { ok: false, text: 'Give the photo memory a short title saying what it shows.' });
  assert.equal(codec.calls.encode, 0, 'the title is checked before the picture');
  const nothing = setup(t, { encode: () => null });
  assert.deepEqual(await nothing.photos.save(nothing.store, { image: Buffer.from('x'), title: 'x' }), { ok: false, text: 'Reading that picture failed. Use a JPG or PNG.' });
});

test('save: a failure half way removes what was written', async (t) => {
  const { store, photos, logs } = setup(t);
  fs.mkdirSync(store.indexPath); // the index cannot be written
  const res = await photos.save(store, input);
  assert.deepEqual(res, { ok: false, text: 'Saving the photo memory failed just now. Nothing was changed.' });
  assert.deepEqual(fs.readdirSync(path.join(store.dir, 'photo-memory')), []);
  assert.equal(logs.at(-1)[0], 'error');
  assert.match(logs.at(-1)[1], /^\[PhotoMemory\] save failed: /);
});

test('list and count: newest first, the picture, the day from the name, missing pictures flagged', async (t) => {
  const { store, photos } = setup(t);
  await photos.save(store, input);
  await photos.save(store, { image: Buffer.from('x'), title: 'Second' });
  fs.writeFileSync(path.join(store.dir, 'plain.md'), '---\ndescription: not a photo\nimage: x.jpg\n---\n');
  fs.writeFileSync(path.join(store.dir, 'photo-memory', 'no-image.md'), '---\ndescription: no image line\n---\n');
  fs.unlinkSync(path.join(store.dir, 'photo-memory', '2026-11-23-second.jpg'));
  fs.utimesSync(path.join(store.dir, 'photo-memory', `${BASE}.md`), new Date(Date.now() + 60000), new Date(Date.now() + 60000));
  const list = photos.list(store);
  assert.deepEqual(list.map((p) => p.rel), [`photo-memory/${BASE}.md`, 'photo-memory/2026-11-23-second.md']);
  assert.deepEqual(list[0], {
    path: `/memories/photo-memory/${BASE}.md`,
    rel: `photo-memory/${BASE}.md`,
    image: `photo-memory/${BASE}.jpg`,
    title: 'ammis-60th-birthday',
    description: "Photo of Ammi's 60th birthday with Ammi, Abbu — happy",
    updatedAt: list[0].updatedAt,
    createdAt: new Date(2026, 10, 23).getTime(),
    missing: false,
  });
  assert.equal(list[1].missing, true);
  assert.equal(photos.count(store), 2);
});

test('thumbnail: checked path, cached by picture and side until the picture changes', async (t) => {
  const { store, photos, codec } = setup(t);
  await photos.save(store, input);
  const rel = `photo-memory/${BASE}.md`;
  const a = photos.thumbnail(store, rel, 240);
  assert.equal(a.ok, true);
  assert.ok(a.dataUrl.endsWith('#240'));
  assert.deepEqual(photos.thumbnail(store, `/memories/${rel}`, 240), a, 'the /memories/ form is accepted');
  assert.deepEqual(codec.calls.thumbnail, [240], 'second call from the cache');
  photos.thumbnail(store, `memories/${rel}`);
  assert.deepEqual(codec.calls.thumbnail, [240, undefined], 'another side is another entry');
  const jpg = path.join(store.dir, 'photo-memory', `${BASE}.jpg`);
  fs.utimesSync(jpg, new Date(SAVED + 9000), new Date(SAVED + 9000));
  photos.thumbnail(store, rel, 240);
  assert.equal(codec.calls.thumbnail.length, 3, 'a changed picture is read again');

  const notPhoto = { ok: false, text: 'That item is not a photo memory.' };
  for (const bad of ['photo-memory/../x.md', 'other/x.md', `photo-memory/${BASE}.jpg`, 'photo-memory/Upper.md', 'photo-memory/a b.md', '']) {
    assert.deepEqual(photos.thumbnail(store, bad), notPhoto, bad);
  }
  assert.deepEqual(photos.thumbnail(store, 'photo-memory/gone.md'), { ok: false, text: 'This photo memory no longer exists.' });
  fs.writeFileSync(path.join(store.dir, 'photo-memory', 'bare.md'), '---\ndescription: d\n---\n');
  assert.deepEqual(photos.thumbnail(store, 'photo-memory/bare.md'), { ok: false, text: 'No picture belongs to this memory.' });
  fs.unlinkSync(jpg);
  assert.deepEqual(photos.thumbnail(store, rel, 100), { ok: false, text: 'Reading the picture failed.' });
  const broken = setup(t, { thumb: () => ({ ok: false }) });
  await broken.photos.save(broken.store, input);
  assert.deepEqual(broken.photos.thumbnail(broken.store, rel), { ok: false, text: 'Reading the picture failed.' });
});

test('open: the big picture (1600) and the note body', async (t) => {
  const { store, photos, codec } = setup(t);
  await photos.save(store, input);
  const rel = `photo-memory/${BASE}.md`;
  const res = photos.open(store, rel);
  assert.equal(res.ok, true);
  assert.equal(res.path, `/memories/${rel}`);
  assert.equal(res.title, 'ammis-60th-birthday');
  assert.equal(res.description, "Photo of Ammi's 60th birthday with Ammi, Abbu — happy");
  assert.ok(res.body.startsWith('Photo memory from 23 Nov 2026'));
  assert.ok(res.body.endsWith('Then songs.\n'));
  assert.ok(res.dataUrl.endsWith('#1600'));
  assert.equal(res.missing, false);
  assert.deepEqual(codec.calls.thumbnail, [1600]);
  fs.unlinkSync(path.join(store.dir, 'photo-memory', `${BASE}.jpg`));
  const gone = photos.open(store, rel);
  assert.equal(gone.dataUrl, '');
  assert.equal(gone.missing, true);
  assert.deepEqual(photos.open(store, 'x.md'), { ok: false, text: 'That item is not a photo memory.' });
  assert.deepEqual(photos.open(store, 'photo-memory/none.md'), { ok: false, text: 'This photo memory no longer exists.' });
});

test('update: new description and story; the index line follows the description', async (t) => {
  const { store, photos } = setup(t);
  await photos.save(store, input);
  const rel = `photo-memory/${BASE}.md`;
  const file = path.join(store.dir, 'photo-memory', `${BASE}.md`);
  const events = [];
  store.on('changed', (e) => events.push(e));
  const res = await photos.update(store, rel, { description: "Photo of Ammi's 60th birthday — so proud", body: '\r\n\r\nNew story.\r\nLine two.' });
  assert.deepEqual(res, { ok: true, text: 'Saved.' });
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /\ndescription: "Photo of Ammi's 60th birthday — so proud"\n/);
  assert.match(text, /\nimage: 2026-11-23-ammis-60th-birthday\.jpg\n/, 'name, image and type stay');
  assert.ok(text.endsWith('---\n\nNew story.\nLine two.\n'));
  assert.equal(fs.readFileSync(store.indexPath, 'utf8'), `- [ammis-60th-birthday](${rel}) — Ammi's 60th birthday — so proud (photo)\n`, 'no "- What:" line left: the name (slug) is the title, and it does not match the description');
  assert.deepEqual(events, [{ op: 'update', path: `/memories/${rel}` }]);

  await photos.update(store, rel, { body: "- What: Ammi's birthday\n\nStory." });
  assert.match(fs.readFileSync(file, 'utf8'), /so proud/, 'no description: the description stays');
  await photos.update(store, rel, { description: "Photo of Ammi's birthday with Abbu" });
  assert.equal(fs.readFileSync(store.indexPath, 'utf8'), `- [Ammi's birthday](${rel}) — with Abbu (photo)\n`, 'the title comes from the "- What:" line');
  assert.match(fs.readFileSync(file, 'utf8'), /---\n\n- What: Ammi's birthday\n\nStory\.\n$/, 'no body: the story stays');

  fs.writeFileSync(path.join(store.dir, 'photo-memory', 'bare.md'), 'no header');
  assert.deepEqual(await photos.update(store, 'photo-memory/bare.md', { body: 'x' }), { ok: false, text: 'This photo memory lacks a header, so it cannot be edited here.' });
  assert.deepEqual(await photos.update(store, 'nope.md', { body: 'x' }), { ok: false, text: 'That item is not a photo memory.' });
  assert.deepEqual(await photos.update(store, 'photo-memory/none.md', { body: 'x' }), { ok: false, text: 'This photo memory no longer exists.' });
});

test('forget: picture, note and index line; a note already gone still takes its picture', async (t) => {
  const { store, photos } = setup(t);
  await photos.save(store, input);
  await photos.save(store, { image: Buffer.from('x'), title: 'Second' });
  const rel = `photo-memory/${BASE}.md`;
  photos.thumbnail(store, rel, 100);
  const events = [];
  store.on('changed', (e) => events.push(e));
  assert.deepEqual(await photos.forget(store, rel), { ok: true, text: 'Forgotten.' });
  assert.deepEqual(fs.readdirSync(path.join(store.dir, 'photo-memory')).sort(), ['2026-11-23-second.jpg', '2026-11-23-second.md']);
  assert.equal(fs.readFileSync(store.indexPath, 'utf8'), '- [Second](photo-memory/2026-11-23-second.md) (photo)\n');
  assert.deepEqual(events, [{ op: 'delete', path: `/memories/${rel}` }]);
  fs.unlinkSync(path.join(store.dir, 'photo-memory', '2026-11-23-second.md'));
  assert.deepEqual(await photos.forget(store, 'photo-memory/2026-11-23-second.md'), { ok: true, text: 'Forgotten.' });
  assert.deepEqual(fs.readdirSync(path.join(store.dir, 'photo-memory')), []);
  assert.equal(fs.readFileSync(store.indexPath, 'utf8'), '');
  assert.deepEqual(await photos.forget(store, 'photo-memory/never.md'), { ok: true, text: 'Forgotten.' });
  assert.deepEqual(await photos.forget(store, '../x.md'), { ok: false, text: 'That item is not a photo memory.' });
});

test('noteText: the note before the stamp', () => {
  const text = noteText('2026-01-02-x', '2026-01-02-x.jpg', { title: 'X', people: [], feeling: '', story: '', source: 'clipboard' }, new Date(2026, 0, 2).getTime());
  assert.equal(text, '---\nname: x\ndescription: "Photo of X"\nimage: 2026-01-02-x.jpg\nmetadata:\n  type: user\n---\n\nPhoto memory from 2 Jan 2026, saved from the clipboard. Its picture, `2026-01-02-x.jpg`, sits next to this note.\n\n- What: X\n');
});
