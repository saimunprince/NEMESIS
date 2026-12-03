'use strict';
/**
 * Killing a child and everything it started, on Linux and macOS.
 *
 * Windows has `taskkill /T`. On POSIX `process.kill(-pid)` only works when the child was started
 * as the leader of its own process group (`detached: true`), which the engines are not: the call
 * throws and only the top process dies, leaving its children (the Claude Code CLI under the voice
 * engine, the planner under the computer sidecar, a shell's own children) running. So the family
 * is read from the process table and each member is signalled, children before parents.
 */
const { execFileSync } = require('child_process');

/** `ps` output ("pid ppid" per line) → Map(ppid → [pid]). */
function parsePs(text) {
  const kids = new Map();
  for (const line of String(text || '').split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    const ppid = Number(m[2]);
    if (!kids.has(ppid)) kids.set(ppid, []);
    kids.get(ppid).push(pid);
  }
  return kids;
}

/** Every descendant of `pid`, deepest first. `table` is the Map from parsePs. */
function descendants(pid, table) {
  const out = [];
  const seen = new Set([pid]);
  const walk = (parent) => {
    for (const child of table.get(parent) || []) {
      if (seen.has(child)) continue;
      seen.add(child);
      walk(child);
      out.push(child);
    }
  };
  walk(pid);
  return out;
}

function readTable(run = execFileSync) {
  try { return parsePs(run('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] })); }
  catch { return new Map(); }
}

/**
 * SIGKILL `pid` and its descendants. Returns how many processes were signalled.
 * `kill` and `run` are for tests.
 */
function killTreePosix(pid, { signal = 'SIGKILL', kill = process.kill.bind(process), run = execFileSync } = {}) {
  pid = Number(pid);
  if (!Number.isInteger(pid) || pid <= 1) return 0;
  let count = 0;
  for (const target of [...descendants(pid, readTable(run)), pid]) {
    try { kill(target, signal); count += 1; } catch { /* already gone */ }
  }
  return count;
}

module.exports = { parsePs, descendants, killTreePosix };
