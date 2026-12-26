'use strict';
// Clean-room stage 1 (docs/cleanroom/stores.md, section "skills/library"): the parts of the skills
// library the older tests do not reach (folder layout, old-format repair, problems, the engine
// plugin, on/off, delete, the pure helpers). Black-box, temp folders only.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const lib = require('../../electron/services/skills/library');

const { SkillsLibrary, slugify, isValidName, splitSkill, legacyFields, renderSkill, describePermission, checkManifestInput, cleanRequires } = lib;

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-cr-skills-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function make(t, opts = {}) {
  const root = tmp(t);
  const skillsDir = path.join(root, 'skills', 'custom');
  const logs = [];
  const library = new SkillsLibrary({
    skillsDir: () => skillsDir, pluginDir: path.join(root, 'plugin'), log: (lvl, msg) => logs.push([lvl, msg]),
    appVersion: '2.0.0', platform: 'win32', hasProgram: () => true, hasKey: () => true, ...opts,
  });
  return { library, skillsDir, root, logs };
}

function write(dir, name, text) {
  fs.mkdirSync(path.join(dir, name), { recursive: true });
  fs.writeFileSync(path.join(dir, name, 'SKILL.md'), text);
}

const GOOD = '---\nname: weekly-report\ndescription: Writes the weekly report\n---\n\nStep one.\n';

test('exports and constants', () => {
  assert.equal(lib.PLUGIN_NAME, 'jarvis');
  assert.equal(lib.SKILL_FILE, 'SKILL.md');
  assert.equal(lib.ORIGIN_FILE, '.source.json');
  assert.equal(lib.MAX_DESCRIPTION_CHARS, 1024);
  assert.equal(lib.MAX_WHEN_CHARS, 500);
  assert.equal(lib.MAX_NAME_CHARS, 64);
  assert.equal(lib.DEFAULT_VERSION, '0.0.0');
  assert.deepEqual(lib.PERMISSIONS, ['read_files', 'write_files', 'shell', 'web', 'screen', 'memory', 'messages', 'devices', 'none']);
  assert.deepEqual([...lib.CONFIRM_PERMISSIONS].sort(), ['devices', 'shell', 'write_files']);
  assert.throws(() => new SkillsLibrary(), { name: 'TypeError', message: 'skillsDir: a function is required' });
  assert.throws(() => new SkillsLibrary({ skillsDir: '/x' }), TypeError);
});

test('names: slugify and isValidName', () => {
  assert.equal(slugify('Write Weekly Report'), 'write-weekly-report');
  assert.equal(slugify('  Ça va? — Été!! '), 'ca-va-ete');
  assert.equal(slugify('ab-'.repeat(30)), 'ab-'.repeat(21) + 'a');
  assert.equal(slugify('ab-'.repeat(30)).length, 64);
  assert.equal(slugify('اردو'), '');
  assert.equal(slugify(null), '');
  for (const ok of ['a', 'weekly-report', 'a1-b2', 'x'.repeat(64)]) assert.equal(isValidName(ok), true, ok);
  for (const bad of ['', 'A', 'a--b', '-a', 'a-', 'a_b', 'a b', 'x'.repeat(65), 5, null]) assert.equal(isValidName(bad), false, String(bad));
});

test('splitSkill: frontmatter, BOM, CRLF, empty, not a map, broken YAML, missing', () => {
  assert.deepEqual(splitSkill('\ufeff---\r\nname: a\r\ndescription: b\r\n---\r\nbody\r\n'), { block: 'name: a\r\ndescription: b', body: 'body\r\n', data: { name: 'a', description: 'b' }, error: null });
  assert.deepEqual(splitSkill('---\n\n---\nb'), { block: '', body: 'b', data: {}, error: null });
  assert.deepEqual(splitSkill('---\n- a\n---\nb'), { block: '- a', body: 'b', data: null, error: 'it is not a list of "key: value" settings' });
  const broken = splitSkill('---\nname: x\ndescription: Steps: do this\n---\nbody');
  assert.equal(broken.data, null);
  assert.equal(typeof broken.error, 'string');
  assert.notEqual(broken.error, 'missing');
  assert.deepEqual(splitSkill('no header'), { block: null, body: 'no header', data: null, error: 'missing' });
  assert.deepEqual(splitSkill(null), { block: null, body: '', data: null, error: 'missing' });
});

