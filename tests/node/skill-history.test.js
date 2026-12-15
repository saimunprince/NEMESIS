'use strict';
// Plan D4: every skill change keeps the previous version, with undo.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { SkillsLibrary } = require('../../electron/services/skills/library');
const { undoSkill, buildSaveDialog } = require('../../electron/main/ipc/skills-handlers');

function makeLib(withHistory = true) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-skill-history-'));
  const skillsDir = path.join(tmp, 'custom');
  const historyDir = path.join(tmp, 'history');
  const lib = new SkillsLibrary({
    skillsDir: () => skillsDir, pluginDir: path.join(tmp, 'plugin'), trash: async () => {}, log: () => {},
    appVersion: '1.0.0', platform: 'win32', ...(withHistory ? { historyDir: () => historyDir } : {}),
  });
  return { lib, skillsDir, historyDir };
}

const save = (lib, body, extra = {}) => lib.save({ name: 'weekly-report', description: 'Writes the report', whenToUse: '', body, ...extra });
const bodyOf = (lib, name = 'weekly-report') => lib.read(name).body.trim();

test('a new skill has no earlier version; a change keeps the old text outside the skills folder', () => {
  const { lib, skillsDir, historyDir } = makeLib();
  assert.equal(save(lib, 'Step one.').ok, true);
  assert.equal(lib.read('weekly-report').hasPrevious, false);
  assert.equal(save(lib, 'Step two.', { originalName: 'weekly-report' }).ok, true);
  assert.equal(lib.read('weekly-report').hasPrevious, true);
  assert.match(lib.previous('weekly-report').body, /Step one\./);
  // The brain reads the skills folder only: no old version may sit there.
  assert.deepEqual(fs.readdirSync(path.join(skillsDir, 'weekly-report')), ['SKILL.md']);
  assert.equal(fs.readdirSync(path.join(historyDir, 'weekly-report')).length, 1);
});

test('saving the same text again keeps no extra version', () => {
  const { lib } = makeLib();
  save(lib, 'Step one.');
  save(lib, 'Step one.', { originalName: 'weekly-report' });
  assert.equal(lib.read('weekly-report').hasPrevious, false);
});

test('undo goes back one version at a time and keeps what it replaced', () => {
  const { lib, historyDir } = makeLib();
  save(lib, 'One.');
  save(lib, 'Two.', { originalName: 'weekly-report' });
  save(lib, 'Three.', { originalName: 'weekly-report' });
  assert.equal(lib.undo('weekly-report').ok, true);
  assert.equal(bodyOf(lib), 'Two.');
  assert.equal(lib.undo('weekly-report').ok, true);
  assert.equal(bodyOf(lib), 'One.');
  const result = lib.undo('weekly-report');
  assert.equal(result.ok, false);
  assert.match(result.error, /no earlier version/);
  const files = fs.readdirSync(path.join(historyDir, 'weekly-report'));
  assert.equal(files.filter((f) => f.endsWith('.undone.md')).length, 2, 'the replaced texts are kept');
});

test('only the newest ten versions are kept', () => {
  const { lib, historyDir } = makeLib();
  save(lib, 'v0');
  for (let i = 1; i <= 13; i += 1) save(lib, `v${i}`, { originalName: 'weekly-report' });
  const kept = fs.readdirSync(path.join(historyDir, 'weekly-report')).filter((f) => !f.endsWith('.undone.md'));
  assert.equal(kept.length, 10);
  assert.match(lib.previous('weekly-report').body, /v12/);
});

test('a rename takes the earlier versions with it', () => {
  const { lib } = makeLib();
  save(lib, 'One.');
  save(lib, 'Two.', { originalName: 'weekly-report' });
  assert.equal(lib.save({ name: 'week-report', description: 'Writes the report', whenToUse: '', body: 'Three.', originalName: 'weekly-report' }).ok, true);
  assert.equal(lib.read('week-report').hasPrevious, true);
  assert.equal(lib.undo('week-report').ok, true);
  assert.equal(bodyOf(lib, 'week-report').includes('Two.'), true);
});

test('without a history folder nothing is kept and undo says so', () => {
  const { lib } = makeLib(false);
  save(lib, 'One.');
  save(lib, 'Two.', { originalName: 'weekly-report' });
  assert.equal(lib.read('weekly-report').hasPrevious, false);
  assert.equal(lib.undo('weekly-report').ok, false);
  assert.equal(lib.undo('../etc').ok, false);
});

test('skills-undo asks first, shows the text that comes back, and does nothing on cancel', async () => {
  const { lib } = makeLib();
  save(lib, 'One.');
  save(lib, 'Two.', { originalName: 'weekly-report' });
  const seen = [];
  const no = async (info) => { seen.push(info); return false; };
  const cancelled = await undoSkill(lib, { name: 'weekly-report' }, no);
  assert.equal(cancelled.cancelled, true);
  assert.equal(bodyOf(lib), 'Two.');
  assert.equal(seen[0].undo, true);
  assert.match(seen[0].body, /One\./);
  const dialog = buildSaveDialog(seen[0]);
  assert.match(dialog.message, /earlier version/);
  const done = await undoSkill(lib, { name: 'weekly-report' }, async () => true);
  assert.equal(done.success, true);
  assert.equal(bodyOf(lib), 'One.');
  const none = await undoSkill(lib, { name: 'missing' }, async () => true);
  assert.match(none.error, /no earlier version/);
});
