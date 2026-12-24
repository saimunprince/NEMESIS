'use strict';
// Written from docs/cleanroom/ipc-misc.md (clean-room, 24 Dec 2026).
//
// skills-* channels: the user's own skills (folders with a SKILL.md) and installing one from the
// web. Changing a skill is held while the app is behind Face Lock or signed out, and every save
// that changes something, every undo and every install is confirmed in a native dialog the page
// cannot click for the user.

const path = require('path');
const electron = require('electron');
const V = require('./validate');
const {
  SkillsLibrary, slugify, parsePermissions, parseVersion, checkManifestInput, cleanRequires,
  describePermission, CONFIRM_PERMISSIONS, DEFAULT_VERSION,
} = require('../../services/skills/library');

const MAX_SAVE_BODY_BYTES = 200 * 1024;
const HELD = Object.freeze({ error: 'Jarvis is locked or signed out.', code: 'locked' });
const HELD_INSTALL = Object.freeze({ ok: false, code: 'locked' });

// ── folders and the shared library ─────────────────────────────────────────

const dataRoot = () => path.join(electron.app.getPath('documents'), 'Jarvis Data', 'skills');
const getCustomSkillsDir = () => path.join(dataRoot(), 'custom');
const historyDir = () => path.join(dataRoot(), 'history');

let library = null;
function getSkillsLibrary() {
  if (!library) {
    library = new SkillsLibrary({
      skillsDir: getCustomSkillsDir,
      pluginDir: path.join(electron.app.getPath('userData'), 'skills-plugin'),
      trash: (folder) => electron.shell.trashItem(folder),
      log: (level, message) => (level === 'warn' ? console.warn(message) : console.log(message)),
      appVersion: electron.app.getVersion(),
      historyDir,
    });
  }
  return library;
}

// ── the hold (Face Lock or signed out) ─────────────────────────────────────

let windowMayAct = null;
function setSkillsGate(fn) {
  windowMayAct = typeof fn === 'function' ? fn : null;
}
function isHeld() {
  if (!windowMayAct) return false;
  try { return !windowMayAct(); } catch { return true; }
}

// ── native dialogs ─────────────────────────────────────────────────────────

function mainWindow() {
  try {
    const win = require('./index').getMainWindow();
    return win && !win.isDestroyed() ? win : null;
  } catch {
    return null;
  }
}

async function askNative(options) {
  const parent = mainWindow();
  const answer = parent
    ? await electron.dialog.showMessageBox(parent, options)
    : await electron.dialog.showMessageBox(options);
  return Boolean(answer) && answer.response === 0;
}

const preview = (body, limit) => {
  const text = String(body || '');
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
};

function buildSaveDialog({ name, description, body, addedPermissions, undo } = {}) {
  const sections = [];
  let message;
  if (undo) {
    message = `Put back the earlier version of skill "${name}"?`;
    sections.push('From now on the assistant will use the earlier version. The current text is kept, so you can change it again later.');
  } else {
    const added = Array.isArray(addedPermissions) ? addedPermissions : [];
    message = added.length ? `Save skill "${name}" with new permissions?` : `Save skill "${name}"?`;
    if (added.length) {
      sections.push(['This save gives the skill new permissions:', ...added.map((p) => `• ${describePermission(p)}`)].join('\n'));
      if (added.some((p) => CONFIRM_PERMISSIONS.has(p))) {
        sections.push('With these it will be able to run commands or change files on this PC. Only save if you trust it.');
      }
    }
    sections.push('After saving, the assistant can use this skill from now on.');
  }
  sections.push(String(description || ''));
  sections.push(preview(body, 400));
  return { message, detail: sections.join('\n\n') };
}

