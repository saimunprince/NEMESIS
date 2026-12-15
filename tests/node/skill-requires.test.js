'use strict';
// Plan D5: a skill can say which programs and keys it needs; one that cannot work is not usable.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { SkillsLibrary, parseManifest, programOnPath } = require('../../electron/services/skills/library');

function makeLib(opts = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-skill-requires-'));
  const skillsDir = path.join(tmp, 'custom');
  fs.mkdirSync(skillsDir, { recursive: true });
  const lib = new SkillsLibrary({
    skillsDir: () => skillsDir, pluginDir: path.join(tmp, 'plugin'), trash: async () => {}, log: () => {},
    appVersion: '1.4.0', platform: 'win32', ...opts,
  });
  return { lib, skillsDir, tmp };
}

function writeSkill(skillsDir, name, front) {
  fs.mkdirSync(path.join(skillsDir, name), { recursive: true });
  fs.writeFileSync(path.join(skillsDir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: Does a thing\n${front}---\n\nStep one.\n`);
}

test('a missing program or key makes the skill unusable, with a plain reason', () => {
  const m = parseManifest({ requires: { programs: ['git', 'ffmpeg'], keys: ['OPENAI_API_KEY'] } }, {
    hasProgram: (n) => n === 'git', hasKey: () => false,
  });
  assert.deepStrictEqual(m.requires.programs, ['git', 'ffmpeg']);
  assert.deepStrictEqual(m.requires.keys, ['OPENAI_API_KEY']);
  assert.strictEqual(m.problems.length, 2);
  assert.match(m.problems[0], /ffmpeg/);
  assert.doesNotMatch(m.problems[0], /git,/);
  assert.match(m.problems[1], /OPENAI_API_KEY/);
});

test('everything present: no problem', () => {
  const m = parseManifest({ requires: { programs: 'git, node', keys: ['A_KEY'] } }, {
    hasProgram: () => true, hasKey: () => true,
  });
  assert.deepStrictEqual(m.problems, []);
  assert.deepStrictEqual(m.requires.programs, ['git', 'node']);
});

test('a name with a path or spaces is refused', () => {
  const m = parseManifest({ requires: { programs: ['../evil'] } }, { hasProgram: () => true });
  assert.strictEqual(m.problems.length, 1);
  assert.match(m.problems[0], /programs/);
  const k = parseManifest({ requires: { keys: ['a key'] } }, { hasKey: () => true });
  assert.match(k.problems[0], /keys/);
});

test("the library lists a skill with a missing program as not usable", () => {
  const { lib, skillsDir } = makeLib({ hasProgram: (n) => n !== 'nope-tool', hasKey: () => true });
  writeSkill(skillsDir, 'needs-tool', 'requires:\n  programs: [nope-tool]\n');
  writeSkill(skillsDir, 'plain-one', '');
  const all = lib.list();
  const by = Object.fromEntries(all.map((s) => [s.name, s]));
  assert.strictEqual(by['needs-tool'].usable, false);
  assert.match(by['needs-tool'].problems[0], /nope-tool/);
  assert.strictEqual(by['plain-one'].usable, true);
});

test('programOnPath finds a file in a PATH folder and not a missing one', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-path-'));
  fs.writeFileSync(path.join(dir, 'fake-tool.cmd'), '@echo off\n');
  fs.writeFileSync(path.join(dir, 'fake-tool'), '#!/bin/sh\n', { mode: 0o755 });
  const env = { PATH: dir, PATHEXT: '.CMD;.EXE' };
  assert.strictEqual(programOnPath('fake-tool', env), true);
  assert.strictEqual(programOnPath('not-here', env), false);
  assert.strictEqual(programOnPath('fake-tool', { PATH: dir }), true);
});
