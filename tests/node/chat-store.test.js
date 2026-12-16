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