async function nativeSaveConfirm(info) {
  const { message, detail } = buildSaveDialog(info);
  const growing = Array.isArray(info.addedPermissions) && info.addedPermissions.length > 0;
  return askNative({
    type: growing ? 'warning' : 'question',
    buttons: info.undo ? ['Put back', 'Cancel'] : ['Save', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: info.undo ? 'Undo skill change' : 'Save skill',
    message,
    detail,
  });
}

let saveConfirm = nativeSaveConfirm;
function setSkillSaveConfirm(fn) {
  saveConfirm = typeof fn === 'function' ? fn : nativeSaveConfirm;
}

const FLAG_WORDS = {
  override: "tries to change the assistant's rules",
  exfiltration: 'asks to send data somewhere',
  invisible: 'has hidden characters',
};

function buildInstallDialog({ name, description, whenToUse, body, source, permissions, dropped, flags } = {}) {
  const { named } = require('../../services/assistant-name');
  const perms = Array.isArray(permissions) ? permissions : [];
  const parts = [
    `From: ${source}`,
    'This skill comes from the web, so its text is treated as untrusted and it can never approve an action by itself. '
      + 'While it is turned on, commands, file changes, background tasks and schedules ask you first in every chat.',
  ];
  if (perms.length) {
    let block = ['It says it may:', ...perms.map((p) => `• ${describePermission(p)}`)].join('\n');
    if (perms.some((p) => CONFIRM_PERMISSIONS.has(p))) block += '\nOnly install it if you trust where it comes from.';
    parts.push(block);
  } else {
    parts.push('It does not say which tools it needs, so it is not limited to any.');
  }
  if (Array.isArray(dropped) && dropped.length) parts.push(`Not installed from its settings: ${dropped.join(', ')}`);
  const rules = [];
  for (const flag of Array.isArray(flags) ? flags : []) {
    const rule = flag && flag.rule;
    if (rule && !rules.includes(rule)) rules.push(rule);
  }
  if (rules.length) parts.push(`Warning: its text ${rules.map((r) => FLAG_WORDS[r] || r).join(' and ')}.`);
  parts.push(`What it does: ${description || ''}`);
  if (String(whenToUse || '').trim()) parts.push(`When to use it: ${whenToUse}`);
  parts.push(preview(body, 600));
  return { message: named(`Install skill "${name}" from the web?`), detail: named(parts.join('\n\n')) };
}

async function nativeInstallConfirm(info) {
  const { message, detail } = buildInstallDialog(info);
  return askNative({
    type: 'warning',
    buttons: ['Install', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: 'Install skill',
    message,
    detail,
  });
}

// ── saving ─────────────────────────────────────────────────────────────────

function checkSaveArgs(args) {
  if (!args || typeof args !== 'object') return 'Nothing to save.';
  if (typeof args.name !== 'string' || !args.name.trim()) return 'Give the skill a name.';
  if (typeof args.description !== 'string') return 'Add a description, so the assistant knows when to use it.';
  if (args.whenToUse !== undefined && typeof args.whenToUse !== 'string') return '"When to use" must be text.';
  if (typeof args.content !== 'string') return 'Add instructions: the steps the assistant should follow.';
  if (Buffer.byteLength(args.content, 'utf8') > MAX_SAVE_BODY_BYTES) {
    return 'The instructions are too long (over 200 KB). Move reference material into separate files in the skill folder.';
  }
  if (args.originalName !== undefined && typeof args.originalName !== 'string') return 'That skill could not be found.';
  return checkManifestInput({ version: args.version, permissions: args.permissions, requires: args.requires });
}

const given = (v) => v !== undefined && v !== null;
const tidyBody = (text) => String(text || '').replace(/\r\n/g, '\n').replace(/^\n+/, '').trimEnd();

function versionText(v) {
  const parsed = parseVersion(v);
  if (!parsed) return DEFAULT_VERSION;
  return `${parsed.major}.${parsed.minor}.${parsed.patch}${parsed.pre ? `-${parsed.pre}` : ''}`;
}

function storedSkill(lib, args) {
  return args && typeof args.originalName === 'string' && args.originalName ? lib.read(args.originalName) : null;
}

function sameList(a, b) {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

function isUnchangedSave(lib, args) {
  const stored = storedSkill(lib, args);
  if (!stored) return false;
  if (slugify(args.name) !== args.originalName) return false;
  if (given(args.permissions) && !sameList(parsePermissions(args.permissions).known, stored.permissions || [])) return false;
  if (args.version !== undefined && versionText(args.version) !== (stored.version || DEFAULT_VERSION)) return false;
  if (given(args.requires)) {
    const want = cleanRequires(args.requires) || {};
    const have = stored.requires || {};
    if ((want.app || '') !== (have.app || '')) return false;
    if (!sameList([...(want.platforms || [])].sort(), [...(have.platforms || [])].sort())) return false;
  }
  if (String(args.description || '').trim() !== String(stored.description || '').trim()) return false;
  if (String(args.whenToUse || '').trim() !== String(stored.whenToUse || '').trim()) return false;
  return tidyBody(args.content) === tidyBody(stored.body);
}

function permissionChange(lib, args) {
  const stored = storedSkill(lib, args);
  const before = stored ? [...(stored.permissions || [])] : [];
  const after = given(args && args.permissions) ? parsePermissions(args.permissions).known : before;
  return { before, after, added: after.filter((p) => !before.includes(p)) };
}

async function saveSkill(lib, args, confirm = saveConfirm) {
  const problem = checkSaveArgs(args);
  if (problem) return { error: problem };
  try {
    if (isUnchangedSave(lib, args)) {
      const kept = lib.read(args.originalName);
      return { success: true, skill: kept, folderName: kept.name };
    }
    const info = {
      name: slugify(args.name) || args.name.trim(),
      description: args.description.trim(),
      body: args.content,
    };
    const { added } = permissionChange(lib, args);
    if (added.length) info.addedPermissions = added;
    if ((await confirm(info)) !== true) return { error: 'Not saved: you cancelled.', cancelled: true };
    const result = lib.save({
      name: args.name,
      description: args.description,
      whenToUse: args.whenToUse,
      body: args.content,
      originalName: args.originalName || '',
      version: args.version,
      permissions: args.permissions,
      requires: args.requires,
    });
    if (!result || !result.ok) return { error: result && result.error };
    return { success: true, skill: result.skill, folderName: result.skill.name };
  } catch (err) {
    return { error: `Failed to save skill: ${err?.message || err}` };
  }
}

async function undoSkill(lib, args, confirm = saveConfirm) {
  try {
    const name = String((args && args.name) || '');
    const earlier = lib.previous(name);
    if (!earlier) return { error: 'There is no earlier version of this skill to go back to.' };
    const yes = await confirm({ name, description: earlier.description, body: earlier.body, undo: true });
    if (yes !== true) return { error: 'Not changed: you cancelled.', cancelled: true };
    const result = lib.undo(name);
    return result && result.ok ? { success: true, skill: result.skill } : { error: result && result.error };
  } catch (err) {
    return { error: `Failed to undo: ${err?.message || err}` };
  }
}

// ── installing from the web ────────────────────────────────────────────────

let installer = null;
function getSkillInstaller() {
  if (!installer) {
    const { createSkillInstaller } = require('../../services/skills/install');
    installer = createSkillInstaller({
      lib: getSkillsLibrary(),
      userDataDir: electron.app.getPath('userData'),
      fetchImpl: require('../../services/safe-fetch').safeFetch,
      localOnly: () => require('../../services/local-only').enabled(),
      confirm: nativeInstallConfirm,
      appVersion: electron.app.getVersion(),
    });
  }
  return installer;
}

function registerSkillInstallHandlers(handle, getInstaller = getSkillInstaller) {
  const run = (body) => async (_event, raw) => {
    try {
      return await body(V.objectArg(raw));
    } catch (err) {
      if (err instanceof V.ValidationError) return { ok: false, code: 'bad_request' };
      return { ok: false, code: 'failed', message: String(err?.message || err).slice(0, 200) };
    }
  };

  handle('skills-install-status', run(() => getInstaller().status()));
  handle('skills-install-enable', run((args) => {
    const enabled = V.boolArg(args.enabled, { field: 'enabled', optional: false });
    if (enabled === true && isHeld()) return { ...HELD_INSTALL };
    return getInstaller().setEnabled(enabled);
  }));
  handle('skills-install-preview', run((args) => {
    const source = V.stringArg(args.source, { field: 'source', max: 2000 });
    return getInstaller().preview(source);
  }));
  handle('skills-install', run((args) => {
    if (isHeld()) return { ...HELD_INSTALL };
    const token = V.stringArg(args.token, { field: 'token', max: 64 });
    const name = V.stringArg(args.name, { field: 'name', max: 80, optional: true });
    return getInstaller().install({ token, name });
  }));
}

// ── editor channels ────────────────────────────────────────────────────────

const nameOf = (args) => String((args && args.name) || '');
const failure = (prefix, err) => ({ error: `${prefix}: ${err?.message || err}` });

function loadContent(_event, args) {
  const name = nameOf(args);
  try {
    const skill = getSkillsLibrary().read(name);
    if (!skill) return { error: `Skill "${name}" not found` };
    return {
      success: true,
      content: skill.body,
      metadata: {
        name: skill.name,
        description: skill.description,
        whenToUse: skill.whenToUse,
        version: skill.version,
        permissions: skill.permissions,
        requires: skill.requires,
      },
      files: skill.files,
      enabled: skill.enabled,
      hasPrevious: skill.hasPrevious === true,
      usable: skill.usable,
      problems: skill.problems,
      warnings: skill.warnings,
      version: skill.version,
      permissions: skill.permissions,
      permissionsDeclared: skill.permissionsDeclared,
      needsConfirmation: skill.needsConfirmation,
      requires: skill.requires,
    };
  } catch (err) {
    return failure('Failed to load skill', err);
  }
}

async function deleteSkill(_event, args) {
  if (isHeld()) return { ...HELD };
  try {
    const result = await getSkillsLibrary().remove(nameOf(args));
    return result && result.ok ? { success: true } : { error: result && result.error };
  } catch (err) {
    return failure('Failed to delete skill', err);
  }
}

function toggleSkill(_event, args) {
  const on = !(args && args.enabled === false);
  if (on && isHeld()) return { ...HELD };
  try {
    const result = getSkillsLibrary().setEnabled(nameOf(args), on);
    return result && result.ok ? { success: true } : { error: result && result.error };
  } catch (err) {
    return failure('Failed to toggle skill', err);
  }
}

async function openFolder(_event, args) {
  try {
    const lib = getSkillsLibrary();
    let target = lib.skillsDir();
    if (args && args.name) {
      const skill = lib.read(nameOf(args));
      if (!skill) return { error: 'That skill could not be found.' };
      target = skill.folderPath;
    }
    const problem = await electron.shell.openPath(target);
    return problem ? { error: problem } : { success: true };
  } catch (err) {
    return failure('Failed to open the folder', err);
  }
}

function registerSkillsHandlers({ confirm } = {}) {
  if (typeof confirm === 'function') setSkillSaveConfirm(confirm);
  const { ipcMain } = electron;
  ipcMain.handle('skills-get-all', () => {
    try {
      return { success: true, skills: getSkillsLibrary().list() };
    } catch (err) {
      return failure('Failed to load skills', err);
    }
  });
  ipcMain.handle('skills-load-content', loadContent);
  ipcMain.handle('skills-save', (_event, args) => (isHeld() ? { ...HELD } : saveSkill(getSkillsLibrary(), args)));
  ipcMain.handle('skills-undo', (_event, args) => (isHeld() ? { ...HELD } : undoSkill(getSkillsLibrary(), args)));
  ipcMain.handle('skills-delete', deleteSkill);
  ipcMain.handle('skills-toggle', toggleSkill);
  ipcMain.handle('skills-open-folder', openFolder);
  registerSkillInstallHandlers((channel, fn) => electron.ipcMain.handle(channel, fn));
}

module.exports = {
  registerSkillsHandlers,
  getCustomSkillsDir,
  getSkillsLibrary,
  setSkillsGate,
  saveSkill,
  undoSkill,
  setSkillSaveConfirm,
  checkSaveArgs,
  isUnchangedSave,
  MAX_SAVE_BODY_BYTES,
  buildSaveDialog,
  permissionChange,
  buildInstallDialog,
  getSkillInstaller,
  registerSkillInstallHandlers,
};
