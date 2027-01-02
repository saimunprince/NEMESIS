'use strict';
// Clean-room black-box tests for electron/services/chat-store.js (docs/cleanroom/services-b.md, section 6).
const test = require('node:test');
// The code under test unrefs its timers (they must not hold the app open). With nothing else keeping
// the event loop alive, node:test ends a test that waits on one as "still pending"; this interval
// holds the loop open for this file's tests only.
const keepAlive = setInterval(() => {}, 1000);
test.after(() => clearInterval(keepAlive));
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const store = require('../../electron/services/chat-store');

const { createChatStore, looksLikeJsonArray, parseChatsText, splitForLimit, archivePathFor, MAX_CHATS, MAX_BYTES } = store;

const dirs = [];
function tmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-sb-chats-'));
  dirs.push(dir);
  return dir;
}
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

const quiet = () => {
  const lines = [];
  return { lines, warn: (...a) => lines.push(a.join(' ')), log: () => {} };
};
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

test('constants and small helpers', () => {
  assert.equal(MAX_CHATS, 500);
  assert.equal(MAX_BYTES, 5 * 1024 * 1024);
  assert.equal(looksLikeJsonArray('  \n\t\uFEFF[1]'), true);
  assert.equal(looksLikeJsonArray('{"a":1}'), false);
  assert.equal(looksLikeJsonArray('   '), false);
  assert.equal(looksLikeJsonArray(['x']), false);
  assert.deepEqual(parseChatsText('[1,2]'), [1, 2]);
  assert.deepEqual(parseChatsText(JSON.stringify(JSON.stringify([{ id: 'a' }]))), [{ id: 'a' }], 'a double-encoded file is unwrapped');
  assert.equal(parseChatsText('{"a":1}'), null);
  assert.throws(() => parseChatsText('[1,'));
  assert.equal(archivePathFor(path.join('x', 'chats.json')), path.join('x', 'chats-archive.jsonl'));
  assert.equal(archivePathFor('C:/p/Chats.JSON'), 'C:/p/Chats-archive.jsonl');
  assert.throws(() => createChatStore({}), /getFilePath is required/);
});

test('splitForLimit: under the limits the same list; over them the oldest go, the newest always stays', () => {
  const list = [{ id: 1, timestamp: 30 }, { id: 2, timestamp: 10 }, { id: 3 }, { id: 4, timestamp: 20 }];
  const same = splitForLimit(list, { maxChats: 10, maxBytes: 1e6 });
  assert.equal(same.keep, list);
  assert.deepEqual(same.archive, []);
  assert.equal(same.text, JSON.stringify(list));

  const cut = splitForLimit(list, { maxChats: 2, maxBytes: 1e6 });
  // id 3 has no timestamp (counts as 0), then id 2 (10): both archived, oldest first; order of the kept list unchanged.
  assert.deepEqual(cut.keep.map((c) => c.id), [1, 4]);
  assert.deepEqual(cut.archive.map((c) => c.id), [3, 2]);
  assert.equal(cut.text, JSON.stringify(cut.keep));

  const huge = [{ id: 'old', timestamp: 1, body: 'x'.repeat(500) }, { id: 'new', timestamp: 2, body: 'y'.repeat(500) }];
  const bySize = splitForLimit(huge, { maxChats: 10, maxBytes: 100 });
  assert.deepEqual(bySize.keep.map((c) => c.id), ['new'], 'the newest stays whatever its size');
  assert.deepEqual(bySize.archive.map((c) => c.id), ['old']);
});

test('save: array or JSON text; resolves true and the file is a compact JSON list; refusals write nothing', async () => {
  const dir = tmp();
  const file = path.join(dir, 'chats.json');
  const log = quiet();
  const s = createChatStore({ getFilePath: () => file, logger: log });
  assert.equal(await s.save([{ id: 'a', timestamp: 1 }]), true);
  assert.equal(fs.readFileSync(file, 'utf8'), JSON.stringify([{ id: 'a', timestamp: 1 }]));
  assert.equal(await s.save(JSON.stringify([{ id: 'b' }])), true);
  assert.deepEqual(readJson(file), [{ id: 'b' }]);

  assert.equal(await s.save('{"not":"a list"}'), false);
  assert.equal(await s.save('[broken'), false);
  assert.equal(await s.save({ id: 'x' }), false);
  assert.equal(await s.save(null), false);
  assert.deepEqual(readJson(file), [{ id: 'b' }]);
  assert.ok(log.lines.some((l) => l.includes('[Chats] Refusing to save: payload is not a JSON list.')));
  assert.ok(log.lines.some((l) => l.includes('[Chats] Refusing to save: payload is not valid JSON.')));
  assert.ok(log.lines.some((l) => l.includes('[Chats] Refusing to save: payload is not a list.')));
  assert.ok(!fs.existsSync(`${file}.tmp`), 'no temp file left behind');
});