test('legacyFields: only a block written wholly in the old one-line form', () => {
  assert.deepEqual(legacyFields('name: My Skill\ndescription: Steps: do it # now\nauthor: "Ali"\nversion: 1.0\ntags: [a, \'b\', "c"]'), {
    name: 'My Skill', description: 'Steps: do it # now', author: 'Ali', version: '1.0', tags: ['a', 'b', 'c'],
  });
  assert.deepEqual(legacyFields('description: d\ntags: x, y'), { description: 'd', tags: ['x', 'y'] });
  assert.equal(legacyFields('name: x'), null, 'needs a description');
  assert.equal(legacyFields('description: d\nlicense: MIT'), null, 'unknown key');
  assert.equal(legacyFields('description: d\n  nested: x'), null, 'indented line');
  assert.equal(legacyFields('description: d\ndescription: e'), null, 'repeated key');
  assert.equal(legacyFields('description: d\nno colon here'), null);
  assert.equal(legacyFields(null), null);
  assert.deepEqual(legacyFields('\ndescription: d\n\n'), { description: 'd' }, 'blank lines are fine');
});

test('renderSkill: the clean SKILL.md layout', () => {
  assert.equal(renderSkill({ name: 'weekly-report', description: 'Steps: do this # now', extra: { author: 'Ali', version: '1.0', tags: ['a', 'b'] }, body: '\r\n\r\nDo it.\r\n\r\n' }),
    '---\nname: weekly-report\ndescription: "Steps: do this # now"\nauthor: Ali\nversion: "1.0"\ntags:\n  - a\n  - b\n---\n\nDo it.\n');
  assert.equal(renderSkill({ name: 'w', description: 'd', whenToUse: 'when asked', extra: { name: 'zz', description: 'q', when_to_use: 'q', license: 'MIT', metadata: { a: 1 }, gone: undefined }, body: 'b' }),
    '---\nname: w\ndescription: d\nwhen_to_use: when asked\nlicense: MIT\nmetadata:\n  a: 1\n---\n\nb\n');
  assert.equal(renderSkill({ name: 'x', description: 'd', body: '' }), '---\nname: x\ndescription: d\n---\n\n\n');
});

test('describePermission, checkManifestInput and cleanRequires', () => {
  assert.equal(describePermission('shell'), 'run commands on this computer (shell)');
  assert.equal(describePermission('devices'), 'read sensors and switch pins on USB boards (devices)');
  assert.equal(describePermission('other'), 'other');
  assert.equal(checkManifestInput({}), '');
  assert.equal(checkManifestInput({ version: '1.2' }), '');
  assert.equal(checkManifestInput({ version: 'abc' }), 'The version must look like 1.2.0.');
  assert.equal(checkManifestInput({ version: 1 }), 'The version must look like 1.2.0.');
  assert.equal(checkManifestInput({ permissions: 5 }), 'List permissions using only: read_files, write_files, shell, web, screen, memory, messages, devices, none.');
  assert.equal(checkManifestInput({ permissions: ['web', 'fly'] }), 'Not a known permission: fly. Choose from: read_files, write_files, shell, web, screen, memory, messages, devices, none.');
  assert.equal(checkManifestInput({ requires: [] }), '"Requires" should hold an app version and/or platforms.');
  assert.equal(checkManifestInput({ requires: { app: 'x' } }), 'The minimum Jarvis version must look like 1.2.0.');
  assert.equal(checkManifestInput({ requires: { app: '>= 1.2' } }), '');
  assert.equal(checkManifestInput({ requires: { platforms: ['amiga'] } }), 'Allowed platforms are windows, macos and linux.');
  assert.equal(checkManifestInput({ requires: { programs: ['a b'] } }), 'Programs should be names such as git or ffmpeg.');
  assert.equal(checkManifestInput({ requires: { keys: ['../x'] } }), 'Keys should be names such as OPENAI_API_KEY.');
  assert.deepEqual(cleanRequires({ app: '>=1.2', platforms: ['Windows', 'mac', 'win'], programs: 'git, ffmpeg, git', keys: ['K1'] }), { app: '1.2.0', platforms: ['win32', 'darwin'], programs: ['git', 'ffmpeg'], keys: ['K1'] });
  assert.equal(cleanRequires({}), null);
  assert.equal(cleanRequires(null), null);
});

