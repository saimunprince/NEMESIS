#!/usr/bin/env node
'use strict';

/**
 * Jarvis skill developer CLI: create, check and try a skill without touching the app.
 *
 *   node tools/skill-dev/index.js new <name> [--dir <parent>] [--description "..."] [--permissions a,b]
 *   node tools/skill-dev/index.js validate <folder> [--strict] [--json] [--app-version x.y.z] [--platform windows]
 *   node tools/skill-dev/index.js inspect <folder> [--tool <name>] [--json]
 *   node tools/skill-dev/index.js test <folder>
 *   node tools/skill-dev/index.js install <folder> [--to <skills dir>] [--replace]
 *   node tools/skill-dev/index.js remove <name> [--to <skills dir>]
 *
 * Checks come from the app's own skills library (electron/services/skills/library.js),
 * so a skill that passes here loads the same way in Jarvis. Tool permissions come from
 * a copy of the engine's map (perms-map.js, kept in step by a test).
 *
 * Exit codes: 0 fine, 1 the skill has problems (or warnings with --strict), 2 bad usage.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const lib = require('../../electron/services/skills/library');
const perms = require('./perms-map');

const {
  SkillsLibrary, SKILL_FILE, PERMISSIONS, MAX_DESCRIPTION_CHARS, MAX_WHEN_CHARS, MAX_NAME_CHARS,
  splitSkill, legacyFields, isValidName, slugify, parsePermissions, permissionsFor,
  checkManifestInput, describePermission, parseVersion,
} = lib;

// Claude Code cuts description + when_to_use at this many characters in the skill list.
const LISTING_LIMIT = 1536;
// The app's editor refuses longer instructions (library.js MAX_BODY_CHARS).
const MAX_BODY_CHARS = 200000;
// Rough guidance for the `test` command (about 4 characters per token).
const LONG_BODY_TOKENS = 5000;
const VERY_LONG_BODY_TOKENS = 15000;
// Front matter keys this CLI knows about. Others are kept by the app but do nothing in Jarvis.
const KNOWN_KEYS = new Set([
  'name', 'description', 'when_to_use', 'version', 'permissions', 'requires',
  'license', 'metadata', 'author', 'tags', 'argument-hint', 'allowed-tools', 'user-invocable',
  'disable-model-invocation', 'hooks', 'model', 'effort', 'context', 'agent',
]);

const EXIT_OK = 0;
const EXIT_PROBLEMS = 1;
const EXIT_USAGE = 2;

const USAGE = `Jarvis skill developer tools

Usage:
  node tools/skill-dev/index.js new <name> [--dir <parent>] [--description "..."] [--permissions read_files,memory]
  node tools/skill-dev/index.js validate <folder> [--strict] [--json] [--app-version 1.2.0] [--platform windows]
  node tools/skill-dev/index.js inspect <folder> [--tool <tool name>] [--json]
  node tools/skill-dev/index.js test <folder>
  node tools/skill-dev/index.js install <folder> [--to <skills folder>] [--replace]
  node tools/skill-dev/index.js remove <name> [--to <skills folder>]

Permissions: ${PERMISSIONS.join(', ')}
install / remove only change files when --to is given. Without it they print the command to run.
See docs/SKILLS_DEVELOPER_GUIDE.md.`;

// ── helpers ─────────────────────────────────────────────────────────────────

const FLAGS_WITH_VALUE = new Set(['dir', 'description', 'permissions', 'app-version', 'platform', 'tool', 'to']);

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const key = eq > 0 ? arg.slice(2, eq) : arg.slice(2);
      if (eq > 0) flags[key] = arg.slice(eq + 1);
      else if (FLAGS_WITH_VALUE.has(key)) {
        if (i + 1 >= argv.length) throw new UsageError(`--${key} needs a value.`);
        flags[key] = argv[i + 1];
        i += 1;
      } else flags[key] = true;
    } else positional.push(arg);
  }
  return { positional, flags };
}

class UsageError extends Error {}

/** The folder where the app keeps the user's skills (usually; Electron's "documents" path can differ). */
function defaultSkillsDir() {
  return path.join(os.homedir(), 'Documents', 'Jarvis Data', 'skills', 'custom');
}

