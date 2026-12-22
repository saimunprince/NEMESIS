'use strict';
// macOS adapter for the window list (windows.active(), windows.list()): System Events through
// `osascript`. Window titles need the Accessibility permission; without it every call fails and the
// caller gives up (awareness-manager.js).
//
// Written for macOS and never run on a Mac (docs/MACOS_SUPPORT.md). Moved here from
// electron/services/platform-utils.js, which is retired as an OS detector.

const { exec } = require('child_process');

// Promisified exec helper
function execPromise(command, options = {}) {
    return new Promise((resolve, reject) => {
        exec(command, { timeout: 15000, ...options }, (error, stdout, stderr) => {
            if (error) reject(error);
            else resolve(stdout.toString().trim());
        });
    });
}

// ════════════════════════════════════════════════════════
//  macOS: Active Window  (via AppleScript / osascript)
//  NOTE: window titles require Accessibility permission.
// ════════════════════════════════════════════════════════
async function macGetActiveWindow() {
    const script = `
tell application "System Events"
  set frontApp to first application process whose frontmost is true
  set appName to name of frontApp
  set winTitle to ""
  try
    set winTitle to name of front window of frontApp
  end try
  set appPid to unix id of frontApp
  set posList to {0, 0}
  set sizeList to {0, 0}
  try
    set posList to position of front window of frontApp
    set sizeList to size of front window of frontApp
  end try
  return appName & "||" & winTitle & "||" & appPid & "||" & (item 1 of posList) & "||" & (item 2 of posList) & "||" & (item 1 of sizeList) & "||" & (item 2 of sizeList)
end tell`;

    const output = await execPromise(
        `osascript -e '${script.replace(/'/g, "'\\''")}'`,
        { timeout: 10000 }
    );
    const [appName, winTitle, pid, x, y, width, height] = output.split('||');
    return {
        title: winTitle || appName,
        processName: appName,
        pid: parseInt(pid, 10) || 0,
        x: parseInt(x, 10) || 0,
        y: parseInt(y, 10) || 0,
        width: parseInt(width, 10) || 0,
        height: parseInt(height, 10) || 0,
    };
}

// ════════════════════════════════════════════════════════
//  macOS: List Windows  (via AppleScript / osascript)
// ════════════════════════════════════════════════════════
async function macListWindows() {
    const script = `
tell application "System Events"
  set out to ""
  repeat with proc in (every application process whose visible is true)
    set procName to name of proc
    try
      repeat with w in (every window of proc)
        set out to out & procName & "||" & (name of w) & "\n"
      end repeat
    end try
  end repeat
  return out
end tell`;

    const output = await execPromise(
        `osascript -e '${script.replace(/'/g, "'\\''")}'`,
        { timeout: 10000 }
    );

    const windows = [];
    for (const line of output.split('\n')) {
        if (!line.trim()) continue;
        const [processName, title] = line.split('||');
        if (title && title.trim()) {
            windows.push({ title: title.trim(), processName: processName.trim(), pid: 0 });
        }
    }
    return windows;
}

module.exports = { execPromise, macGetActiveWindow, macListWindows };
