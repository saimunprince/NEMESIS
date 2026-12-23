'use strict';
// Linux adapter for "in a call / busy" (capability session.busy): the signals the Windows focus
// watcher reads from the registry and the power API (awareness-focus-watch.js), read here from the
// desktop's own read-only tools. The engine reads the same signals for itself (jarvis_voice/floor.py
// linux_signals); this is the main process's copy, with the same rules:
//
//   mic      the apps recording from a microphone now: `pactl -f json list source-outputs`
//            (PulseAudio, or PipeWire's PulseAudio service), else `pw-dump`. Paused (corked)
//            streams, streams that record the speakers (a monitor source) and Jarvis's own
//            processes (this process and everything it started) are left out.
//   display  an app keeps the screen awake (a video, a call, a presentation): GNOME's session
//            manager IsInhibited with the idle flag, through gdbus. Where org.gnome.SessionManager
//            does not answer (other desktops) the signal is not read and stays false; `sources`
//            says so.
//
// Every tool is started without a shell, with a short time limit, and never throws: a missing tool
// is an empty signal with its reason, never a guess.

const fs = require('fs');

const MAX_MIC_APPS = 4;
const NAME_LIMIT = 40;
/** GNOME SessionManager inhibit flag 8: idle (the screen kept awake). */
const IDLE_INHIBIT = '8';
const TIMEOUT_MS = 2000;

const truthy = (v) => v === true || ['true', '1', 'yes'].includes(String(v ?? '').trim().toLowerCase());
const toPid = (v) => { const n = Number.parseInt(String(v ?? '').trim(), 10); return Number.isFinite(n) && n > 0 ? n : 0; };

/** The parent of a process from /proc/<pid>/stat; 0 when it cannot be read. */
function parentOf(pid, readFile = (p) => fs.readFileSync(p, 'utf8')) {
  try {
    const stat = String(readFile(`/proc/${Number(pid)}/stat`));
    // "pid (comm) state ppid ...": comm may hold spaces and brackets, so read after the last ')'.
    const rest = stat.slice(stat.lastIndexOf(')') + 1).trim().split(/\s+/);
    return toPid(rest[1]);
  } catch {
    return 0;
  }
}

/** Is `pid` one of ours: this process or anything it started (a renderer, the engine, a sidecar)? */
function isOurs(pid, own, parent) {
  let at = pid;
  for (let seen = 0; at > 1 && seen < 64; seen += 1) {
    if (own.has(at)) return true;
    at = parent(at);
  }
  return false;
}

/** The app name of a stream that records a microphone; '' for ours, the speakers' sound, or unnamed. */
function streamApp(props, own, parent) {
  if (truthy(props['stream.capture.sink']) || String(props['target.object'] || '').endsWith('.monitor')) return '';
  const pid = toPid(props['application.process.id']);
  if (pid && isOurs(pid, own, parent)) return '';
  return String(props['application.process.binary'] || props['application.name'] || props['node.name'] || '').slice(0, NAME_LIMIT);
}

function names(found) {
  const out = [];
  for (const name of found) {
    if (name && !out.some((x) => x.toLowerCase() === name.toLowerCase())) out.push(name);
  }
  return out.slice(0, MAX_MIC_APPS);
}

/** `pactl -f json list source-outputs` -> app names, or null when the text is not that list. */
function micAppsFromPactl(text, own, parent) {
  let items;
  try { items = JSON.parse(text); } catch { return null; }
  if (!Array.isArray(items)) return null;
  const found = [];
  for (const item of items) {
    if (!item || typeof item !== 'object' || truthy(item.corked)) continue;
    const props = item.properties && typeof item.properties === 'object' ? item.properties : {};
    found.push(streamApp(props, own, parent));
  }
  return names(found);
}

