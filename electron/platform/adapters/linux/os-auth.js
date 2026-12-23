'use strict';
// Linux adapter for the system's own "is it you" prompt (capability auth.osPrompt): a fingerprint,
// through fprintd (the desktop's fingerprint service, the one GNOME and KDE sign-in use), with its
// own command-line tools: `fprintd-list <user>` asks whether a finger is enrolled, `fprintd-verify`
// with no argument checks a finger of the user who runs it.
//
// Why fprintd and not polkit: every stock polkit action that a desktop allows without an installed
// policy file of our own asks for an administrator's password (auth_admin), so it proves "someone
// who can administer this PC", not the person signed in. fprintd-verify proves the signed-in user
// (it checks only the calling user's own enrolled fingers), which is what Windows Hello proves.
//
// Rules of this file (as the Windows adapter):
//   - Two fixed commands. The only thing put into one is this account's own name, checked to be a
//     plain user name, for the enrolment question; nothing from the page ever is.
//   - Only an exit code 0 together with the line "Verify result: verify-match (done)" is a yes.
//     A no-match, a closed reader, a timeout, other text or too much text is never a proof.
//   - The prompt is only started from the running app. Under plain Node (the test runner) the
//     runner refuses it, so a test can never wait for a finger on someone's reader.
//
// Never run on a machine with a fingerprint reader (23 Dec 2026); tests use a fake runner.

const os = require('os');
const { spawn } = require('child_process');
const { PlatformError } = require('../../contract');

const METHOD = 'fprintd-verify';
const CHECK_KILL_MS = 10_000;
const PROMPT_KILL_MS = 60_000;
const MAX_OUTPUT = 8_192;

const NOT_INSTALLED = 'The fingerprint tools (fprintd-list, fprintd-verify) are not installed. Install fprintd (package fprintd on Ubuntu and Arch) and enrol a finger in the system settings.';

/** True inside the running app. Plain Node (the test runner, a script) is not the app. */
const insideApp = () => Boolean(process.versions && process.versions.electron);

/** A plain user name that may be passed as an argument; '' otherwise. */
function safeUser(name) {
  const s = String(name || '');
  return /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(s) ? s : '';
}

/**
 * Runs one of the two commands and nothing else. Resolves `{ code, stdout, timedOut, error }` and
 * never rejects. `job.kind` is 'list' or 'verify'.
 */
function runTool(job, { spawnImpl = spawn, inApp = insideApp, which = () => '' } = {}) {
  return new Promise((resolve) => {
    const refuse = (error) => resolve({ code: null, stdout: '', timedOut: false, error });
    let cmd;
    let args;
    if (job.kind === 'list') {
      const user = safeUser(job.user);
      if (!user) { refuse('bad_user'); return; }
      cmd = which('fprintd-list');
      args = [user];
    } else if (job.kind === 'verify') {
      if (!inApp()) { refuse('not_in_app'); return; }
      cmd = which('fprintd-verify');
      args = [];
    } else { refuse('not_a_fixed_command'); return; }
    if (!cmd) { refuse('not_installed'); return; }
    let out = '';
    let tooMuch = false;
    let done = false;
    let timer = null;
    const finish = (answer) => { if (!done) { done = true; clearTimeout(timer); resolve(answer); } };
    let child;
    try {
      child = spawnImpl(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, LC_ALL: 'C', LANG: 'C', LANGUAGE: 'C' } });
    } catch (err) {
      finish({ code: null, stdout: '', timedOut: false, error: String(err?.code || 'spawn_failed') });
      return;
    }
    if (!child || typeof child.on !== 'function' || !child.stdout) { finish({ code: null, stdout: '', timedOut: false, error: 'spawn_failed' }); return; }
    child.on('error', (err) => finish({ code: null, stdout: '', timedOut: false, error: String(err?.code || 'spawn_failed') }));
    timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      finish({ code: null, stdout: '', timedOut: true, error: '' });
    }, job.timeoutMs);
    const take = (chunk) => { if (out.length + chunk.length > MAX_OUTPUT) tooMuch = true; else out += chunk; };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', take);
    if (child.stderr) { child.stderr.setEncoding('utf8'); child.stderr.on('data', take); }
    child.on('close', (code) => finish(tooMuch ? { code, stdout: '', timedOut: false, error: 'too_much_output' } : { code, stdout: out, timedOut: false, error: '' }));
  });
}

