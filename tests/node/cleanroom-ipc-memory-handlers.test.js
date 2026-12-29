'use strict';
// Clean-room stage 1 (docs/cleanroom/ipc-misc.md, "memory:*"): black-box tests of the Memory Core
// IPC channels with a fake ipcMain, fake windows / dialogs and a fake memory service.
// Run: node --test tests/node/cleanroom-ipc-memory-handlers.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');

const stub = require('./_ipc-electron-stub');

const { invoke, electronStub, handlers } = stub;
const sent = [];
const win = { isDestroyed: () => false, webContents: { send: (ch, p) => sent.push([ch, p]) } };
electronStub.BrowserWindow.getAllWindows = () => [win, { isDestroyed: () => true, webContents: { send: () => sent.push(['dead']) } }];
const dialogs = [];
let pick = { canceled: true };
electronStub.BrowserWindow.fromWebContents = (wc) => (wc && wc.ownerWindow) || null;
electronStub.dialog = {
  showSaveDialog: async (...a) => { dialogs.push(['save', ...a]); return pick; },
  showOpenDialog: async (...a) => { dialogs.push(['open', ...a]); return pick; },
};

function makeService() {
  const svc = new EventEmitter();
  svc.calls = [];
  return new Proxy(svc, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return (...args) => { target.calls.push([prop, ...args]); if (target.fail) throw new Error('q'.repeat(300)); return { ok: true, prop }; };
    },
  });
}
let svc = makeService();
let current = svc;
require('../../electron/main/ipc/memory-handlers').registerMemoryHandlers({ getMemoryService: () => current });

const CHANNELS = [
  'memory:status', 'memory:remember', 'memory:forget-query', 'memory:follow-up', 'memory:recall', 'memory:conversations',
  'memory:embed-model', 'memory:embed-reindex', 'memory:list', 'memory:detail', 'memory:update', 'memory:pin',
  'memory:forget', 'memory:intentions', 'memory:intention-resolve', 'memory:set-paused', 'memory:set-digest-cap',
  'memory:set-review', 'memory:set-option', 'memory:review-drafts', 'memory:review-approve', 'memory:review-dismiss',
  'memory:backup', 'memory:export', 'memory:import',
];

test('registers every memory channel', () => {
  for (const ch of CHANNELS) assert.ok(handlers.has(ch), ch);
  assert.equal([...handlers.keys()].filter((k) => k.startsWith('memory:')).length, CHANNELS.length);
});

test('no service: every channel answers not_initialised (and no dialog opens)', async () => {
  current = null;
  try {
    for (const ch of CHANNELS) assert.deepEqual(await invoke(ch, {}), { ok: false, enabled: false, reason: 'not_initialised' }, ch);
    assert.equal(dialogs.length, 0);
  } finally { current = svc; }
});

test('pass-through channels give the payload object (or {} for a non-object) to the service', async () => {
  svc.calls.length = 0;
  const p = { text: 'remember this', tags: ['a'] };
  assert.deepEqual(await invoke('memory:remember', p), { ok: true, prop: 'remember' });
  await invoke('memory:recall', 'not an object');
  await invoke('memory:forget-query', null);
  await invoke('memory:follow-up', { q: 1 });
  await invoke('memory:conversations', { limit: 5 });
  await invoke('memory:list', { page: 2 });
  await invoke('memory:intentions', { open: true });
  assert.deepEqual(svc.calls, [
    ['remember', p], ['recallHybrid', {}], ['forgetByQuery', {}], ['followUp', { q: 1 }],
    ['conversations', { limit: 5 }], ['listMemories', { page: 2 }], ['listIntentions', { open: true }],
  ]);
});

test('field channels: ids become numbers, switches count only a literal true', async () => {
  svc.calls.length = 0;
  await invoke('memory:status');
  await invoke('memory:detail', { id: '7' });
  await invoke('memory:update', { id: '8', patch: { text: 'x' } });
  await invoke('memory:pin', { id: 9, pinned: 'yes' });
  await invoke('memory:pin', { id: 9, pinned: true });
  await invoke('memory:forget', { id: 10 });
  await invoke('memory:forget', { id: 10, hard: true });
  await invoke('memory:intention-resolve', { id: '11', status: 'done' });
  await invoke('memory:set-paused', { paused: 1 });
  await invoke('memory:set-paused', { paused: true });
  await invoke('memory:set-digest-cap', { usd: 2.5 });
  await invoke('memory:set-review', { enabled: true });
  await invoke('memory:embed-model', { model: 'nomic-embed-text' });
  await invoke('memory:embed-reindex', { force: false });
  await invoke('memory:review-drafts');
  await invoke('memory:backup');
  assert.deepEqual(svc.calls, [
    ['status'], ['memoryDetail', 7], ['updateMemory', 8, { text: 'x' }], ['setPinned', 9, false], ['setPinned', 9, true],
    ['forgetMemory', 10, { hard: false }], ['forgetMemory', 10, { hard: true }], ['resolveIntention', 11, 'done'],
    ['setPaused', false], ['setPaused', true], ['setDigestCap', 2.5], ['setReviewEnabled', true],
    ['setEmbeddingModel', 'nomic-embed-text'], ['indexEmbeddings', { force: true }], ['listDrafts'], ['backup'],
  ]);
  svc.calls.length = 0;
  await invoke('memory:detail', {});
  assert.ok(Number.isNaN(svc.calls[0][1]));
});