test('list: one folder per skill, sorted by name; hidden entries and folders without SKILL.md skipped', (t) => {
  const { library, skillsDir } = make(t);
  write(skillsDir, 'zeta', GOOD.replace('weekly-report', 'zeta'));
  write(skillsDir, 'alpha', GOOD.replace('weekly-report', 'alpha'));
  write(skillsDir, '.hidden', GOOD);
  fs.mkdirSync(path.join(skillsDir, 'empty-folder'));
  const skills = library.list();
  assert.deepEqual(skills.map((s) => s.name), ['alpha', 'zeta']);
  const a = skills[0];
  const file = path.join(skillsDir, 'alpha', 'SKILL.md');
  assert.deepEqual(a, {
    name: 'alpha', hasPrevious: false, description: 'Writes the weekly report', whenToUse: '', enabled: true, usable: true, problems: [],
    version: '0.0.0', permissions: [], permissionsDeclared: false, needsConfirmation: false, requires: { app: '', platforms: [] }, warnings: [],
    origin: null, filePath: file, modifiedAt: Math.round(fs.statSync(file).mtimeMs), size: fs.statSync(file).size,
  });
  assert.equal(fs.existsSync(skillsDir), true, 'the folder is made when missing');
});

test('problems: each reason makes the skill unusable, with its exact sentence', (t) => {
  const { library, skillsDir } = make(t);
  const cases = {
    'no-header': ['Just steps.\n', 'SKILL.md has no settings block at the top (a name and a description between two --- lines). Open and save it to add one.'],
    'no-description': ['---\nname: no-description\n---\nSteps.\n', 'Add a description, so the assistant knows when to use it.'],
    'no-steps': ['---\ndescription: d\n---\n\n  \n', 'Add instructions: the steps the assistant should follow.'],
    hooks: ['---\ndescription: d\nhooks: {}\n---\nx\n', 'It wants to run commands of its own (hooks), and Jarvis does not permit that. Open and save it to strip them out.'],
    model: ['---\ndescription: d\nmodel: opus\n---\nx\n', 'It chooses an AI model itself rather than following your voice settings. Open and save it to strip that line out.'],
    effort: ['---\ndescription: d\neffort: high\n---\nx\n', 'It sets a thinking level itself rather than following your voice settings. Open and save it to strip that line out.'],
    context: ['---\ndescription: d\ncontext: fork\n---\nx\n', 'It wants to run inside a separate helper, which Jarvis does not support. Open and save it to strip that line out.'],
    agent: ['---\ndescription: d\nagent: x\n---\nx\n', 'It wants a separate helper agent, which Jarvis does not support. Open and save it to strip that line out.'],
    manual: ['---\ndescription: d\ndisable-model-invocation: true\n---\nx\n', 'It is marked manual-only, so the assistant never chooses it. Open and save it to switch that off.'],
  };
  for (const [name, [text]] of Object.entries(cases)) write(skillsDir, name, text);
  write(skillsDir, 'not-manual', '---\ndescription: d\ndisable-model-invocation: false\n---\nx\n');
  write(skillsDir, 'big', `---\ndescription: d\n---\n${'x'.repeat(512 * 1024)}`);
  write(skillsDir, 'broken', '---\ndescription: Steps: one\n  - two\n---\nx\n');
  for (const [name, [, sentence]] of Object.entries(cases)) {
    const skill = library.read(name);
    assert.deepEqual(skill.problems, [sentence], name);
    assert.equal(skill.usable, false, name);
  }
  assert.deepEqual(library.read('not-manual').problems, []);
  const big = library.read('big');
  assert.deepEqual(big.problems, ['SKILL.md is larger than 512 KB. Put long reference material in separate files inside the skill folder.']);
  assert.equal(big.body, '', 'too big: the text is not read');
  const broken = library.read('broken');
  assert.equal(broken.problems.length, 1);
  assert.match(broken.problems[0], /^The settings block at the top of SKILL\.md is unreadable \(.+\)\. Open and save it to write it again\.$/);
  write(skillsDir, 'Bad_Name', GOOD);
  assert.deepEqual(library.read('Bad_Name').problems, ['The folder name may only use lowercase letters, digits and hyphens (64 at most), e.g. weekly-report. Open and save it to correct the name.']);
});

