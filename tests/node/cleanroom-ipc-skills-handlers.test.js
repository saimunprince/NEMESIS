'use strict';
// Clean-room stage 1 (docs/cleanroom/ipc-misc.md, "skills-*"): black-box tests of the Skills IPC
// channels through a fake ipcMain, with the real skills library on a temporary Documents folder:
// the folder contract, reply shapes and the Face Lock / signed-out hold. The confirm dialog is
// replaced through the documented test hook.
// Run: node --test tests/node/cleanroom-ipc-skills-handlers.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const stub = require('./_ipc-electron-stub');

const { invoke, electronStub, handlers, opened } = stub;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-cr-skills-'));
const docs = path.join(tmp, 'Documents');
const userData = path.join(tmp, 'userData');
fs.mkdirSync(docs, { recursive: true });
fs.mkdirSync(userData, { recursive: true });
electronStub.app.getPath = (name) => (name === 'documents' ? docs : name === 'userData' ? userData : tmp);
const trashed = [];
electronStub.shell.trashItem = async (p) => { trashed.push(p); fs.rmSync(p, { recursive: true, force: true }); };
electronStub.dialog = { showMessageBox: async () => ({ response: 1 }) };

const skills = require('../../electron/main/ipc/skills-handlers');

const confirms = [];
let answer = true;
skills.registerSkillsHandlers({ confirm: async (info) => { confirms.push(info); return answer; } });
test.after(() => { skills.setSkillsGate(null); skills.setSkillSaveConfirm(null); fs.rmSync(tmp, { recursive: true, force: true }); });

const LOCKED = { error: 'Jarvis is locked or signed out.', code: 'locked' };
const base = { name: 'Weekly Report', description: 'Writes the weekly report', whenToUse: 'On Fridays', content: 'Step one.\nStep two.' };

test('registers the skills channels', () => {
  for (const ch of ['skills-get-all', 'skills-load-content', 'skills-save', 'skills-undo', 'skills-delete', 'skills-toggle',
    'skills-open-folder', 'skills-install-status', 'skills-install-enable', 'skills-install-preview', 'skills-install']) {
    assert.ok(handlers.has(ch), ch);
  }
});

test('the skills folder is Documents/Jarvis Data/skills/custom (existing skills must still be found)', () => {
  assert.equal(skills.getCustomSkillsDir(), path.join(docs, 'Jarvis Data', 'skills', 'custom'));
});

test('save asks first, writes the skill into that folder and lists it', async () => {
  confirms.length = 0;
  const r = await invoke('skills-save', base);
  assert.equal(r.success, true);
  assert.equal(r.folderName, 'weekly-report');
  assert.equal(confirms.length, 1);
  assert.ok(fs.existsSync(path.join(docs, 'Jarvis Data', 'skills', 'custom', 'weekly-report', 'SKILL.md')));
  const all = await invoke('skills-get-all');
  assert.equal(all.success, true);
  assert.ok(all.skills.some((s) => s.name === 'weekly-report'));
});

test('a cancelled save writes nothing', async () => {
  answer = false;
  try {
    assert.deepEqual(await invoke('skills-save', { ...base, name: 'Cancelled One' }), { error: 'Not saved: you cancelled.', cancelled: true });
    assert.equal(fs.existsSync(path.join(skills.getCustomSkillsDir(), 'cancelled-one')), false);
  } finally { answer = true; }
});

test('load-content: the editor shape; an unknown skill is an error text', async () => {
  const r = await invoke('skills-load-content', { name: 'weekly-report' });
  assert.equal(r.success, true);
  assert.match(r.content, /Step one\./);
  assert.deepEqual(Object.keys(r.metadata).sort(), ['description', 'name', 'permissions', 'requires', 'version', 'whenToUse']);
  for (const key of ['files', 'enabled', 'hasPrevious', 'usable', 'problems', 'warnings', 'version', 'permissions', 'permissionsDeclared', 'needsConfirmation', 'requires']) {
    assert.ok(key in r, key);
  }
  assert.deepEqual(await invoke('skills-load-content', { name: 'nope' }), { error: 'Skill "nope" not found' });
  assert.deepEqual(await invoke('skills-load-content', undefined), { error: 'Skill "" not found' });
});