test('set-option: only stateCard and corrections are known', async () => {
  svc.calls.length = 0;
  await invoke('memory:set-option', { name: 'stateCard', enabled: true });
  await invoke('memory:set-option', { name: 'corrections', enabled: 'true' });
  assert.deepEqual(await invoke('memory:set-option', { name: 'other', enabled: true }), { ok: false, reason: 'bad_option' });
  assert.deepEqual(svc.calls, [['setStateCardEnabled', true], ['setCorrectionsEnabled', false]]);
});

test('review drafts: ids are cut to 40 characters, approved text to 1200', async () => {
  svc.calls.length = 0;
  await invoke('memory:review-approve', { id: 'd'.repeat(50), text: 't'.repeat(1300) });
  await invoke('memory:review-approve', { id: 5, text: 7 });
  await invoke('memory:review-dismiss', { id: 'e'.repeat(45) });
  await invoke('memory:review-dismiss', {});
  assert.equal(svc.calls[0][1].length, 40);
  assert.equal(svc.calls[0][2].text.length, 1200);
  assert.deepEqual(svc.calls[1], ['approveDraft', '5', { text: undefined }]);
  assert.equal(svc.calls[2][1].length, 40);
  assert.deepEqual(svc.calls[3], ['dismissDraft', '']);
});

test('a service error is a reply: reason error and the message cut to 200', async () => {
  svc.fail = true;
  try {
    const r = await invoke('memory:status');
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'error');
    assert.equal(r.error.length, 200);
  } finally { svc.fail = false; }
});

test('a "changed" event from the service is sent to every open window as memory:event, wired once', async () => {
  sent.length = 0;
  await invoke('memory:status');
  await invoke('memory:status');
  svc.emit('changed', { kind: 'added', id: 3 });
  assert.deepEqual(sent, [['memory:event', { kind: 'added', id: 3 }]]);
  // A new service object is wired on its first use too.
  const next = makeService();
  current = next;
  try {
    await invoke('memory:status');
    sent.length = 0;
    next.emit('changed', { kind: 'removed' });
    assert.deepEqual(sent, [['memory:event', { kind: 'removed' }]]);
  } finally { current = svc; }
});

test('export: a save dialog over the asking window; cancel writes nothing', async () => {
  svc.calls.length = 0;
  dialogs.length = 0;
  const owner = { isDestroyed: () => false };
  pick = { canceled: true };
  assert.deepEqual(await invoke('memory:export', {}, { ownerWindow: owner }), { ok: false, reason: 'cancelled' });
  const [kind, parent, opts] = dialogs[0];
  assert.equal(kind, 'save');
  assert.equal(parent, owner);
  assert.equal(opts.title, 'Export memory');
  assert.match(opts.defaultPath, /^jarvis-memory-\d{4}-\d{2}-\d{2}\.json$/);
  assert.deepEqual(opts.filters, [{ name: 'JSON', extensions: ['json'] }]);
  pick = { canceled: false, filePath: '' };
  assert.deepEqual(await invoke('memory:export', {}, { ownerWindow: owner }), { ok: false, reason: 'cancelled' });
  pick = { canceled: false, filePath: 'D:\\backup\\m.json' };
  assert.deepEqual(await invoke('memory:export', {}), { ok: true, prop: 'exportTo' });
  assert.deepEqual(svc.calls, [['exportTo', 'D:\\backup\\m.json']]);
  // Without a window the dialog has no parent.
  assert.equal(typeof dialogs.at(-1)[1], 'object');
  assert.equal(dialogs.at(-1)[1].title, 'Export memory');
});

test('import: an open dialog for one file of the known kinds; cancel reads nothing', async () => {
  svc.calls.length = 0;
  dialogs.length = 0;
  pick = { canceled: true };
  assert.deepEqual(await invoke('memory:import', {}), { ok: false, reason: 'cancelled' });
  const opts = dialogs[0][1];
  assert.equal(opts.title, 'Import memory');
  assert.deepEqual(opts.properties, ['openFile']);
  assert.deepEqual(opts.filters[0].extensions, ['json', 'jsonl', 'ndjson', 'txt', 'md', 'markdown', 'csv', 'tsv']);
  assert.deepEqual(opts.filters[1], { name: 'All files', extensions: ['*'] });
  pick = { canceled: false, filePaths: [] };
  assert.deepEqual(await invoke('memory:import', {}), { ok: false, reason: 'cancelled' });
  pick = { canceled: false, filePaths: ['C:\\in.md', 'C:\\second.md'] };
  assert.deepEqual(await invoke('memory:import', {}), { ok: true, prop: 'importFrom' });
  assert.deepEqual(svc.calls, [['importFrom', 'C:\\in.md']]);
});

test('SEC-07: an oversized payload or a forbidden key never reaches the memory service', async () => {
  svc.calls.length = 0;
  assert.equal((await invoke('memory:remember', { text: 'x'.repeat(200001) })).ok, false);
  assert.equal((await invoke('memory:remember', JSON.parse('{"__proto__":{"a":1}}'))).ok, false);
  assert.deepEqual(svc.calls, []);
});
