'use strict';

/**
 * User ki skills — EK folder, Claude Code ke official Agent Skills format mein.
 *
 *   Documents\Jarvis Data\skills\custom\<naam>\SKILL.md    (+ skill ki apni files)
 *
 * Har skill ek folder hai, aur folder ka naam hi skill ka naam: Claude Code plugin
 * skills ka naam folder se leta hai, SKILL.md ke `name` se nahi (naapa, CLI 2.1.318).
 * SKILL.md ke upar YAML frontmatter (`name`, `description`, `when_to_use` …), neeche
 * hidayat. Ye wohi format hai jo Claude Code / Agent SDK khud parhta hai.
 *
 * Dono voice assistants inhein Claude ke official raaste se use karte hain:
 *
 *   New + Classic ka Claude dimagh   jarvis-voice (Claude Agent SDK) ko `forEngine()`
 *                                    milta hai: ek plugin folder (app ke data mein) jis
 *                                    mein sirf `.claude-plugin/plugin.json` aur `skills/`
 *                                    — user ke folder ka junction (kuch copy nahi hota).
 *                                    SDK `plugins` + `skills` (sirf chalu) se uthata hai;
 *                                    model ko naam + description dikhte hain aur zaroorat
 *                                    par Skill tool poori SKILL.md kholta hai.
 *   Classic ki awaaz (Gemini Live)   wohi fehrist prompt mein, aur `load_skill` wohi
 *                                    SKILL.md parhta hai (skills-handlers.js).
 *
 * Model ko sirf wo skill di jati hai jo Claude Code waqai load kar sake (`usable`):
 * frontmatter saaf YAML ho, description ho, aur aisi koi setting na ho jo Jarvis ke
 * pehre se bahar kaam kare (apne hooks, apna model …). Jo na chal sake us par saaf
 * wajah (`problems`) — chup chaap gayab nahi.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
// js-yaml loads on first use: this file is required at start-up, a skill is read later.
const yaml = {
  load: (...args) => require('js-yaml').load(...args),
  dump: (...args) => require('js-yaml').dump(...args),
};

const SKILL_FILE = 'SKILL.md';
const STATE_FILE = '.state.json';
// Plan R14: where a skill came from, written by the installer (install.js). Only `kind: 'web'` today.
// The engine reads it too: opening a skill that has it taints the turn (agent_gate.py `_skill_opened`).
// Saving the skill in the editor keeps it: a web skill the user edits is still from the web.
const ORIGIN_FILE = '.source.json';
// Plugin ka naam: model ko skill "jarvis:weekly-report" dikhti hai. Engine yehi naam
// plugin.json se parhta hai (jarvis-voice config.py `_parse_skills`).
const PLUGIN_NAME = 'jarvis';
// Agent Skills ka naam: chhote harf, adad, beech mein hyphen; 64 tak.
const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_NAME_CHARS = 64;
// Agent Skills: description 1,024 tak. Claude Code fehrist mein description +
// when_to_use ko 1,536 par kaat-ta hai.
const MAX_DESCRIPTION_CHARS = 1024;
const MAX_WHEN_CHARS = 500;
const MAX_BODY_CHARS = 200000;
const MAX_SKILL_BYTES = 512 * 1024;
const MAX_FILES_LISTED = 50;
// Pichle Jarvis UI ki likhi SKILL.md mein sirf yehi keys hoti thin (har ek ek line, bina quotes).
const LEGACY_KEYS = new Set(['name', 'description', 'author', 'version', 'tags']);
const OWN_KEYS = new Set(['name', 'description', 'when_to_use']);

// Claude Code ki wo settings jo skill ko Jarvis ke pehre / user ki settings se bahar le jati hain.
// Aisi skill model ko nahi di jati (fehrist se hi bahar = kabhi chalti nahi); user ko saaf wajah.
// Skills card mein khol kar save karne se ye settings hat jati hain (`save`).
const BLOCKED_KEYS = [
  ['hooks', 'It runs its own commands (hooks), which Jarvis does not allow. Open it and save to remove them.'],
  ['model', 'It picks its own AI model instead of your voice settings. Open it and save to remove that line.'],
  ['effort', 'It sets its own thinking level instead of your voice settings. Open it and save to remove that line.'],
  ['context', 'It asks to run in a separate helper, which Jarvis does not do. Open it and save to remove that line.'],
  ['agent', 'It asks for a separate helper agent, which Jarvis does not do. Open it and save to remove that line.'],
];
const MANUAL_ONLY_KEY = 'disable-model-invocation';

const FRONTMATTER = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

// ── Skill manifest (F1): `version`, `permissions`, `requires` in the front matter ──
// All three are optional. A skill without `permissions` has "not declared" (empty list).
// `none`: declared, but the skill needs no tools (the engine then allows only harmless ones).
// Next to other words it is dropped: the other words win.
const PERMISSIONS = ['read_files', 'write_files', 'shell', 'web', 'screen', 'memory', 'messages', 'devices', 'none'];
const PERMISSION_SET = new Set(PERMISSIONS);
// A skill that declares one of these is shown as needing confirmation.
// `devices`: a skill may switch pins on a board on USB (each switch is still asked on screen).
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
const DEFAULT_VERSION = '0.0.0';
// Plan D4: earlier versions of a skill. "<stamp>.md" can be undone to; "<stamp>.undone.md" is
// what an undo replaced, kept so nothing is lost. The newest MAX_VERSIONS of each are kept.
const MAX_VERSIONS = 10;
const UNDONE_SUFFIX = '.undone.md';
const VERSION_FILE = /^\d{8}T\d{9}Z-\d{3}\.md$/;
const PLATFORM_ALIASES = {
  win32: 'win32', windows: 'win32', win: 'win32',
  darwin: 'darwin', mac: 'darwin', macos: 'darwin', osx: 'darwin',
  linux: 'linux',
};
const PLATFORM_NAMES = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' };
const SEMVER = /^v?(\d{1,9})(?:\.(\d{1,9}))?(?:\.(\d{1,9}))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/** "1", "1.2", "v1.2.3-beta" → { major, minor, patch, pre } ; anything else → null. */
function parseVersion(text) {
  const match = String(text == null ? '' : text).trim().match(SEMVER);
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2] || 0), patch: Number(match[3] || 0), pre: match[4] || '' };
}

