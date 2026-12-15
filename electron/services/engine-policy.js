'use strict';
/**
 * Command checks by the voice engine's own policy (jarvis-voice/jarvis_voice/safety.py), so the
 * app and the engine judge a command line with one implementation (plan F3, 15 Dec 2026).
 *
 * The engine's policy reads more than the app's port (a delete after `cd C:\Windows`, wildcards
 * such as C:\Win*, the call operator `& 'Remove-Item'`, key reads through `python -c`). Both lists
 * of patterns come from one file (command_rules.json); this module also makes the code that reads
 * a command the engine's. The engine's Python runs once per check (a connector is added rarely).
 *
 * The stricter verdict wins: a command is allowed only when the engine allows it AND the app's
 * own check (command-policy.js) allows it. When Python cannot run (no runtime, timeout, bad
 * answer) the app's own check decides alone, and that is logged.
 */
const childProcess = require('child_process');
const path = require('path');
const { checkCommand: appCheck } = require('./command-policy');

const SCRIPT = [
  'import json, sys',
  'from jarvis_voice import safety',
  'req = json.loads(sys.stdin.read())',
  'v = safety.review_powershell(req.get("command", ""), "", bool(req.get("bash")))',
  'sys.stdout.write(json.dumps({"action": v.action, "reason": v.reason}))',
].join('\n');

function defaultLaunch() {
  const runtime = require('./voice-runtime');
  const launch = runtime.resolveLaunch();
  const server = runtime.resolveServerScript();
  return { python: launch.python, env: launch.env || {}, cwd: server ? path.dirname(server) : null };
}

/**
 * @param {object} [o]
 * @param {() => {python: string|null, env: object, cwd: string|null}} [o.launch]
 * @param {typeof childProcess.spawnSync} [o.spawnSync]
 * @param {(command: string, options?: object) => {allowed: boolean, rule?: string, reason?: string}} [o.fallback]
 * @param {number} [o.timeoutMs]
 */
function createEnginePolicy({ launch = defaultLaunch, spawnSync = childProcess.spawnSync, fallback = appCheck, timeoutMs = 8000, log = console } = {}) {
  let warned = false;
  const warn = (why) => {
    if (warned) return;
    warned = true;
    try { log.warn?.(`[EnginePolicy] the engine's command check could not run (${why}); the app's own check decides`); } catch { /* no log */ }
  };

  function engineVerdict(command, bash) {
    let where;
    try { where = launch(); } catch (error) { warn(error.message); return null; }
    if (!where?.python || !where.cwd) { warn('no Python runtime'); return null; }
    const env = { ...process.env, ...where.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' };
    delete env.PYTHONHOME;
    delete env.PYTHONPATH;
    const result = spawnSync(where.python, ['-B', '-c', SCRIPT], {
      cwd: where.cwd,
      env,
      input: JSON.stringify({ command, bash: Boolean(bash) }),
      encoding: 'utf8',
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 64 * 1024,
    });
    if (result.error || result.status !== 0) {
      warn(result.error?.message || `exit ${result.status}`);
      return null;
    }
    try {
      const answer = JSON.parse(result.stdout);
      if (!['allow', 'deny', 'redo'].includes(answer?.action)) throw new Error('no verdict');
      return answer;
    } catch (error) {
      warn(error.message);
      return null;
    }
  }

  /** Same shape as command-policy.js checkCommand: { allowed, rule?, reason? }. */
  function check(command, options = {}) {
    const own = fallback(command, options);
    if (!own?.allowed) return own;
    if (typeof command !== 'string') return own;
    const engine = engineVerdict(command, options.bash);
    if (!engine) return own;
    if (engine.action === 'allow') return own;
    return { allowed: false, rule: 'engine', reason: engine.reason || 'the engine refused this command' };
  }

  return { check };
}

module.exports = { createEnginePolicy };