function appVersion() {
  try {
    return require('../../package.json').version || '';
  } catch {
    return '';
  }
}

function estimateTokens(text) {
  return Math.ceil(String(text || '').length / 4);
}

function quote(p) {
  return /\s/.test(p) ? `"${p}"` : p;
}

function readSkillFolder(folder) {
  const abs = path.resolve(folder);
  let stat = null;
  try { stat = fs.statSync(abs); } catch { stat = null; }
  if (!stat || !stat.isDirectory()) throw new UsageError(`${folder} is not a folder. Give the skill's folder (the one with SKILL.md).`);
  if (!fs.existsSync(path.join(abs, SKILL_FILE))) throw new UsageError(`${folder} has no ${SKILL_FILE}. Create one with: node tools/skill-dev/index.js new <name>`);
  return abs;
}

// ── new ─────────────────────────────────────────────────────────────────────

/** SKILL.md text for a new skill. Hand-written (not yaml.dump) so it can carry comments. */
function scaffoldText({ name, description, permissions, app }) {
  const permLine = permissions.length ? `[${permissions.join(', ')}]` : '[]';
  return `---
name: ${name}
description: ${JSON.stringify(description)}
when_to_use: ${JSON.stringify(`When the user asks for ${name.replace(/-/g, ' ')}.`)}
version: 0.1.0
# What the skill may do while it runs. Words: ${PERMISSIONS.join(', ')}.
# Leaving this empty means "not declared": the skill is NOT restricted. Use [none] if it only talks. Otherwise declare the least it needs.
permissions: ${permLine}
requires:
  app: ${app}
  # platforms: [windows, macos, linux]
---

# ${name}

Write the steps the assistant should follow, in plain words.

1. First step.
2. Second step.
3. Tell the user what you did in one or two short sentences.
`;
}

function cmdNew({ positional, flags }, io) {
  const raw = positional[0];
  if (!raw) throw new UsageError('Give the skill a name: new <name>');
  if (!isValidName(raw)) {
    const suggestion = slugify(raw);
    throw new UsageError(`"${raw}" is not a valid skill name. Use lowercase letters, numbers and hyphens (up to ${MAX_NAME_CHARS})${isValidName(suggestion) ? `, for example ${suggestion}` : ''}.`);
  }
  const parent = path.resolve(flags.dir ? String(flags.dir) : io.cwd);
  const target = path.join(parent, raw);
  if (fs.existsSync(target)) throw new UsageError(`${target} already exists. Pick another name or folder.`);
  let permissions = ['read_files'];
  if (flags.permissions !== undefined) {
    const text = String(flags.permissions === true ? '' : flags.permissions);
    const error = checkManifestInput({ permissions: text });
    if (error) throw new UsageError(error);
    permissions = parsePermissions(text).known;
  }
  const description = String(flags.description && flags.description !== true ? flags.description : `Describe what ${raw} does and when to use it.`).trim();
  if (description.length > MAX_DESCRIPTION_CHARS) throw new UsageError(`Keep the description under ${MAX_DESCRIPTION_CHARS} characters.`);
  const version = parseVersion(appVersion());
  const app = version ? `${version.major}.${version.minor}.${version.patch}` : '0.0.0';
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, SKILL_FILE), scaffoldText({ name: raw, description, permissions, app }), 'utf8');
  io.print(`Created ${path.join(target, SKILL_FILE)}`);
  io.print('Next: edit the description and steps, then run');
  io.print(`  node tools/skill-dev/index.js validate ${quote(target)}`);
  return EXIT_OK;
}

// ── validate ────────────────────────────────────────────────────────────────

/**
 * Everything the app would say about this skill, plus extra developer checks.
 * @returns {{ name, usable, problems: string[], warnings: string[], notes: string[], skill, data, body }}
 */