test('behind Face Lock or signed out: save, undo, delete and turning on are held; turning off and reads stay open', async () => {
  skills.setSkillsGate(() => false);
  confirms.length = 0;
  try {
    assert.deepEqual(await invoke('skills-save', { ...base, content: 'changed' }), LOCKED);
    assert.deepEqual(await invoke('skills-undo', { name: 'weekly-report' }), LOCKED);
    assert.deepEqual(await invoke('skills-delete', { name: 'weekly-report' }), LOCKED);
    assert.deepEqual(await invoke('skills-toggle', { name: 'weekly-report', enabled: true }), LOCKED);
    assert.deepEqual(await invoke('skills-toggle', { name: 'weekly-report' }), LOCKED, 'no "enabled" means on');
    assert.deepEqual(await invoke('skills-install', { token: 'abc' }), { ok: false, code: 'locked' });
    assert.deepEqual(await invoke('skills-install-enable', { enabled: true }), { ok: false, code: 'locked' });
    assert.equal(confirms.length, 0, 'no dialog is shown while held');
    assert.deepEqual(await invoke('skills-toggle', { name: 'weekly-report', enabled: false }), { success: true });
    assert.equal((await invoke('skills-get-all')).success, true);
    assert.equal((await invoke('skills-load-content', { name: 'weekly-report' })).enabled, false);
    // A gate that cannot answer holds too.
    skills.setSkillsGate(() => { throw new Error('broken'); });
    assert.deepEqual(await invoke('skills-delete', { name: 'weekly-report' }), LOCKED);
  } finally { skills.setSkillsGate(null); }
  assert.deepEqual(await invoke('skills-toggle', { name: 'weekly-report', enabled: true }), { success: true });
});

test('undo with no earlier version is an error text', async () => {
  assert.deepEqual(await invoke('skills-undo', { name: 'weekly-report' }), { error: 'There is no earlier version of this skill to go back to.' });
});

test('open-folder: the whole folder, one skill\'s folder, or an error for an unknown skill', async () => {
  opened.paths.length = 0;
  assert.deepEqual(await invoke('skills-open-folder', {}), { success: true });
  assert.deepEqual(await invoke('skills-open-folder', { name: 'weekly-report' }), { success: true });
  assert.deepEqual(await invoke('skills-open-folder', { name: 'ghost' }), { error: 'That skill could not be found.' });
  assert.equal(opened.paths[0], skills.getCustomSkillsDir());
  assert.equal(opened.paths[1], path.join(skills.getCustomSkillsDir(), 'weekly-report'));
  const real = electronStub.shell.openPath;
  electronStub.shell.openPath = async () => 'Access denied';
  try { assert.deepEqual(await invoke('skills-open-folder', {}), { error: 'Access denied' }); } finally { electronStub.shell.openPath = real; }
});

test('install channels: argument checks answer bad_request', async () => {
  assert.deepEqual(await invoke('skills-install-enable', { enabled: 'yes' }), { ok: false, code: 'bad_request' });
  assert.deepEqual(await invoke('skills-install-preview', { source: 5 }), { ok: false, code: 'bad_request' });
  assert.deepEqual(await invoke('skills-install-preview', { source: 'x'.repeat(2001) }), { ok: false, code: 'bad_request' });
  assert.deepEqual(await invoke('skills-install', { token: 't'.repeat(65) }), { ok: false, code: 'bad_request' });
  assert.deepEqual(await invoke('skills-install', { token: 'abc', name: 'n'.repeat(81) }), { ok: false, code: 'bad_request' });
});

test('delete moves the skill folder to the bin', async () => {
  assert.deepEqual(await invoke('skills-delete', { name: 'weekly-report' }), { success: true });
  assert.equal(trashed.length, 1);
  assert.equal(path.basename(trashed[0]), 'weekly-report');
  assert.equal(typeof (await invoke('skills-delete', { name: 'weekly-report' })).error, 'string');
});
