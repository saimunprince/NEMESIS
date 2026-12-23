'use strict';
// The environment for programs the app starts on the user's behalf (MCP connectors, the voice engine
// and so the brain's own shell commands): on Linux and macOS, the user's login-shell PATH first
// (EL-16, adapters/posix/login-path.js); on Windows the app's own environment, unchanged.
// Callers ask this module and never read the OS (docs/PLATFORM_ARCHITECTURE.md section 1).

const { execFileSync } = require('child_process');
const fs = require('fs');
const { current } = require('./index');
const loginPath = require('./adapters/posix/login-path');

let cached = null;

/**
 * { ok, path, source, reason } of the login shell's PATH, asked once per process (at most
 * loginPath.TIMEOUT_MS, the first time). Windows and unknown systems: { ok: false, source: 'none' }.
 */
function loginPathStatus({ desc = current(), env = process.env, run = execFileSync, exists = fs.existsSync, refresh = false } = {}) {
  if (desc.os !== 'linux' && desc.os !== 'macos') return { ok: false, path: '', source: 'none', reason: 'not a POSIX system' };
  if (!cached || refresh) cached = loginPath.resolveLoginPath({ env, run, exists });
  return cached;
}

/** `env` with the login-shell PATH in front (POSIX), or a plain copy (Windows, or the shell could not be asked). */
function loginEnv(env = process.env, opts = {}) {
  const status = loginPathStatus({ ...opts, env });
  return loginPath.withLoginPath(env, status);
}

/** Tests only. */
function _reset() { cached = null; }

module.exports = { loginEnv, loginPathStatus, _reset };
