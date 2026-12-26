'use strict';
// The chat history file (electron/services/chat-store.js): save() says whether the disk write worked,
// so main.js's save-chats can answer write_failed instead of a false "saved".
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createChatStore } = require('../../electron/services/chat-store');

const quiet = { warn: () => {} };
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'chats-'));

test('save resolves true and the file holds the newest snapshot', async () => {
  const file = path.join(tmpDir(), 'chats.json');
  const store = createChatStore({ getFilePath: () => file, logger: quiet });
  const a = store.save([{ id: 1 }]);
  const b = store.save('[{"id":2}]');
  assert.deepEqual(await Promise.all([a, b]), [true, true]);
  assert.deepEqual(await store.load(), [{ id: 2 }]);
});

test('save resolves false when the write failed, and true again once it works', async () => {
  const dir = tmpDir();
  // The parent is missing: the temp write and the in-place write both fail.
  let file = path.join(dir, 'gone', 'chats.json');
  const store = createChatStore({ getFilePath: () => file, logger: quiet });
  assert.equal(await store.save([{ id: 1 }]), false);
  file = path.join(dir, 'chats.json');
  assert.equal(await store.save([{ id: 1 }]), true);
  assert.deepEqual(await store.load(), [{ id: 1 }]);
});

test('a refused payload resolves false and writes nothing', async () => {
  const file = path.join(tmpDir(), 'chats.json');
  const store = createChatStore({ getFilePath: () => file, logger: quiet });
  assert.equal(await store.save('{"not":"a list"}'), false);
  assert.equal(await store.save(null), false);
  assert.equal(fs.existsSync(file), false);
});

// ── PS-02: one chat per turn, debounced writes, and a size limit with an archive ──

const readArchive = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('PS-02 upsert: one chat in, replaced by id (other fields kept) or added first, one debounced write', async () => {
  const dir = tmpDir();
  const file = path.join(dir, 'chats.json');
  fs.writeFileSync(file, JSON.stringify([{ id: 'old', title: 'Old', timestamp: 1, extra: 'keep' }]));
  const store = createChatStore({ getFilePath: () => file, logger: quiet, debounceMs: 20 });
  let writes = 0;
  const realRename = fs.promises.rename;
  fs.promises.rename = async (...a) => { writes += 1; return realRename(...a); };
  try {
    const results = await Promise.all([
      store.upsert({ id: 'c1', title: 'one', timestamp: 5 }),
      store.upsert({ id: 'c1', title: 'one more', timestamp: 6 }),
      store.upsert({ id: 'old', title: 'Old renamed', timestamp: 7 }),
    ]);
    assert.deepEqual(results, [true, true, true]);
  } finally {
    fs.promises.rename = realRename;
  }
  assert.equal(writes, 1, 'a burst of turns is one write');
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(onDisk.map((c) => c.id), ['c1', 'old']);
  assert.equal(onDisk[0].title, 'one more');
  assert.equal(onDisk[1].extra, 'keep');
  assert.deepEqual((await store.load()).map((c) => c.id), ['c1', 'old']);
});

test('PS-02 upsert refuses what is not a chat, and flushSync writes a waiting upsert at quit', async () => {
  const file = path.join(tmpDir(), 'chats.json');
  const store = createChatStore({ getFilePath: () => file, logger: quiet, debounceMs: 60000 });
  assert.equal(await store.upsert(null), false);
  assert.equal(await store.upsert([{ id: 1 }]), false);
  assert.equal(await store.upsert({ title: 'no id' }), false);
  const waiting = store.upsert({ id: 'c1', timestamp: 1 });
  // let upsert read the (missing) file and queue its timer
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(store.flushSync(), true);
  assert.equal(await waiting, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), [{ id: 'c1', timestamp: 1 }]);
});