function analyze(folder, { appVersion: version, platform } = {}) {
  const abs = readSkillFolder(folder);
  const parent = path.dirname(abs);
  const name = path.basename(abs);
  // The app's own loader. `_load` only reads; list() would also migrate (write) old skills.
  const library = new SkillsLibrary({
    skillsDir: () => parent, log: () => {}, appVersion: version === undefined ? appVersion() : version, platform: platform || '',
  });
  // An empty platform turns off the "this computer" check: CI may run on another OS.
  library.platform = platform || '';
  const skill = library._load(parent, name);
  if (!skill) throw new UsageError(`${SKILL_FILE} in ${folder} could not be read.`);

  const problems = [...skill.problems];
  const warnings = [...skill.warnings];
  const notes = [];
  const raw = skill.size > 512 * 1024 ? '' : (fs.readFileSync(skill.filePath, 'utf8'));
  const parts = splitSkill(raw);
  const data = parts.data || {};
  const body = parts.body.replace(/^(\r?\n)+/, '');

  if (!parts.error) {
    const declaredName = typeof data.name === 'string' ? data.name.trim() : '';
    if (!declaredName) warnings.push(`It has no "name" line. Add "name: ${name}" so other tools show the same name (Jarvis uses the folder name).`);
    else if (declaredName !== name) warnings.push(`Its "name" (${declaredName}) is not the folder name (${name}). Jarvis and Claude Code use the folder name; rename one so they match.`);
    if (skill.description.length > MAX_DESCRIPTION_CHARS) problems.push(`The description is ${skill.description.length} characters; the limit is ${MAX_DESCRIPTION_CHARS}. Shorten it and move detail into the steps.`);
    if (skill.whenToUse.length > MAX_WHEN_CHARS) warnings.push(`"when_to_use" is ${skill.whenToUse.length} characters; the app's editor refuses over ${MAX_WHEN_CHARS}. Shorten it.`);
    const listing = skill.description.length + skill.whenToUse.length;
    if (listing > LISTING_LIMIT) warnings.push(`Description plus when_to_use is ${listing} characters; the assistant only sees the first ${LISTING_LIMIT}. Put the most important words first.`);
    if (body.length > MAX_BODY_CHARS) warnings.push(`The steps are ${body.length} characters; the app's editor refuses over ${MAX_BODY_CHARS}. Move reference material into separate files in the folder.`);
    const legacy = legacyFields(parts.block);
    if (legacy && (typeof data.description !== 'string' || data.description.trim() !== legacy.description)) {
      warnings.push('The settings block is in the old Jarvis format and the app will rewrite it on first load. Quote the description: description: "..."');
    }
    for (const key of Object.keys(data)) {
      if (!KNOWN_KEYS.has(key)) notes.push(`"${key}" is not a setting Jarvis uses. It is kept but does nothing.`);
    }
    if (Object.prototype.hasOwnProperty.call(data, 'allowed-tools')) {
      warnings.push('"allowed-tools" is a Claude Code setting; in Jarvis only "permissions" limits what a skill may do. Remove it to avoid confusion.');
    }
  }
  if (!skill.permissionsDeclared && !problems.some((p) => /permission/i.test(p))) {
    notes.push('No permissions declared: while it runs the skill is not restricted. If it only needs to talk, declare `permissions: [none]`; otherwise declare the least it needs.');
  }
  if (skill.needsConfirmation) {
    notes.push(`It asks for ${skill.permissions.filter((p) => p === 'shell' || p === 'write_files').join(' and ')}, so the app asks the user to confirm when it is saved with new permissions.`);
  }
  if (!skill.enabled) notes.push('It is turned off (.state.json). The assistant will not see it until it is turned on.');
  return { name, folder: abs, usable: problems.length === 0, problems, warnings, notes, skill, data, body };
}

function analyzeOptions(flags) {
  const out = {};
  if (flags['app-version'] !== undefined) out.appVersion = String(flags['app-version']);
  if (flags.platform !== undefined) {
    const value = String(flags.platform).trim().toLowerCase();
    const map = { windows: 'win32', win: 'win32', win32: 'win32', macos: 'darwin', mac: 'darwin', darwin: 'darwin', osx: 'darwin', linux: 'linux' };
    if (!map[value]) throw new UsageError('--platform must be windows, macos or linux.');
    out.platform = map[value];
  }
  return out;
}

