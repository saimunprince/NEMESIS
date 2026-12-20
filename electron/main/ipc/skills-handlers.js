const { app, ipcMain, shell, dialog } = require('electron');
const path = require('path');
const {
  SkillsLibrary, PLUGIN_NAME, slugify, parsePermissions, parseVersion, checkManifestInput, cleanRequires,
  describePermission, CONFIRM_PERMISSIONS,
} = require('../../services/skills/library');

// Every skill in Jarvis is user-authored, and they all live in ONE folder.
//
// That path is load-bearing: skills written by earlier versions of the app are
// already sitting there on real installs, so it must never move. Both voice
// assistants read it from here: the Claude brain through a Claude Code plugin
// whose `skills/` is a junction to this folder (services/skills/library.js), and
// Classic's Gemini voice through `load_skill` below.
function getCustomSkillsDir() {
  return path.join(app.getPath('documents'), 'Jarvis Data', 'skills', 'custom');
}

let library = null;

/** One library for the IPC handlers and the voice engine (voice-beta-manager `setSkills`). */
function getSkillsLibrary() {
  if (!library) {
    library = new SkillsLibrary({
      skillsDir: getCustomSkillsDir,
      // App-private: only the plugin manifest and the junction live here — never hooks or servers.
      pluginDir: path.join(app.getPath('userData'), 'skills-plugin'),
      trash: (folder) => shell.trashItem(folder),
      log: (level, message) => (level === 'warn' ? console.warn(message) : console.log(message)),
      appVersion: app.getVersion(),
      // Plan D4: earlier versions, next to the skills folder but outside it.
      historyDir: () => path.join(app.getPath('documents'), 'Jarvis Data', 'skills', 'history'),
    });
  }
  return library;
}

// Older renderer code sends `folderName` or `skillName`; both are the skill's name now.
const nameFrom = (args) => String(args?.name || args?.folderName || args?.skillName || '');

// The assistant may say "jarvis:weekly-report" (Claude's name for it) or an old
// display name ("Weekly Report") — all of them mean the folder "weekly-report".
function readByAnyName(lib, raw) {
  const name = String(raw || '').trim().replace(/^\/+/, '');
  const bare = name.startsWith(`${PLUGIN_NAME}:`) ? name.slice(PLUGIN_NAME.length + 1) : name;
  return lib.read(bare) || lib.read(slugify(bare));
}

// A saved skill is loaded by the Claude agent later, so a save the user did not ask for is a
// lasting prompt injection. Every save that changes something is confirmed in a native dialog
// (main process, the page cannot click it). The dialog can be swapped for tests.
const MAX_SAVE_BODY_BYTES = 200 * 1024;
const PREVIEW_CHARS = 400;

/** Same text as the library writes it (renderSkill), so "no change" means no change on disk. */
const normalizeBody = (text) => String(text || '').replace(/\r\n/g, '\n').replace(/^\n+/, '').replace(/\s+$/, '');

/** Type and size checks before anything is asked or written. Returns an error string or ''. */
function checkSaveArgs(args) {
  if (!args || typeof args !== 'object') return 'Nothing to save.';
  if (typeof args.name !== 'string' || !args.name.trim()) return 'Give the skill a name.';
  if (typeof args.description !== 'string') return 'Add a description, so the assistant knows when to use it.';
  if (args.whenToUse != null && typeof args.whenToUse !== 'string') return '"When to use" must be text.';
  if (typeof args.content !== 'string') return 'Add instructions: the steps the assistant should follow.';
  if (Buffer.byteLength(args.content, 'utf8') > MAX_SAVE_BODY_BYTES) return 'The instructions are too long (over 200 KB). Move reference material into separate files in the skill folder.';
  for (const key of ['originalName', 'folderName']) {
    if (args[key] != null && typeof args[key] !== 'string') return 'That skill could not be found.';
  }
  // Manifest fields (optional): bad version / unknown permission / bad requires is refused before the dialog.
  return checkManifestInput({ version: args.version, permissions: args.permissions, requires: args.requires });
}

const sameList = (a, b) => a.length === b.length && a.every((item, i) => item === b[i]);
const requiresKey = (req) => {
  const clean = cleanRequires(req) || {};
  return JSON.stringify({ app: clean.app || '', platforms: [...(clean.platforms || [])].sort() });
};

/**
 * Permissions before and after this save. Before = what the stored skill declares (none for a
 * new skill). After = what the save sends, or the stored list when it sends none.
 */
function permissionChange(lib, args) {
  const from = String(args.originalName || args.folderName || '');
  const stored = from ? lib.read(from) : null;
  const before = stored ? stored.permissions || [] : [];
  const after = args.permissions !== undefined ? parsePermissions(args.permissions).known : before;
  return { before, after, added: after.filter((p) => !before.includes(p)) };
}