/** `pw-dump` -> the audio input streams running now, or null when the text is not that list. */
function micAppsFromPwDump(text, own, parent) {
  let items;
  try { items = JSON.parse(text); } catch { return null; }
  if (!Array.isArray(items)) return null;
  const found = [];
  for (const item of items) {
    if (!item || typeof item !== 'object' || item.type !== 'PipeWire:Interface:Node') continue;
    const info = item.info && typeof item.info === 'object' ? item.info : {};
    const props = info.props && typeof info.props === 'object' ? info.props : {};
    if (props['media.class'] !== 'Stream/Input/Audio' || info.state !== 'running' || truthy(props['pulse.corked'])) continue;
    found.push(streamApp(props, own, parent));
  }
  return names(found);
}

/** gdbus's "(true,)" / "(false,)" -> true / false; anything else null. */
function gdbusBool(text) {
  const m = /^\s*\(\s*(true|false)\s*,?\s*\)\s*$/.exec(String(text || ''));
  return m ? m[1] === 'true' : null;
}

/**
 * @param {object} [o]
 * @param {Function} [o.run]       probes/run.js shape: run(cmd, args, { timeoutMs }) -> { code, stdout, stderr, timedOut, missing }
 * @param {Function} [o.which]     PATH lookup
 * @param {Set<number>} [o.own]    our own process ids (this process by default)
 * @param {Function} [o.parent]    parent pid lookup (tests pass a table)
 */
function createAdapter({ run = null, which = null, own = new Set([process.pid]), parent = parentOf } = {}) {
  const start = run || require('../../probes/run').makeRunner();
  const onPath = which || ((name) => require('../../probes/tools').which(name, { os: 'linux' }));

  async function readMic() {
    if (onPath('pactl')) {
      const r = await start('pactl', ['-f', 'json', 'list', 'source-outputs'], { timeoutMs: TIMEOUT_MS });
      const found = r.code === 0 ? micAppsFromPactl(r.stdout, own, parent) : null;
      if (found) return { apps: found, source: 'pactl' };
    }
    if (onPath('pw-dump')) {
      const r = await start('pw-dump', [], { timeoutMs: TIMEOUT_MS });
      const found = r.code === 0 ? micAppsFromPwDump(r.stdout, own, parent) : null;
      if (found) return { apps: found, source: 'pw-dump' };
    }
    return { apps: [], source: '', unavailable: 'Neither pactl nor pw-dump answered, so apps using the microphone are not known.' };
  }

  async function readDisplay() {
    if (!onPath('gdbus')) return { awake: false, source: '', unavailable: 'gdbus is not on PATH, so "the screen is kept awake" is not read.' };
    const r = await start('gdbus', ['call', '--session', '--dest', 'org.gnome.SessionManager', '--object-path', '/org/gnome/SessionManager',
      '--method', 'org.gnome.SessionManager.IsInhibited', IDLE_INHIBIT], { timeoutMs: TIMEOUT_MS });
    const answer = r.code === 0 ? gdbusBool(r.stdout) : null;
    if (answer === null) return { awake: false, source: '', unavailable: 'org.gnome.SessionManager does not answer on this desktop, so "the screen is kept awake" is not read.' };
    return { awake: answer, source: 'gnome-session' };
  }

  return {
    method: 'pactl / pw-dump + gdbus org.gnome.SessionManager',
    /** { mic: string[], display: boolean, sources: { mic, display } } (each source: its tool, or "unavailable: <reason>"). */
    async read() {
      const [mic, display] = await Promise.all([readMic().catch(() => ({ apps: [], unavailable: 'The microphone check failed.' })),
        readDisplay().catch(() => ({ awake: false, unavailable: 'The screen-awake check failed.' }))]);
      return {
        mic: mic.apps,
        display: display.awake,
        sources: {
          mic: mic.unavailable ? `unavailable: ${mic.unavailable}` : mic.source,
          display: display.unavailable ? `unavailable: ${display.unavailable}` : display.source,
        },
      };
    },
  };
}

module.exports = { createAdapter, micAppsFromPactl, micAppsFromPwDump, parentOf, isOurs, gdbusBool, IDLE_INHIBIT };