function cmdValidate({ positional, flags }, io) {
  if (!positional[0]) throw new UsageError('Give the skill folder: validate <folder>');
  const result = analyze(positional[0], analyzeOptions(flags));
  const failed = result.problems.length > 0 || (flags.strict && result.warnings.length > 0);
  if (flags.json) {
    io.print(JSON.stringify({
      name: result.name, ok: !failed, usable: result.usable, problems: result.problems, warnings: result.warnings, notes: result.notes,
      version: result.skill.version, permissions: result.skill.permissions, requires: result.skill.requires,
    }, null, 2));
    return failed ? EXIT_PROBLEMS : EXIT_OK;
  }
  io.print(`Skill: ${result.name} (version ${result.skill.version})`);
  for (const p of result.problems) io.print(`  PROBLEM  ${p}`);
  for (const w of result.warnings) io.print(`  WARNING  ${w}`);
  for (const n of result.notes) io.print(`  NOTE     ${n}`);
  if (!result.problems.length && !result.warnings.length) io.print('  OK       Jarvis can load this skill.');
  else if (!result.problems.length) io.print(`  OK       Jarvis can load this skill (${result.warnings.length} warning${result.warnings.length === 1 ? '' : 's'}).`);
  else io.print(`  FAIL     Jarvis will not give this skill to the assistant until the problem${result.problems.length === 1 ? ' is' : 's are'} fixed.`);
  return failed ? EXIT_PROBLEMS : EXIT_OK;
}

// ── inspect ─────────────────────────────────────────────────────────────────

function toolTable(declared) {
  return perms.knownTools().map(({ tool, permission }) => {
    if (!declared.length) return { tool, permission, allowed: true, reason: 'no permissions declared (unrestricted)' };
    const verdict = perms.allowed(tool, declared);
    return { tool, permission, allowed: verdict.allowed, reason: verdict.reason || (permission ? `declared ${permission}` : 'always allowed') };
  });
}

function cmdInspect({ positional, flags }, io) {
  if (!positional[0]) throw new UsageError('Give the skill folder: inspect <folder>');
  const result = analyze(positional[0], analyzeOptions(flags));
  const info = permissionsFor(result.data);
  const declared = info.permissions;
  if (flags.tool !== undefined) {
    const tool = String(flags.tool);
    const verdict = declared.length ? perms.allowed(tool, declared) : { allowed: true, reason: 'no permissions declared (unrestricted)' };
    if (flags.json) io.print(JSON.stringify({ tool, permission: perms.permissionFor(tool), ...verdict }, null, 2));
    else io.print(`${tool}: ${verdict.allowed ? 'ALLOWED' : 'DENIED'}${verdict.reason ? ` (${verdict.reason})` : ''}`);
    return EXIT_OK;
  }
  const table = toolTable(declared);
  if (flags.json) {
    io.print(JSON.stringify({
      name: result.name, declared: info.declared, permissions: declared, unknown: info.unknown,
      needsConfirmation: info.needsConfirmation, tools: table,
    }, null, 2));
    return result.problems.length ? EXIT_PROBLEMS : EXIT_OK;
  }
  io.print(`Skill: ${result.name}`);
  if (info.unknown.length) io.print(`  Unknown permission words (the skill will not load): ${info.unknown.join(', ')}`);
  if (!declared.length) {
    io.print('  Permissions: none declared. While it runs, the skill is NOT restricted: every tool below is allowed.');
  } else {
    io.print('  Permissions:');
    for (const p of declared) io.print(`    - ${describePermission(p)}`);
    if (info.needsConfirmation) io.print('  The user is asked to confirm when it is saved (shell / write_files).');
    io.print('  Not declared (denied while it runs):');
    for (const p of PERMISSIONS.filter((x) => !declared.includes(x))) io.print(`    - ${describePermission(p)}`);
  }
  const allowedTools = table.filter((row) => row.allowed).map((row) => row.tool);
  const deniedTools = table.filter((row) => !row.allowed).map((row) => row.tool);
  io.print(`  Allowed tools (${allowedTools.length}):`);
  io.print(`    ${allowedTools.join(', ')}`);
  if (deniedTools.length) {
    io.print(`  Denied tools (${deniedTools.length}):`);
    io.print(`    ${deniedTools.join(', ')}`);
  }
  if (declared.length) {
    io.print('  Any tool not listed here is denied (fail closed), except whole MCP servers named');
    io.print(`  ${Object.keys(perms.MCP_SERVERS).map((s) => `mcp__${s}__*`).join(', ')}, which follow their permission.`);
    if (declared.includes('memory')) io.print('  File tools (Read, Write, Edit, Glob, Grep) on the memory folder count as memory.');
  }
  return result.problems.length ? EXIT_PROBLEMS : EXIT_OK;
}

