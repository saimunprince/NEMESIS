'use strict';
// Plan I11 (docs/INTELLIGENCE_UPGRADE_PLAN.md), the app side: the "attachedFiles" voice setting
// (off by default) reaches the engine as attached_files, and with it the chat box's file chooser
// also offers tables, workbooks, slide decks and two more sound kinds, read by path only.
// Run: node --test tests/node/attached-files.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const stub = require('./_ipc-electron-stub');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

const { invoke, electronStub } = stub;
const CHARACTER = { id: 'jarvis', name: 'Jarvis', gender: 'male', prompt: 'You are Jarvis.' };

function manager() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-i11-'));
  const mgr = new VoiceBetaManager({ userDataDir: dir, getAppGeminiKey: () => 'g-test' });
  mgr.saveConfig({ mode: 'custom', provider: 'gemini', keys: { gemini: 'g-test' } });
  return { mgr, dir };
}

test('attachedFiles is off by default and adds nothing to the engine payload', () => {
  const { mgr, dir } = manager();
  try {
    assert.equal(mgr.getConfig().attachedFiles, false);
    assert.equal('attached_files' in mgr._enginePayload(mgr._read(), CHARACTER), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('attachedFiles takes only a boolean and reaches the engine as attached_files', () => {
  const { mgr, dir } = manager();
  try {
    assert.deepEqual(mgr.saveConfig({ attachedFiles: 'yes' }), { ok: false, code: 'bad_attachedFiles' });
    assert.equal(mgr.saveConfig({ attachedFiles: true }).attachedFiles, true);
    assert.equal(mgr._enginePayload(mgr._read(), CHARACTER).attached_files, true);
    assert.equal(mgr.saveConfig({ attachedFiles: false }).attachedFiles, false);
    assert.equal('attached_files' in mgr._enginePayload(mgr._read(), CHARACTER), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

electronStub.dialog = {};
electronStub.BrowserWindow.fromWebContents = () => null;
require('../../electron/main/ipc/system-handlers').registerSystemHandlers();

test('pick-and-read-files: `more` offers tables, workbooks, slides and more sound kinds, read by path only', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-i11-pick-'));
  const put = (name, text) => { const p = path.join(dir, name); fs.writeFileSync(p, text); return p; };
  const picked = [put('a.png', 'PNG'), put('rows.csv', 'a,b'), put('memo.m4a', 'M4A')];
  const filters = [];
  electronStub.dialog.showOpenDialog = async (options) => { filters.push(options.filters[0].extensions); return { canceled: false, filePaths: picked }; };
  try {
    const before = await invoke('pick-and-read-files', { anyType: false });
    for (const ext of ['csv', 'tsv', 'xlsx', 'pptx', 'm4a', 'ogg']) assert.equal(filters[0].includes(ext), false, ext);
    // As before: without `more` the chooser's files are read (the classic page's shape).
    assert.equal(before[1].data, Buffer.from('a,b').toString('base64'));

    const more = await invoke('pick-and-read-files', { anyType: false, more: true });
    for (const ext of ['csv', 'tsv', 'xlsx', 'pptx', 'm4a', 'ogg', 'pdf', 'mp3']) assert.equal(filters[1].includes(ext), true, ext);
    // Pictures are still read (preview / staging); the rest only by path — the engine opens them.
    assert.deepEqual(more.map((f) => [f.name, f.data]), [['a.png', Buffer.from('PNG').toString('base64')], ['rows.csv', ''], ['memo.m4a', '']]);
    assert.deepEqual(more.map((f) => f.path), picked);

    // Only an explicit `true` counts.
    await invoke('pick-and-read-files', { anyType: false, more: 'yes' });
    assert.equal(filters[2].includes('csv'), false);
  } finally {
    electronStub.dialog = {};
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
