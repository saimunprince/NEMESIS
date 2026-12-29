'use strict';
// electron/services/skills/library.js: moving a loose skill file into its own folder is two steps
// (make the folder, move the file). A crash between them left an empty folder, and every later
// start skipped the file because "the folder is there". An empty folder is now simply used.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { SkillsLibrary } = require('../../electron/services/skills/library');

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-skills-repair-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const skillsDir = path.join(root, 'skills');
  fs.mkdirSync(skillsDir);
  const library = new SkillsLibrary({
    skillsDir: () => skillsDir, pluginDir: path.join(root, 'plugin'), log: () => {},
    appVersion: '2.0.0', platform: 'win32', hasProgram: () => true, hasKey: () => true,
  });
  return { library, skillsDir };
}
const LOOSE = '---\nname: Weekly Report\ndescription: Writes the weekly report.\n---\nSteps.\n';

test('a loose skill whose folder was made but not filled (crash) is moved in on the next start', (t) => {
  const { library, skillsDir } = setup(t);
  fs.writeFileSync(path.join(skillsDir, 'weekly.md'), LOOSE);
  fs.mkdirSync(path.join(skillsDir, 'weekly-report')); // what the crash left
  const names = library.list().map((s) => s.name);
  assert.deepEqual(names, ['weekly-report']);
  assert.equal(fs.existsSync(path.join(skillsDir, 'weekly.md')), false, 'the loose file moved');
  assert.match(fs.readFileSync(path.join(skillsDir, 'weekly-report', 'SKILL.md'), 'utf8'), /Steps\./);
});

test('a folder that holds something is never taken over', (t) => {
  const { library, skillsDir } = setup(t);
  fs.writeFileSync(path.join(skillsDir, 'weekly.md'), LOOSE);
  fs.mkdirSync(path.join(skillsDir, 'weekly-report'));
  fs.writeFileSync(path.join(skillsDir, 'weekly-report', 'notes.txt'), 'mine');
  library.list();
  assert.equal(fs.existsSync(path.join(skillsDir, 'weekly.md')), true, 'the loose file stays');
  assert.equal(fs.existsSync(path.join(skillsDir, 'weekly-report', 'SKILL.md')), false);
  assert.equal(fs.readFileSync(path.join(skillsDir, 'weekly-report', 'notes.txt'), 'utf8'), 'mine');
});