/** `fprintd-list <user>` text -> 'available' | 'not_set_up' | 'no_device' | 'not_ready'. */
function readEnrolment(out) {
  const text = String(out?.stdout || '');
  if (/No devices available/i.test(text)) return 'no_device';
  if (/has no fingers enrolled/i.test(text)) return 'not_set_up';
  if (out?.code === 0 && /^\s*-\s*#\d+:\s*\S+/m.test(text)) return 'available';
  return 'not_ready';
}

/** The verify result word, or '' when the run is not one clean answer. */
function readVerify(out) {
  if (!out || out.error || out.timedOut === true || typeof out.stdout !== 'string') return '';
  const results = [...out.stdout.matchAll(/^Verify result:\s*([a-z-]{1,40})(?:\s*\(done\))?\s*$/gm)].map((m) => m[1]);
  if (!results.length) return '';
  return results[results.length - 1];
}

/** A run with nothing to read. */
function notRun(out) {
  if (out && out.timedOut === true) return new PlatformError('TIMED_OUT', 'The fingerprint reader was not used in time.');
  if (out && out.error === 'not_in_app') return new PlatformError('PLATFORM_RESTRICTION', 'The fingerprint check is only started from the running app.');
  if (out && (out.error === 'not_installed' || out.error === 'ENOENT')) return new PlatformError('DEPENDENCY_MISSING', NOT_INSTALLED);
  if (out && out.error && out.error !== 'too_much_output') return new PlatformError('DEPENDENCY_MISSING', 'The fingerprint tools did not start. Install fprintd again, then try once more.');
  return null;
}

/**
 * @param {object} [o]
 * @param {(job: { kind: 'list'|'verify', user?: string, timeoutMs: number }) => Promise<object>} [o.run]  a fake runner, for tests
 * @param {Function} [o.which]     PATH lookup
 * @param {string} [o.user]        this account's name (tests)
 */
function createAdapter({ run = null, which = null, user = null } = {}) {
  const onPath = which || ((name) => require('../../probes/tools').which(name, { os: 'linux' }));
  const start = typeof run === 'function' ? run : (job) => runTool(job, { which: onPath });
  const me = () => safeUser(user ?? (() => { try { return os.userInfo().username; } catch { return ''; } })());

  return {
    method: METHOD,

    /** `{ state }` from the enrolment question. Shows nothing and needs no finger. */
    async availability() {
      const name = me();
      if (!name) throw new PlatformError('VERIFICATION_FAILED', 'This account\'s name could not be read, so the fingerprint enrolment was not asked.');
      const out = await start({ kind: 'list', user: name, timeoutMs: CHECK_KILL_MS });
      const failure = notRun(out);
      if (failure) throw failure;
      return { state: readEnrolment(out) };
    },

    /** Resolves `{ verified: true }` only when fprintd itself answered verify-match. */
    async prompt() {
      const out = await start({ kind: 'verify', timeoutMs: PROMPT_KILL_MS });
      const failure = notRun(out);
      if (failure) throw failure;
      const result = readVerify(out);
      if (result === 'verify-match' && out.code === 0) return { verified: true };
      if (result === 'verify-no-match') throw new PlatformError('PERMISSION_DENIED', 'The fingerprint did not match. Start the check again.');
      if (result === 'verify-disconnected') throw new PlatformError('DEVICE_UNAVAILABLE', 'The fingerprint reader was disconnected.');
      if (/No fingers enrolled/i.test(out.stdout || '')) throw new PlatformError('DEPENDENCY_MISSING', 'No finger is enrolled for this account. Open the system settings (Users > Fingerprint Login) and enrol one.');
      throw new PlatformError('VERIFICATION_FAILED', 'fprintd gave no answer that could be read, so nothing is proved.');
    },
  };
}

module.exports = { createAdapter, runTool, readEnrolment, readVerify, safeUser, METHOD };