// ── test (dry run) ──────────────────────────────────────────────────────────

function cmdTest({ positional, flags }, io) {
  if (!positional[0]) throw new UsageError('Give the skill folder: test <folder>');
  const result = analyze(positional[0], analyzeOptions(flags));
  const { skill, body } = result;
  const listing = [skill.description, skill.whenToUse].filter(Boolean).join(' ');
  const shown = listing.length > LISTING_LIMIT ? `${listing.slice(0, LISTING_LIMIT)}…` : listing;
  const files = fs.existsSync(result.folder) ? new SkillsLibrary({ skillsDir: () => path.dirname(result.folder), log: () => {}, appVersion: '' })._files(result.folder) : [];
  const listTokens = estimateTokens(`jarvis:${skill.name}: ${shown}`);
  const bodyTokens = estimateTokens(body);

  io.print('=== 1. In the assistant\'s skill list (every turn, about this) ===');
  io.print(`- jarvis:${skill.name}: ${shown}`);
  io.print('');
  io.print('=== 2. When the assistant opens the skill (Skill tool / load_skill) ===');
  io.print(body.trimEnd() || '(no steps)');
  io.print('');
  if (files.length) {
    io.print('=== 3. Other files in the folder (read only if the steps ask for them) ===');
    for (const f of files) io.print(`- ${f}`);
    io.print('');
  }
  io.print('=== Size ===');
  io.print(`  Skill list entry: about ${listTokens} tokens (${shown.length} characters)`);
  io.print(`  Steps when opened: about ${bodyTokens} tokens (${body.length} characters)`);
  const warnings = [...result.warnings];
  if (bodyTokens > VERY_LONG_BODY_TOKENS) warnings.push(`The steps are very long (about ${bodyTokens} tokens). Every use costs that much and slows voice replies. Move reference material into separate files.`);
  else if (bodyTokens > LONG_BODY_TOKENS) warnings.push(`The steps are long (about ${bodyTokens} tokens). Consider moving reference material into separate files.`);
  if (skill.description.length < 20) warnings.push('The description is very short. The assistant picks skills by their description; say what it does and when.');
  for (const p of result.problems) io.print(`  PROBLEM  ${p}`);
  for (const w of warnings) io.print(`  WARNING  ${w}`);
  if (result.problems.length) {
    io.print('  Jarvis would NOT show this skill to the assistant until the problems are fixed.');
    return EXIT_PROBLEMS;
  }
  return flags.strict && warnings.length ? EXIT_PROBLEMS : EXIT_OK;
}

// ── install / remove ────────────────────────────────────────────────────────

function copyFolder(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    // Hidden files (.state.json, .git …) and links stay behind: the app ignores them and a
    // link could point outside the skill.
    if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) copyFolder(src, dst);
    else if (entry.isFile()) fs.copyFileSync(src, dst);
  }
}

