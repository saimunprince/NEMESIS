'use strict';
// Clean-room stage 1 (docs/cleanroom/stores.md, section "file-memory/store"): black-box tests of
// the notes folder through its public API only. Temp folders, no Electron.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  FileMemory, MemoryError, parseNote, writeAtomic, LIMITS, INDEX_FILE, VIRTUAL_ROOT, IMAGE_FILE,
} = require('../../electron/services/file-memory/store');

const NOW = Date.UTC(2026, 11, 23, 10, 0, 0);

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-cr-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function store(t, opts = {}) {
  const dir = path.join(tmp(t), 'acct');
  const s = new FileMemory({ dir, now: () => NOW, ...opts });
  s.ensure();
  return s;
}

const readIndex = (s) => fs.readFileSync(path.join(s.dir, 'MEMORY.md'), 'utf8');
const setTime = (file, ms) => fs.utimesSync(file, new Date(ms), new Date(ms));

test('exports: constants and limits', () => {
  assert.equal(INDEX_FILE, 'MEMORY.md');
  assert.equal(VIRTUAL_ROOT, '/memories');
  assert.deepEqual({ ...LIMITS }, { fileChars: 60000, files: 5000, depth: 6, segmentChars: 120, nameChars: 120, descriptionChars: 400 });
  assert.ok(Object.isFrozen(LIMITS));
  for (const name of ['a.jpg', 'a.JPEG', 'a.png', 'a.webp', 'a.gif', 'a.bmp', 'a.heic']) assert.ok(IMAGE_FILE.test(name), name);
  assert.ok(!IMAGE_FILE.test('a.md'));
  assert.ok(new MemoryError('x') instanceof Error);
});

test('constructor needs a folder; ensure() makes it but never MEMORY.md', (t) => {
  assert.throws(() => new FileMemory(), /dir is required/);
  assert.throws(() => new FileMemory({}), /dir is required/);
  const dir = path.join(tmp(t), 'a', 'b');
  const s = new FileMemory({ dir });
  assert.equal(s.ensure(), s, 'ensure returns the store');
  assert.equal(fs.existsSync(dir), true);
  assert.equal(fs.existsSync(path.join(dir, 'MEMORY.md')), false);
  assert.equal(s.dir, path.resolve(dir));
  assert.equal(s.indexPath, path.join(path.resolve(dir), 'MEMORY.md'));
});

test('ensure() removes leftover temp files older than a minute and keeps fresh ones', (t) => {
  const dir = path.join(tmp(t), 'acct');
  fs.mkdirSync(dir, { recursive: true });
  const old = path.join(dir, '.note.md.tmp-1-abc');
  const fresh = path.join(dir, '.other.md.tmp-1-def');
  const note = path.join(dir, 'keep.md');
  for (const f of [old, fresh, note]) fs.writeFileSync(f, 'x');
  setTime(old, NOW - 61_000);
  setTime(fresh, NOW - 10_000);
  setTime(note, NOW - 600_000);
  new FileMemory({ dir, now: () => NOW }).ensure();
  assert.equal(fs.existsSync(old), false);
  assert.equal(fs.existsSync(fresh), true);
  assert.equal(fs.existsSync(note), true, 'only names with ".tmp-" are touched');
});

test('resolve: the root, notes, sub folders and the index', (t) => {
  const s = store(t);
  const root = s.resolve('/memories');
  assert.deepEqual(root, { rel: '', abs: s.dir, isRoot: true, isIndex: false, virtual: '/memories' });
  assert.equal(s.resolve('/memories/').isRoot, true);
  const note = s.resolve('/memories/people/ammi.md');
  assert.deepEqual(note, { rel: 'people/ammi.md', abs: path.join(s.dir, 'people', 'ammi.md'), isRoot: false, isIndex: false, virtual: '/memories/people/ammi.md' });
  assert.equal(s.resolve('/memories/MEMORY.md').isIndex, true);
  assert.equal(s.resolve('/memories/memory.md').isIndex, true, 'the index name is matched without case');
  assert.equal(s.resolve('/memories/sub/MEMORY.md').isIndex, false, 'only at the top');
  assert.equal(s.resolve('  /memories/a.md  ').rel, 'a.md', 'trimmed');
  assert.equal(s.resolve('\\memories\\x\\a.md').rel, 'x/a.md', 'backslashes count as slashes');
  assert.equal(s.resolve('/memories//x///a.md').rel, 'x/a.md', 'empty segments dropped');
  assert.equal(s.resolve('/memories/a%20b.md').rel, 'a b.md', 'percent-decoded');
  assert.equal(s.resolve('/memories/100%.md').rel, '100%.md', 'a bad escape is taken as written');
});

