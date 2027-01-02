'use strict';
// F1: SKILL.md manifest — version, permissions, requires; and the save dialog naming new permissions.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  SkillsLibrary, permissionsFor, parsePermissions, parseManifest, parseVersion, compareVersions, PERMISSIONS,
} = require('../../electron/services/skills/library');
const { saveSkill, buildSaveDialog, checkSaveArgs } = require('../../electron/main/ipc/skills-handlers');

function makeLib(opts = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-skill-manifest-'));
  const skillsDir = path.join(tmp, 'custom');
  fs.mkdirSync(skillsDir, { recursive: true });
  const lib = new SkillsLibrary({
    skillsDir: () => skillsDir, pluginDir: path.join(tmp, 'plugin'), trash: async () => {}, log: () => {},
    appVersion: '1.4.0', platform: 'win32', ...opts,
  });
  return { lib, skillsDir };
}

function writeSkill(skillsDir, name, front) {
  fs.mkdirSync(path.join(skillsDir, name), { recursive: true });
  fs.writeFileSync(path.join(skillsDir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: Does a thing\n${front}---\n\nStep one.\n`);
}

function recorder(answer) {
  const calls = [];
  const fn = async (info) => { calls.push(info); return answer; };
  fn.calls = calls;
  return fn;
}

const base = { name: 'weekly-report', description: 'Writes the weekly report', whenToUse: '', content: 'Step one.' };

test('missing manifest fields get defaults and the skill stays usable', () => {
  const { lib, skillsDir } = makeLib();
  writeSkill(skillsDir, 'plain', '');
  const [skill] = lib.list();
  assert.strictEqual(skill.usable, true, skill.problems.join(' '));
  assert.strictEqual(skill.version, '0.0.0');
  assert.deepStrictEqual(skill.permissions, []);
  assert.strictEqual(skill.permissionsDeclared, false);
  assert.strictEqual(skill.needsConfirmation, false);
  assert.deepStrictEqual(skill.requires, { app: '', platforms: [] });
  assert.deepStrictEqual(skill.warnings, []);
});

test('valid manifest is parsed and exposed', () => {
  const { lib, skillsDir } = makeLib();
  writeSkill(skillsDir, 'full', 'version: 2.1.3\npermissions: [web, Memory, web]\nrequires:\n  app: 1.2.0\n  platforms: [windows, macos]\n');
  const skill = lib.read('full');
  assert.strictEqual(skill.usable, true, skill.problems.join(' '));
  assert.strictEqual(skill.version, '2.1.3');
  assert.deepStrictEqual(skill.permissions, ['web', 'memory']);
  assert.strictEqual(skill.permissionsDeclared, true);
  assert.strictEqual(skill.needsConfirmation, false);
  assert.deepStrictEqual(skill.requires, { app: '1.2.0', platforms: ['win32', 'darwin'] });
});

test('shell or write_files marks the skill as needing confirmation', () => {
  const { lib, skillsDir } = makeLib();
  writeSkill(skillsDir, 'runner', 'permissions:\n  - shell\n');
  writeSkill(skillsDir, 'writer', 'permissions: write_files, read_files\n');
  const byName = Object.fromEntries(lib.list().map((s) => [s.name, s]));
  assert.strictEqual(byName.runner.needsConfirmation, true);
  assert.strictEqual(byName.writer.needsConfirmation, true);
  assert.deepStrictEqual(byName.writer.permissions, ['read_files', 'write_files']);
  assert.strictEqual(byName.runner.usable, true);
});

test('the removed Boards permission "devices" is an unknown permission: the skill is refused, its file is not rewritten', () => {
  const { lib, skillsDir } = makeLib();
  writeSkill(skillsDir, 'greenhouse', 'permissions: [web, devices]\n');
  const file = path.join(skillsDir, 'greenhouse', 'SKILL.md');
  const stored = fs.readFileSync(file, 'utf8');
  const skill = lib.read('greenhouse');
  assert.strictEqual(skill.usable, false);
  assert.ok(skill.problems.some((p) => /devices/.test(p) && /unknown to Jarvis/.test(p)), skill.problems.join(' | '));
  assert.deepStrictEqual(skill.permissions, ['web']);
  assert.strictEqual(lib.list().find((s) => s.name === 'greenhouse').usable, false);
  const alone = permissionsFor({ permissions: ['devices'] });
  assert.deepStrictEqual([alone.permissions, alone.unknown, alone.needsConfirmation], [[], ['devices'], false]);
  assert.strictEqual(PERMISSIONS.includes('devices'), false);
  // Reading and listing leave the user's file exactly as it was.
  assert.strictEqual(fs.readFileSync(file, 'utf8'), stored);
});

test('unknown permission → problem listed, not usable', () => {
  const { lib, skillsDir } = makeLib();
  writeSkill(skillsDir, 'odd', 'permissions: [web, root_access]\n');
  const skill = lib.read('odd');
  assert.strictEqual(skill.usable, false);
  assert.ok(skill.problems.some((p) => /root_access/.test(p) && /unknown to Jarvis/.test(p)), skill.problems.join(' | '));
  assert.deepStrictEqual(skill.permissions, ['web']);
  // Not passed to the engine.
  assert.deepStrictEqual(lib.forEngine().names, []);
});

test('permissions of the wrong type → problem', () => {
  const { lib, skillsDir } = makeLib();
  writeSkill(skillsDir, 'bad-type', 'permissions:\n  web: true\n');
  const skill = lib.read('bad-type');
  assert.strictEqual(skill.usable, false);
  assert.ok(skill.problems.some((p) => /should list words taken from/.test(p)));
});

test('platform mismatch → not usable with a clear reason', () => {
  const { lib, skillsDir } = makeLib({ platform: 'win32' });
  writeSkill(skillsDir, 'mac-only', 'requires:\n  platforms: [macos, linux]\n');
  const skill = lib.read('mac-only');
  assert.strictEqual(skill.usable, false);
  assert.ok(skill.problems.some((p) => p === 'It supports only macOS, Linux, but this computer runs Windows.'), skill.problems.join(' | '));
  const { lib: linuxLib, skillsDir: d2 } = makeLib({ platform: 'linux' });
  writeSkill(d2, 'mac-only', 'requires:\n  platforms: [macos, linux]\n');
  assert.strictEqual(linuxLib.read('mac-only').usable, true);
});

test('unknown platform name and a single platform string', () => {
  const { lib, skillsDir } = makeLib();
  writeSkill(skillsDir, 'amiga', 'requires:\n  platforms: [amigaos]\n');
  writeSkill(skillsDir, 'win', 'requires:\n  platform: windows\n');
  assert.ok(lib.read('amiga').problems.some((p) => /amigaos/.test(p)));
  assert.strictEqual(lib.read('win').usable, true);
});

test('requires.app newer than the app → not usable; older/equal → fine; bad value → problem', () => {
  const { lib, skillsDir } = makeLib({ appVersion: '1.4.0' });
  writeSkill(skillsDir, 'future', 'requires:\n  app: 2.0.0\n');
  writeSkill(skillsDir, 'same', 'requires:\n  app: "1.4"\n');
  writeSkill(skillsDir, 'junk', 'requires:\n  app: soon\n');
  writeSkill(skillsDir, 'listy', 'requires: [a, b]\n');
  const future = lib.read('future');
  assert.strictEqual(future.usable, false);
  assert.ok(future.problems.some((p) => /requires Jarvis 2\.0\.0 or later, and this copy is 1\.4\.0/.test(p)));
  assert.strictEqual(lib.read('same').usable, true);
  assert.strictEqual(lib.read('same').requires.app, '1.4.0');
  assert.strictEqual(lib.read('junk').usable, false);
  assert.strictEqual(lib.read('listy').usable, false);
});

test('a non-semver version is a warning only (old skills wrote version: 1.0)', () => {
  const { lib, skillsDir } = makeLib();
  writeSkill(skillsDir, 'old', 'version: 1.0\n');
  writeSkill(skillsDir, 'weird', 'version: latest\n');
  assert.strictEqual(lib.read('old').version, '1.0.0');
  const weird = lib.read('weird');
  assert.strictEqual(weird.usable, true);
  assert.strictEqual(weird.version, '0.0.0');
  assert.strictEqual(weird.warnings.length, 1);
});

test('permissionsFor is pure and works on skill objects and raw front matter', () => {
  assert.deepStrictEqual(permissionsFor(null), { declared: false, permissions: [], unknown: [], needsConfirmation: false });
  assert.deepStrictEqual(permissionsFor({ permissions: ['shell', 'web', 'nope'] }),
    { declared: true, permissions: ['shell', 'web'], unknown: ['nope'], needsConfirmation: true });
  assert.deepStrictEqual(permissionsFor({ permissions: 'memory' }).permissions, ['memory']);
  const input = { permissions: ['web'] };
  permissionsFor(input);
  assert.deepStrictEqual(input, { permissions: ['web'] });
  assert.deepStrictEqual(PERMISSIONS, ['read_files', 'write_files', 'shell', 'web', 'screen', 'memory', 'messages', 'none']);
});

test('version helpers', () => {
  assert.deepStrictEqual(parseVersion('v1.2.3-beta.1+build'), { major: 1, minor: 2, patch: 3, pre: 'beta.1' });
  assert.strictEqual(parseVersion('1.2.3.4'), null);
  assert.strictEqual(compareVersions('1.2.0', '1.10.0'), -1);
  assert.strictEqual(compareVersions('1.0.0-beta', '1.0.0'), -1);
  assert.strictEqual(compareVersions('2.0.0', '2.0.0'), 0);
  assert.deepStrictEqual(parsePermissions(42), { known: [], unknown: [], invalid: true });
  assert.deepStrictEqual(parseManifest({}, {}).problems, []);
});

test('forEngine exposes permissions per usable skill', () => {
  const { lib, skillsDir } = makeLib();
  writeSkill(skillsDir, 'a-skill', 'permissions: [web]\n');
  writeSkill(skillsDir, 'b-skill', '');
  const engine = lib.forEngine();
  if (!engine) return; // junction could not be made on this machine; plugin is covered elsewhere
  assert.deepStrictEqual(engine.permissions, { 'a-skill': ['web'], 'b-skill': [] });
});

test('save writes manifest fields; leaving them out keeps the stored ones', async () => {
  const { lib, skillsDir } = makeLib();
  const res = await saveSkill(lib, { ...base, version: '1.2', permissions: ['web'], requires: { app: '1.0.0', platforms: ['windows'] } }, recorder(true));
  assert.strictEqual(res.success, true, res.error);
  assert.strictEqual(res.skill.version, '1.2.0');
  assert.deepStrictEqual(res.skill.permissions, ['web']);
  assert.deepStrictEqual(res.skill.requires, { app: '1.0.0', platforms: ['win32'] });
  const raw = fs.readFileSync(path.join(skillsDir, 'weekly-report', 'SKILL.md'), 'utf8');
  assert.match(raw, /permissions:\n {2}- web/);

  const edit = await saveSkill(lib, { ...base, content: 'Step two.', originalName: 'weekly-report' }, recorder(true));
  assert.deepStrictEqual(edit.skill.permissions, ['web']);
  assert.strictEqual(edit.skill.version, '1.2.0');

  const cleared = await saveSkill(lib, { ...base, content: 'Step two.', permissions: [], originalName: 'weekly-report' }, recorder(true));
  assert.deepStrictEqual(cleared.skill.permissions, []);
  assert.doesNotMatch(fs.readFileSync(path.join(skillsDir, 'weekly-report', 'SKILL.md'), 'utf8'), /permissions/);
});

test('save refuses bad manifest input before the dialog', async () => {
  const { lib } = makeLib();
  for (const extra of [
    { permissions: ['web', 'root'] }, { permissions: 7 }, { version: 'soon' }, { version: 3 },
    { requires: 'x' }, { requires: { app: 'later' } }, { requires: { platforms: ['beos'] } },
  ]) {
    const confirm = recorder(true);
    const res = await saveSkill(lib, { ...base, ...extra }, confirm);
    assert.ok(res.error, JSON.stringify(extra));
    assert.strictEqual(confirm.calls.length, 0);
  }
  assert.strictEqual(checkSaveArgs({ ...base, permissions: ['shell'], version: '1.0.0' }), '');
});

test('the dialog names new permissions only when they grow', async () => {
  const { lib } = makeLib();
  // New skill with permissions: all of them are new.
  const first = recorder(true);
  await saveSkill(lib, { ...base, permissions: ['web'] }, first);
  assert.deepStrictEqual(first.calls[0].addedPermissions, ['web']);

  // Same permissions, other body: asks, but nothing new to name (shape unchanged).
  const same = recorder(true);
  await saveSkill(lib, { ...base, content: 'Other.', permissions: ['web'], originalName: 'weekly-report' }, same);
  assert.strictEqual(same.calls.length, 1);
  assert.strictEqual('addedPermissions' in same.calls[0], false);

  // Only the permissions change: that alone is a change, and the new ones are named.
  const grow = recorder(true);
  await saveSkill(lib, { ...base, content: 'Other.', permissions: ['web', 'shell', 'write_files'], originalName: 'weekly-report' }, grow);
  assert.strictEqual(grow.calls.length, 1);
  assert.deepStrictEqual(grow.calls[0].addedPermissions, ['write_files', 'shell']);

  // Shrinking does not name anything.
  const shrink = recorder(true);
  await saveSkill(lib, { ...base, content: 'Other.', permissions: ['web'], originalName: 'weekly-report' }, shrink);
  assert.strictEqual(shrink.calls.length, 1);
  assert.strictEqual('addedPermissions' in shrink.calls[0], false);

  // Cancel on a growth keeps the old permissions.
  const cancel = recorder(false);
  const res = await saveSkill(lib, { ...base, content: 'Other.', permissions: ['web', 'messages'], originalName: 'weekly-report' }, cancel);
  assert.strictEqual(res.cancelled, true);
  assert.deepStrictEqual(lib.read('weekly-report').permissions, ['web']);

  // Unchanged save including the same permissions: no dialog.
  const none = recorder(false);
  const ok = await saveSkill(lib, { ...base, content: 'Other.', permissions: ['web'], originalName: 'weekly-report' }, none);
  assert.strictEqual(ok.success, true, ok.error);
  assert.strictEqual(none.calls.length, 0);
});

test('a file edited by hand to add shell is compared with what is stored on disk', async () => {
  const { lib, skillsDir } = makeLib();
  writeSkill(skillsDir, 'weekly-report', 'permissions: [shell]\n');
  // Editor saves without sending permissions: the stored list stays, nothing is "added".
  const confirm = recorder(true);
  const res = await saveSkill(lib, { ...base, content: 'New steps.', originalName: 'weekly-report' }, confirm);
  assert.strictEqual(res.success, true, res.error);
  assert.strictEqual('addedPermissions' in confirm.calls[0], false);
  assert.strictEqual(res.skill.needsConfirmation, true);
});

test('buildSaveDialog text', () => {
  const plain = buildSaveDialog({ name: 'x', description: 'D', body: 'B' });
  assert.strictEqual(plain.message, 'Save skill "x"?');
  assert.doesNotMatch(plain.detail, /permission/);
  const web = buildSaveDialog({ name: 'x', description: 'D', body: 'B', addedPermissions: ['web'] });
  assert.strictEqual(web.message, 'Save skill "x" with new permissions?');
  assert.match(web.detail, /new permissions:\n• go on the internet \(web\)/);
  assert.doesNotMatch(web.detail, /run commands/);
  const risky = buildSaveDialog({ name: 'x', description: 'D', body: 'B', addedPermissions: ['write_files', 'shell'] });
  assert.match(risky.detail, /create or edit files \(write_files\)/);
  assert.match(risky.detail, /run commands on this computer \(shell\)/);
  assert.match(risky.detail, /Only save if you trust it/);
});

test('permission none: declared with no tools; next to other words it is dropped', () => {
  assert.ok(PERMISSIONS.includes('none'));
  assert.deepEqual(parsePermissions('none').known, ['none']);
  assert.deepEqual(parsePermissions(['none', 'web']).known, ['web']);
  const p = permissionsFor({ permissions: ['none'] });
  assert.equal(p.declared, true);
  assert.equal(p.needsConfirmation, false);
});