test('read: body, other files (sorted, no hidden, at most 50, 3 folders deep) and the folder path', (t) => {
  const { library, skillsDir } = make(t);
  write(skillsDir, 'weekly-report', '---\nname: weekly-report\ndescription: d\n---\n\n\nStep one.\n');
  const folder = path.join(skillsDir, 'weekly-report');
  fs.writeFileSync(path.join(folder, 'b.txt'), 'b');
  fs.writeFileSync(path.join(folder, 'a.txt'), 'a');
  fs.writeFileSync(path.join(folder, '.state.json'), '{}');
  fs.mkdirSync(path.join(folder, 'ref', 'one', 'two', 'three'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'ref', 'r.md'), 'r');
  fs.writeFileSync(path.join(folder, 'ref', 'one', 'two', 'deep.md'), 'd');
  fs.writeFileSync(path.join(folder, 'ref', 'one', 'two', 'three', 'too-deep.md'), 'd');
  const skill = library.read('weekly-report');
  assert.equal(skill.body, 'Step one.\n');
  assert.deepEqual(skill.files, ['a.txt', 'b.txt', 'ref/one/two/deep.md', 'ref/r.md']);
  assert.equal(skill.folderPath, folder);
  for (let i = 0; i < 60; i += 1) fs.writeFileSync(path.join(folder, `f${String(i).padStart(2, '0')}.txt`), 'x');
  assert.equal(library.read('weekly-report').files.length, 50);
  for (const bad of ['', '.', '..', '.hidden', 'a/b', 'a\\b', '../custom', 'missing']) assert.equal(library.read(bad), null, bad);
});

test('setEnabled: a ".state.json" beside SKILL.md; a broken state counts as on', (t) => {
  const { library, skillsDir } = make(t);
  write(skillsDir, 'weekly-report', GOOD);
  assert.deepEqual(library.setEnabled('weekly-report', false), { ok: true });
  assert.equal(fs.readFileSync(path.join(skillsDir, 'weekly-report', '.state.json'), 'utf8'), '{"enabled":false}');
  const off = library.read('weekly-report');
  assert.equal(off.enabled, false);
  assert.equal(off.usable, false);
  assert.deepEqual(off.problems, [], 'off is not a problem');
  library.setEnabled('weekly-report', 'anything but false');
  assert.equal(fs.readFileSync(path.join(skillsDir, 'weekly-report', '.state.json'), 'utf8'), '{"enabled":true}');
  fs.writeFileSync(path.join(skillsDir, 'weekly-report', '.state.json'), 'garbage');
  assert.equal(library.read('weekly-report').enabled, true);
  assert.deepEqual(library.setEnabled('missing', true), { ok: false, error: 'That skill could not be found.' });
  assert.deepEqual(library.setEnabled('../x', true), { ok: false, error: 'That skill could not be found.' });
});

