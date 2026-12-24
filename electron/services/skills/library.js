'use strict';
// Written from docs/cleanroom/stores.md (clean-room, 24 Dec 2026).
//
// The user's skills in one folder, in the Claude Code / Agent Skills layout: one folder per skill,
// named after the skill, holding SKILL.md (YAML frontmatter + steps) and any extra files. The
// brain reaches them through a small plugin folder whose skills/ is a junction to this folder.
// Only skills that can really load are handed to the model; any other skill keeps a plain reason
// ("problems") instead of silently disappearing.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PLUGIN_NAME = 'jarvis';
const PLUGIN_DESCRIPTION = 'Skills the user saved in Jarvis.';
const SKILL_FILE = 'SKILL.md';
const ORIGIN_FILE = '.source.json';
const STATE_FILE = '.state.json';
const MAX_DESCRIPTION_CHARS = 1024;
const MAX_WHEN_CHARS = 500;
const MAX_NAME_CHARS = 64;
const MAX_BODY_CHARS = 200000;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_FILES = 50;
const FILE_DEPTH = 3;
const HISTORY_KEEP = 10;
const PROGRAM_MEMORY_MS = 60 * 1000;
const DEFAULT_VERSION = '0.0.0';

const PERMISSIONS = ['read_files', 'write_files', 'shell', 'web', 'screen', 'memory', 'messages', 'devices', 'none'];
const CONFIRM_PERMISSIONS = new Set(['shell', 'write_files', 'devices']);
const PERMISSION_LABELS = {
  read_files: 'read your files',
  write_files: 'change or create files',
  shell: 'run commands on this PC',
  web: 'use the internet',
  screen: 'see your screen',
  memory: 'use what it remembers about you',
  messages: 'read or send messages',
  devices: 'read sensors and switch pins on boards on USB',
  none: 'use no tools',
};
const PLATFORM_ALIASES = {
  win32: 'win32', windows: 'win32', win: 'win32',
  darwin: 'darwin', mac: 'darwin', macos: 'darwin', osx: 'darwin',
  linux: 'linux',
};
const PLATFORM_NAMES = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' };
const TOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const VERSION_TEXT = /^v?(\d{1,9})(?:\.(\d{1,9}))?(?:\.(\d{1,9}))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const VERSION_FILE = /^\d{8}T\d{9}Z-\d{3}\.md$/;
const UNDONE_FILE = /^\d{8}T\d{9}Z-\d{3}\.undone\.md$/;
const LEGACY_KEYS = new Set(['name', 'description', 'author', 'version', 'tags']);
const OUTSIDE_GUARD = ['hooks', 'model', 'effort', 'context', 'agent', 'disable-model-invocation'];
const GUARD_PROBLEMS = [
  ['hooks', 'It runs its own commands (hooks), which Jarvis does not allow. Open it and save to remove them.'],
  ['model', 'It picks its own AI model instead of your voice settings. Open it and save to remove that line.'],
  ['effort', 'It sets its own thinking level instead of your voice settings. Open it and save to remove that line.'],
  ['context', 'It asks to run in a separate helper, which Jarvis does not do. Open it and save to remove that line.'],
  ['agent', 'It asks for a separate helper agent, which Jarvis does not do. Open it and save to remove that line.'],
];

const NOT_FOUND = 'That skill could not be found.';
const NEED_DESCRIPTION = 'Add a description, so the assistant knows when to use it.';
const NEED_STEPS = 'Add instructions: the steps the assistant should follow.';

// js-yaml is loaded on first use only (start-up cost, lazy-requires.test.js).
let yamlLib = null;
const yaml = () => yamlLib || (yamlLib = require('js-yaml'));

// --- small helpers -----------------------------------------------------------------------

const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function clip(text, n) {
  const s = String(text).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;
}

function textField(v) {
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return '';
}

function writeAtomic(file, text) {
  const temp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(temp, text);
    fs.renameSync(temp, file);
  } catch (err) {
    try { fs.rmSync(temp, { force: true }); } catch { /* nothing left to clean */ }
    throw err;
  }
}

function isRegularFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function plainChild(name) {
  return typeof name === 'string'
    && name.length >= 1 && name.length <= 255
    && name === path.basename(name)
    && name !== '.' && name !== '..'
    && !name.startsWith('.')
    && !/[\\/\0]/.test(name);
}

function renameVia(from, to) {
  if (from.toLowerCase() === to.toLowerCase() && from !== to) {
    const hop = `${to}.rename-${crypto.randomBytes(3).toString('hex')}`;
    fs.renameSync(from, hop);
    fs.renameSync(hop, to);
  } else {
    fs.renameSync(from, to);
  }
}

// --- names ---------------------------------------------------------------------------------

