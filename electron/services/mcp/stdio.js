'use strict';
// Ported from the owner's ERIX repo (core/mcp/stdio.py).
/**
 * The local wire: talk to an MCP server child process over stdio (newline-delimited JSON-RPC on
 * its stdin / stdout). `rpc(method, params)` writes a request and waits for the response with the
 * matching id; notifications and unrelated ids are skipped, server requests get a plain answer.
 *
 * Changes from the ERIX original: Node and async (one reader, a map of waiting calls, a deadline
 * per call instead of a reader thread per line); the child gets a small clean environment (never
 * the app's own variables) plus the connector's own values; no shell; Windows .cmd / .bat
 * launchers (npx, uvx shims) go through `cmd.exe /d /s /c` only with arguments that hold no cmd
 * metacharacters; close() kills the whole process tree (taskkill /T on Windows).
 */
const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');
const { request, notification, parseResult, answerServerRequest, isResponse, isServerRequest } = require('./protocol');
const shellEnv = require('../../platform/shell-env');

const IS_WINDOWS = process.platform === 'win32';
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_LINE_BYTES = 16 * 1024 * 1024;
const STDERR_TAIL = 2000;

// Passed through from the app's environment so ordinary launchers (node, npx, python, uvx) work.
// Everything else (the app's own settings, any keys in its environment) stays out.
const PASS_ENV = [
  'PATH', 'PATHEXT', 'SYSTEMROOT', 'SystemRoot', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'USERPROFILE',
  'HOME', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'USER', 'LOGNAME', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA',
  'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'CommonProgramFiles', 'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE', 'OS', 'LANG', 'LC_ALL', 'TERM', 'SHELL', 'XDG_RUNTIME_DIR',
  // EL-16: servers that open a window or talk to the session bus (Linux), and the per-user temp folder (macOS).
  'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME',
  'XDG_CACHE_HOME', 'TMPDIR',
];

// cmd.exe reads these inside an argument line: a .cmd / .bat launcher refuses arguments that hold one.
const CMD_META = /["&|<>^%!\r\n]/;

function baseEnv(source = process.env) {
  const out = {};
  for (const name of PASS_ENV) {
    const key = Object.keys(source).find((k) => k.toLowerCase() === name.toLowerCase());
    if (key && typeof source[key] === 'string' && !(key in out)) out[key] = source[key];
  }
  return out;
}

/** Full path of `command` on PATH (with PATHEXT on Windows), or '' when it cannot be found. */
function resolveCommand(command, env = process.env, exists = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }) {
  const cmd = String(command || '').trim();
  if (!cmd) return '';
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
  const exts = IS_WINDOWS ? String(env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map((e) => e.toLowerCase()) : [''];
  const withExt = (base) => {
    if (!IS_WINDOWS) return [base];
    const has = path.extname(base).toLowerCase();
    return has && exts.includes(has) ? [base] : exts.map((e) => base + e);
  };
  if (path.isAbsolute(cmd) || cmd.includes('/') || cmd.includes('\\')) {
    for (const candidate of withExt(path.resolve(cmd))) if (exists(candidate)) return candidate;
    return '';
  }
  for (const dir of String(env[pathKey] || '').split(path.delimiter).filter(Boolean)) {
    for (const candidate of withExt(path.join(dir, cmd))) if (exists(candidate)) return candidate;
  }
  return '';
}

const isBatch = (file) => /\.(cmd|bat)$/i.test(String(file || ''));

/**
 * How the child is started: { file, args, verbatim } — or throws with a plain reason.
 * A .cmd / .bat launcher runs through cmd.exe with each argument quoted; one holding a cmd
 * metacharacter is refused instead of being escaped.
 */
function launchPlan(resolved, args, comspec = process.env.ComSpec || process.env.COMSPEC || 'cmd.exe') {
  if (!isBatch(resolved)) return { file: resolved, args: [...args], verbatim: false };
  for (const a of [resolved, ...args]) {
    if (CMD_META.test(a)) throw Object.assign(new Error('This launcher is a .cmd / .bat script, and one of its arguments holds a character cmd.exe would read as a command ( " & | < > ^ % ! ). Remove it, or point to the program itself.'), { code: 'unsafe_args' });
  }
  const q = (a) => (/[\s]/.test(a) || a === '' ? `"${a}"` : a);
  return { file: comspec, args: ['/d', '/s', '/c', `"${[resolved, ...args].map(q).join(' ')}"`], verbatim: true };
}

function killTree(child) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  // Windows: the app's one process-tree kill (computer-runtime.js, the same taskkill /T /F). Elsewhere a
  // connector gets SIGTERM, then SIGKILL after 3 s, as before (DUP-04: only the Windows half is shared).
  if (IS_WINDOWS && child.pid && require('../computer-runtime').killProcessTree(child.pid)) return;
  // EL-16: on POSIX the whole family (npx leaves its node child running when only the top dies), children first.
  const { killTreePosix } = require('../process-tree');
  if (!IS_WINDOWS && child.pid) { try { killTreePosix(child.pid, { signal: 'SIGTERM' }); } catch { /* gone */ } }
  try { child.kill('SIGTERM'); } catch { /* gone */ }
  setTimeout(() => {
    if (!IS_WINDOWS && child.pid && child.exitCode === null) { try { killTreePosix(child.pid, { signal: 'SIGKILL' }); } catch { /* gone */ } }
    try { if (child.exitCode === null) child.kill('SIGKILL'); } catch { /* gone */ }
  }, 3000).unref?.();
}