test('setEnabled: the state file is written beside and renamed over, never written in place', (t) => {
  const { library, skillsDir } = make(t);
  write(skillsDir, 'weekly-report', GOOD);
  const target = path.join(skillsDir, 'weekly-report', '.state.json');
  const direct = [];
  const original = fs.writeFileSync;
  fs.writeFileSync = function (file, ...rest) { if (path.resolve(String(file)) === path.resolve(target)) direct.push(file); return original.call(this, file, ...rest); };
  try { assert.deepEqual(library.setEnabled('weekly-report', false), { ok: true }); } finally { fs.writeFileSync = original; }
  assert.deepEqual(direct, [], 'a torn write would read as "on" again');
  assert.equal(library.read('weekly-report').enabled, false);
  assert.deepEqual(fs.readdirSync(path.join(skillsDir, 'weekly-report')).filter((n) => n.endsWith('.tmp')), []);
});

test('remove: to the trash when given, else deleted; unknown names refused', async (t) => {
  const trashed = [];
  const { library, skillsDir } = make(t, { trash: async (p) => { trashed.push(p); } });
  write(skillsDir, 'weekly-report', GOOD);
  assert.deepEqual(await library.remove('weekly-report'), { ok: true });
  assert.deepEqual(trashed, [path.join(skillsDir, 'weekly-report')]);
  const plain = make(t);
  write(plain.skillsDir, 'weekly-report', GOOD);
  assert.deepEqual(await plain.library.remove('weekly-report'), { ok: true });
  assert.equal(fs.existsSync(path.join(plain.skillsDir, 'weekly-report')), false);
  assert.deepEqual(await plain.library.remove('weekly-report'), { ok: false, error: 'That skill could not be found.' });
  assert.deepEqual(await plain.library.remove('..'), { ok: false, error: 'That skill could not be found.' });
});

test('save: refusals with their exact sentences', (t) => {
  const { library, skillsDir } = make(t);
  const base = { name: 'Weekly Report', description: 'Writes it', body: 'Step one.' };
  assert.deepEqual(library.save({ ...base, name: '!!!' }), { ok: false, error: 'Give the skill a name with letters or numbers, like weekly-report.' });
  assert.deepEqual(library.save({ ...base, description: '  ' }), { ok: false, error: 'Add a description, so the assistant knows when to use it.' });
  assert.deepEqual(library.save({ ...base, description: 'd'.repeat(1025) }), { ok: false, error: 'The description must stay under 1024 characters.' });
  assert.deepEqual(library.save({ ...base, whenToUse: 'w'.repeat(501) }), { ok: false, error: '"When to use" must stay under 500 characters.' });
  assert.deepEqual(library.save({ ...base, body: ' \n ' }), { ok: false, error: 'Add instructions: the steps the assistant should follow.' });
  assert.deepEqual(library.save({ ...base, body: 'x'.repeat(200001) }), { ok: false, error: 'The instructions are too long. Put reference material in separate files inside the skill folder.' });
  assert.deepEqual(library.save({ ...base, originalName: '../x' }), { ok: false, error: 'That skill could not be found.' });
  assert.deepEqual(library.save({ ...base, originalName: 'gone' }), { ok: false, error: 'That skill could not be found. Perhaps it was deleted.' });
  assert.equal(library.save(base).ok, true);
  assert.deepEqual(library.save(base), { ok: false, error: 'A skill with that name already exists.' });
  write(skillsDir, 'other', GOOD);
  assert.deepEqual(library.save({ ...base, originalName: 'other' }), { ok: false, error: 'A skill with that name already exists.' });
});

test('save: the folder name is the slug; other keys kept, outside-the-guard keys removed; a case-only rename works', (t) => {
  const { library, skillsDir } = make(t);
  write(skillsDir, 'Weekly', '---\nname: whatever\ndescription: old\nlicense: MIT\nhooks: {}\nmodel: opus\ndisable-model-invocation: true\n---\nold steps\n');
  const res = library.save({ name: 'weekly', description: 'New', whenToUse: '  On Fridays ', body: 'New steps.', originalName: 'Weekly' });
  assert.equal(res.ok, true);
  assert.equal(res.skill.name, 'weekly');
  assert.deepEqual(fs.readdirSync(skillsDir), ['weekly']);
  assert.equal(fs.readFileSync(path.join(skillsDir, 'weekly', 'SKILL.md'), 'utf8'), '---\nname: weekly\ndescription: New\nwhen_to_use: On Fridays\nlicense: MIT\n---\n\nNew steps.\n');
  assert.equal(res.skill.usable, true);
});