function cmdInstall({ positional, flags }, io) {
  if (!positional[0]) throw new UsageError('Give the skill folder: install <folder> --to <skills folder>');
  const result = analyze(positional[0], analyzeOptions(flags));
  if (result.problems.length && !flags.force) {
    for (const p of result.problems) io.print(`  PROBLEM  ${p}`);
    io.print('Not installed: fix the problems first (run validate), or add --force.');
    return EXIT_PROBLEMS;
  }
  if (!flags.to || flags.to === true) {
    io.print('Nothing was changed. To install, run with --to and the skills folder, for example:');
    io.print(`  node tools/skill-dev/index.js install ${quote(result.folder)} --to ${quote(defaultSkillsDir())}`);
    io.print('(That is where the app usually keeps skills; check Skills in the app if your Documents folder is elsewhere.)');
    return EXIT_OK;
  }
  const dir = path.resolve(String(flags.to));
  const target = path.join(dir, result.name);
  if (path.resolve(target) === result.folder) throw new UsageError('The skill is already in that folder.');
  if (fs.existsSync(target) && !flags.replace) throw new UsageError(`${target} already exists. Add --replace to overwrite it.`);
  fs.mkdirSync(dir, { recursive: true });
  // Copy beside the target first, then swap, so the app never reads a half-copied skill.
  const temp = path.join(dir, `.${result.name}.installing-${process.pid}`);
  fs.rmSync(temp, { recursive: true, force: true });
  copyFolder(result.folder, temp);
  if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true });
  fs.renameSync(temp, target);
  io.print(`Installed ${result.name} to ${target}`);
  io.print('The app picks it up the next time it lists skills (open Skills, or start a new voice session).');
  return EXIT_OK;
}

function cmdRemove({ positional, flags }, io) {
  const name = positional[0];
  if (!name) throw new UsageError('Give the skill name: remove <name> --to <skills folder>');
  if (!isValidName(name)) throw new UsageError(`"${name}" is not a skill name (lowercase letters, numbers and hyphens).`);
  if (!flags.to || flags.to === true) {
    io.print('Nothing was changed. To remove, run with --to and the skills folder, for example:');
    io.print(`  node tools/skill-dev/index.js remove ${name} --to ${quote(defaultSkillsDir())}`);
    io.print('(The app\'s own Delete button moves a skill to the Recycle Bin; this command deletes it for good.)');
    return EXIT_OK;
  }
  const dir = path.resolve(String(flags.to));
  const target = path.join(dir, name);
  if (!fs.existsSync(path.join(target, SKILL_FILE))) throw new UsageError(`No skill named ${name} in ${dir}.`);
  fs.rmSync(target, { recursive: true, force: true });
  io.print(`Removed ${target}`);
  return EXIT_OK;
}

// ── main ────────────────────────────────────────────────────────────────────

const COMMANDS = { new: cmdNew, validate: cmdValidate, inspect: cmdInspect, test: cmdTest, install: cmdInstall, remove: cmdRemove };

/** Runs one command. Returns the exit code; output goes to io.print / io.error. */
function run(argv, io = {}) {
  const out = {
    cwd: io.cwd || process.cwd(),
    print: io.print || ((line) => process.stdout.write(`${line}\n`)),
    error: io.error || ((line) => process.stderr.write(`${line}\n`)),
  };
  const [command, ...rest] = argv;
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    out.print(USAGE);
    return command ? EXIT_OK : EXIT_USAGE;
  }
  const handler = COMMANDS[command];
  if (!handler) {
    out.error(`Unknown command "${command}".\n\n${USAGE}`);
    return EXIT_USAGE;
  }
  try {
    return handler(parseArgs(rest), out);
  } catch (err) {
    if (err instanceof UsageError) {
      out.error(err.message);
      return EXIT_USAGE;
    }
    throw err;
  }
}

if (require.main === module) {
  process.exitCode = run(process.argv.slice(2));
}

module.exports = {
  run, analyze, parseArgs, scaffoldText, toolTable, estimateTokens, defaultSkillsDir,
  EXIT_OK, EXIT_PROBLEMS, EXIT_USAGE, LISTING_LIMIT,
};