function formatVersion(v) {
  return `${v.major}.${v.minor}.${v.patch}${v.pre ? `-${v.pre}` : ''}`;
}

/** -1 / 0 / 1. A pre-release sorts before its release (1.0.0-beta < 1.0.0). */
function compareVersions(a, b) {
  const x = typeof a === 'string' ? parseVersion(a) : a;
  const y = typeof b === 'string' ? parseVersion(b) : b;
  if (!x || !y) return 0;
  for (const key of ['major', 'minor', 'patch']) {
    if (x[key] !== y[key]) return x[key] < y[key] ? -1 : 1;
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

/**
 * `permissions` as written (list, or "web, memory" text) → { known, unknown, invalid }.
 * `known` is in the fixed vocabulary order, without repeats.
 */
function parsePermissions(raw) {
  if (raw === undefined || raw === null || raw === '') return { known: [], unknown: [], invalid: false };
  let items;
  if (Array.isArray(raw)) items = raw;
  else if (typeof raw === 'string') items = raw.split(/[,\s]+/);
  else return { known: [], unknown: [], invalid: true };
  const seen = new Set();
  const unknown = [];
  let invalid = false;
  for (const item of items) {
    if (typeof item !== 'string') { invalid = true; continue; }
    const value = item.trim().toLowerCase();
    if (!value) continue;
    if (PERMISSION_SET.has(value)) seen.add(value);
    else if (!unknown.includes(item.trim())) unknown.push(item.trim());
  }
  if (seen.size > 1) seen.delete('none');
  return { known: PERMISSIONS.filter((p) => seen.has(p)), unknown, invalid };
}

/**
 * Pure: what a skill may do, for the app now and the engine later.
 * Takes a skill object from `list()` / `read()` or a raw front matter object.
 * `declared: false` means the skill did not say (old skills): the caller decides.
 */
function permissionsFor(skill) {
  const source = skill && typeof skill === 'object' ? skill : {};
  const parsed = parsePermissions(source.permissions);
  return {
    declared: parsed.known.length > 0,
    permissions: parsed.known,
    unknown: parsed.unknown,
    needsConfirmation: parsed.known.some((p) => CONFIRM_PERMISSIONS.has(p)),
  };
}

function platformList(raw) {
  if (raw === undefined || raw === null || raw === '') return { platforms: [], unknown: [], invalid: false };
  const items = Array.isArray(raw) ? raw : (typeof raw === 'string' ? raw.split(/[,\s]+/) : null);
  if (!items) return { platforms: [], unknown: [], invalid: true };
  const platforms = [];
  const unknown = [];
  let invalid = false;
  for (const item of items) {
    if (typeof item !== 'string') { invalid = true; continue; }
    const value = item.trim().toLowerCase();
    if (!value) continue;
    const mapped = PLATFORM_ALIASES[value];
    if (mapped) { if (!platforms.includes(mapped)) platforms.push(mapped); } else unknown.push(item.trim());
  }
  return { platforms, unknown, invalid };
}

/**
 * Front matter → manifest fields + problems (skill not usable) + warnings (shown, not blocking).
 * @param {object} data       parsed front matter
 * @param {object} env        { appVersion, platform }
 */
const REQUIRE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;

/** A list of program or key names from `requires.programs` / `requires.keys`. */
function nameList(raw) {
  if (raw === undefined || raw === null || raw === '') return { names: [], invalid: false };
  const items = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : null;
  if (!items) return { names: [], invalid: true };
  const names = [];
  for (const item of items) {
    const name = typeof item === 'string' ? item.trim() : '';
    if (!REQUIRE_NAME_RE.test(name)) return { names: [], invalid: true };
    if (!names.includes(name)) names.push(name);
  }
  return { names, invalid: false };
}

/** Is a program on PATH? Windows adds PATHEXT endings; elsewhere the name must be executable. */
function programOnPath(name, env = process.env) {
  const dirs = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  const exts = env.PATHEXT ? ['', ...String(env.PATHEXT).split(';').filter(Boolean)] : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      try {
        const file = path.join(dir, name + ext);
        const st = fs.statSync(file);
        if (st.isFile()) {
          if (env.PATHEXT) return true;
          fs.accessSync(file, fs.constants.X_OK);
          return true;
        }
      } catch { /* next */ }
    }
  }
  return false;
}