test('old skills are repaired when listed: loose files, bad folder names, old frontmatter', (t) => {
  const { library, skillsDir, root, logs } = make(t);
  fs.mkdirSync(skillsDir, { recursive: true });
  fs.writeFileSync(path.join(skillsDir, 'Weekly Report.md'), '---\nname: Weekly Report\ndescription: Steps: write it\n---\nDo it.\n');
  fs.mkdirSync(path.join(root, 'skills', '.states'), { recursive: true });
  fs.writeFileSync(path.join(root, 'skills', '.states', 'core-Weekly Report.json'), '{"enabled":false}');
  fs.writeFileSync(path.join(skillsDir, 'notes.md'), 'No header, so never a skill.');
  fs.writeFileSync(path.join(skillsDir, 'taken.md'), '---\ndescription: d\n---\nx');
  write(skillsDir, 'taken', GOOD.replace('weekly-report', 'taken'));
  write(skillsDir, 'My Skill', '---\nname: My Skill\ndescription: Mine\nauthor: Ali\nversion: 1.0\ntags: [a, b]\n---\nSteps.\n');
  write(skillsDir, 'Caps', '---\nname: caps\ndescription: Caps\n---\nSteps.\n');
  write(skillsDir, 'clean', '---\nname: clean\ndescription: "Already fine"\nlicense: MIT\n---\nSteps.\n');

  const names = library.list().map((s) => s.name);
  assert.deepEqual(names, ['caps', 'clean', 'my-skill', 'taken', 'weekly-report']);
  assert.deepEqual(fs.readdirSync(skillsDir).sort(), ['caps', 'clean', 'my-skill', 'notes.md', 'taken', 'taken.md', 'weekly-report']);
  assert.equal(fs.readFileSync(path.join(skillsDir, 'weekly-report', 'SKILL.md'), 'utf8'), '---\nname: weekly-report\ndescription: "Steps: write it"\n---\n\nDo it.\n');
  assert.equal(fs.readFileSync(path.join(skillsDir, 'weekly-report', '.state.json'), 'utf8'), '{"enabled":false}', 'the old on/off state moved with it');
  assert.equal(fs.existsSync(path.join(root, 'skills', '.states', 'core-Weekly Report.json')), false);
  assert.equal(library.read('weekly-report').enabled, false);
  assert.equal(fs.readFileSync(path.join(skillsDir, 'my-skill', 'SKILL.md'), 'utf8'), '---\nname: my-skill\ndescription: Mine\nauthor: Ali\nversion: "1.0"\ntags:\n  - a\n  - b\n---\n\nSteps.\n');
  assert.equal(fs.readFileSync(path.join(skillsDir, 'clean', 'SKILL.md'), 'utf8'), '---\nname: clean\ndescription: "Already fine"\nlicense: MIT\n---\nSteps.\n', 'a clean file is left as it is');
  assert.ok(logs.some(([lvl, msg]) => lvl === 'info' && msg === '[Skills] Weekly Report.md → weekly-report/SKILL.md'));
  assert.ok(logs.some(([, msg]) => msg === '[Skills] folder "My Skill" → "my-skill"'));
  const before = fs.readFileSync(path.join(skillsDir, 'my-skill', 'SKILL.md'), 'utf8');
  library.list();
  assert.equal(fs.readFileSync(path.join(skillsDir, 'my-skill', 'SKILL.md'), 'utf8'), before, 'a second listing changes nothing');
});

