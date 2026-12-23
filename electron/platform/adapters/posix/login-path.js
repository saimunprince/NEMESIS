'use strict';
// The user's login-shell PATH on Linux and macOS (EL-16). An app started from Finder, the Dock or a
// desktop launcher gets a thin PATH (macOS: /usr/bin:/bin:/usr/sbin:/sbin), so `npx`, `uvx`, Homebrew
// and nvm tools are "not found" for MCP connectors, and the brain's own shell commands miss them too.
// The fix the audit names: ask the user's own shell once, as a login and interactive shell, what
// PATH it builds, with a time limit, and put that first.
//
// Pure over injected { env, run, exists }, so every case is testable on any machine. Nothing is
// written anywhere; the answer is kept in memory for the life of the process.

const MARK_START = '__JARVIS_PATH_START__';
const MARK_END = '__JARVIS_PATH_END__';
const TIMEOUT_MS = 4000;
// Shells whose `-ilc` we know. Anything else (fish prints PATH with spaces, nushell differs) is not run.
const KNOWN_SHELLS = /\/(zsh|bash|sh|ksh|dash)$/;

/** The PATH between the markers of a shell's output, or '' (rc files may print banners around it). */
function parseLoginPath(text) {
  const s = String(text || '');
  const a = s.lastIndexOf(MARK_START);
  const b = s.lastIndexOf(MARK_END);
  if (a < 0 || b < a) return '';
  return s.slice(a + MARK_START.length, b).trim();
}

/** Join PATH lists in order, each folder once, empty parts dropped. */
function mergePaths(...lists) {
  const out = [];
  for (const list of lists) {
    for (const dir of String(list || '').split(':')) {
      const d = dir.trim();
      if (d && !out.includes(d)) out.push(d);
    }
  }
  return out.join(':');
}

/**
 * Ask the login shell for its PATH. { ok, path, source, reason }.
 * `run(file, args, opts)` is child_process.execFileSync-shaped (returns stdout, throws on failure / timeout).
 */
function resolveLoginPath({ env = process.env, run, exists = () => true, timeoutMs = TIMEOUT_MS } = {}) {
  const shell = String(env.SHELL || '').trim() || (exists('/bin/zsh') ? '/bin/zsh' : '/bin/bash');
  if (!KNOWN_SHELLS.test(shell)) return { ok: false, path: '', source: 'none', reason: `the login shell ${shell} is not one whose PATH is read (zsh, bash, sh, ksh, dash)` };
  if (!exists(shell)) return { ok: false, path: '', source: 'none', reason: `the login shell ${shell} was not found` };
  if (typeof run !== 'function') return { ok: false, path: '', source: 'none', reason: 'no way to run the shell' };
  let out = '';
  try {
    out = run(shell, ['-ilc', `printf '%s%s%s' '${MARK_START}' "$PATH" '${MARK_END}'`], {
      encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'ignore'],
      env: { HOME: env.HOME || '', USER: env.USER || '', LOGNAME: env.LOGNAME || '', SHELL: shell, TERM: 'dumb', PATH: env.PATH || '' },
    });
  } catch (err) {
    return { ok: false, path: '', source: 'none', reason: `the login shell did not answer (${err && err.code ? err.code : 'error'})` };
  }
  const found = parseLoginPath(out);
  if (!found) return { ok: false, path: '', source: 'none', reason: 'the login shell printed no PATH' };
  return { ok: true, path: found, source: shell, reason: '' };
}

/**
 * The environment with the login PATH first and the app's own PATH after it. When the shell cannot be
 * asked, the app's PATH is kept as it is (nothing guessed), and `reason` says why.
 */
function withLoginPath(env, resolved) {
  if (!resolved || !resolved.ok) return { ...env };
  return { ...env, PATH: mergePaths(resolved.path, env.PATH) };
}

module.exports = { parseLoginPath, mergePaths, resolveLoginPath, withLoginPath, MARK_START, MARK_END, TIMEOUT_MS };