test('resolve: refusals and their exact sentences', (t) => {
  const s = store(t);
  const refuses = (input, text) => assert.throws(() => s.resolve(input), (err) => err instanceof MemoryError && err.message === text, input);
  refuses('memories/a.md', 'Path must start with /memories, got: memories/a.md');
  refuses('/memoriesx/a.md', 'Path must start with /memories, got: /memoriesx/a.md');
  refuses('C:/x/a.md', 'Path must start with /memories, got: C:/x/a.md');
  refuses('', 'Path must start with /memories, got: ');
  refuses('/memories/../a.md', 'Path /memories/../a.md would escape /memories directory');
  refuses('/memories/x/./a.md', 'Path /memories/x/./a.md would escape /memories directory');
  refuses('/memories/%2e%2e/a.md', 'Path /memories/%2e%2e/a.md would escape /memories directory');
  const unusable = (p) => `Path ${p} is not a usable memory file name. Use letters, numbers and dashes, like /memories/sister-ayesha.md.`;
  for (const p of ['/memories/.hidden.md', '/memories/a:b.md', '/memories/a?.md', '/memories/a*.md', '/memories/a|b.md',
    '/memories/a<b.md', '/memories/a>b.md', '/memories/a"b.md', '/memories/name.', '/memories/dir /a.md', '/memories/dir./a.md', '/memories/con',
    '/memories/CON.md', '/memories/nul.txt', '/memories/com1.md', '/memories/lpt9', '/memories/a\u0001b.md', '/memories/a\u007fb.md',
    `/memories/${'x'.repeat(121)}`]) {
    refuses(p, unusable(p));
  }
  assert.equal(s.resolve(`/memories/${'x'.repeat(120)}`).rel.length, 120, '120 characters is fine');
  assert.equal(s.resolve('/memories/a/b/c/d/e/f.md').rel, 'a/b/c/d/e/f.md', 'six levels is fine');
  refuses('/memories/a/b/c/d/e/f/g.md', 'Path /memories/a/b/c/d/e/f/g.md is nested too deep (at most 6 levels inside /memories).');
});

test('resolve: a link inside the folder that leads outside is refused', { skip: process.platform !== 'win32' && 'junction test (Windows)' }, (t) => {
  const s = store(t);
  const outside = tmp(t);
  fs.writeFileSync(path.join(outside, 'secret.md'), 'x');
  fs.symlinkSync(outside, path.join(s.dir, 'link'), 'junction');
  assert.throws(() => s.resolve('/memories/link/secret.md'), { message: 'Path /memories/link/secret.md would escape /memories directory' });
  assert.throws(() => s.resolve('/memories/link/new/thing.md'), /would escape/);
  assert.equal(s.list().length, 0, 'links are never walked');
});

test('parseNote: frontmatter, metadata, quotes, BOM, CRLF and the description fallback', () => {
  const raw = '\ufeff---\r\nname: "ammi"\r\ndescription: "Mother: lives in Lahore"\r\nimage: pic.jpg\r\nmetadata:\r\n  type: user\r\n  "modified": 2026-12-01T00:00:00.000Z\r\n---\r\n\r\nBody line\r\n';
  const n = parseNote(raw);
  assert.equal(n.name, 'ammi');
  assert.equal(n.description, 'Mother: lives in Lahore');
  assert.equal(n.type, 'user');
  assert.equal(n.modified, '2026-12-01T00:00:00.000Z');
  assert.equal(n.hasHeader, true);
  assert.equal(n.fields.image, 'pic.jpg');
  assert.deepEqual(n.metadata, { type: 'user', modified: '2026-12-01T00:00:00.000Z' });
  assert.equal(n.body, '\nBody line\n');

  const single = parseNote("---\nName: 'x y'\ntype: project\n---\n");
  assert.equal(single.name, 'x y', 'keys are lower-cased; single quotes removed');
  assert.equal(single.type, 'project', 'a top-level type is used when metadata has none');
  assert.equal(single.hasHeader, false, 'no description in the header');

  const plain = parseNote('\n\n# Title here\n> more\n');
  assert.equal(plain.description, 'Title here', 'first non-empty line without leading #, >, *, - and spaces');
  assert.equal(plain.hasHeader, false);
  assert.equal(plain.name, '');
  assert.equal(plain.body, '\n\n# Title here\n> more\n');

  const long = parseNote(`---\ndescription: ${'word '.repeat(200)}\nname: ${'n'.repeat(200)}\n---\n`);
  assert.equal(long.description.length, 400);
  assert.ok(long.description.endsWith('…'));
  assert.equal(long.name.length, 120);
  assert.equal(parseNote('---\ndescription:   a \n  b\n---\n').description, 'a', 'one line, spaces collapsed');
  assert.equal(parseNote(null).description, '');
});