function slugify(text) {
  return String(text ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_NAME_CHARS)
    .replace(/-+$/, '');
}

function isValidName(name) {
  return typeof name === 'string' && name.length >= 1 && name.length <= MAX_NAME_CHARS && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name);
}

// --- file format ---------------------------------------------------------------------------

const FRONT = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

function splitSkill(raw) {
  const text = String(raw ?? '').replace(/^\ufeff/, '');
  const m = FRONT.exec(text);
  if (!m) return { block: null, body: text, data: null, error: 'missing' };
  const block = m[1];
  const body = text.slice(m[0].length);
  if (!block.trim()) return { block, body, data: {}, error: null };
  try {
    const data = yaml().load(block);
    if (data === null || data === undefined) return { block, body, data: {}, error: null };
    if (!isPlainObject(data)) return { block, body, data: null, error: 'it is not a list of "key: value" settings' };
    return { block, body, data, error: null };
  } catch (err) {
    return { block, body, data: null, error: String((err && (err.reason || err.message)) || 'unreadable') };
  }
}

function stripQuotes(v) {
  if (v.length >= 2 && (v[0] === '"' || v[0] === "'") && v[v.length - 1] === v[0]) return v.slice(1, -1);
  return v;
}

function legacyFields(block) {
  if (typeof block !== 'string') return null;
  const out = {};
  for (const line of block.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const m = /^([A-Za-z_][\w-]*):(.*)$/.exec(line);
    if (!m || !LEGACY_KEYS.has(m[1]) || has(out, m[1])) return null;
    const value = m[2].trim();
    if (m[1] === 'tags') {
      const inner = value.replace(/^\[/, '').replace(/\]$/, '');
      out.tags = inner.split(',').map((t) => t.trim().replace(/^["']/, '').replace(/["']$/, '')).filter(Boolean);
    } else {
      out[m[1]] = stripQuotes(value);
    }
  }
  return out.description ? out : null;
}

function renderSkill({ name, description, whenToUse, extra, body } = {}) {
  const data = { name, description };
  if (whenToUse) data.when_to_use = whenToUse;
  for (const [key, value] of Object.entries(extra || {})) {
    if (key === 'name' || key === 'description' || key === 'when_to_use' || value === undefined) continue;
    data[key] = value;
  }
  const head = yaml().dump(data, { lineWidth: -1, noRefs: true, quotingType: '"' }).trimEnd();
  const text = String(body ?? '').replace(/\r\n/g, '\n').replace(/^\n+/, '').trimEnd();
  return `---\n${head}\n---\n\n${text}\n`;
}

// --- manifest ------------------------------------------------------------------------------

function parseVersion(text) {
  if (typeof text !== 'string' && typeof text !== 'number') return null;
  const m = VERSION_TEXT.exec(String(text).trim());
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2] || 0), patch: Number(m[3] || 0), pre: m[4] || '' };
}

const formatVersion = (v) => `${v.major}.${v.minor}.${v.patch}${v.pre ? `-${v.pre}` : ''}`;

