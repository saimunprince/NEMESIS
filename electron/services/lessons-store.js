'use strict';
/**
 * Lessons from failures (P13, ported from the owner's red-hawk repo core/lessons.py): the app's
 * side. The engine (jarvis-voice/jarvis_voice/lessons.py) writes the lessons; this file only
 * reads them for Settings, switches the feature on or off, and clears them.
 *
 *   <userData>/voice-beta-agent/lessons/lessons.json   engine-owned: { version, lessons: [...] }
 *   <userData>/voice-beta-agent/lessons/settings.json  app-owned:    { enabled, cleared_at }
 *   <userData>/voice-beta-agent/lessons/procedures.json engine-owned: ways that worked on this PC
 *                                                       (jarvis_voice/procedures.py; cleared too)
 *   <userData>/voice-beta-agent/lessons/procedures-settings.json  app-owned: { enabled }, the switch of
 *                                                       "ways that worked". Off by default, and off whenever
 *                                                       lessons are off (procedures.py enabled()).
 *
 * (The engine's home is <userData>/voice-beta-agent: voice-beta-manager.js JARVIS_VOICE_AGENT_HOME.)
 *
 * A lesson holds only a tool name, a kind of failure and a fixed sentence: never the user's words
 * or the error text. On by default; clearing deletes the file AND stamps cleared_at, so a lesson an
 * engine still holds in memory is not written back.
 */
const fs = require('fs');
const path = require('path');

const MAX_LESSONS = 30; // lessons.py MAX_LESSONS
const FORGET_MS = 45 * 86400 * 1000; // lessons.py FORGET_DAYS
const KINDS = new Set(['not_found', 'refused', 'too_large', 'timeout', 'bad_args', 'unsupported', 'not_connected', 'network', 'rate_limit', 'key']);
const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 1), 'utf8');
  fs.renameSync(tmp, file);
}

/**
 * @param {{ userDataDir?: string, dir?: string, now?: () => number }} o  dir: the lessons folder itself (tests)
 */
function createLessonsStore({ userDataDir, dir, now = () => Date.now() } = {}) {
  const folder = dir || path.join(String(userDataDir || ''), 'voice-beta-agent', 'lessons');
  const settingsFile = path.join(folder, 'settings.json');
  const lessonsFile = path.join(folder, 'lessons.json');
  const proceduresFile = path.join(folder, 'procedures.json');
  const proceduresSettingsFile = path.join(folder, 'procedures-settings.json');

  function settings() {
    const raw = readJson(settingsFile);
    const s = raw && typeof raw === 'object' ? raw : {};
    return {
      enabled: s.enabled !== false,
      cleared_at: Number.isFinite(s.cleared_at) && s.cleared_at > 0 ? s.cleared_at : 0,
    };
  }

  function lessons() {
    const { cleared_at: cleared } = settings();
    const raw = readJson(lessonsFile);
    const list = raw && Array.isArray(raw.lessons) ? raw.lessons : [];
    const at = now();
    return list
      .filter((l) => l && typeof l === 'object' && TOOL_NAME.test(String(l.tool || '')) && KINDS.has(String(l.kind || '')))
      .map((l) => ({
        tool: String(l.tool),
        kind: String(l.kind),
        count: Math.max(1, Math.floor(Number(l.count) || 1)),
        first: Number(l.first) || 0,
        last: Number(l.last) || Number(l.first) || 0,
      }))
      .filter((l) => l.first > cleared && at - l.last <= FORGET_MS)
      .sort((a, b) => b.last - a.last)
      .slice(0, MAX_LESSONS);
  }

  /** "Ways that worked": on only when its own file says exactly { enabled: true } (procedures.py switched_on). */
  function procedures() {
    const raw = readJson(proceduresSettingsFile);
    const kept = readJson(proceduresFile);
    const { cleared_at: cleared } = settings();
    const items = kept && Array.isArray(kept.procedures) ? kept.procedures : [];
    return {
      enabled: Boolean(raw && typeof raw === 'object' && raw.enabled === true),
      count: items.filter((p) => p && typeof p === 'object' && Number(p.first) > cleared).length,
    };
  }

  function list() {
    return { ok: true, enabled: settings().enabled, lessons: lessons(), max: MAX_LESSONS, procedures: procedures() };
  }

  function setProceduresEnabled(on) {
    writeJsonAtomic(proceduresSettingsFile, { enabled: on === true });
    return list();
  }

  function setEnabled(on) {
    writeJsonAtomic(settingsFile, { ...settings(), enabled: on === true });
    return list();
  }

  function clear() {
    writeJsonAtomic(settingsFile, { ...settings(), cleared_at: now() });
    try { fs.unlinkSync(lessonsFile); } catch { /* nothing to delete */ }
    try { fs.unlinkSync(proceduresFile); } catch { /* nothing to delete */ }
    return list();
  }

  return { list, setEnabled, setProceduresEnabled, clear, folder };
}

module.exports = { createLessonsStore, MAX_LESSONS };