test('writeAtomic: whole file or nothing; no temp file left behind', (t) => {
  const dir = tmp(t);
  const file = path.join(dir, 'a.md');
  writeAtomic(file, 'one');
  writeAtomic(file, 'two');
  assert.equal(fs.readFileSync(file, 'utf8'), 'two');
  assert.deepEqual(fs.readdirSync(dir), ['a.md']);
  writeAtomic(path.join(dir, 'b.bin'), Buffer.from([1, 2, 3]));
  assert.deepEqual([...fs.readFileSync(path.join(dir, 'b.bin'))], [1, 2, 3]);
});

test('writeNote: a new note is stamped, indexed, announced, and the reply is exact', async (t) => {
  const s = store(t);
  const events = [];
  s.on('changed', (e) => events.push(e));
  const text = '---\r\nname: ammi\r\ndescription: Mother, lives in Lahore\r\nmetadata:\r\n  type: user\r\n---\r\n\r\nShe likes tea.\r\n';
  const res = await s.writeNote('/memories/ammi.md', text, { sessionId: 'sess-1' });
  assert.deepEqual(res, { ok: true, text: 'Saved /memories/ammi.md.', changed: '/memories/ammi.md' });
  assert.equal(fs.readFileSync(path.join(s.dir, 'ammi.md'), 'utf8'),
    '---\nname: ammi\ndescription: Mother, lives in Lahore\nmetadata:\n  node_type: memory\n  type: user\n  originSessionId: sess-1\n  modified: 2026-12-23T10:00:00.000Z\n---\n\nShe likes tea.\n');
  assert.equal(readIndex(s), '- [ammi](ammi.md) — Mother, lives in Lahore\n');
  assert.deepEqual(events, [{ op: 'create', path: '/memories/ammi.md' }]);

  const again = await s.writeNote('/memories/ammi.md', '---\nname: ammi\ndescription: Changed\nmetadata:\n  type: user\n---\nNew.\n');
  assert.equal(again.ok, true);
  assert.equal(readIndex(s), '- [ammi](ammi.md) — Mother, lives in Lahore\n', 'an update does not add or change index lines');
  assert.match(fs.readFileSync(path.join(s.dir, 'ammi.md'), 'utf8'), /\n {2}modified: 2026-12-23T10:00:00\.000Z\n---\nNew\.\n$/);
  assert.deepEqual(events[1], { op: 'update', path: '/memories/ammi.md' });
});

