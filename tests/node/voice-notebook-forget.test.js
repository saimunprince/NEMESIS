'use strict';
// A deleted chat takes its voice agent notebook with it (owner finding 1 of docs/cleanroom/voice-beta.md).
// The engine prints `notebook` with the id it opened for the open chat (voice-beta/files.js `_onNotebook`);
// main.js `save-chats` hands the list before and after to `forgetDeletedChats`, which calls forgetSession.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

const dirs = [];
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

const A = '0123abcd-0123-4567-89ab-0123456789ab';
const B = '89abcdef-0123-4567-89ab-0123456789ab';
const OTHER = 'fedcba98-7654-4321-8765-0123456789ab';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-notebook-'));
  dirs.push(dir);
  const mgr = new VoiceBetaManager({ userDataDir: dir });
  const project = path.join(dir, 'voice-beta-agent', 'projects', 'p1');
  fs.mkdirSync(project, { recursive: true });
  for (const id of [A, B, OTHER]) {
    fs.writeFileSync(path.join(project, `${id}.jsonl`), '{}');
    fs.mkdirSync(path.join(project, id));
  }
  return { mgr, dir, project };
}
const exists = (project, id) => fs.existsSync(path.join(project, `${id}.jsonl`)) || fs.existsSync(path.join(project, id));
const quietly = (fn) => { const log = console.log; console.log = () => {}; try { return fn(); } finally { console.log = log; } };

test('the engine event `notebook` reaches the files part and is tied to the open chat only', () => {
  const { mgr, dir } = setup();
  const index = path.join(dir, 'voice-beta-agent', 'chat-notebooks.json');
  mgr._engineLine({ event: 'notebook', id: A }, null);
  assert.equal(fs.existsSync(index), false, 'no open chat: nothing is recorded');
  mgr._session = { mode: 'custom', provider: 'gemini', chat: 'chat-1' };
  mgr._engineLine({ event: 'notebook', id: A.toUpperCase() }, null);
  mgr._onNotebook({ id: A });
  mgr._onNotebook({ id: 'not-a-uuid' });
  mgr._session.chat = 'chat-2';
  mgr._onNotebook({ id: B });
  assert.deepEqual(JSON.parse(fs.readFileSync(index, 'utf8')), { 'chat-1': [A], 'chat-2': [B] });
});

test('deleting a chat deletes only its notebooks; renames and other chats keep theirs', () => {
  const { mgr, project } = setup();
  mgr._session = { mode: 'custom', chat: 'chat-1' };
  mgr._onNotebook({ id: A });
  mgr._session = { mode: 'custom', chat: 'chat-2' };
  mgr._onNotebook({ id: B });
  const before = [{ id: 'chat-1', title: 'one' }, { id: 'chat-2', title: 'two' }];

  assert.deepEqual(mgr.forgetDeletedChats(before, [{ id: 'chat-1', title: 'renamed' }, { id: 'chat-2' }]), { ok: true, removed: 0 });
  assert.ok(exists(project, A) && exists(project, B));

  assert.deepEqual(quietly(() => mgr.forgetDeletedChats(before, [{ id: 'chat-2' }])), { ok: true, removed: 2 });
  assert.equal(exists(project, A), false);
  assert.ok(exists(project, B), 'the kept chat keeps its notebook');
  assert.ok(exists(project, OTHER), 'a notebook of no known chat is left alone');

  // Asked again (the chat is already gone from the list): nothing more.
  assert.deepEqual(mgr.forgetDeletedChats(before, [{ id: 'chat-2' }]), { ok: true, removed: 0 });
  assert.deepEqual(mgr.forgetDeletedChats(null, []), { ok: false, code: 'bad_chats', removed: 0 });
});

test('main.js save-chats hands the lists before and after the save to forgetDeletedChats', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  const handler = main.slice(main.indexOf("handle('save-chats'"), main.indexOf("handle('chats:upsert'"));
  assert.match(handler, /before = await services\.chatStore\.load\(\)/);
  assert.match(handler, /services\.voiceBeta\?\.forgetDeletedChats\?\.\(before, list\)/);
  assert.ok(handler.indexOf('chatStore.save(') < handler.indexOf('forgetDeletedChats'), 'only after the save succeeded');
});
