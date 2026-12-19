'use strict';
// One way for the backend probes to start a program: no shell, a time limit, a fixed C locale (so
// tool output such as `pactl info` is not translated), and an answer that never throws.
// Tests pass a fake runner with the same shape instead of this one.

const { execFile } = require('child_process');

// First value, not a measurement: a probe that takes longer than this is reported as TIMED_OUT.
const DEFAULT_TIMEOUT_MS = 2500;
const MAX_OUTPUT = 512 * 1024;

/**
 * makeRunner() -> run(cmd, args, { timeoutMs }) -> Promise<{ code, stdout, stderr, timedOut, missing }>
 * `missing` is true when the program could not be started at all (ENOENT).
 */
function makeRunner({ exec = execFile, env = process.env } = {}) {
  const childEnv = { ...env, LC_ALL: 'C', LANG: 'C', LANGUAGE: 'C' };
  return function run(cmd, args = [], { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    return new Promise((resolve) => {
      let settled = false;
      const done = (answer) => { if (!settled) { settled = true; resolve(answer); } };
      try {
        exec(cmd, args, { timeout: timeoutMs, maxBuffer: MAX_OUTPUT, env: childEnv, windowsHide: true, shell: false, encoding: 'utf8' }, (err, stdout, stderr) => {
          const out = String(stdout || '');
          const errText = String(stderr || '');
          if (!err) return done({ code: 0, stdout: out, stderr: errText, timedOut: false, missing: false });
          const missing = err.code === 'ENOENT';
          const timedOut = Boolean(err.killed) && (err.signal === 'SIGTERM' || err.signal === 'SIGKILL');
          const code = typeof err.code === 'number' ? err.code : -1;
          return done({ code, stdout: out, stderr: errText || String(err.message || ''), timedOut, missing });
        });
      } catch (err) {
        done({ code: -1, stdout: '', stderr: String(err?.message || err), timedOut: false, missing: err?.code === 'ENOENT' });
      }
    });
  };
}

module.exports = { makeRunner, DEFAULT_TIMEOUT_MS };