test('writeNote: plain notes, sub folders, the index itself and the limits', async (t) => {
  const s = store(t);
  assert.equal((await s.writeNote('/memories/work/exam.md', 'Chemistry exam on Friday.')).ok, true);
  assert.equal(fs.readFileSync(path.join(s.dir, 'work', 'exam.md'), 'utf8'), 'Chemistry exam on Friday.', 'no frontmatter: written as is');
  assert.equal(readIndex(s), '- [exam](work/exam.md) — Chemistry exam on Friday.\n');

  assert.equal((await s.writeNote('/memories/MEMORY.md', '---\nx: y\n---\n- [a](a.md)\n')).ok, true);
  assert.equal(readIndex(s), '---\nx: y\n---\n- [a](a.md)\n', 'the index is never stamped');

  const big = await s.writeNote('/memories/big.md', 'x'.repeat(60_001));
  assert.deepEqual(big, { ok: false, text: 'Error: /memories/big.md would be 60001 characters; the limit is 60000. Keep each memory to one fact and move detail into separate files.' });
  assert.equal(fs.existsSync(path.join(s.dir, 'big.md')), false);
  assert.equal((await s.writeNote('/memories/ok.md', 'x'.repeat(60_000))).ok, true);

  const pic = await s.writeNote('/memories/photo-memory/a.jpg', 'not a picture');
  assert.deepEqual(pic, { ok: false, text: "Error: pictures in memory are saved by Jarvis itself (remember_photo). Write the story in the photo's .md note instead." });
  assert.deepEqual(await s.writeNote('/memories', 'x'), { ok: false, text: 'Error: The path /memories does not exist. Please provide a valid path.' });
  assert.deepEqual(await s.writeNote('/memories/../x.md', 'x'), { ok: false, text: 'Path /memories/../x.md would escape /memories directory' });
});

test('writes run one after another in call order', async (t) => {
  const s = store(t);
  const order = [];
  s.on('changed', (e) => order.push(e.path));
  await Promise.all([1, 2, 3, 4].map((n) => s.writeNote(`/memories/n${n}.md`, `note ${n}`)));
  assert.deepEqual(order, ['/memories/n1.md', '/memories/n2.md', '/memories/n3.md', '/memories/n4.md']);
  assert.deepEqual(readIndex(s).trim().split('\n').map((l) => /\(([^)]+)\)/.exec(l)[1]), ['n1.md', 'n2.md', 'n3.md', 'n4.md']);
});

test('read: a note, the index, a missing note, the root and a bad path', async (t) => {
  const s = store(t);
  await s.writeNote('/memories/a.md', 'hello');
  assert.deepEqual(s.read('/memories/a.md'), { ok: true, text: 'hello' });
  assert.equal(s.read('/memories/MEMORY.md').ok, true);
  assert.deepEqual(s.read('/memories/none.md'), { ok: false, text: 'The path /memories/none.md does not exist. Please provide a valid path.' });
  fs.mkdirSync(path.join(s.dir, 'folder'));
  assert.deepEqual(s.read('/memories/folder'), { ok: false, text: 'The path /memories/folder does not exist. Please provide a valid path.' });
  assert.deepEqual(s.read('/memories'), { ok: false, text: 'Error: The path /memories does not exist. Please provide a valid path.' });
  assert.deepEqual(s.read('x.md'), { ok: false, text: 'Path must start with /memories, got: x.md' });
});

test('deleteNote: removes the note, its picture and every index line that links to it', async (t) => {
  const s = store(t);
  const events = [];
  fs.mkdirSync(path.join(s.dir, 'photo-memory'));
  fs.writeFileSync(path.join(s.dir, 'photo-memory', 'pic.jpg'), 'jpg');
  fs.writeFileSync(path.join(s.dir, 'photo-memory', 'n.md'), '---\nname: n\ndescription: d\nimage: pic.jpg\n---\nx\n');
  fs.writeFileSync(path.join(s.dir, 'MEMORY.md'), '# Index\n- [n](photo-memory/n.md) — d (photo)\n- [N again](<./photo-memory/N.md>)\n- [m](memories/photo-memory/n.md)\n- [other](other.md)\n');
  s.on('changed', (e) => events.push(e));
  const res = await s.deleteNote('/memories/photo-memory/n.md');
  assert.deepEqual(res, { ok: true, text: 'Successfully deleted /memories/photo-memory/n.md', changed: '/memories/photo-memory/n.md' });
  assert.deepEqual(fs.readdirSync(path.join(s.dir, 'photo-memory')), [], 'note and picture gone');
  assert.equal(readIndex(s), '# Index\n- [other](other.md)\n');
  assert.deepEqual(events, [{ op: 'delete', path: '/memories/photo-memory/n.md' }]);

  assert.deepEqual(await s.deleteNote('/memories/MEMORY.md'), { ok: false, text: 'The index cannot be deleted from here.' });
  assert.deepEqual(await s.deleteNote('/memories/gone.md'), { ok: false, text: 'Error: The path /memories/gone.md does not exist' });
  assert.deepEqual(await s.deleteNote('/memories'), { ok: false, text: 'Error: The path /memories does not exist. Please provide a valid path.' });
});