class StdioTransport {
  /**
   * @param {object} o
   * @param {string} o.command   program name or path
   * @param {string[]} [o.args]
   * @param {Record<string,string>} [o.env]   the connector's own values (added to the clean base)
   * @param {string} [o.cwd]
   * @param {number} [o.timeoutMs]
   * @param {Function} [o.spawn]   injected for tests (same signature as child_process.spawn)
   * @param {Function} [o.resolve] injected for tests (command, env) -> full path
   */
  constructor({ command, args = [], env = {}, cwd, timeoutMs = DEFAULT_TIMEOUT_MS, spawn, resolve, onExit } = {}) {
    this._command = String(command || '');
    this._args = args.map(String);
    // EL-16: on Linux and macOS the user's login-shell PATH comes first (a Finder-launched app has a thin PATH).
    this._env = { ...baseEnv(shellEnv.loginEnv(process.env)), ...env };
    this._cwd = cwd || undefined;
    this._timeoutMs = timeoutMs;
    this._spawn = spawn || childProcess.spawn;
    this._resolve = resolve || resolveCommand;
    this._onExit = typeof onExit === 'function' ? onExit : null;
    this._child = null;
    this._id = 0;
    this._pending = new Map();
    this._buf = '';
    this._stderr = '';
    this._closed = false;
    this.exitInfo = null;
  }

  start() {
    if (this._child) return this;
    const resolved = this._resolve(this._command, this._env);
    if (!resolved) throw Object.assign(new Error(`The program "${this._command.slice(0, 120)}" was not found on this PC.`), { code: 'not_found' });
    const plan = launchPlan(resolved, this._args);
    const child = this._spawn(plan.file, plan.args, {
      env: this._env,
      cwd: this._cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false,
      windowsVerbatimArguments: plan.verbatim,
    });
    this._child = child;
    child.stdout.setEncoding?.('utf8');
    child.stderr?.setEncoding?.('utf8');
    child.stdout.on('data', (chunk) => this._onData(String(chunk)));
    child.stderr?.on('data', (chunk) => { this._stderr = (this._stderr + String(chunk)).slice(-STDERR_TAIL); });
    child.on('error', (err) => this._fail(Object.assign(new Error(`The server could not start: ${err.code || err.message}`), { code: 'spawn_failed' })));
    child.on('exit', (code, signal) => {
      this.exitInfo = { code, signal };
      this._fail(Object.assign(new Error(`The server stopped${code !== null && code !== undefined ? ` (exit code ${code})` : ''}.`), { code: 'server_exited' }));
      if (this._onExit) this._onExit(this.exitInfo);
    });
    child.stdin.on?.('error', () => { /* the exit handler reports it */ });
    return this;
  }

  /** The last few lines the server wrote to stderr (for a plain error message; never logged). */
  stderrTail() { return this._stderr; }

  _onData(chunk) {
    this._buf += chunk;
    if (this._buf.length > MAX_LINE_BYTES && !this._buf.includes('\n')) {
      this._fail(Object.assign(new Error('The server sent a message that is too large.'), { code: 'too_large' }));
      this.close();
      return;
    }
    let nl;
    while ((nl = this._buf.indexOf('\n')) >= 0) {
      const line = this._buf.slice(0, nl).trim();
      this._buf = this._buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; } // a stray log line on stdout: skip it
      this._onMessage(msg);
    }
  }

  _onMessage(msg) {
    if (isResponse(msg)) {
      const waiting = this._pending.get(msg.id);
      if (!waiting) return;
      this._pending.delete(msg.id);
      clearTimeout(waiting.timer);
      try { waiting.resolve(parseResult(msg)); } catch (err) { waiting.reject(err); }
      return;
    }
    if (isServerRequest(msg)) this._write(answerServerRequest(msg));
    // notifications: nothing to do
  }

  _write(obj) {
    if (!this._child || this._closed) throw Object.assign(new Error('The connection is closed.'), { code: 'closed' });
    this._child.stdin.write(`${JSON.stringify(obj)}\n`);
  }

  _fail(err) {
    for (const [id, waiting] of this._pending) {
      clearTimeout(waiting.timer);
      waiting.reject(err);
      this._pending.delete(id);
    }
  }

  rpc(method, params, { timeoutMs } = {}) {
    if (!this._child) this.start();
    if (this.exitInfo) return Promise.reject(Object.assign(new Error('The server has stopped.'), { code: 'server_exited' }));
    this._id += 1;
    const id = this._id;
    const wait = timeoutMs || this._timeoutMs;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(id);
        reject(Object.assign(new Error(`The server did not answer in ${Math.round(wait / 1000)} s.`), { code: 'timeout' }));
      }, wait);
      this._pending.set(id, { resolve, reject, timer });
      try {
        this._write(request(id, method, params));
      } catch (err) {
        clearTimeout(timer);
        this._pending.delete(id);
        reject(err);
      }
    });
  }

  async notify(method, params) {
    if (!this._child) this.start();
    this._write(notification(method, params));
  }

  close() {
    if (this._closed) return;
    this._closed = true;
    this._fail(Object.assign(new Error('The connection was closed.'), { code: 'closed' }));
    const child = this._child;
    if (!child) return;
    try { child.stdin.end(); } catch { /* gone */ }
    killTree(child);
  }
}

module.exports = { StdioTransport, resolveCommand, launchPlan, baseEnv, isBatch, CMD_META, PASS_ENV };
