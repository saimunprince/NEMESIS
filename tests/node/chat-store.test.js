'use strict';
// The chat history file (electron/services/chat-store.js): save() says whether the disk write worked,
// so main.js's save-chats can answer write_failed instead of a false "saved".
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createChatStore } = require('../../electron/services/chat-store');

// The store's debounce timer is unref'd (it must not hold the app open at quit). With nothing else
// keeping the event loop alive, node:test ends a test that waits on it as "still pending"; this
// interval holds the loop open for the file's tests only.
const keepAlive = setInterval(() => {}, 1000);
test.after(() => clearInterval(keepAlive));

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

// ── BL-07: delete and rename work on the stored list, under the store's own write queue ──

test('BL-07 remove: a live save made after the page read the list is not lost', async () => {
  const file = path.join(tmpDir(), 'chats.json');
  fs.writeFileSync(file, JSON.stringify([{ id: 'live', title: 'Live', messages: [], timestamp: 1 }, { id: 'old', title: 'Old', timestamp: 0 }]));
  const store = createChatStore({ getFilePath: () => file, logger: quiet, debounceMs: 60000 });
  await store.load();                                  // the page reads the list (what the old delete worked from)
  const turn = [{ role: 'user', text: 'a new turn', timestamp: 5 }];
  const waiting = store.upsert({ id: 'live', title: 'Live', messages: turn, timestamp: 5 });   // the live chat saves, still debounced
  const fresh = store.upsert({ id: 'fresh', messages: turn, timestamp: 6 });
  const answer = await store.remove('old');
  assert.equal(answer.ok, true);
  assert.equal(answer.removed, true);
  assert.equal(answer.chat.title, 'Old');
  assert.deepEqual(await Promise.all([waiting, fresh]), [true, true], 'the waiting saves were written with the delete');
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(onDisk.map((c) => c.id), ['fresh', 'live']);
  assert.deepEqual(onDisk[1].messages, turn, 'the live turn survived the delete');
  assert.deepEqual(await store.remove('old'), { ok: true, removed: false, chat: null }, 'a chat that is gone is not an error');
  assert.equal((await store.remove('')).code, 'bad_id');
});

test('BL-07 rename: only the title changes, a waiting live save is kept, later turns keep the title', async () => {
  const file = path.join(tmpDir(), 'chats.json');
  fs.writeFileSync(file, JSON.stringify([{ id: 'a', title: 'Auto', messages: [], extra: 'keep', timestamp: 1 }, { id: 'b', title: 'B', timestamp: 0 }]));
  const store = createChatStore({ getFilePath: () => file, logger: quiet, debounceMs: 60000 });
  await store.load();
  const turn = [{ role: 'user', text: 'more', timestamp: 7 }];
  const waiting = store.upsert({ id: 'b', title: 'B', messages: turn, timestamp: 7 });
  assert.deepEqual(await store.rename('a', '  Sylhet   weekend '), { ok: true, title: 'Sylhet weekend' });
  assert.equal(await waiting, true);
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(onDisk.find((c) => c.id === 'a'), { id: 'a', title: 'Sylhet weekend', titleSet: true, messages: [], extra: 'keep', timestamp: 1 });
  assert.deepEqual(onDisk.find((c) => c.id === 'b').messages, turn, 'the live turn survived the rename');
  assert.equal((await store.rename('nope', 'x')).code, 'not_found');
  assert.equal((await store.rename('a', '   ')).code, 'bad_title');
  const next = store.upsert({ id: 'a', title: 'Auto again', messages: turn, timestamp: 8 });
  await new Promise((r) => setTimeout(r, 20));        // let the upsert queue its timer
  store.flushSync();
  await next;
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).find((c) => c.id === 'a').title, 'Sylhet weekend');
});

