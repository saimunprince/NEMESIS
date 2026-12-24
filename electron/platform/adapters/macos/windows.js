'use strict';
// Written from docs/cleanroom/extras.md (clean-room, 24 Dec 2026).
//
// macOS: which app is in front, and its front window's title, position and size.
// The title is only readable with the Accessibility permission; without it osascript fails, the
// promise rejects, and awareness-manager.js counts a miss (and stops asking after a few).
// Required lazily and only on macOS; nothing runs at load time. Not yet run on a real Mac
// (docs/MACOS_SUPPORT.md).

const { exec } = require('child_process');

const FIELD_SEP = '||';
const RUN_LIMIT_MS = 10000;

// The reply is one line: app name, title, pid, left, top, width, height, joined by FIELD_SEP.
// Built as a list whose slots start as "" / 0 and are filled in where System Events can read them.
const FRONT_APP_SCRIPT = [
  'tell application "System Events"',
  '  set proc to item 1 of (application processes where frontmost is true)',
  '  set reply to {name of proc, "", unix id of proc, 0, 0, 0, 0}',
  '  if (count of windows of proc) > 0 then',
  '    set w to window 1 of proc',
  '    try',
  '      set item 2 of reply to (name of w as text)',
  '    end try',
  '    try',
  '      set corner to position of w',
  '      set item 4 of reply to item 1 of corner',
  '      set item 5 of reply to item 2 of corner',
  '    end try',
  '    try',
  '      set extent to size of w',
  '      set item 6 of reply to item 1 of extent',
  '      set item 7 of reply to item 2 of extent',
  '    end try',
  '  end if',
  'end tell',
  'set saved to AppleScript\'s text item delimiters',
  `set AppleScript's text item delimiters to "${FIELD_SEP}"`,
  'set joined to reply as text',
  'set AppleScript\'s text item delimiters to saved',
  'return joined',
].join('\n');

/** Wrap text as one single-quoted shell word (a quote inside becomes '\''). */
function shellQuote(text) {
  return `'${String(text).split("'").join("'\\''")}'`;
}

function toInt(text) {
  const n = parseInt(String(text == null ? '' : text).trim(), 10);
  return Number.isFinite(n) ? n : 0;
}

function readFields(stdout) {
  const parts = String(stdout || '').trim().split(FIELD_SEP);
  const processName = parts[0] || '';
  const rawTitle = parts[1] || '';
  return {
    title: rawTitle || processName,
    processName,
    pid: toInt(parts[2]),
    x: toInt(parts[3]),
    y: toInt(parts[4]),
    width: toInt(parts[5]),
    height: toInt(parts[6]),
  };
}

function macGetActiveWindow() {
  const command = `osascript -e ${shellQuote(FRONT_APP_SCRIPT)}`;
  return new Promise((resolve, reject) => {
    exec(command, { timeout: RUN_LIMIT_MS }, (err, stdout) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(readFields(stdout));
    });
  });
}

module.exports = { macGetActiveWindow };
