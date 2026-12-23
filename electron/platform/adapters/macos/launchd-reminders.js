'use strict';
// macOS: reminders while Jarvis is closed (EL-21), one launchd user agent per reminder.
//
//   ~/Library/LaunchAgents/com.jarvis.desktop.reminder-<id>.plist
//     ProgramArguments       <the Jarvis binary inside the .app> --reminder=<id>
//     StartCalendarInterval  Month, Day, Hour, Minute of the reminder's next slot (local time)
//
// Loaded into the user's own GUI domain with `launchctl bootstrap gui/<uid>` and taken out with
// `launchctl bootout gui/<uid>/<label>` (argument arrays, no shell). User level only: nothing in
// /Library, no administrator rights. Only files and labels with the prefix below are ever written
// or removed. Never run on a Mac.
//
// Limits, from launchd.plist(5):
//   - StartCalendarInterval has no year: an agent left behind fires again a year later. The app
//     removes each agent once its slot is past (every sync, and the start the agent itself causes);
//     only an agent orphaned by deleting the app without opening it again would repeat.
//   - A slot missed while the Mac slept runs when it wakes; one missed while it was shut down does
//     not run. Seconds are not supported: the agent starts at the slot's minute.
//   - macOS 13 and later show a "Background Items Added" notice the first time an agent is added,
//     and list it under System Settings > General > Login Items, where the user can switch it off.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const LABEL_PREFIX = 'com.jarvis.desktop.reminder-';
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const REMINDER_ARG = '--reminder=';

const xmlEscape = (value) => String(value)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&apos;');

const labelOf = (id) => `${LABEL_PREFIX}${id}`;
const plistName = (id) => `${labelOf(id)}.plist`;

/** The agent definition for one reminder. `launch` = { command, args: string[] } of the Jarvis binary. */
function agentPlist({ id, slot, launch }) {
  if (!ID_RE.test(id)) throw new Error('bad reminder id');
  if (!launch || typeof launch.command !== 'string' || !launch.command) throw new Error('launch.command is required');
  const d = new Date(slot);
  if (!Number.isFinite(d.getTime())) throw new Error('bad slot');
  const words = [launch.command, ...(launch.args || []), `${REMINDER_ARG}${id}`];
  const calendar = [['Month', d.getMonth() + 1], ['Day', d.getDate()], ['Hour', d.getHours()], ['Minute', d.getMinutes()]];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  <string>${xmlEscape(labelOf(id))}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    ...words.map((w) => `    <string>${xmlEscape(w)}</string>`),
    '  </array>',
    '  <key>StartCalendarInterval</key>',
    '  <dict>',
    ...calendar.flatMap(([k, v]) => [`    <key>${k}</key>`, `    <integer>${v}</integer>`]),
    '  </dict>',
    '  <key>RunAtLoad</key>',
    '  <false/>',
    '  <key>ProcessType</key>',
    '  <string>Interactive</string>',
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

/** Default runner: /bin/launchctl with an argument array, never a shell. */
function defaultLaunchctl(args, { timeoutMs = 15000 } = {}) {
  return new Promise((resolve) => {
    execFile('/bin/launchctl', args, { timeout: timeoutMs, shell: false, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || err?.message || '') });
    });
  });
}

function defaultUid() {
  return typeof process.getuid === 'function' ? process.getuid() : null;
}

/**
 * The backend os-reminders.js drives: list(), create(id, slot), remove(id).
 * @param {{ launch: { command: string, args?: string[] }, agentDir?: string, launchctl?: Function, uid?: number|null, fsImpl?: object }} o
 */
function createBackend({ launch, agentDir = path.join(os.homedir(), 'Library', 'LaunchAgents'), launchctl = defaultLaunchctl, uid = defaultUid(), fsImpl = fs }) {
  const domain = () => {
    if (!Number.isInteger(uid) || uid < 0) throw new Error('the user id is unknown, so launchd cannot be asked');
    return `gui/${uid}`;
  };
  const run = async (args) => {
    const res = await launchctl(args);
    if (res.code !== 0) throw new Error((res.stderr || res.stdout || '').trim() || `launchctl exit ${res.code}`);
  };
  const bootout = async (id) => {
    try { await run(['bootout', `${domain()}/${labelOf(id)}`]); } catch { /* not loaded */ }
  };
  return {
    async list() {
      let names = [];
      try { names = fsImpl.readdirSync(agentDir); } catch { return []; }
      const ids = [];
      for (const name of names) {
        if (!name.startsWith(LABEL_PREFIX) || !name.endsWith('.plist')) continue;
        const id = name.slice(LABEL_PREFIX.length, -'.plist'.length);
        if (ID_RE.test(id)) ids.push(id);
      }
      return ids;
    },
    async create(id, slot) {
      const text = agentPlist({ id, slot, launch });
      const file = path.join(agentDir, plistName(id));
      fsImpl.mkdirSync(agentDir, { recursive: true });
      // An agent already loaded keeps its old time until it is taken out and loaded again.
      await bootout(id);
      fsImpl.writeFileSync(file, text, 'utf8');
      await run(['bootstrap', domain(), file]);
    },
    async remove(id) {
      if (!ID_RE.test(id)) return;
      await bootout(id);
      try { fsImpl.unlinkSync(path.join(agentDir, plistName(id))); } catch { /* already gone */ }
    },
  };
}

module.exports = { createBackend, agentPlist, labelOf, plistName, LABEL_PREFIX };