function compareVersions(a, b) {
  const x = typeof a === 'string' ? parseVersion(a) : a;
  const y = typeof b === 'string' ? parseVersion(b) : b;
  if (!x || !y) return 0;
  for (const part of ['major', 'minor', 'patch']) {
    if (x[part] !== y[part]) return x[part] < y[part] ? -1 : 1;
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

function parsePermissions(raw) {
  const result = { known: [], unknown: [], invalid: false };
  if (raw === undefined || raw === null || raw === '') return result;
  let items;
  if (Array.isArray(raw)) items = raw;
  else if (typeof raw === 'string') items = raw.split(/[\s,]+/);
  else return { ...result, invalid: true };
  const known = new Set();
  for (const item of items) {
    if (typeof item !== 'string') { result.invalid = true; continue; }
    const word = item.trim();
    if (!word) continue;
    const lower = word.toLowerCase();
    if (PERMISSIONS.includes(lower)) known.add(lower);
    else if (!result.unknown.includes(word)) result.unknown.push(word);
  }
  if (known.size > 1) known.delete('none');
  result.known = PERMISSIONS.filter((p) => known.has(p));
  return result;
}

function permissionsFor(skill) {
  const p = parsePermissions(skill && skill.permissions);
  return {
    declared: p.known.length > 0,
    permissions: p.known,
    unknown: p.unknown,
    needsConfirmation: p.known.some((x) => CONFIRM_PERMISSIONS.has(x)),
  };
}

function describePermission(name) {
  return has(PERMISSION_LABELS, name) ? `${PERMISSION_LABELS[name]} (${name})` : String(name);
}

function wordList(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') return raw.split(/[\s,]+/).filter(Boolean);
  return null;
}

// → { list: ['win32', …], bad: ['amiga'], invalid }
function parsePlatforms(raw) {
  const words = wordList(raw);
  if (!words) return { list: [], bad: [], invalid: true };
  const list = [];
  const bad = [];
  let invalid = false;
  for (const w of words) {
    if (typeof w !== 'string') { invalid = true; continue; }
    const id = PLATFORM_ALIASES[w.trim().toLowerCase()];
    if (!id) bad.push(w.trim());
    else if (!list.includes(id)) list.push(id);
  }
  return { list, bad, invalid };
}

// Program or key names: a list (or comma text) of safe names, or null when any is bad.
function parseNames(raw) {
  let items;
  if (Array.isArray(raw)) items = raw;
  else if (typeof raw === 'string') items = raw.split(',').map((s) => s.trim()).filter(Boolean);
  else return null;
  const out = [];
  for (const item of items) {
    if (typeof item !== 'string' || !TOOL_NAME.test(item.trim())) return null;
    if (!out.includes(item.trim())) out.push(item.trim());
  }
  return out;
}

function programOnPath(name, env = process.env) {
  const folders = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  const endings = env.PATHEXT ? ['', ...String(env.PATHEXT).split(';').filter(Boolean)] : [''];
  for (const folder of folders) {
    for (const ending of endings) {
      const file = path.join(folder, `${name}${ending}`);
      if (!isRegularFile(file)) continue;
      if (env.PATHEXT) return true;
      try { fs.accessSync(file, fs.constants.X_OK); return true; } catch { /* not runnable */ }
    }
  }
  return false;
}

const quoted = (items, n) => items.map((x) => `"${clip(x, n)}"`).join(', ');
const listText = () => PERMISSIONS.join(', ');

function parseManifest(data, { appVersion, platform, hasProgram, hasKey } = {}) {
  const d = isPlainObject(data) ? data : {};
  const programOk = typeof hasProgram === 'function' ? hasProgram : (n) => programOnPath(n);
  const keyOk = typeof hasKey === 'function' ? hasKey : (n) => Boolean(process.env[n]);
  const problems = [];
  const warnings = [];

  let version = DEFAULT_VERSION;
  if (d.version !== undefined && d.version !== null) {
    const parsed = parseVersion(d.version);
    if (parsed) version = formatVersion(parsed);
    else {
      const shown = typeof d.version === 'string' || typeof d.version === 'number' ? String(d.version) : typeof d.version;
      warnings.push(`Its version "${clip(shown, 40)}" is not like 1.2.0, so it counts as 0.0.0.`);
    }
  }

  const perms = parsePermissions(d.permissions);
  if (perms.invalid) {
    problems.push(`Its permissions must be a list of words from: ${listText()}. Fix the permissions line in SKILL.md.`);
  }
  if (perms.unknown.length) {
    problems.push(`It asks for a permission Jarvis does not know (${quoted(perms.unknown, 40)}). Allowed: ${listText()}. Fix the permissions line in SKILL.md.`);
  }

  const requires = { app: '', platforms: [] };
  const r = d.requires;
  if (r !== undefined && r !== null && !isPlainObject(r)) {
    problems.push('Its "requires" setting must have an app version, platforms, programs and/or keys. Fix it in SKILL.md.');
  } else if (isPlainObject(r)) {
    if (r.app !== undefined && r.app !== null && r.app !== '') {
      const wanted = parseVersion(String(r.app).replace(/^\s*>=\s*/, ''));
      if (!wanted) {
        problems.push(`It needs Jarvis "${clip(String(r.app), 40)}", which is not a version like 1.2.0. Fix it in SKILL.md.`);
      } else {
        requires.app = formatVersion(wanted);
        const mine = parseVersion(appVersion);
        if (mine && compareVersions(wanted, mine) > 0) {
          problems.push(`It needs Jarvis ${requires.app} or newer (this is ${appVersion}). Update Jarvis to use it.`);
        }
      }
    }
    const rawPlatforms = r.platforms !== undefined ? r.platforms : r.platform;
    if (rawPlatforms !== undefined && rawPlatforms !== null) {
      const p = parsePlatforms(rawPlatforms);
      requires.platforms = p.list;
      if (p.invalid || p.bad.length) {
        problems.push(`Its platform list has something Jarvis does not know${p.bad.length ? ` (${quoted(p.bad, 30)})` : ''}. Use windows, macos or linux.`);
      } else if (platform && p.list.length && !p.list.includes(platform)) {
        problems.push(`It only works on ${p.list.map((x) => PLATFORM_NAMES[x]).join(', ')}, and this computer runs ${PLATFORM_NAMES[platform] || platform}.`);
      }
    }
    if (r.programs !== undefined) {
      const names = parseNames(r.programs);
      if (!names) problems.push('Its "programs" list must be program names like git or ffmpeg. Fix it in SKILL.md.');
      else {
        requires.programs = names;
        const missing = names.filter((n) => !programOk(n));
        if (missing.length) problems.push(`It needs ${missing.join(', ')}, which is not installed on this computer. Install it, then reopen Skills.`);
      }
    }
    if (r.keys !== undefined) {
      const names = parseNames(r.keys);
      if (!names) problems.push('Its "keys" list must be names like OPENAI_API_KEY. Fix it in SKILL.md.');
      else {
        requires.keys = names;
        const missing = names.filter((n) => !keyOk(n));
        if (missing.length) problems.push(`It needs the key ${missing.join(', ')}, which is not set. Add it, then reopen Skills.`);
      }
    }
  }

  return {
    version,
    permissions: perms.known,
    permissionsDeclared: perms.known.length > 0,
    needsConfirmation: perms.known.some((x) => CONFIRM_PERMISSIONS.has(x)),
    requires,
    problems,
    warnings,
  };
}

function checkManifestInput({ version, permissions, requires } = {}) {
  if (version !== undefined && version !== null && version !== '') {
    if (typeof version !== 'string' || !parseVersion(version)) return 'The version must look like 1.2.0.';
  }
  if (permissions !== undefined) {
    const p = parsePermissions(permissions);
    if (p.invalid) return `Permissions must be a list of: ${listText()}.`;
    if (p.unknown.length) return `Unknown permission: ${p.unknown.join(', ')}. Use: ${listText()}.`;
  }
  if (requires !== undefined && requires !== null) {
    if (!isPlainObject(requires)) return '"Requires" must have an app version and/or platforms.';
    const r = requires;
    if (r.app !== undefined && r.app !== null && r.app !== '' && !parseVersion(String(r.app).replace(/^\s*>=\s*/, ''))) {
      return 'The minimum Jarvis version must look like 1.2.0.';
    }
    const rawPlatforms = r.platforms !== undefined ? r.platforms : r.platform;
    if (rawPlatforms !== undefined && rawPlatforms !== null) {
      const p = parsePlatforms(rawPlatforms);
      if (p.invalid || p.bad.length) return 'Platforms must be windows, macos or linux.';
    }
    if (r.programs !== undefined && !parseNames(r.programs)) return 'Programs must be names like git or ffmpeg.';
    if (r.keys !== undefined && !parseNames(r.keys)) return 'Keys must be names like OPENAI_API_KEY.';
  }
  return '';
}

function cleanRequires(requires) {
  if (!isPlainObject(requires)) return null;
  const out = {};
  if (requires.app !== undefined && requires.app !== null) {
    const v = parseVersion(String(requires.app).replace(/^\s*>=\s*/, ''));
    if (v) out.app = formatVersion(v);
  }
  const rawPlatforms = requires.platforms !== undefined ? requires.platforms : requires.platform;
  if (rawPlatforms !== undefined && rawPlatforms !== null) {
    const list = parsePlatforms(rawPlatforms).list;
    if (list.length) out.platforms = list;
  }
  for (const key of ['programs', 'keys']) {
    if (requires[key] === undefined) continue;
    const names = parseNames(requires[key]);
    if (names && names.length) out[key] = names;
  }
  return Object.keys(out).length ? out : null;
}

// --- the library ---------------------------------------------------------------------------

function packageVersion() {
  try { return String(require('../../../package.json').version || ''); } catch { return ''; }
}

class SkillsLibrary {
  constructor({ skillsDir, pluginDir, trash, log, appVersion, platform, hasProgram, hasKey, historyDir } = {}) {
    if (typeof skillsDir !== 'function') throw new TypeError('skillsDir: a function is required');
    this._skillsDir = skillsDir;
    this._historyDir = typeof historyDir === 'function' ? historyDir : null;
    this._trash = typeof trash === 'function' ? trash : null;
    this._log = typeof log === 'function' ? log : () => {};
    this.pluginDir = pluginDir || '';
    this.appVersion = appVersion === undefined ? packageVersion() : appVersion;
    this.platform = platform === undefined ? process.platform : platform;
    this._hasKey = typeof hasKey === 'function' ? hasKey : (n) => Boolean(process.env[n]);
    if (typeof hasProgram === 'function') {
      this._hasProgram = hasProgram;
    } else {
      const seen = new Map();
      this._hasProgram = (name) => {
        const hit = seen.get(name);
        if (hit && Date.now() - hit.at < PROGRAM_MEMORY_MS) return hit.value;
        const value = programOnPath(name);
        seen.set(name, { at: Date.now(), value });
        return value;
      };
    }
  }

  skillsDir() {
    const dir = this._skillsDir();
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  // --- reading -----------------------------------------------------------------------------

  _enabled(folder) {
    try { return JSON.parse(fs.readFileSync(path.join(folder, STATE_FILE), 'utf8')).enabled !== false; } catch { return true; }
  }

  _origin(folder) {
    const file = path.join(folder, ORIGIN_FILE);
    if (!fs.existsSync(file)) return null;
    let mark = {};
    try { mark = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { mark = {}; }
    const url = typeof mark.url === 'string' && /^https:\/\//i.test(mark.url) ? mark.url.slice(0, 500) : '';
    const installedAt = typeof mark.installedAt === 'number' && Number.isFinite(mark.installedAt) ? mark.installedAt : 0;
    return { kind: 'web', url, installedAt };
  }

  // The skill object plus its steps, or null when the folder holds no SKILL.md.
  _inspect(root, folder) {
    const folderPath = path.join(root, folder);
    const filePath = path.join(folderPath, SKILL_FILE);
    let st;
    try { st = fs.statSync(filePath); } catch { return null; }
    if (!st.isFile()) return null;

    const problems = [];
    if (!isValidName(folder)) {
      problems.push('Its name must be lowercase letters, numbers and hyphens (up to 64), like weekly-report. Open it and save to fix the name.');
    }
    let data = {};
    let body = '';
    if (st.size > MAX_FILE_BYTES) {
      problems.push('SKILL.md is over 512 KB. Move long reference material into separate files in the skill folder.');
    } else {
      const parts = splitSkill(fs.readFileSync(filePath, 'utf8'));
      body = parts.body.replace(/^(\r?\n)+/, '');
      if (parts.error === 'missing') {
        problems.push('SKILL.md needs a settings block at the top (between two --- lines) with a name and a description. Open it and save to add one.');
      } else if (parts.error) {
        problems.push(`The settings block at the top of SKILL.md could not be read (${clip(parts.error, 140)}). Open it and save to rewrite it.`);
      } else {
        data = parts.data;
        if (!textField(data.description)) problems.push(NEED_DESCRIPTION);
        if (!body.trim()) problems.push(NEED_STEPS);
      }
    }
    for (const [key, sentence] of GUARD_PROBLEMS) if (has(data, key)) problems.push(sentence);
    if (data['disable-model-invocation'] === true) {
      problems.push('It is set to manual only, so the assistant never picks it. Open it and save to turn that off.');
    }
    const manifest = parseManifest(data, {
      appVersion: this.appVersion, platform: this.platform, hasProgram: this._hasProgram, hasKey: this._hasKey,
    });
    problems.push(...manifest.problems);

    const enabled = this._enabled(folderPath);
    const skill = {
      name: folder,
      hasPrevious: this._versions(folder).length > 0,
      description: textField(data.description),
      whenToUse: textField(data.when_to_use),
      enabled,
      usable: enabled && problems.length === 0,
      problems,
      version: manifest.version,
      permissions: manifest.permissions,
      permissionsDeclared: manifest.permissionsDeclared,
      needsConfirmation: manifest.needsConfirmation,
      requires: manifest.requires,
      warnings: manifest.warnings,
      origin: this._origin(folderPath),
      filePath,
      modifiedAt: Math.round(st.mtimeMs),
      size: st.size,
    };
    return { skill, body, folderPath };
  }

  // Read-only loader: the same object a list() entry has, without the repair step.
  _load(root, folder) {
    const found = this._inspect(root, folder);
    return found ? found.skill : null;
  }

  list() {
    let dir;
    let entries;
    try {
      dir = this.skillsDir();
      this._repair(dir);
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      this._log('warn', `[Skills] Folder could not be read: ${err.message}`);
      return [];
    }
    return entries
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => this._load(dir, e.name))
      .filter(Boolean)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  read(name) {
    if (!plainChild(name)) return null;
    const found = this._inspect(this.skillsDir(), name);
    if (!found) return null;
    return { ...found.skill, body: found.body, files: this._files(found.folderPath), folderPath: found.folderPath };
  }

  _files(folderPath) {
    const out = [];
    const walk = (dir, prefix, depth) => {
      let names;
      try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      names.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of names) {
        if (out.length >= MAX_FILES) return;
        if (entry.name.startsWith('.')) continue;
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (depth < FILE_DEPTH) walk(path.join(dir, entry.name), rel, depth + 1);
        } else if (entry.isFile() && !(depth === 0 && entry.name === SKILL_FILE)) {
          out.push(rel);
        }
      }
    };
    walk(folderPath, '', 0);
    return out;
  }

  // --- repair of older layouts (never deletes a skill) ----------------------------------------

  _repair(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });

    for (const entry of entries) {
      if (!entry.isFile() || entry.name.startsWith('.') || !/\.md$/i.test(entry.name)) continue;
      const file = entry.name;
      try {
        const parts = splitSkill(fs.readFileSync(path.join(dir, file), 'utf8'));
        if (parts.block === null) continue;
        const stem = file.replace(/\.md$/i, '');
        const declared = parts.data && typeof parts.data.name === 'string'
          ? parts.data.name
          : ((legacyFields(parts.block) || {}).name || '');
        const slug = slugify(declared) || slugify(stem);
        if (!isValidName(slug) || fs.existsSync(path.join(dir, slug))) continue;
        fs.mkdirSync(path.join(dir, slug));
        fs.renameSync(path.join(dir, file), path.join(dir, slug, SKILL_FILE));
        const oldState = path.join(dir, '..', '.states', `core-${stem}.json`);
        try {
          const state = JSON.parse(fs.readFileSync(oldState, 'utf8'));
          fs.writeFileSync(path.join(dir, slug, STATE_FILE), JSON.stringify({ enabled: !(state && state.enabled === false) }));
          fs.rmSync(oldState, { force: true });
        } catch { /* no old state */ }
        this._log('info', `[Skills] ${file} → ${slug}/SKILL.md`);
      } catch (err) {
        this._log('warn', `[Skills] could not move ${file} into a folder: ${err.message}`);
      }
    }

    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const folder = entry.name;
      if (!entry.isDirectory() || folder.startsWith('.') || isValidName(folder)) continue;
      const file = path.join(dir, folder, SKILL_FILE);
      if (!isRegularFile(file)) continue;
      try {
        let target = slugify(folder);
        if (!target) {
          const parts = splitSkill(fs.readFileSync(file, 'utf8'));
          const declared = parts.data && typeof parts.data.name === 'string' ? parts.data.name : ((legacyFields(parts.block) || {}).name || '');
          target = slugify(declared);
        }
        if (!isValidName(target) || target === folder) continue;
        const caseOnly = target.toLowerCase() === folder.toLowerCase();
        if (!caseOnly && fs.existsSync(path.join(dir, target))) continue;
        renameVia(path.join(dir, folder), path.join(dir, target));
        this._log('info', `[Skills] folder "${folder}" → "${target}"`);
      } catch (err) {
        this._log('warn', `[Skills] folder "${folder}" could not be renamed: ${err.message}`);
      }
    }

    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const folder = entry.name;
      if (!entry.isDirectory() || folder.startsWith('.')) continue;
      const file = path.join(dir, folder, SKILL_FILE);
      if (!isRegularFile(file)) continue;
      try {
        const raw = fs.readFileSync(file, 'utf8');
        if (raw.length > MAX_FILE_BYTES) continue;
        const parts = splitSkill(raw);
        if (parts.block === null) continue;
        const old = legacyFields(parts.block);
        if (!old) continue;
        const strict = parts.data || {};
        const stale = Boolean(parts.error)
          || textField(strict.description) !== old.description
          || strict.name !== folder;
        if (!stale) continue;
        const { name: _n, description, ...extra } = old;
        writeAtomic(file, renderSkill({ name: folder, description, extra, body: parts.body }));
        this._log('info', `[Skills] ${folder}: frontmatter rewritten as clean YAML (Claude Code compatible)`);
      } catch (err) {
        this._log('warn', `[Skills] ${folder} could not be repaired: ${err.message}`);
      }
    }
  }

  // --- history -------------------------------------------------------------------------------

  _historyFolder(name) {
    return this._historyDir ? path.join(this._historyDir(), name) : null;
  }

  _versions(name, pattern = VERSION_FILE) {
    const folder = this._historyFolder(name);
    if (!folder) return [];
    try { return fs.readdirSync(folder).filter((f) => pattern.test(f)).sort(); } catch { return []; }
  }

  _keep(name, text, undone = false) {
    const folder = this._historyFolder(name);
    if (!folder) return;
    try {
      fs.mkdirSync(folder, { recursive: true });
      const stamp = new Date().toISOString().replace(/[-:.]/g, '');
      const tail = undone ? '.undone.md' : '.md';
      let n = 0;
      while (n < 1000 && fs.existsSync(path.join(folder, `${stamp}-${String(n).padStart(3, '0')}${tail}`))) n += 1;
      writeAtomic(path.join(folder, `${stamp}-${String(n).padStart(3, '0')}${tail}`), text);
      const kept = this._versions(name, undone ? UNDONE_FILE : VERSION_FILE);
      for (const extra of kept.slice(0, Math.max(0, kept.length - HISTORY_KEEP))) fs.rmSync(path.join(folder, extra), { force: true });
    } catch (err) {
      this._log('warn', `[Skills] An earlier version of ${name} could not be kept: ${err.message}`);
    }
  }

  previous(name) {
    if (!plainChild(name)) return null;
    const versions = this._versions(name);
    if (!versions.length) return null;
    const file = path.join(this._historyFolder(name), versions[versions.length - 1]);
    try {
      const text = fs.readFileSync(file, 'utf8');
      const parts = splitSkill(text);
      return {
        file,
        text,
        description: textField(parts.data && parts.data.description),
        body: parts.body.replace(/^(\r?\n)+/, ''),
      };
    } catch {
      return null;
    }
  }

  undo(name) {
    if (!plainChild(name)) return { ok: false, error: NOT_FOUND };
    const dir = this.skillsDir();
    const file = path.join(dir, name, SKILL_FILE);
    if (!isRegularFile(file)) return { ok: false, error: NOT_FOUND };
    const prev = this.previous(name);
    if (!prev) return { ok: false, error: 'There is no earlier version of this skill to go back to.' };
    this._keep(name, fs.readFileSync(file, 'utf8'), true);
    writeAtomic(file, prev.text);
    fs.rmSync(prev.file, { force: true });
    require('../injection-scan').scanAndLog('skill_write', prev.text, { path: `skills/${name}` });
    return { ok: true, skill: this._load(dir, name) };
  }

  // --- changes -------------------------------------------------------------------------------

  save({ name, description, whenToUse, body, originalName, version, permissions, requires } = {}) {
    const fail = (error) => ({ ok: false, error });
    const slug = slugify(name);
    if (!isValidName(slug)) return fail('Give the skill a name with letters or numbers, like weekly-report.');
    const desc = String(description ?? '').trim();
    if (!desc) return fail(NEED_DESCRIPTION);
    if (desc.length > MAX_DESCRIPTION_CHARS) return fail('Keep the description under 1024 characters.');
    const when = String(whenToUse ?? '').trim();
    if (when.length > MAX_WHEN_CHARS) return fail('Keep "When to use" under 500 characters.');
    const steps = String(body ?? '');
    if (!steps.trim()) return fail(NEED_STEPS);
    if (steps.length > MAX_BODY_CHARS) return fail('The instructions are too long. Move reference material into separate files in the skill folder.');
    const manifestError = checkManifestInput({ version, permissions, requires });
    if (manifestError) return fail(manifestError);

    const dir = this.skillsDir();
    const from = originalName ? originalName : '';
    if (from) {
      if (!plainChild(from)) return fail(NOT_FOUND);
      if (!fs.existsSync(path.join(dir, from))) return fail('That skill could not be found. It may have been deleted.');
    }
    const renaming = Boolean(from) && from !== slug;
    const caseOnly = renaming && from.toLowerCase() === slug;
    if ((renaming && !caseOnly && fs.existsSync(path.join(dir, slug))) || (!from && fs.existsSync(path.join(dir, slug)))) {
      return fail('A skill with that name already exists.');
    }

    if (renaming) renameVia(path.join(dir, from), path.join(dir, slug));
    const folder = path.join(dir, slug);
    fs.mkdirSync(folder, { recursive: true });
    const file = path.join(folder, SKILL_FILE);
    const oldText = isRegularFile(file) ? fs.readFileSync(file, 'utf8') : null;

    let extra = {};
    if (oldText !== null) {
      const parts = splitSkill(oldText);
      extra = parts.data && !parts.error ? { ...parts.data } : { ...(legacyFields(parts.block) || {}) };
    }
    for (const key of OUTSIDE_GUARD) delete extra[key];
    if (version !== undefined) {
      const v = version === null || version === '' ? null : parseVersion(version);
      if (v) extra.version = formatVersion(v);
      else delete extra.version;
    }
    if (permissions !== undefined) {
      const known = parsePermissions(permissions).known;
      if (known.length) extra.permissions = known;
      else delete extra.permissions;
    }
    if (requires !== undefined) {
      const clean = requires === null ? null : cleanRequires(requires);
      if (clean) extra.requires = clean;
      else delete extra.requires;
    }
    const text = renderSkill({ name: slug, description: desc, whenToUse: when, extra, body: steps });

    if (renaming && this._historyDir) this._moveHistory(from, slug);
    if (oldText !== null && oldText !== text) this._keep(slug, oldText);
    writeAtomic(file, text);
    require('../injection-scan').scanAndLog('skill_write', `${desc}\n${when}\n${steps}`, { path: `skills/${slug}` });
    return { ok: true, skill: this._load(dir, slug) };
  }

  _moveHistory(from, to) {
    try {
      const a = this._historyFolder(from);
      const b = this._historyFolder(to);
      if (!fs.existsSync(a)) return;
      if (a.toLowerCase() !== b.toLowerCase()) fs.rmSync(b, { recursive: true, force: true });
      renameVia(a, b);
    } catch (err) {
      this._log('warn', `[Skills] Earlier versions of ${from} could not follow the new name: ${err.message}`);
    }
  }

  _skillFolder(name) {
    if (!plainChild(name)) return null;
    const folder = path.join(this.skillsDir(), name);
    return isRegularFile(path.join(folder, SKILL_FILE)) ? folder : null;
  }

  setEnabled(name, enabled) {
    const folder = this._skillFolder(name);
    if (!folder) return { ok: false, error: NOT_FOUND };
    fs.writeFileSync(path.join(folder, STATE_FILE), JSON.stringify({ enabled: enabled !== false }));
    return { ok: true };
  }

  async remove(name) {
    if (!plainChild(name)) return { ok: false, error: NOT_FOUND };
    const folder = path.join(this.skillsDir(), name);
    if (!fs.existsSync(folder)) return { ok: false, error: NOT_FOUND };
    if (this._trash) await this._trash(folder);
    else fs.rmSync(folder, { recursive: true, force: true });
    return { ok: true };
  }

  markOrigin(name, { url = '', sha256 = '', installedAt = Date.now() } = {}) {
    const folder = this._skillFolder(name);
    if (!folder) return { ok: false, error: NOT_FOUND };
    try {
      const mark = { kind: 'web', url: String(url).slice(0, 500), sha256: String(sha256).slice(0, 64), installedAt };
      writeAtomic(path.join(folder, ORIGIN_FILE), JSON.stringify(mark) + '\n');
      return { ok: true };
    } catch (err) {
      return { ok: false, error: `Where the skill came from could not be saved: ${err.message}` };
    }
  }

  // --- the brain's plugin folder ---------------------------------------------------------------

  ensurePlugin() {
    if (!this.pluginDir) return null;
    try {
      const manifestDir = path.join(this.pluginDir, '.claude-plugin');
      fs.mkdirSync(manifestDir, { recursive: true });
      const manifestFile = path.join(manifestDir, 'plugin.json');
      const manifest = JSON.stringify({ name: PLUGIN_NAME, description: PLUGIN_DESCRIPTION }, null, 2) + '\n';
      let current = null;
      try { current = fs.readFileSync(manifestFile, 'utf8'); } catch { current = null; }
      if (current !== manifest) writeAtomic(manifestFile, manifest);

      const link = path.join(this.pluginDir, 'skills');
      const target = this.skillsDir();
      let st = null;
      try { st = fs.lstatSync(link); } catch { st = null; }
      if (st && !st.isSymbolicLink()) {
        this._log('warn', `[Skills] ${link} is a real folder, not a junction — skills are off`);
        return null;
      }
      if (st) {
        const pointsAt = path.resolve(this.pluginDir, fs.readlinkSync(link));
        if (sameFolder(pointsAt, target)) return this.pluginDir;
        fs.unlinkSync(link);
      }
      fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
      return this.pluginDir;
    } catch (err) {
      this._log('warn', `[Skills] plugin folder could not be created: ${err.message}`);
      return null;
    }
  }

  forEngine() {
    const usable = this.list().filter((s) => s.usable);
    const plugin = this.ensurePlugin();
    if (!plugin) return null;
    const version = crypto.createHash('sha1')
      .update(usable.map((s) => `${s.name}:${s.modifiedAt}:${s.size}`).join('|'))
      .digest('hex')
      .slice(0, 16);
    const permissions = {};
    for (const s of usable) permissions[s.name] = s.permissions;
    return { plugin, dir: this.skillsDir(), names: usable.map((s) => s.name), version, permissions };
  }
}

function sameFolder(a, b) {
  const tidy = (p) => path.resolve(String(p).replace(/^\\\\\?\\/, '')).replace(/[\\/]+$/, '');
  const foldCase = process.platform === 'win32';
  const x = tidy(a);
  const y = tidy(b);
  return foldCase ? x.toLowerCase() === y.toLowerCase() : x === y;
}

module.exports = {
  SkillsLibrary,
  programOnPath,
  slugify,
  isValidName,
  splitSkill,
  legacyFields,
  renderSkill,
  PLUGIN_NAME,
  SKILL_FILE,
  ORIGIN_FILE,
  MAX_DESCRIPTION_CHARS,
  MAX_WHEN_CHARS,
  MAX_NAME_CHARS,
  PERMISSIONS,
  CONFIRM_PERMISSIONS,
  DEFAULT_VERSION,
  permissionsFor,
  parsePermissions,
  parseManifest,
  parseVersion,
  compareVersions,
  checkManifestInput,
  cleanRequires,
  describePermission,
};