/** True when the save would write back exactly what the skill already holds (same folder, same text). */
function isUnchangedSave(lib, args) {
  const slug = slugify(args.name);
  const from = String(args.originalName || args.folderName || '');
  if (!from || from !== slug) return false;
  const existing = lib.read(slug);
  if (!existing) return false;
  if (args.permissions !== undefined && !sameList(parsePermissions(args.permissions).known, existing.permissions || [])) return false;
  if (args.version !== undefined) {
    const v = args.version ? parseVersion(args.version) : null;
    const wanted = v ? `${v.major}.${v.minor}.${v.patch}${v.pre ? `-${v.pre}` : ''}` : '0.0.0';
    if (wanted !== existing.version) return false;
  }
  if (args.requires !== undefined && requiresKey(args.requires) !== requiresKey(existing.requires)) return false;
  return String(existing.description || '').trim() === String(args.description || '').trim()
    && String(existing.whenToUse || '').trim() === String(args.whenToUse || '').trim()
    && normalizeBody(existing.body) === normalizeBody(args.content);
}

function mainWindowForDialog() {
  try {
    // Lazy: index.js requires this file, so it is only read once both are loaded.
    const win = require('./index').getMainWindow();
    return win && !win.isDestroyed() ? win : null;
  } catch {
    return null;
  }
}

/**
 * Dialog text (pure, tested). When the save adds permissions, the text names each new one,
 * and says so plainly when one of them lets the skill run commands or change files.
 */