test('deleteNote: an image line with a path in it is not followed', async (t) => {
  const s = store(t);
  fs.writeFileSync(path.join(s.dir, 'keep.jpg'), 'jpg');
  fs.mkdirSync(path.join(s.dir, 'sub'));
  fs.writeFileSync(path.join(s.dir, 'sub', 'n.md'), '---\ndescription: d\nimage: ../keep.jpg\n---\n');
  assert.equal((await s.deleteNote('/memories/sub/n.md')).ok, true);
  assert.equal(fs.existsSync(path.join(s.dir, 'keep.jpg')), true);
});

test('list / scan: newest first, hidden and odd files skipped, fallbacks for name and description', async (t) => {
  const s = store(t);
  const w = (rel, text, ms) => { const f = path.join(s.dir, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); setTime(f, ms); };
  w('old.md', '---\nname: old-one\ndescription: The old note\nmetadata:\n  type: project\n---\nx', NOW - 3000);
  w('new.md', '# New heading\nbody', NOW - 1000);
  w('b.md', 'same time b', NOW - 2000);
  w('a.md', 'same time a', NOW - 2000);
  w('pic/p.md', '---\ndescription: p\nimage: shot.jpg\n---\n', NOW - 500);
  w('pic/q.md', '---\ndescription: q\nimage: ../x.jpg\n---\n', NOW - 400);
  w('MEMORY.md', '- index', NOW);
  w('.hidden.md', 'h', NOW);
  w('.dir/x.md', 'h', NOW);
  w('node_modules/x.md', 'h', NOW);
  w('notes.txt', 'not md', NOW);
  w('a/b/c/d/e/deep.md', 'deep enough', NOW - 5000);
  w('a/b/c/d/e/f/too-deep.md', 'too deep', NOW - 5000);
  const listed = s.list();
  assert.deepEqual(listed.map((n) => n.path), ['/memories/pic/q.md', '/memories/pic/p.md', '/memories/new.md', '/memories/a.md', '/memories/b.md', '/memories/old.md', '/memories/a/b/c/d/e/deep.md']);
  assert.deepEqual(listed[1], { path: '/memories/pic/p.md', name: 'pic/p', description: 'p', type: '', updatedAt: listed[1].updatedAt, size: listed[1].size, image: 'shot.jpg' });
  assert.equal('image' in listed[0], false, 'an image value with a path is left out');
  assert.equal(listed[2].name, 'new');
  assert.equal(listed[2].description, 'New heading');
  assert.equal(listed[5].name, 'old-one');
  assert.equal(listed[5].type, 'project');
  assert.equal(listed[5].updatedAt, fs.statSync(path.join(s.dir, 'old.md')).mtimeMs);
  const scanned = s.scan();
  assert.equal(scanned[0].rel, 'pic/q.md');
  assert.deepEqual(Object.keys(scanned[0]).sort(), ['description', 'hasHeader', 'image', 'mtimeMs', 'name', 'path', 'rel', 'size', 'type']);
  assert.deepEqual(s.stats(), { notes: 7, bytes: listed.reduce((n, x) => n + x.size, 0) });

  // A changed file is read again.
  w('new.md', '---\ndescription: Rewritten\n---\n', NOW - 100);
  assert.equal(s.list().find((n) => n.path === '/memories/new.md').description, 'Rewritten');
});

test('ensureIndex: builds MEMORY.md from the notes only when it is missing', async (t) => {
  const s = store(t);
  const events = [];
  s.on('changed', (e) => events.push(e));
  assert.equal(s.ensureIndex(), false, 'no notes, no index');
  assert.equal(fs.existsSync(s.indexPath), false);
  const a = path.join(s.dir, 'a.md');
  const b = path.join(s.dir, 'b.md');
  fs.writeFileSync(a, '---\ndescription: First\n---\n');
  fs.writeFileSync(b, 'Second note');
  setTime(a, NOW - 2000);
  setTime(b, NOW - 1000);
  assert.equal(s.ensureIndex(), true);
  assert.equal(readIndex(s), '- [b](b.md) — Second note\n- [a](a.md) — First\n');
  assert.deepEqual(events, [{ op: 'index', path: '/memories/MEMORY.md' }]);
  assert.equal(s.ensureIndex(), false, 'present: left alone');
  fs.writeFileSync(s.indexPath, '');
  assert.equal(s.ensureIndex(), false, 'even an empty index counts as present');
  assert.equal(s.readIndex(), '');
});