test('markOrigin and the origin a skill reports', (t) => {
  const { library, skillsDir } = make(t);
  write(skillsDir, 'weekly-report', GOOD);
  assert.deepEqual(library.markOrigin('weekly-report', { url: 'https://example.org/s/SKILL.md', sha256: 'f'.repeat(70), installedAt: 123 }), { ok: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(skillsDir, 'weekly-report', '.source.json'), 'utf8')), { kind: 'web', url: 'https://example.org/s/SKILL.md', sha256: 'f'.repeat(64), installedAt: 123 });
  assert.deepEqual(library.read('weekly-report').origin, { kind: 'web', url: 'https://example.org/s/SKILL.md', installedAt: 123 });
  fs.writeFileSync(path.join(skillsDir, 'weekly-report', '.source.json'), JSON.stringify({ url: 'http://plain.example', installedAt: 'x' }));
  assert.deepEqual(library.read('weekly-report').origin, { kind: 'web', url: '', installedAt: 0 }, 'only https links are shown');
  fs.writeFileSync(path.join(skillsDir, 'weekly-report', '.source.json'), 'not json');
  assert.deepEqual(library.read('weekly-report').origin, { kind: 'web', url: '', installedAt: 0 }, 'an unreadable marker still means from the web');
  assert.deepEqual(library.markOrigin('missing', {}), { ok: false, error: 'That skill could not be found.' });
  assert.deepEqual(library.markOrigin('..', {}), { ok: false, error: 'That skill could not be found.' });
});

test('ensurePlugin and forEngine: the plugin folder for the brain', (t) => {
  const { library, skillsDir, root } = make(t);
  write(skillsDir, 'weekly-report', GOOD);
  write(skillsDir, 'broken', 'no header');
  write(skillsDir, 'alpha', '---\ndescription: A\npermissions: [web, memory]\n---\nx\n');
  const plugin = path.join(root, 'plugin');
  assert.equal(library.ensurePlugin(), plugin);
  assert.equal(fs.readFileSync(path.join(plugin, '.claude-plugin', 'plugin.json'), 'utf8'), '{\n  "name": "jarvis",\n  "description": "Skills the user keeps in Jarvis."\n}\n');
  assert.equal(fs.lstatSync(path.join(plugin, 'skills')).isSymbolicLink(), true);
  assert.equal(fs.realpathSync(path.join(plugin, 'skills')), fs.realpathSync(skillsDir));
  assert.equal(library.ensurePlugin(), plugin, 'a second call keeps the link');

  const engine = library.forEngine();
  const usable = library.list().filter((s) => s.usable);
  const version = crypto.createHash('sha1').update(usable.map((s) => `${s.name}:${s.modifiedAt}:${s.size}`).join('|')).digest('hex').slice(0, 16);
  assert.deepEqual(engine, { plugin, dir: skillsDir, names: ['alpha', 'weekly-report'], version, permissions: { alpha: ['web', 'memory'], 'weekly-report': [] } });
  library.setEnabled('alpha', false);
  assert.deepEqual(library.forEngine().names, ['weekly-report'], 'a switched-off skill is not given');
  assert.notEqual(library.forEngine().version, version);

  const other = path.join(root, 'elsewhere');
  fs.mkdirSync(other);
  fs.unlinkSync(path.join(plugin, 'skills'));
  fs.symlinkSync(other, path.join(plugin, 'skills'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(library.ensurePlugin(), plugin);
  assert.equal(fs.realpathSync(path.join(plugin, 'skills')), fs.realpathSync(skillsDir), 'a link to somewhere else is replaced');
  assert.equal(fs.existsSync(other), true, 'only the link goes, never a folder');
});

test('ensurePlugin: a real folder where the link goes is never touched; no plugin folder means no skills', (t) => {
  const { library, root, logs } = make(t);
  fs.mkdirSync(path.join(root, 'plugin', 'skills', 'mine'), { recursive: true });
  assert.equal(library.ensurePlugin(), null);
  assert.equal(library.forEngine(), null);
  assert.equal(fs.existsSync(path.join(root, 'plugin', 'skills', 'mine')), true);
  assert.ok(logs.some(([lvl, msg]) => lvl === 'warn' && /is a real folder, not a junction — skills are off$/.test(msg)));
  const none = make(t, { pluginDir: '' });
  assert.equal(none.library.ensurePlugin(), null);
  assert.equal(none.library.forEngine(), null);
});