function parseManifest(data, { appVersion, platform, hasProgram, hasKey } = {}) {
  const front = data && typeof data === 'object' ? data : {};
  const problems = [];
  const warnings = [];

  // version: old Jarvis builds wrote `version: 1.0`, so a bad one is a warning, not a block.
  let version = DEFAULT_VERSION;
  const rawVersion = front.version;
  if (rawVersion !== undefined && rawVersion !== null && rawVersion !== '') {
    const parsed = typeof rawVersion === 'string' || typeof rawVersion === 'number' ? parseVersion(rawVersion) : null;
    if (parsed) version = formatVersion(parsed);
    else warnings.push(`Its version "${clip(scalar(rawVersion) || typeof rawVersion, 40)}" is not like 1.2.0, so it counts as ${DEFAULT_VERSION}.`);
  }

  const perms = parsePermissions(front.permissions);
  if (perms.invalid) {
    problems.push(`Its permissions must be a list of words from: ${PERMISSIONS.join(', ')}. Fix the permissions line in SKILL.md.`);
  }
  if (perms.unknown.length) {
    const names = perms.unknown.map((p) => `"${clip(p, 40)}"`).join(', ');
    problems.push(`It asks for a permission Jarvis does not know (${names}). Allowed: ${PERMISSIONS.join(', ')}. Fix the permissions line in SKILL.md.`);
  }

  const requires = { app: '', platforms: [] };
  const rawRequires = front.requires;
  if (rawRequires !== undefined && rawRequires !== null) {
    if (typeof rawRequires !== 'object' || Array.isArray(rawRequires)) {
      problems.push('Its "requires" setting must have an app version, platforms, programs and/or keys. Fix it in SKILL.md.');
    } else {
      const rawApp = rawRequires.app;
      if (rawApp !== undefined && rawApp !== null && rawApp !== '') {
        const text = scalar(rawApp).replace(/^>=\s*/, '');
        const needed = parseVersion(text);
        if (!needed) {
          problems.push(`It needs Jarvis "${clip(scalar(rawApp), 40)}", which is not a version like 1.2.0. Fix it in SKILL.md.`);
        } else {
          requires.app = formatVersion(needed);
          if (appVersion && parseVersion(appVersion) && compareVersions(appVersion, needed) < 0) {
            problems.push(`It needs Jarvis ${requires.app} or newer (this is ${appVersion}). Update Jarvis to use it.`);
          }
        }
      }
      const plat = platformList(rawRequires.platforms !== undefined ? rawRequires.platforms : rawRequires.platform);
      requires.platforms = plat.platforms;
      if (plat.invalid || plat.unknown.length) {
        const names = plat.unknown.map((p) => `"${clip(p, 30)}"`).join(', ');
        problems.push(`Its platform list has something Jarvis does not know${names ? ` (${names})` : ''}. Use windows, macos or linux.`);
      } else if (plat.platforms.length && platform && !plat.platforms.includes(platform)) {
        const wanted = plat.platforms.map((p) => PLATFORM_NAMES[p]).join(', ');
        problems.push(`It only works on ${wanted}, and this computer runs ${PLATFORM_NAMES[platform] || platform}.`);
      }
      const progs = nameList(rawRequires.programs);
      const keys = nameList(rawRequires.keys);
      if (progs.invalid) problems.push('Its "programs" list must be program names like git or ffmpeg. Fix it in SKILL.md.');
      if (keys.invalid) problems.push('Its "keys" list must be names like OPENAI_API_KEY. Fix it in SKILL.md.');
      if (progs.names.length) requires.programs = progs.names;
      if (keys.names.length) requires.keys = keys.names;
      const missingProgs = typeof hasProgram === 'function' ? progs.names.filter((n) => !hasProgram(n)) : [];
      if (missingProgs.length) {
        problems.push(`It needs ${missingProgs.join(', ')}, which is not installed on this computer. Install it, then reopen Skills.`);
      }
      const missingKeys = typeof hasKey === 'function' ? keys.names.filter((n) => !hasKey(n)) : [];
      if (missingKeys.length) {
        problems.push(`It needs the key ${missingKeys.join(', ')}, which is not set. Add it, then reopen Skills.`);
      }
    }
  }

  return {
    version,
    permissions: perms.known,
    permissionsDeclared: perms.known.length > 0,
    needsConfirmation: perms.known.some((p) => CONFIRM_PERMISSIONS.has(p)),
    requires,
    problems,
    warnings,
  };
}

/** "shell" → "run commands on this PC (shell)" for the save dialog. */
function describePermission(name) {
  return PERMISSION_LABELS[name] ? `${PERMISSION_LABELS[name]} (${name})` : name;
}

function defaultAppVersion() {
  try {
    return require('../../../package.json').version || '';
  } catch {
    return '';
  }
}

function clip(text, limit) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length <= limit ? value : `${value.slice(0, limit - 1).trimEnd()}…`;
}

/** Koi bhi naam → Agent Skills ka naam ("Write Weekly Report" → "write-weekly-report"). */
function slugify(text) {
  return String(text || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_NAME_CHARS)
    .replace(/-+$/g, '');
}

function isValidName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= MAX_NAME_CHARS && NAME_RE.test(name);
}

/** Folder ka seedha bachcha (koi `..`, slash ya chhupa naam nahi) — raasta bahar na nikle. */
function isChildName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 255
    && path.basename(name) === name && name !== '.' && name !== '..' && !name.startsWith('.')
    && !/[\\/\0]/.test(name);
}