function buildSaveDialog({ name, description, body, addedPermissions, undo }) {
  const text = String(body || '');
  const preview = text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS)}…` : text;
  const added = Array.isArray(addedPermissions) ? addedPermissions : [];
  let permissionText = '';
  if (added.length) {
    permissionText = `This save gives the skill new permissions:\n${added.map((p) => `• ${describePermission(p)}`).join('\n')}\n\n`;
    if (added.some((p) => CONFIRM_PERMISSIONS.has(p))) {
      permissionText += 'It will be able to run commands or change files on this PC. Only save if you trust it.\n\n';
    }
  }
  if (undo) {
    return {
      message: `Put back the earlier version of skill "${name}"?`,
      detail: `The assistant will use this earlier version from now on. The current text is kept, so nothing is lost.\n\n${description}\n\n${preview}`,
    };
  }
  return {
    message: added.length ? `Save skill "${name}" with new permissions?` : `Save skill "${name}"?`,
    detail: `${permissionText}The assistant will be able to use this skill from now on.\n\n${description}\n\n${preview}`,
  };
}

/** The real dialog. Resolves true only on an explicit "Save". */
async function nativeConfirmSave(info) {
  const { message, detail } = buildSaveDialog(info);
  const options = {
    type: info.addedPermissions && info.addedPermissions.length ? 'warning' : 'question',
    buttons: [info.undo ? 'Put back' : 'Save', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: info.undo ? 'Undo skill change' : 'Save skill',
    message,
    detail,
  };
  const win = mainWindowForDialog();
  const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
  return response === 0;
}

let confirmSave = nativeConfirmSave;
/** Tests (or a different UI) can replace the confirmation. null puts the native dialog back. */
function setSkillSaveConfirm(fn) { confirmSave = typeof fn === 'function' ? fn : nativeConfirmSave; }

/** The whole `skills-save` flow, without ipcMain, so it can be tested. */
async function saveSkill(lib, args, confirm = confirmSave) {
  try {
    const bad = checkSaveArgs(args);
    if (bad) return { error: bad };
    if (!isUnchangedSave(lib, args)) {
      const info = {
        name: slugify(args.name) || args.name.trim(),
        description: args.description.trim(),
        body: args.content,
      };
      // Only when permissions grow (compared to the stored skill) — the dialog must name them.
      const { added } = permissionChange(lib, args);
      if (added.length) info.addedPermissions = added;
      const ok = await confirm(info);
      if (ok !== true) return { error: 'Not saved: you cancelled.', cancelled: true };
    }
    const result = lib.save({
      name: args.name,
      description: args.description,
      whenToUse: args.whenToUse,
      body: args.content,
      originalName: args.originalName || args.folderName || '',
      version: args.version,
      permissions: args.permissions,
      requires: args.requires,
    });
    if (!result.ok) return { error: result.error };
    return { success: true, skill: result.skill, folderName: result.skill?.name };
  } catch (error) {
    return { error: `Failed to save skill: ${error.message}` };
  }
}

/**
 * `skills-undo` (plan D4): put the previous version back. It changes what the brain loads,
 * so it is confirmed in the same native dialog as a save, showing the text that comes back.
 */
async function undoSkill(lib, args, confirm = confirmSave) {
  try {
    const name = nameFrom(args);
    const prev = lib.previous(name);
    if (!prev) return { error: 'There is no earlier version of this skill to go back to.' };
    const ok = await confirm({ name, description: prev.description, body: prev.body, undo: true });
    if (ok !== true) return { error: 'Not changed: you cancelled.', cancelled: true };
    const result = lib.undo(name);
    return result.ok ? { success: true, skill: result.skill } : { error: result.error };
  } catch (error) {
    return { error: `Failed to undo: ${error.message}` };
  }
}

// ── Plan R14: install a skill from a known name or a GitHub link (services/skills/install.js) ──

const INSTALL_PREVIEW_CHARS = 600;
const RULE_WORDS = {
  override: 'tries to change the assistant\'s rules',
  exfiltration: 'asks to send data somewhere',
  invisible: 'has hidden characters',
};

/** Dialog text for an install (pure, tested). Names the source, what it may do and what was flagged. */
function buildInstallDialog({ name, description, whenToUse, body, source, permissions, dropped, flags }) {
  const { named } = require('../../services/assistant-name');
  const text = String(body || '');
  const preview = text.length > INSTALL_PREVIEW_CHARS ? `${text.slice(0, INSTALL_PREVIEW_CHARS)}…` : text;
  const perms = Array.isArray(permissions) ? permissions : [];
  const lines = [`From: ${source}`, ''];
  lines.push('This skill comes from the web. Jarvis treats its text as untrusted: it can never approve an action by itself. While it is turned on, commands, file changes, background tasks and schedules ask you first in every chat, because its description and "when to use" are read on every turn.');
  lines.push('');
  if (perms.length) {
    lines.push(`It says it may:\n${perms.map((p) => `• ${describePermission(p)}`).join('\n')}`);
    if (perms.some((p) => CONFIRM_PERMISSIONS.has(p))) lines.push('It will be able to run commands or change files on this PC. Only install it if you trust where it comes from.');
  } else {
    lines.push('It does not say which tools it needs, so it is not limited to any.');
  }
  if (Array.isArray(dropped) && dropped.length) lines.push(`\nNot installed from its settings: ${dropped.join(', ')}.`);
  if (Array.isArray(flags) && flags.length) {
    lines.push(`\nWarning: its text ${[...new Set(flags.map((f) => RULE_WORDS[f.rule] || f.rule))].join(' and ')}.`);
  }
  lines.push('', `What it does: ${String(description || '')}`);
  if (String(whenToUse || '').trim()) lines.push(`When to use it: ${String(whenToUse).trim()}`);
  lines.push('', preview);
  return { message: named(`Install skill "${name}" from the web?`), detail: named(lines.join('\n')) };
}

async function nativeConfirmInstall(info) {
  const { message, detail } = buildInstallDialog(info);
  const options = {
    type: 'warning',
    buttons: ['Install', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: 'Install skill',
    message,
    detail,
  };
  const win = mainWindowForDialog();
  const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
  return response === 0;
}

let confirmInstall = nativeConfirmInstall;
/** Tests can replace the install confirmation. null puts the native dialog back. */
function setSkillInstallConfirm(fn) { confirmInstall = typeof fn === 'function' ? fn : nativeConfirmInstall; }

let installer = null;
function getSkillInstaller() {
  if (!installer) {
    const { createSkillInstaller } = require('../../services/skills/install');
    installer = createSkillInstaller({
      lib: getSkillsLibrary(),
      userDataDir: app.getPath('userData'),
      fetchImpl: (...args) => require('../../services/safe-fetch').safeFetch(...args),
      localOnly: () => require('../../services/local-only').enabled(),
      confirm: (info) => confirmInstall(info),
      appVersion: app.getVersion(),
    });
  }
  return installer;
}

/** The four install channels. `handle` is ipcMain.handle (tests pass a fake). */
// Behind Face Lock or while signed out, skills are not added, changed, turned on or deleted (turning off stays open).
// main.js hands in its rule (services.windowMayAct) once the services exist; until then nothing is held.
let mayAct = () => true;
function setSkillsGate(fn) {
  mayAct = typeof fn === 'function' ? fn : () => true;
}
const held = () => {
  try { return !mayAct(); } catch { return true; }
};
const LOCKED = Object.freeze({ error: 'Jarvis is locked or signed out.', code: 'locked' });

function registerSkillInstallHandlers(handle, getInstaller = getSkillInstaller) {
  const bad = { ok: false, code: 'bad_request' };
  const safe = (fn) => async (_event, args) => {
    try { return await fn(args); } catch (error) { return { ok: false, code: 'failed', message: String(error && error.message).slice(0, 200) }; }
  };
  handle('skills-install-status', safe(() => getInstaller().status()));
  handle('skills-install-enable', safe((args) => (args?.enabled === true && held() ? { ok: false, code: 'locked' } : args && typeof args.enabled === 'boolean' ? getInstaller().setEnabled(args.enabled) : bad)));
  handle('skills-install-preview', safe((args) => (args && typeof args.source === 'string' && args.source.length <= 2000 ? getInstaller().preview(args.source) : bad)));
  handle('skills-install', safe((args) => {
    if (held()) return { ok: false, code: 'locked' };
    if (!args || typeof args.token !== 'string' || args.token.length > 64) return bad;
    if (args.name !== undefined && (typeof args.name !== 'string' || args.name.length > 80)) return bad;
    return getInstaller().install({ token: args.token, name: args.name });
  }));
}

function registerSkillsHandlers({ confirm } = {}) {
  if (confirm) setSkillSaveConfirm(confirm);
  registerSkillInstallHandlers((channel, fn) => ipcMain.handle(channel, fn));
  ipcMain.handle('skills-get-all', async () => {
    try {
      return { success: true, skills: getSkillsLibrary().list() };
    } catch (error) {
      return { error: `Failed to load skills: ${error.message}` };
    }
  });

  // Classic's `load_skill` and the editor. A skill the assistant may not use (off, or
  // needs a fix) is refused for the assistant but still opens in the editor.
  ipcMain.handle('skills-load-content', async (_event, args) => {
    try {
      const skill = readByAnyName(getSkillsLibrary(), nameFrom(args));
      if (!skill) return { error: `Skill "${nameFrom(args)}" not found` };
      if (args?.forAssistant && !skill.usable) {
        return {
          error: skill.enabled
            ? `Skill "${skill.name}" needs a fix before it can be used: ${skill.problems[0] || 'open it in Skills.'}`
            : `Skill "${skill.name}" is turned off in Skills.`,
        };
      }
      return {
        success: true,
        content: skill.body,
        metadata: {
          name: skill.name, description: skill.description, whenToUse: skill.whenToUse,
          version: skill.version, permissions: skill.permissions, requires: skill.requires,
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
    } catch (error) {
      return { error: `Failed to load skill: ${error.message}` };
    }
  });

  ipcMain.handle('skills-save', async (_event, args) => (held() ? LOCKED : saveSkill(getSkillsLibrary(), args)));
  ipcMain.handle('skills-undo', async (_event, args) => (held() ? LOCKED : undoSkill(getSkillsLibrary(), args)));

  ipcMain.handle('skills-delete', async (_event, args) => {
    if (held()) return LOCKED;
    try {
      const result = await getSkillsLibrary().remove(nameFrom(args));
      return result.ok ? { success: true } : { error: result.error };
    } catch (error) {
      return { error: `Failed to delete skill: ${error.message}` };
    }
  });

  ipcMain.handle('skills-toggle', async (_event, args) => {
    // Turning a skill off stays open: it only takes rights away.
    if (args?.enabled !== false && held()) return LOCKED;
    try {
      const result = getSkillsLibrary().setEnabled(nameFrom(args), args?.enabled !== false);
      return result.ok ? { success: true } : { error: result.error };
    } catch (error) {
      return { error: `Failed to toggle skill: ${error.message}` };
    }
  });

  // Explorer mein skills ka folder (ya ek skill ka) — wahan user apni files rakh sakta hai.
  ipcMain.handle('skills-open-folder', async (_event, args) => {
    try {
      const lib = getSkillsLibrary();
      const name = nameFrom(args);
      const skill = name ? lib.read(name) : null;
      if (name && !skill) return { error: 'That skill could not be found.' };
      const failure = await shell.openPath(skill ? skill.folderPath : lib.skillsDir());
      return failure ? { error: failure } : { success: true };
    } catch (error) {
      return { error: `Failed to open the folder: ${error.message}` };
    }
  });
}

module.exports = {
  registerSkillsHandlers, getCustomSkillsDir, getSkillsLibrary, setSkillsGate,
  saveSkill, undoSkill, setSkillSaveConfirm, checkSaveArgs, isUnchangedSave, MAX_SAVE_BODY_BYTES,
  buildSaveDialog, permissionChange,
  // Plan R14
  buildInstallDialog, setSkillInstallConfirm, getSkillInstaller, registerSkillInstallHandlers,
};