test('PS-02 limit: the oldest chats go to chats-archive.jsonl, never lost; the file stays a JSON list', async () => {
  const dir = tmpDir();
  const file = path.join(dir, 'chats.json');
  const store = createChatStore({ getFilePath: () => file, logger: quiet, maxChats: 3, debounceMs: 5 });
  const list = [5, 1, 4, 2, 3].map((t) => ({ id: `c${t}`, timestamp: t }));
  assert.equal(await store.save(list), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).map((c) => c.id), ['c5', 'c4', 'c3']);
  const archive = path.join(dir, 'chats-archive.jsonl');
  assert.deepEqual(readArchive(archive).map((c) => c.id), ['c1', 'c2']);
  // A new chat pushes the next oldest out; the archive is appended to, not rewritten.
  assert.equal(await store.upsert({ id: 'c6', timestamp: 6 }), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).map((c) => c.id), ['c6', 'c5', 'c4']);
  assert.deepEqual(readArchive(archive).map((c) => c.id), ['c1', 'c2', 'c3']);
});

test('PS-02 limit by size: big old chats are archived, the newest always stays', async () => {
  const { splitForLimit } = require('../../electron/services/chat-store');
  const big = 'x'.repeat(400);
  const list = [{ id: 'new', timestamp: 9, t: big }, { id: 'mid', timestamp: 5, t: big }, { id: 'old', timestamp: 1, t: big }];
  const r = splitForLimit(list, { maxChats: 100, maxBytes: 900 });
  assert.deepEqual(r.keep.map((c) => c.id), ['new', 'mid']);
  assert.deepEqual(r.archive.map((c) => c.id), ['old']);
  assert.equal(r.text, JSON.stringify(r.keep));
  const tiny = splitForLimit(list, { maxChats: 100, maxBytes: 10 });
  assert.deepEqual(tiny.keep.map((c) => c.id), ['new']);
  const under = splitForLimit(list, { maxChats: 100, maxBytes: 1e6 });
  assert.equal(under.keep, list);
  assert.equal(under.archive.length, 0);
});

test('PS-02 an existing file from an older version is read as before, and stays compatible', async () => {
  const file = path.join(tmpDir(), 'chats.json');
  // pretty-printed, double-encoded: both shapes older versions wrote
  fs.writeFileSync(file, JSON.stringify(JSON.stringify([{ id: 'a', timestamp: 1, messages: [] }])));
  const store = createChatStore({ getFilePath: () => file, logger: quiet, debounceMs: 5 });
  assert.deepEqual((await store.load()).map((c) => c.id), ['a']);
  assert.equal(await store.upsert({ id: 'b', timestamp: 2 }), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).map((c) => c.id), ['b', 'a']);
});

test('PS-02 a whole list (delete / rename) replaces the kept list and waiting upserts', async () => {
  const file = path.join(tmpDir(), 'chats.json');
  const store = createChatStore({ getFilePath: () => file, logger: quiet, debounceMs: 30 });
  assert.equal(await store.upsert({ id: 'a', timestamp: 1 }), true);
  assert.equal(await store.save([]), true);
  assert.deepEqual(await store.load(), []);
  assert.equal(await store.save('[{"id":'), false, 'text that is not valid JSON is refused, not written');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), []);
});

// Production readiness 5A (26 Dec 2026): a title the user gave in Earlier (renamePastChat sets titleSet)
// was wiped by the chat's next turn, because each upsert carries the automatic title.
test('upsert keeps a title the user set; an automatic title still updates', async () => {
  const file = path.join(tmpDir(), 'chats.json');
  fs.writeFileSync(file, JSON.stringify([
    { id: 'mine', title: 'My trip plan', titleSet: true, messages: [], timestamp: 1 },
    { id: 'auto', title: 'Old auto', messages: [], timestamp: 1 },
  ]));
  const store = createChatStore({ getFilePath: () => file, logger: quiet, debounceMs: 5 });
  const turn = [{ id: 'm1', role: 'user', text: 'hi', timestamp: 2 }];
  await store.upsert({ id: 'mine', title: 'hi', messages: turn, timestamp: 2 });
  await store.upsert({ id: 'auto', title: 'New auto', messages: turn, timestamp: 2 });
  const list = await store.load();
  const mine = list.find((c) => c.id === 'mine');
  assert.equal(mine.title, 'My trip plan');
  assert.equal(mine.titleSet, true);
  assert.deepEqual(mine.messages, turn, 'the rest of the turn is still saved');
  assert.equal(list.find((c) => c.id === 'auto').title, 'New auto');
});
