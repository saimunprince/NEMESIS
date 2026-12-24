'use strict';
// Phase 10: skill developer CLI (tools/skill-dev). Runs every command against temp folders.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const CLI = path.join(ROOT, 'tools', 'skill-dev', 'index.js');
const dev = require(CLI);
const map = require(path.join(ROOT, 'tools', 'skill-dev', 'perms-map.js'));
const library = require(path.join(ROOT, 'electron', 'services', 'skills', 'library.js'));
const EXAMPLES = path.join(ROOT, 'examples', 'skills');

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jv-skill-dev-'));
}

/** Runs the CLI in-process and captures what it prints. */
function run(args, cwd) {
  const out = [];
  const err = [];
  const code = dev.run(args, { cwd: cwd || os.tmpdir(), print: (l) => out.push(l), error: (l) => err.push(l) });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

function writeSkill(dir, name, text) {
  fs.mkdirSync(path.join(dir, name), { recursive: true });
  fs.writeFileSync(path.join(dir, name, 'SKILL.md'), text, 'utf8');
  return path.join(dir, name);
}

const GOOD = '---\nname: tea-timer\ndescription: "Times a cup of tea and says when it is ready."\nversion: 1.2.0\npermissions: [memory]\n---\n\nStart a timer for the tea.\n';

// ── engine map stays in step ──────────────────────────────────────────────────

function pyText() {
  const raw = fs.readFileSync(path.join(ROOT, 'jarvis-voice', 'jarvis_voice', 'skill_perms.py'), 'utf8');
  // Drop comments (no "#" appears inside the strings of this file).
  return raw.split(/\r?\n/).map((line) => line.replace(/#.*$/, '')).join('\n');
}

function pyBlock(text, name, opener, closer) {
  const re = new RegExp(`^${name}(?::[^=]*)? = ${opener}([\\s\\S]*?)${closer}`, 'm');
  const m = text.match(re);
  assert.ok(m, `skill_perms.py: ${name} not found`);
  return m[1];
}

function pySet(text, name) {
  return [...pyBlock(text, name, 'frozenset\\(\\{', '\\}\\)').matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort();
}

function pyDict(text, name) {
  const out = {};
  for (const m of pyBlock(text, name, '\\{', '^\\}').matchAll(/"([^"]+)"\s*:\s*"([^"]+)"/g)) out[m[1]] = m[2];
  return out;
}

test('perms-map matches skill_perms.py (parsed as text)', () => {
  const py = pyText();
  const words = [...pyBlock(py, 'PERMISSIONS', '\\(', '\\)').matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(map.PERMISSIONS, words);
  assert.deepEqual([...map.HARMLESS].sort(), pySet(py, 'HARMLESS'));
  assert.deepEqual([...map.APP_HARMLESS].sort(), pySet(py, 'APP_HARMLESS'));
  assert.deepEqual([...map.MEMORY_FILE_TOOLS].sort(), pySet(py, 'MEMORY_FILE_TOOLS'));
  assert.deepEqual(map.BUILTIN, pyDict(py, '_BUILTIN'));
  assert.deepEqual(map.MCP, pyDict(py, '_MCP'));
  assert.deepEqual(map.MCP_SERVERS, pyDict(py, '_MCP_SERVERS'));
  assert.deepEqual(map.APP, pyDict(py, '_APP'));
  assert.equal(map.APP_PREFIX, py.match(/^APP_PREFIX = "([^"]+)"/m)[1]);
});

test('perms-map uses the same permission words as the app library', () => {
  assert.deepEqual(map.PERMISSIONS, library.PERMISSIONS);
});

test('perms-map decisions follow the engine rules', () => {
  assert.equal(map.allowed('Bash', ['read_files']).allowed, false);
  assert.match(map.allowed('Bash', ['read_files']).reason, /did not declare shell/);
  assert.equal(map.allowed('Read', ['read_files']).allowed, true);
  assert.equal(map.allowed('mcp__jarvis__ask_user', ['web']).allowed, true);
  assert.equal(map.allowed('mcp__jarvis__clipboard_read', ['memory']).allowed, false, 'unknown app tool fails closed');
  assert.equal(map.allowed('mcp__someone__tool', ['web']).allowed, false, 'unknown server fails closed');
  assert.equal(map.permissionFor('mcp__computer__click'), 'screen');
  assert.equal(map.permissionFor('mcp__my_memory_db__get'), 'memory');
  assert.equal(map.permissionFor('mcp__jarvis__whatsapp_anything'), 'messages');
  assert.equal(map.permissionFor('Write', { inMemory: true }), 'memory');
});

// ── new ─────────────────────────────────────────────────────────────────────

test('new: scaffolds a skill the library accepts', () => {
  const dir = tmp();
  const r = run(['new', 'weekly-report', '--dir', dir, '--description', 'Writes my weekly report.', '--permissions', 'memory,web']);
  assert.equal(r.code, 0, r.err);
  const text = fs.readFileSync(path.join(dir, 'weekly-report', 'SKILL.md'), 'utf8');
  const parts = library.splitSkill(text);
  assert.equal(parts.error, null);
  assert.equal(parts.data.name, 'weekly-report');
  assert.equal(parts.data.description, 'Writes my weekly report.');
  assert.ok(parts.data.when_to_use);
  assert.deepEqual(parts.data.permissions, ['web', 'memory']);
  assert.equal(parts.data.version, '0.1.0');
  assert.ok(library.parseVersion(String(parts.data.requires.app)));
  const v = run(['validate', path.join(dir, 'weekly-report')]);
  assert.equal(v.code, 0, v.out);
});

test('new: defaults to read_files and refuses bad names, bad permissions and existing folders', () => {
  const dir = tmp();
  assert.equal(run(['new', 'plain', '--dir', dir]).code, 0);
  assert.deepEqual(library.splitSkill(fs.readFileSync(path.join(dir, 'plain', 'SKILL.md'), 'utf8')).data.permissions, ['read_files']);
  const bad = run(['new', 'My Skill', '--dir', dir]);
  assert.equal(bad.code, 2);
  assert.match(bad.err, /my-skill/);
  assert.equal(run(['new', 'x', '--dir', dir, '--permissions', 'root']).code, 2);
  assert.equal(run(['new', 'plain', '--dir', dir]).code, 2);
  assert.equal(fs.existsSync(path.join(dir, 'x')), false);
});

// ── validate ────────────────────────────────────────────────────────────────

test('validate: every example skill is clean', () => {
  const names = fs.readdirSync(EXAMPLES).filter((n) => fs.existsSync(path.join(EXAMPLES, n, 'SKILL.md')));
  assert.ok(names.length >= 3);
  for (const name of names) {
    const r = run(['validate', path.join(EXAMPLES, name), '--strict', '--json']);
    const result = JSON.parse(r.out);
    assert.equal(r.code, 0, `${name}: ${r.out}`);
    assert.deepEqual(result.problems, [], name);
    assert.deepEqual(result.warnings, [], name);
  }
});

test('validate: library problems come through with exit code 1', () => {
  const dir = tmp();
  const folder = writeSkill(dir, 'bad-one', '---\nname: bad-one\ndescription: "x"\npermissions: [root]\nmodel: opus\n---\n\nDo it.\n');
  const r = run(['validate', folder]);
  assert.equal(r.code, 1);
  assert.match(r.out, /PROBLEM .*permission unknown to Jarvis/);
  assert.match(r.out, /PROBLEM .*chooses an AI model itself/);
  assert.match(r.out, /FAIL/);
});

test('validate: missing front matter, empty body, bad folder name', () => {
  const dir = tmp();
  assert.match(run(['validate', writeSkill(dir, 'no-front', 'Just text\n')]).out, /settings block at the top/);
  assert.match(run(['validate', writeSkill(dir, 'no-body', '---\ndescription: "d"\n---\n')]).out, /Add instructions/);
  const r = run(['validate', writeSkill(dir, 'Bad_Name', GOOD)]);
  assert.equal(r.code, 1);
  assert.match(r.out, /lowercase letters/);
});

test('validate: developer warnings (name mismatch, long description, allowed-tools) and --strict', () => {
  const dir = tmp();
  const folder = writeSkill(dir, 'tea-timer', GOOD.replace('name: tea-timer', 'name: other').replace('version: 1.2.0', 'version: 1.2.0\nallowed-tools: Bash\nfoo: 1'));
  const r = run(['validate', folder]);
  assert.equal(r.code, 0, 'warnings alone pass');
  assert.match(r.out, /not the folder name/);
  assert.match(r.out, /allowed-tools/);
  assert.match(r.out, /"foo" is not a setting/);
  assert.equal(run(['validate', folder, '--strict']).code, 1);

  const long = writeSkill(dir, 'long-desc', `---\ndescription: "${'a'.repeat(1100)}"\n---\n\nSteps.\n`);
  const l = run(['validate', long]);
  assert.equal(l.code, 1);
  assert.match(l.out, /limit is 1024/);
});

test('validate: requires.app and --platform use the library rules', () => {
  const dir = tmp();
  const folder = writeSkill(dir, 'mac-only', '---\ndescription: "d"\nrequires:\n  app: 9.0.0\n  platforms: [macos]\n---\n\nSteps.\n');
  const old = run(['validate', folder, '--app-version', '1.0.0']);
  assert.equal(old.code, 1);
  assert.match(old.out, /requires Jarvis 9\.0\.0 or later/);
  assert.doesNotMatch(old.out, /supports only/, 'no platform check unless asked');
  const win = run(['validate', folder, '--app-version', '9.1.0', '--platform', 'windows']);
  assert.equal(win.code, 1);
  assert.match(win.out, /supports only macOS/);
  assert.equal(run(['validate', folder, '--app-version', '9.1.0', '--platform', 'macos']).code, 0);
  assert.equal(run(['validate', folder, '--platform', 'amiga']).code, 2);
});

test('validate: usage errors exit 2', () => {
  assert.equal(run(['validate']).code, 2);
  assert.equal(run(['validate', path.join(tmp(), 'nope')]).code, 2);
  assert.equal(run(['validate', tmp()]).code, 2, 'folder without SKILL.md');
  assert.equal(run(['bogus']).code, 2);
  assert.equal(run([]).code, 2);
  assert.equal(run(['help']).code, 0);
});

// ── inspect ─────────────────────────────────────────────────────────────────

test('inspect: declared permissions allow and deny the engine tools', () => {
  const r = run(['inspect', path.join(EXAMPLES, 'project-readme-check'), '--json']);
  assert.equal(r.code, 0);
  const info = JSON.parse(r.out);
  assert.deepEqual(info.permissions, ['read_files']);
  const byTool = Object.fromEntries(info.tools.map((t) => [t.tool, t.allowed]));
  assert.equal(byTool.Read, true);
  assert.equal(byTool.Glob, true);
  assert.equal(byTool.Write, false);
  assert.equal(byTool.Bash, false);
  assert.equal(byTool.WebFetch, false);
  assert.equal(byTool.Skill, true);
  assert.equal(byTool.mcp__jarvis__manage_notes, false);
});

test('inspect: no permissions means unrestricted; --tool answers one tool', () => {
  const free = run(['inspect', path.join(EXAMPLES, 'unit-converter')]);
  assert.match(free.out, /use no tools \(none\)/);
  assert.match(run(['inspect', path.join(EXAMPLES, 'unit-converter'), '--tool', 'Bash']).out, /Bash: DENIED/);
  assert.match(run(['inspect', path.join(EXAMPLES, 'unit-converter'), '--tool', 'mcp__jarvis__play_media']).out, /ALLOWED/);
  const notes = path.join(EXAMPLES, 'daily-standup-notes');
  assert.match(run(['inspect', notes, '--tool', 'mcp__jarvis__manage_notes']).out, /ALLOWED/);
  assert.match(run(['inspect', notes, '--tool', 'Bash']).out, /DENIED \(it did not declare shell\)/);
  assert.match(run(['inspect', notes, '--tool', 'mcp__new__thing']).out, /DENIED \(.*not covered/);
});

// ── test (dry run) ──────────────────────────────────────────────────────────

test('test: shows the list entry, the steps, other files and a token estimate', () => {
  const r = run(['test', path.join(EXAMPLES, 'project-readme-check')]);
  assert.equal(r.code, 0);
  assert.match(r.out, /- jarvis:project-readme-check: Reads a project's README/);
  assert.match(r.out, /# Project README check/);
  assert.match(r.out, /- checklist\.md/);
  assert.match(r.out, /Steps when opened: about \d+ tokens/);
  assert.doesNotMatch(r.out, /WARNING/);
});

test('test: warns on long skills and fails on broken ones', () => {
  const dir = tmp();
  const long = writeSkill(dir, 'big-one', `---\ndescription: "A big skill that does many things."\n---\n\n${'word '.repeat(5000)}\n`);
  const r = run(['test', long]);
  assert.equal(r.code, 0);
  assert.match(r.out, /WARNING .*steps are long/);
  const huge = writeSkill(dir, 'huge-one', `---\ndescription: "A huge skill that does many things."\n---\n\n${'word '.repeat(13000)}\n`);
  assert.match(run(['test', huge]).out, /very long/);
  assert.equal(run(['test', huge, '--strict']).code, 1);
  assert.equal(dev.estimateTokens('abcdefgh'), 2);
  const broken = writeSkill(dir, 'broken', '---\ndescription: "d"\nhooks: {}\n---\n\nx\n');
  const b = run(['test', broken]);
  assert.equal(b.code, 1);
  assert.match(b.out, /would NOT show/);
});

// ── install / remove ────────────────────────────────────────────────────────

test('install / remove without --to change nothing and print the command', () => {
  const before = fs.existsSync(dev.defaultSkillsDir()) ? fs.readdirSync(dev.defaultSkillsDir()).join('|') : null;
  const i = run(['install', path.join(EXAMPLES, 'unit-converter')]);
  assert.equal(i.code, 0);
  assert.match(i.out, /Nothing was changed/);
  assert.match(i.out, /--to /);
  const r = run(['remove', 'unit-converter']);
  assert.equal(r.code, 0);
  assert.match(r.out, /Nothing was changed/);
  const after = fs.existsSync(dev.defaultSkillsDir()) ? fs.readdirSync(dev.defaultSkillsDir()).join('|') : null;
  assert.equal(after, before);
});

test('install --to copies the folder (no hidden files), the library lists it, remove deletes it', () => {
  const src = tmp();
  const folder = writeSkill(src, 'tea-timer', GOOD);
  fs.writeFileSync(path.join(folder, 'notes.md'), 'extra', 'utf8');
  fs.writeFileSync(path.join(folder, '.state.json'), '{"enabled":false}', 'utf8');
  const target = path.join(tmp(), 'skills', 'custom');

  const i = run(['install', folder, '--to', target]);
  assert.equal(i.code, 0, i.err);
  assert.ok(fs.existsSync(path.join(target, 'tea-timer', 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(target, 'tea-timer', 'notes.md')));
  assert.equal(fs.existsSync(path.join(target, 'tea-timer', '.state.json')), false);
  assert.deepEqual(fs.readdirSync(target), ['tea-timer'], 'no temp folder left behind');

  const lib = new library.SkillsLibrary({ skillsDir: () => target, log: () => {}, appVersion: '1.0.0', platform: 'win32' });
  const listed = lib.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].usable, true);
  assert.deepEqual(listed[0].permissions, ['memory']);

  assert.equal(run(['install', folder, '--to', target]).code, 2, 'exists without --replace');
  fs.writeFileSync(path.join(folder, 'SKILL.md'), GOOD.replace('1.2.0', '1.3.0'), 'utf8');
  assert.equal(run(['install', folder, '--to', target, '--replace']).code, 0);
  assert.match(fs.readFileSync(path.join(target, 'tea-timer', 'SKILL.md'), 'utf8'), /1\.3\.0/);

  assert.equal(run(['remove', 'tea-timer', '--to', target]).code, 0);
  assert.equal(fs.existsSync(path.join(target, 'tea-timer')), false);
  assert.equal(run(['remove', 'tea-timer', '--to', target]).code, 2, 'already gone');
  assert.equal(run(['remove', '../x', '--to', target]).code, 2, 'no path tricks');
});

test('install refuses a broken skill unless --force', () => {
  const src = tmp();
  const folder = writeSkill(src, 'broken', '---\ndescription: "d"\neffort: high\n---\n\nx\n');
  const target = tmp();
  const r = run(['install', folder, '--to', target]);
  assert.equal(r.code, 1);
  assert.equal(fs.existsSync(path.join(target, 'broken')), false);
  assert.equal(run(['install', folder, '--to', target, '--force']).code, 0);
  assert.ok(fs.existsSync(path.join(target, 'broken', 'SKILL.md')));
});

// ── the real command line ───────────────────────────────────────────────────

test('CLI process: exit codes reach the shell', () => {
  const ok = spawnSync(process.execPath, [CLI, 'validate', path.join(EXAMPLES, 'daily-standup-notes')], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /Jarvis can load this skill/);
  const dir = tmp();
  const bad = writeSkill(dir, 'bad', '---\ndescription: "d"\npermissions: [sudo]\n---\n\nx\n');
  assert.equal(spawnSync(process.execPath, [CLI, 'validate', bad], { encoding: 'utf8' }).status, 1);
  const usage = spawnSync(process.execPath, [CLI, 'nope'], { encoding: 'utf8' });
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /Unknown command/);
});