test('load: null without a file; a damaged file is moved aside and the temp file is recovered', async () => {
  const dir = tmp();
  const file = path.join(dir, 'chats.json');
  const log = quiet();
  assert.equal(await createChatStore({ getFilePath: () => file, logger: log }).load(), null);

  fs.writeFileSync(file, '[{"id":"half"');
  fs.writeFileSync(`${file}.tmp`, JSON.stringify([{ id: 'saved' }]));
  const s = createChatStore({ getFilePath: () => file, logger: log });
  assert.deepEqual(await s.load(), [{ id: 'saved' }]);
  const aside = fs.readdirSync(dir).filter((n) => n.startsWith('chats.json.corrupt-'));
  assert.equal(aside.length, 1, 'the unreadable file is kept, never deleted');
  assert.equal(fs.readFileSync(path.join(dir, aside[0]), 'utf8'), '[{"id":"half"');

  const dir2 = tmp();
  const file2 = path.join(dir2, 'chats.json');
  fs.writeFileSync(file2, '{"chats":[]}');
  assert.deepEqual(await createChatStore({ getFilePath: () => file2, logger: log }).load(), [], 'not a list and nothing to recover: empty');
});

test('load returns a copy of the kept list; the path is read on every call', async () => {
  const a = path.join(tmp(), 'chats.json');
  const b = path.join(tmp(), 'chats.json');
  fs.writeFileSync(b, JSON.stringify([{ id: 'other-profile' }]));
  let current = a;
  const s = createChatStore({ getFilePath: () => current, logger: quiet() });
  await s.save([{ id: 1 }]);
  const first = await s.load();
  first.push({ id: 'mutated' });
  assert.deepEqual(await s.load(), [{ id: 1 }]);
  current = b;
  assert.deepEqual(await s.load(), [{ id: 'other-profile' }]);
});

test('upsert: replaced by id (old fields kept) or put first; a burst is one debounced write', async () => {
  const file = path.join(tmp(), 'chats.json');
  fs.writeFileSync(file, JSON.stringify([{ id: 'a', title: 'A', n: 1 }]));
  const s = createChatStore({ getFilePath: () => file, logger: quiet(), debounceMs: 30 });
  const p1 = s.upsert({ id: 'a', n: 2 });
  const p2 = s.upsert({ id: 7, title: 'Seven' });
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(readJson(file), [{ id: 'a', title: 'A', n: 1 }], 'nothing written before the debounce');
  assert.deepEqual(await Promise.all([p1, p2]), [true, true]);
  assert.deepEqual(readJson(file), [{ id: 7, title: 'Seven' }, { id: 'a', title: 'A', n: 2 }]);

  for (const bad of [null, [], 'x', {}, { id: '' }, { id: {} }]) {
    assert.equal(await s.upsert(bad), false, JSON.stringify(bad));
  }
});

test('flushSync writes a waiting upsert at once and resolves its promise; nothing pending is false', async () => {
  const file = path.join(tmp(), 'chats.json');
  const s = createChatStore({ getFilePath: () => file, logger: quiet(), debounceMs: 60_000 });
  assert.equal(s.flushSync(), false);
  const waiting = s.upsert({ id: 'q', text: 'quit' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(s.flushSync(), true);
  assert.equal(await waiting, true);
  assert.deepEqual(readJson(file), [{ id: 'q', text: 'quit' }]);
  assert.ok(!fs.existsSync(`${file}.quit.tmp`));
  await s.idle();
});

test('over the limit: older chats are appended to the archive (one JSON per line) before the file is cut', async () => {
  const dir = tmp();
  const file = path.join(dir, 'chats.json');
  const s = createChatStore({ getFilePath: () => file, logger: quiet(), maxChats: 2 });
  const list = [{ id: 'c', timestamp: 3 }, { id: 'a', timestamp: 1 }, { id: 'b', timestamp: 2 }];
  assert.equal(await s.save(list), true);
  assert.deepEqual(readJson(file).map((c) => c.id), ['c', 'b']);
  assert.equal(s.archivePath(), path.join(dir, 'chats-archive.jsonl'));
  assert.equal(fs.readFileSync(s.archivePath(), 'utf8'), `${JSON.stringify({ id: 'a', timestamp: 1 })}\n`);

  const custom = path.join(dir, 'elsewhere.jsonl');
  const s2 = createChatStore({ getFilePath: () => path.join(dir, 'two.json'), logger: quiet(), maxChats: 1, getArchivePath: () => custom });
  await s2.save([{ id: 1, timestamp: 1 }, { id: 2, timestamp: 2 }]);
  assert.equal(s2.archivePath(), custom);
  assert.equal(fs.readFileSync(custom, 'utf8').trim(), JSON.stringify({ id: 1, timestamp: 1 }));
});

test('forget drops the kept list and settles waiting upserts with false; the next read goes to the file', async () => {
  const file = path.join(tmp(), 'chats.json');
  const s = createChatStore({ getFilePath: () => file, logger: quiet(), debounceMs: 60_000 });
  await s.save([{ id: 'kept' }]);
  const waiting = s.upsert({ id: 'lost' });
  await new Promise((r) => setTimeout(r, 10));
  s.forget();
  assert.equal(await waiting, false);
  fs.writeFileSync(file, JSON.stringify([{ id: 'from-disk' }]));
  assert.deepEqual(await s.load(), [{ id: 'from-disk' }]);
  await s.idle();
});
