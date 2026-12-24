'use strict';
// Stops the wake-word listener (main.js stopWakeWord). A venv python.exe is only a launcher for the
// real interpreter, so a plain child.kill() could leave the interpreter running with the
// microphone open: the whole tree is ended (platform/process-tree.js). Never throws.

/**
 * @param {{ timer: any, child: any }} wake   main.js's wake state; child and timer are cleared
 * @param {{ killTree: (pid: number, opts: { sync: boolean }) => boolean, sync?: boolean }} o
 */
function stopWakeChild(wake, { killTree, sync = false } = {}) {
  if (wake.timer) { clearTimeout(wake.timer); wake.timer = null; }
  const child = wake.child;
  wake.child = null;
  if (!child) return;
  let sent = false;
  if (child.pid && typeof killTree === 'function') {
    try { sent = killTree(child.pid, { sync }) === true; } catch { sent = false; }
  }
  if (!sent) { try { child.kill(); } catch { /* gone */ } }
}

module.exports = { stopWakeChild };