test('BL-07 remove and rename say so when the write fails, and nothing is written', async () => {
  const dir = tmpDir();
  const file = path.join(dir, 'gone', 'chats.json');   // no parent folder: every write fails
  const store = createChatStore({ getFilePath: () => file, logger: quiet, debounceMs: 5 });
  await store.upsert({ id: 'a', timestamp: 1 });
  assert.deepEqual(await store.remove('a'), { ok: false, code: 'write_failed' });
  assert.equal(fs.existsSync(file), false);
});

// ── SEC-15: a PIN typed in answer to a PIN prompt is masked before it is stored ──

test('SEC-15 a PIN answered to a PIN prompt is masked on upsert and on save; other numbers stay', async () => {
  const { MASK } = require('../../electron/services/chat-pin-mask');
  const file = path.join(tmpDir(), 'chats.json');
  const store = createChatStore({ getFilePath: () => file, logger: quiet, debounceMs: 5 });
  const messages = [
    { role: 'user', text: 'call 01711000000 at 5', timestamp: 1 },
    { role: 'assistant', text: 'Done. What is your PIN?', timestamp: 2 },
    { role: 'user', text: 'it is 4815', timestamp: 3 },
    { role: 'assistant', text: 'Thank you. I set 3 reminders.', timestamp: 4 },
    { role: 'user', text: 'make it 12 reminders', timestamp: 5 },
  ];
  assert.equal(await store.upsert({ id: 'c', messages, timestamp: 5 }), true);
  const text = fs.readFileSync(file, 'utf8');
  assert.equal(text.includes('4815'), false, 'the PIN is not in the file');
  const kept = JSON.parse(text)[0].messages.map((m) => m.text);
  assert.deepEqual(kept, ['call 01711000000 at 5', 'Done. What is your PIN?', `it is ${MASK}`, 'Thank you. I set 3 reminders.', 'make it 12 reminders']);
  assert.equal(messages[2].text, 'it is 4815', 'the caller\'s own object is not changed');
  assert.equal((await store.load())[0].messages[2].text, `it is ${MASK}`, 'the list handed back to the page is masked too');

  const other = path.join(tmpDir(), 'chats.json');
  const whole = createChatStore({ getFilePath: () => other, logger: quiet });
  assert.equal(await whole.save([{ id: 'c', messages, timestamp: 5 }]), true);
  assert.equal(fs.readFileSync(other, 'utf8').includes('4815'), false);
});

test('BL-07 main.js: chats:delete and chats:rename go through the store, and a delete forgets the chat\'s notebook', () => {
  const root = path.join(__dirname, '..', '..');
  const main = fs.readFileSync(path.join(root, 'electron', 'main.js'), 'utf8');
  const del = main.slice(main.indexOf("handle('chats:delete'"), main.indexOf("handle('chats:rename'"));
  assert.match(del, /services\.chatStore\.remove\(/);
  assert.match(del, /forgetDeletedChats\?\.\(\[done\.chat\], \[\]\)/);
  assert.doesNotMatch(del, /chatStore\.save\(/);
  const ren = main.slice(main.indexOf("handle('chats:rename'"), main.indexOf("handle('get-wake-word-enabled'"));
  assert.match(ren, /services\.chatStore\.rename\(/);
  assert.doesNotMatch(ren, /chatStore\.save\(/);
  // The page no longer writes the whole list back.
  const page = fs.readFileSync(path.join(root, 'src', 'renderer', 'features', 'history', 'pastChats.ts'), 'utf8');
  assert.doesNotMatch(page, /invoke\('save-chats'/);
  // Same People rule as save-chats, and both are on the preload allowlist.
  const rules = require('../../electron/services/identity/channel-rules');
  for (const channel of ['chats:delete', 'chats:rename']) {
    assert.equal(rules.actionFor(channel), rules.actionFor('save-chats'), channel);
    assert.match(fs.readFileSync(path.join(root, 'electron', 'preload.js'), 'utf8'), new RegExp(`^\\s+'${channel}',$`, 'm'));
  }
});