test('index lines: addPointers, appendIndexLines and removePointers', (t) => {
  const s = store(t);
  assert.equal(s.readIndex(), '');
  assert.equal(s.addPointers([{ rel: 'a.md', description: 'Alpha' }, { rel: 'a.md', description: 'dup' }, { rel: 'b(1).md', description: 'x' }]), 1);
  assert.equal(readIndex(s), '- [a](a.md) — Alpha\n');
  assert.equal(s.addPointers([{ rel: 'A.md' }]), 0, 'already linked (case does not matter)');
  fs.writeFileSync(s.indexPath, '- [a](a.md) — Alpha');
  assert.equal(s.addPointers([{ rel: 'sub/c.md', description: '' }]), 1);
  assert.equal(readIndex(s), '- [a](a.md) — Alpha\n- [c](sub/c.md)\n', 'a missing final newline is added first');

  assert.equal(s.appendIndexLines(['- [Pic](photo-memory/p.md) — with Ammi (photo)', '', '  ', '- [x](a.md) dup', 'two\r\nlines']), 2);
  assert.equal(readIndex(s), '- [a](a.md) — Alpha\n- [c](sub/c.md)\n- [Pic](photo-memory/p.md) — with Ammi (photo)\ntwo lines\n');
  assert.equal(s.appendIndexLines([]), 0);

  assert.equal(s.removePointers('photo-memory/p.md'), 1);
  assert.equal(s.removePointers('nothing.md'), 0);
  assert.equal(s.removePointers(''), 0);
  assert.equal(readIndex(s), '- [a](a.md) — Alpha\n- [c](sub/c.md)\ntwo lines\n');
});

test('bulkWrite: many notes at once, file times kept, failures reported, index built once', async (t) => {
  const s = store(t);
  const events = [];
  s.on('changed', (e) => events.push(e));
  const res = await s.bulkWrite([
    { rel: 'one.md', text: '---\nname: one\ndescription: First fact\n---\r\nBody\r\n', mtimeMs: NOW - 86_400_000 },
    { rel: 'dir/two.md', text: 'Second fact' },
    { rel: 'MEMORY.md', text: 'x' },
    { rel: '../out.md', text: 'x' },
    { rel: 'big.md', text: 'x'.repeat(60_001) },
  ]);
  assert.equal(res.written, 2);
  assert.deepEqual(res.failed.map((f) => f.rel), ['MEMORY.md', '../out.md', 'big.md']);
  assert.equal(res.failed[0].error, 'MEMORY.md is the index');
  assert.equal(res.failed[1].error, 'Path /memories/../out.md would escape /memories directory');
  assert.match(res.failed[2].error, /^Error: \/memories\/big\.md would be 60001 characters; the limit is 60000\./);
  assert.equal(fs.readFileSync(path.join(s.dir, 'one.md'), 'utf8'), '---\nname: one\ndescription: First fact\n---\nBody\n', 'LF, not stamped');
  assert.equal(Math.round(fs.statSync(path.join(s.dir, 'one.md')).mtimeMs / 1000), Math.round((NOW - 86_400_000) / 1000));
  assert.equal(readIndex(s), '- [two](dir/two.md) — Second fact\n- [one](one.md) — First fact\n', 'missing index: built from all notes, newest first');
  assert.deepEqual(events.map((e) => e.op), ['index', 'import']);
  assert.deepEqual(events[1], { op: 'import', count: 2 });

  const more = await s.bulkWrite([{ rel: 'three.md', text: 'Third' }]);
  assert.deepEqual(more, { written: 1, failed: [] });
  assert.equal(readIndex(s), '- [two](dir/two.md) — Second fact\n- [one](one.md) — First fact\n- [three](three.md) — Third\n', 'present index: new lines appended');
  const none = await s.bulkWrite([{ rel: 'MEMORY.md', text: 'x' }]);
  assert.equal(none.written, 0);
  assert.equal(events.length, 3, 'nothing written, no event');
});