function scalar(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

/** SKILL.md → { block, body, data, error }. `error: 'missing'` = frontmatter hi nahi. */
function splitSkill(raw) {
  const text = String(raw || '').replace(/^﻿/, '');
  const match = text.match(FRONTMATTER);
  if (!match) return { block: null, body: text, data: null, error: 'missing' };
  const body = text.slice(match[0].length);
  try {
    const data = yaml.load(match[1]);
    if (data === null || data === undefined) return { block: match[1], body, data: {}, error: null };
    if (typeof data !== 'object' || Array.isArray(data)) {
      return { block: match[1], body, data: null, error: 'it is not a list of "key: value" settings' };
    }
    return { block: match[1], body, data, error: null };
  } catch (err) {
    return { block: match[1], body, data: null, error: String((err && (err.reason || err.message)) || err) };
  }
}

/**
 * Pichle Jarvis UI ki frontmatter, usi ke purane tareeqe se (har line `key: value`).
 * Wo UI description bina quotes ke likhta tha — ":" ya "#" wali description saaf
 * YAML nahi rehti, aur Claude Code aisi skill chup chaap chhor deta hai (naapa,
 * CLI 2.1.318). Sirf tab jab block poora usi shakl ka ho; warna null.
 */
function legacyFields(block) {
  if (typeof block !== 'string') return null;
  const out = {};
  for (const line of block.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const colon = line.indexOf(':');
    if (colon <= 0 || /^\s/.test(line)) return null;
    const key = line.slice(0, colon).trim();
    if (!LEGACY_KEYS.has(key) || Object.prototype.hasOwnProperty.call(out, key)) return null;
    let value = line.slice(colon + 1).trim();
    if (key === 'tags') {
      const inner = value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value;
      out.tags = inner.split(',').map((item) => item.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
      continue;
    }
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return Object.prototype.hasOwnProperty.call(out, 'description') ? out : null;
}

/** Saaf SKILL.md: Jarvis ki teen keys pehle, baqi user ki keys jaisi thin. */
function renderSkill({ name, description, whenToUse, extra, body }) {
  const data = { name, description };
  if (whenToUse) data.when_to_use = whenToUse;
  for (const [key, value] of Object.entries(extra || {})) {
    if (!OWN_KEYS.has(key) && value !== undefined) data[key] = value;
  }
  const front = yaml.dump(data, { lineWidth: -1, noRefs: true, quotingType: '"' }).trimEnd();
  const text = String(body || '').replace(/\r\n/g, '\n').replace(/^\n+/, '').replace(/\s+$/, '');
  return `---\n${front}\n---\n\n${text}\n`;
}

/** Aadhi likhi file kabhi na parhi jaye (Claude Code / doosri window): pehle temp, phir rename. */
function writeAtomic(file, content) {
  const temp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(temp, content, 'utf8');
  try {
    fs.renameSync(temp, file);
  } catch (err) {
    try { fs.unlinkSync(temp); } catch { /* temp pehle hi gayab */ }
    throw err;
  }
}

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

function samePath(a, b) {
  const norm = (value) => path.resolve(String(value || '').replace(/^\\\\\?\\/, '')).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
}

/** Save-time checks for the manifest fields the editor may send. Returns an error string or ''. */
function checkManifestInput({ version, permissions, requires } = {}) {
  if (version !== undefined && version !== null && version !== '') {
    if (typeof version !== 'string' || !parseVersion(version)) return 'The version must look like 1.2.0.';
  }
  if (permissions !== undefined && permissions !== null) {
    const parsed = parsePermissions(permissions);
    if (parsed.invalid) return `Permissions must be a list of: ${PERMISSIONS.join(', ')}.`;
    if (parsed.unknown.length) return `Unknown permission: ${parsed.unknown.join(', ')}. Use: ${PERMISSIONS.join(', ')}.`;
  }
  if (requires !== undefined && requires !== null) {
    if (typeof requires !== 'object' || Array.isArray(requires)) return '"Requires" must have an app version and/or platforms.';
    const app = requires.app;
    if (app !== undefined && app !== null && app !== '' && (typeof app !== 'string' || !parseVersion(app.replace(/^>=\s*/, '')))) {
      return 'The minimum Jarvis version must look like 1.2.0.';
    }
    const plat = platformList(requires.platforms);
    if (plat.invalid || plat.unknown.length) return 'Platforms must be windows, macos or linux.';
    if (nameList(requires.programs).invalid) return 'Programs must be names like git or ffmpeg.';
    if (nameList(requires.keys).invalid) return 'Keys must be names like OPENAI_API_KEY.';
  }
  return '';
}

/** Validated `requires` → what goes into SKILL.md, or null when it says nothing. */
function cleanRequires(requires) {
  if (!requires || typeof requires !== 'object') return null;
  const out = {};
  const app = typeof requires.app === 'string' ? parseVersion(requires.app.replace(/^>=\s*/, '')) : null;
  if (app) out.app = formatVersion(app);
  const platforms = platformList(requires.platforms).platforms;
  if (platforms.length) out.platforms = platforms;
  const programs = nameList(requires.programs).names;
  if (programs.length) out.programs = programs;
  const keys = nameList(requires.keys).names;
  if (keys.length) out.keys = keys;
  return Object.keys(out).length ? out : null;
}

/** programOnPath with a one-minute memory, so listing skills does not walk PATH every time. */
function cachedProgramCheck() {
  const seen = new Map();
  return (name) => {
    const hit = seen.get(name);
    if (hit && Date.now() - hit.at < 60_000) return hit.ok;
    const ok = programOnPath(name);
    seen.set(name, { ok, at: Date.now() });
    return ok;
  };
}

class SkillsLibrary {
  /**
   * @param {object} options
   * @param {() => string} options.skillsDir  user ka skills folder (Documents\Jarvis Data\skills\custom)
   * @param {string} options.pluginDir        app ka plugin folder (Claude Code `plugins` ka raasta)
   * @param {(file: string) => Promise<void>} [options.trash]  delete = Recycle Bin (Electron shell.trashItem)
   * @param {(level: string, message: string) => void} [options.log]
   * @param {string} [options.appVersion]  Jarvis version for `requires.app` (default: package.json)
   * @param {string} [options.platform]    for `requires.platforms` (default: process.platform)
   * @param {() => string} [options.historyDir]  where earlier versions of a skill are kept (plan D4).
   *   Left out = no history. Outside the skills folder, so the brain never reads an old version.
   */
  constructor({ skillsDir, pluginDir, trash, log, appVersion, platform, hasProgram, hasKey, historyDir } = {}) {
    if (typeof skillsDir !== 'function') throw new TypeError('skillsDir: a function is required');
    this._skillsDir = skillsDir;
    this._historyDir = typeof historyDir === 'function' ? historyDir : null;
    this.pluginDir = pluginDir;
    this._trash = trash || null;
    this._log = log || (() => {});
    this.appVersion = typeof appVersion === 'string' ? appVersion : defaultAppVersion();
    this.platform = platform || process.platform;
    this._hasProgram = typeof hasProgram === 'function' ? hasProgram : cachedProgramCheck();
    this._hasKey = typeof hasKey === 'function' ? hasKey : (name) => Boolean(process.env[name]);
  }

  skillsDir() {
    const dir = this._skillsDir();
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  // ── Parhna ──────────────────────────────────────────────────────────────

  /** Har skill (purani shakl wali pehle theek ho kar), naam ki tarteeb se. */
  list() {
    const root = this.skillsDir();
    this._migrate(root);
    let entries = [];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch (err) {
      this._log('warn', `[Skills] Folder could not be read: ${err.message}`);
      return [];
    }
    const skills = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const skill = this._load(root, entry.name);
      if (skill) skills.push(skill);
    }
    return skills.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Ek skill poori: fehrist wali maloomat + hidayat + folder ki doosri files. null = nahi mili. */
  read(name) {
    if (!isChildName(name)) return null;
    const root = this.skillsDir();
    const skill = this._load(root, name);
    if (!skill) return null;
    const raw = skill.size > MAX_SKILL_BYTES ? '' : (readText(skill.filePath) || '');
    const parts = splitSkill(raw);
    return {
      ...skill,
      body: parts.body.replace(/^(\r?\n)+/, ''),
      files: this._files(path.join(root, name)),
      folderPath: path.join(root, name),
    };
  }

  _load(root, folder) {
    const folderPath = path.join(root, folder);
    const file = path.join(folderPath, SKILL_FILE);
    let stat;
    try {
      stat = fs.statSync(file);
      if (!stat.isFile()) return null;
    } catch {
      return null;
    }
    const problems = [];
    if (!isValidName(folder)) {
      problems.push('Its name must be lowercase letters, numbers and hyphens (up to 64), like weekly-report. Open it and save to fix the name.');
    }
    let parts = { block: null, body: '', data: null, error: null };
    if (stat.size > MAX_SKILL_BYTES) {
      problems.push('SKILL.md is over 512 KB. Move long reference material into separate files in the skill folder.');
    } else {
      parts = splitSkill(readText(file) || '');
      if (parts.error === 'missing') {
        problems.push('SKILL.md needs a settings block at the top (between two --- lines) with a name and a description. Open it and save to add one.');
      } else if (parts.error) {
        problems.push(`The settings block at the top of SKILL.md could not be read (${clip(parts.error, 140)}). Open it and save to rewrite it.`);
      }
    }
    const data = parts.data || {};
    const description = scalar(data.description);
    const whenToUse = scalar(data.when_to_use);
    if (!parts.error && stat.size <= MAX_SKILL_BYTES) {
      if (!description) problems.push('Add a description, so the assistant knows when to use it.');
      if (!parts.body.trim()) problems.push('Add instructions: the steps the assistant should follow.');
    }
    for (const [key, why] of BLOCKED_KEYS) {
      if (Object.prototype.hasOwnProperty.call(data, key)) problems.push(why);
    }
    if (data[MANUAL_ONLY_KEY] === true) {
      problems.push('It is set to manual only, so the assistant never picks it. Open it and save to turn that off.');
    }
    const manifest = parseManifest(data, {
        appVersion: this.appVersion, platform: this.platform, hasProgram: this._hasProgram, hasKey: this._hasKey,
      });
    problems.push(...manifest.problems);
    const enabled = this._enabled(folderPath);
    return {
      name: folder,
      // Plan D4: an earlier version is kept, so the change can be undone.
      hasPrevious: this._history(folder).length > 0,
      description,
      whenToUse,
      enabled,
      usable: enabled && problems.length === 0,
      problems,
      // Manifest (F1). permissions [] = not declared.
      version: manifest.version,
      permissions: manifest.permissions,
      permissionsDeclared: manifest.permissionsDeclared,
      needsConfirmation: manifest.needsConfirmation,
      requires: manifest.requires,
      warnings: manifest.warnings,
      // Plan R14: { kind: 'web', url, installedAt } for a skill installed from the web, else null.
      origin: this._origin(folderPath),
      // Purane renderer code ke liye (folderName = skill ka naam).
      folderName: folder,
      filePath: file,
      modifiedAt: Math.round(stat.mtimeMs),
      size: stat.size,
    };
  }

  _enabled(folderPath) {
    const raw = readText(path.join(folderPath, STATE_FILE));
    if (raw === null) return true;
    try {
      return JSON.parse(raw).enabled !== false;
    } catch {
      return true;
    }
  }

  /** Plan R14: the origin marker, cleaned. A marker that cannot be read still counts as from the web. */
  _origin(folderPath) {
    const raw = readText(path.join(folderPath, ORIGIN_FILE));
    if (raw === null) return null;
    let data = null;
    try { data = JSON.parse(raw); } catch { data = null; }
    const url = data && typeof data.url === 'string' && /^https:\/\//i.test(data.url) ? data.url.slice(0, 500) : '';
    const installedAt = data && Number.isFinite(Number(data.installedAt)) ? Number(data.installedAt) : 0;
    return { kind: 'web', url, installedAt };
  }

  /** Plan R14: mark a skill as installed from the web (install.js, after the user said yes). */
  markOrigin(name, { url = '', sha256 = '', installedAt = Date.now() } = {}) {
    if (!isChildName(name)) return { ok: false, error: 'That skill could not be found.' };
    const folderPath = path.join(this.skillsDir(), name);
    if (!fs.existsSync(path.join(folderPath, SKILL_FILE))) return { ok: false, error: 'That skill could not be found.' };
    try {
      writeAtomic(path.join(folderPath, ORIGIN_FILE), `${JSON.stringify({ kind: 'web', url: String(url).slice(0, 500), sha256: String(sha256).slice(0, 64), installedAt })}\n`);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: `Where the skill came from could not be saved: ${err.message}` };
    }
  }

  /** Skill ke folder ki doosri files (model zaroorat par Read karta hai), chhota sa naqsha. */
  _files(folderPath) {
    const out = [];
    const walk = (dir, prefix, depth) => {
      if (depth > 3 || out.length >= MAX_FILES_LISTED) return;
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (out.length >= MAX_FILES_LISTED) return;
        if (entry.name.startsWith('.')) continue;
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walk(path.join(dir, entry.name), rel, depth + 1);
        else if (entry.isFile() && rel !== SKILL_FILE) out.push(rel);
      }
    };
    walk(folderPath, '', 0);
    return out;
  }

  // ── Purani shakl → official shakl (ek dafa, khud) ───────────────────────

  /**
   * Pichle Jarvis builds ki skills ko Claude Code ke qabil banana:
   *   1. folder ke bahar padi `.md` file → apna folder + SKILL.md (Claude Code sirf folder parhta hai)
   *   2. ghalat folder ka naam ("My Skill") → saaf naam ("my-skill")
   *   3. purani UI ki frontmatter (bina quotes) → saaf YAML, wohi alfaaz
   * Kuch bhi mitaya nahi jata; jahan naya naam pehle se ho wahan kuch nahi hota.
   */
  _migrate(root) {
    let entries = [];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      try {
        if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) this._adoptLoose(root, entry.name);
      } catch (err) {
        this._log('warn', `[Skills] could not move ${entry.name} into a folder: ${err.message}`);
      }
    }
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      let folder = entry.name;
      try {
        if (!fs.existsSync(path.join(root, folder, SKILL_FILE))) continue;
        if (!isValidName(folder)) folder = this._fixFolderName(root, folder) || folder;
        this._repairLegacy(path.join(root, folder, SKILL_FILE), folder);
      } catch (err) {
        this._log('warn', `[Skills] ${folder} could not be repaired: ${err.message}`);
      }
    }
  }

  _adoptLoose(root, fileName) {
    const loose = path.join(root, fileName);
    const raw = readText(loose);
    if (raw === null) return;
    const parts = splitSkill(raw);
    const base = fileName.slice(0, -3);
    const named = scalar(parts.data && parts.data.name) || scalar(legacyFields(parts.block)?.name);
    const slug = slugify(named) || slugify(base);
    if (!isValidName(slug) || fs.existsSync(path.join(root, slug))) return;
    if (parts.error === 'missing') return; // frontmatter hi nahi: pehle bhi skill nahi thi
    fs.mkdirSync(path.join(root, slug));
    fs.renameSync(loose, path.join(root, slug, SKILL_FILE));
    // Purani on/off haalat (skills\.states\core-<naam>.json) skill ke saath.
    const oldState = path.join(root, '..', '.states', `core-${base}.json`);
    const state = readText(oldState);
    if (state !== null) {
      try {
        const enabled = JSON.parse(state).enabled !== false;
        fs.writeFileSync(path.join(root, slug, STATE_FILE), JSON.stringify({ enabled }), 'utf8');
        fs.unlinkSync(oldState);
      } catch { /* haalat na mili to skill chalu (default) */ }
    }
    this._log('info', `[Skills] ${fileName} → ${slug}/${SKILL_FILE}`);
  }

  _fixFolderName(root, folder) {
    const parts = splitSkill(readText(path.join(root, folder, SKILL_FILE)) || '');
    const slug = slugify(folder) || slugify(scalar(parts.data && parts.data.name));
    if (!isValidName(slug) || slug === folder) return null;
    const target = path.join(root, slug);
    if (folder.toLowerCase() === slug) {
      // Sirf harfon ka chhota / bara (Windows par wohi folder): do qadam mein.
      const temp = path.join(root, `${slug}.rename-${crypto.randomBytes(3).toString('hex')}`);
      fs.renameSync(path.join(root, folder), temp);
      fs.renameSync(temp, target);
    } else {
      if (fs.existsSync(target)) return null;
      fs.renameSync(path.join(root, folder), target);
    }
    this._log('info', `[Skills] folder "${folder}" → "${slug}"`);
    return slug;
  }

  _repairLegacy(file, folder) {
    const raw = readText(file);
    if (raw === null || raw.length > MAX_SKILL_BYTES) return;
    const parts = splitSkill(raw);
    const legacy = legacyFields(parts.block);
    if (!legacy) return;
    const strict = parts.data || {};
    const nameDiffers = scalar(strict.name) !== folder;
    const broken = Boolean(parts.error) || scalar(strict.description) !== legacy.description;
    if (!broken && !nameDiffers) return;
    const { name: _name, description, ...extra } = legacy;
    writeAtomic(file, renderSkill({ name: folder, description, extra, body: parts.body }));
    this._log('info', `[Skills] ${folder}: frontmatter rewritten as clean YAML (Claude Code compatible)`);
  }

  // ── Likhna ──────────────────────────────────────────────────────────────

  /**
   * Nayi skill ya purani mein tabdeeli. `originalName` = jis skill ko khola tha (naam
   * badla to folder bhi). User ki doosri frontmatter keys (license, metadata …) jaisi thin.
   * @returns {{ok: true, skill: object} | {ok: false, error: string}}
   */
  save({ name, description, whenToUse, body, originalName, version, permissions, requires } = {}) {
    const slug = slugify(name);
    if (!isValidName(slug)) return { ok: false, error: 'Give the skill a name with letters or numbers, like weekly-report.' };
    const desc = String(description || '').trim();
    if (!desc) return { ok: false, error: 'Add a description, so the assistant knows when to use it.' };
    if (desc.length > MAX_DESCRIPTION_CHARS) return { ok: false, error: `Keep the description under ${MAX_DESCRIPTION_CHARS} characters.` };
    const when = String(whenToUse || '').trim();
    if (when.length > MAX_WHEN_CHARS) return { ok: false, error: `Keep "When to use" under ${MAX_WHEN_CHARS} characters.` };
    const text = String(body || '');
    if (!text.trim()) return { ok: false, error: 'Add instructions: the steps the assistant should follow.' };
    if (text.length > MAX_BODY_CHARS) return { ok: false, error: 'The instructions are too long. Move reference material into separate files in the skill folder.' };
    const manifestError = checkManifestInput({ version, permissions, requires });
    if (manifestError) return { ok: false, error: manifestError };

    const root = this.skillsDir();
    const target = path.join(root, slug);
    const from = originalName ? String(originalName) : '';
    if (from && !isChildName(from)) return { ok: false, error: 'That skill could not be found.' };
    if (from && !fs.existsSync(path.join(root, from))) return { ok: false, error: 'That skill could not be found. It may have been deleted.' };
    // Plan D4: the text as it was before this save, kept as an earlier version below.
    const before = from ? readText(path.join(root, from, SKILL_FILE)) : null;

    if (from && from !== slug) {
      if (from.toLowerCase() === slug) {
        const temp = path.join(root, `${slug}.rename-${crypto.randomBytes(3).toString('hex')}`);
        fs.renameSync(path.join(root, from), temp);
        fs.renameSync(temp, target);
      } else {
        if (fs.existsSync(target)) return { ok: false, error: 'A skill with that name already exists.' };
        fs.renameSync(path.join(root, from), target);
      }
    } else if (!from && fs.existsSync(target)) {
      return { ok: false, error: 'A skill with that name already exists.' };
    }
    fs.mkdirSync(target, { recursive: true });

    const file = path.join(target, SKILL_FILE);
    const existing = splitSkill(readText(file) || '');
    const extra = { ...(existing.data || legacyFields(existing.block) || {}) };
    // Skills card mein save = Jarvis mein chalne wali skill: pehre se bahar wali settings hat jati hain.
    for (const [key] of BLOCKED_KEYS) delete extra[key];
    delete extra[MANUAL_ONLY_KEY];
    // Manifest fields: only touched when the caller sends them (undefined = keep what the file has).
    if (version !== undefined) {
      const parsed = version === null || version === '' ? null : parseVersion(version);
      if (parsed) extra.version = formatVersion(parsed); else delete extra.version;
    }
    if (permissions !== undefined) {
      const list = parsePermissions(permissions).known;
      if (list.length) extra.permissions = list; else delete extra.permissions;
    }
    if (requires !== undefined) {
      const clean = cleanRequires(requires);
      if (clean) extra.requires = clean; else delete extra.requires;
    }
    const after = renderSkill({ name: slug, description: desc, whenToUse: when, extra, body: text });
    if (from && from !== slug) this._moveHistory(from, slug);
    if (before !== null && before !== after) this._keepVersion(slug, before);
    writeAtomic(file, after);
    // Plan F4 (log-only): a skill is read into the brain's prompt; note override or exfiltration text.
    require('../injection-scan').scanAndLog('skill_write', `${desc}\n${when}\n${text}`, { path: `skills/${slug}` });
    return { ok: true, skill: this._load(root, slug) };
  }

  // ── Earlier versions (plan D4) ─────────────────────────────────────────

  _historyFolder(name) {
    if (!this._historyDir || !isChildName(name)) return null;
    return path.join(this._historyDir(), name);
  }

  /** Kept versions of one skill, newest first (file names only). Undone versions are not listed. */
  _history(name) {
    const dir = this._historyFolder(name);
    if (!dir) return [];
    try {
      return fs.readdirSync(dir).filter((f) => VERSION_FILE.test(f)).sort().reverse();
    } catch {
      return [];
    }
  }

  _keepVersion(name, text, suffix = '') {
    const dir = this._historyFolder(name);
    if (!dir) return;
    try {
      fs.mkdirSync(dir, { recursive: true });
      // Time to the millisecond plus a counter, so names sort in the order they were kept.
      const stamp = new Date().toISOString().replace(/[-:.]/g, '');
      const named = (n) => path.join(dir, `${stamp}-${String(n).padStart(3, '0')}${suffix || '.md'}`);
      let n = 0;
      while (fs.existsSync(named(n))) n += 1;
      const file = named(n);
      fs.writeFileSync(file, text, 'utf8');
      // Only the newest few of each kind are kept.
      const all = fs.readdirSync(dir).filter((f) => f.endsWith('.md'));
      for (const kind of [(f) => VERSION_FILE.test(f), (f) => f.endsWith(UNDONE_SUFFIX)]) {
        for (const old of all.filter(kind).sort().reverse().slice(MAX_VERSIONS)) {
          fs.rmSync(path.join(dir, old), { force: true });
        }
      }
    } catch (err) {
      this._log('warn', `[Skills] An earlier version of ${name} could not be kept: ${err.message}`);
    }
  }

  _moveHistory(from, to) {
    const a = this._historyFolder(from);
    const b = this._historyFolder(to);
    if (!a || !b || !fs.existsSync(a)) return;
    try {
      fs.rmSync(b, { recursive: true, force: true });
      fs.renameSync(a, b);
    } catch (err) {
      this._log('warn', `[Skills] Earlier versions of ${from} could not follow the new name: ${err.message}`);
    }
  }

  /** The newest kept version, as the editor and the save confirmation show it. null = none. */
  previous(name) {
    const [newest] = this._history(name);
    if (!newest) return null;
    const text = readText(path.join(this._historyFolder(name), newest));
    if (text === null) return null;
    const parts = splitSkill(text);
    return { file: newest, text, description: scalar((parts.data || {}).description), body: parts.body.replace(/^(\r?\n)+/, '') };
  }

  /**
   * Put the newest kept version back. The text it replaces is kept too (as "undone"),
   * so nothing is lost; a second undo goes one version further back.
   */
  undo(name) {
    if (!isChildName(name)) return { ok: false, error: 'That skill could not be found.' };
    const root = this.skillsDir();
    const file = path.join(root, name, SKILL_FILE);
    const current = readText(file);
    if (current === null) return { ok: false, error: 'That skill could not be found.' };
    const prev = this.previous(name);
    if (!prev) return { ok: false, error: 'There is no earlier version of this skill to go back to.' };
    this._keepVersion(name, current, UNDONE_SUFFIX);
    writeAtomic(file, prev.text);
    fs.rmSync(path.join(this._historyFolder(name), prev.file), { force: true });
    require('../injection-scan').scanAndLog('skill_write', prev.text, { path: `skills/${name}` });
    return { ok: true, skill: this._load(root, name) };
  }

  /** Skill on / off (model ki fehrist mein ho ya na ho). */
  setEnabled(name, enabled) {
    if (!isChildName(name)) return { ok: false, error: 'That skill could not be found.' };
    const folderPath = path.join(this.skillsDir(), name);
    if (!fs.existsSync(path.join(folderPath, SKILL_FILE))) return { ok: false, error: 'That skill could not be found.' };
    fs.writeFileSync(path.join(folderPath, STATE_FILE), JSON.stringify({ enabled: enabled !== false }), 'utf8');
    return { ok: true };
  }

  /** Skill ka folder Recycle Bin mein (wapas laya ja sake). */
  async remove(name) {
    if (!isChildName(name)) return { ok: false, error: 'That skill could not be found.' };
    const folderPath = path.join(this.skillsDir(), name);
    if (!fs.existsSync(folderPath)) return { ok: false, error: 'That skill could not be found.' };
    if (this._trash) {
      await this._trash(folderPath);
    } else {
      fs.rmSync(folderPath, { recursive: true, force: true });
    }
    return { ok: true };
  }

  // ── Claude ke dimagh ke liye (jarvis-voice) ──────────────────────────────

  /**
   * Engine ka `skills` hissa: plugin folder + chalu skills ke naam + nishan + skills
   * ka folder (dimagh user ke kehne par nayi skill wahin likhta hai — Claude Code mein
   * skill "save" karne ka official tareeqa: folder + SKILL.md).
   * Koi chalne wali skill na ho to `names` khali (Skill tool nahi milta, sirf save ka raasta).
   * null = plugin ban na saka — engine pehle jaisa.
   */
  forEngine() {
    const usable = this.list().filter((skill) => skill.usable);
    const plugin = this.ensurePlugin();
    if (!plugin) return null;
    const version = crypto.createHash('sha1')
      .update(usable.map((skill) => `${skill.name}:${skill.modifiedAt}:${skill.size}`).join('|'))
      .digest('hex')
      .slice(0, 16);
    // `permissions`: declared permissions per usable skill (extra key; the engine may ignore it).
    const permissions = {};
    for (const skill of usable) permissions[skill.name] = skill.permissions;
    return { plugin, dir: this.skillsDir(), names: usable.map((skill) => skill.name), version, permissions };
  }

  /**
   * Claude Code plugin (official layout): `.claude-plugin/plugin.json` + `skills/`
   * — user ke skills folder ka junction. Plugin folder app ka apna hai: is mein
   * kabhi hooks / MCP / agents nahi hote, sirf skills ka raasta.
   * @returns {string|null} plugin folder, ya null (ban na saka)
   */
  ensurePlugin() {
    const root = this.pluginDir;
    if (!root) return null;
    try {
      const target = this.skillsDir();
      fs.mkdirSync(path.join(root, '.claude-plugin'), { recursive: true });
      const manifestPath = path.join(root, '.claude-plugin', 'plugin.json');
      const manifest = `${JSON.stringify({ name: PLUGIN_NAME, description: 'Skills the user saved in Jarvis.' }, null, 2)}\n`;
      if (readText(manifestPath) !== manifest) writeAtomic(manifestPath, manifest);
      const link = path.join(root, 'skills');
      let stat = null;
      try { stat = fs.lstatSync(link); } catch { stat = null; }
      if (stat && !stat.isSymbolicLink()) {
        // Asli folder (junction nahi): kisi ne khud banaya — kabhi mitaya nahi jata.
        this._log('warn', `[Skills] ${link} is a real folder, not a junction — skills are off`);
        return null;
      }
      if (stat) {
        let current = '';
        try { current = fs.readlinkSync(link); } catch { current = ''; }
        if (samePath(current, target)) return root;
        // Sirf junction hatta hai — user ki skills nahi.
        try { fs.unlinkSync(link); } catch { fs.rmdirSync(link); }
      }
      fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
      return root;
    } catch (err) {
      this._log('warn', `[Skills] plugin folder could not be created: ${err.message}`);
      return null;
    }
  }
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
  // Manifest (F1)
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
