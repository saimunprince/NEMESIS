'use strict';
// Windows adapter for the system's own "is it you" prompt (capability auth.osPrompt): Windows
// Hello, through Windows.Security.Credentials.UI.UserConsentVerifier, started with Windows
// PowerShell 5.1 (part of every Windows 10 and 11).
//
// Rules of this file:
//   - The two scripts below are fixed text. Nothing is ever put into them: no name, no reason
//     from the page, no number. The sentence the prompt shows is fixed too. The runner starts
//     these two scripts and refuses any other text.
//   - A script answers with one line, `os-auth:<Name>`. Only the names Windows documents are
//     read. Anything else (other text, two lines, an exit code, a timeout) is no answer, and no
//     answer is never a proof.
//   - The prompt is only started from the running app. Under plain Node (the test runner) the
//     runner refuses it, so a test can never put a security prompt on someone's screen.
//
// The availability check was run on a Windows 11 PC on 16 Dec 2026. The prompt itself has not
// been tried by hand: it is started from a child process with no window of its own, so Windows
// may open it behind the Jarvis window.
//
// The answer names are the ones in that PC's Windows.Security.winmd. There "Verified" is the
// number 0, which is why a script prints the name and never the number: an empty answer read as
// a number would be a yes.

const path = require('path');
const { spawn } = require('child_process');
const { PlatformError } = require('../../contract');

const METHOD = 'powershell.UserConsentVerifier';

/**
 * What the prompt shows under Windows's own title. Fixed: never built from anything, and it
 * names no product, so neither a renamed product nor the assistant's chosen name (a setting,
 * which may hold an apostrophe) ever has to be put into the script.
 */
const REASON = 'Your assistant wants to make sure it is you.';
// It sits inside a single-quoted PowerShell string, so it stays letters, spaces and full stops.
if (!/^[A-Za-z .]+$/.test(REASON)) throw new Error('os-auth: the prompt sentence must be plain letters');

/**
 * How long this file waits for a script before it stops it. The scripts give up a little
 * earlier by themselves (8 s for the check, 60 s for the prompt) and take the prompt down.
 */
const CHECK_KILL_MS = 20_000;
const PROMPT_KILL_MS = 75_000;

/** Anything longer than this is not one of the answers. */
const MAX_OUTPUT = 2_048;

const ARGS = Object.freeze(['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand']);

// The two scripts share their first and last lines. WinRT calls are asynchronous; Windows
// PowerShell reaches them through AsTask, here with a cancellation token so that a prompt nobody
// answers is taken down again. No cmdlet from a module is used (Where-Object is built in), so
// nothing is loaded from disk beyond the .NET assembly named in the script.
const HEAD = Object.freeze([
  "$ErrorActionPreference = 'Stop'",
  'try {',
  "  [void][System.Reflection.Assembly]::Load('System.Runtime.WindowsRuntime, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089')",
  "  $asTask = @([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetParameters().Length -eq 2 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' -and $_.GetParameters()[1].ParameterType -eq [System.Threading.CancellationToken] })[0]",
  '  $verifier = [Windows.Security.Credentials.UI.UserConsentVerifier, Windows.Security.Credentials.UI, ContentType = WindowsRuntime]',
  '  $stop = [System.Threading.CancellationTokenSource]::new()',
]);
const TAIL = Object.freeze([
  "    [Console]::Out.WriteLine('os-auth:' + [string]$task.Result)",
  '  } else {',
  '    $stop.Cancel()',
  '    try { [void]$task.Wait(2000) } catch { }',
  "    [Console]::Out.WriteLine('os-auth:TimedOut')",
  '  }',
  '} catch {',
  "  [Console]::Out.WriteLine('os-auth:Error')",
  '}',
  '',
]);

/** "Is Windows Hello there for this account?" Shows nothing. */
const CHECK_SCRIPT = [
  ...HEAD,
  '  $answer = [Windows.Security.Credentials.UI.UserConsentVerifierAvailability, Windows.Security.Credentials.UI, ContentType = WindowsRuntime]',
  '  $task = $asTask.MakeGenericMethod($answer).Invoke($null, @($verifier::CheckAvailabilityAsync(), $stop.Token))',
  '  if ($task.Wait(8000)) {',
  ...TAIL,
].join('\n');

/** The prompt. The only thing put into it is the fixed sentence above. */
const REQUEST_SCRIPT = [
  ...HEAD,
  '  $answer = [Windows.Security.Credentials.UI.UserConsentVerificationResult, Windows.Security.Credentials.UI, ContentType = WindowsRuntime]',
  `  $task = $asTask.MakeGenericMethod($answer).Invoke($null, @($verifier::RequestVerificationAsync('${REASON}'), $stop.Token))`,
  '  if ($task.Wait(60000)) {',
  ...TAIL,
].join('\n');

/** UserConsentVerifierAvailability, as the platform layer names it. */
const AVAILABILITY = new Map([
  ['Available', 'available'],
  ['DeviceNotPresent', 'no_device'],
  ['NotConfiguredForUser', 'not_set_up'],
  ['DisabledByPolicy', 'policy'],
  ['DeviceBusy', 'busy'],
]);

/** UserConsentVerificationResult other than Verified: the contract's code and a plain sentence. */
const REFUSALS = new Map([
  ['Canceled', ['USER_CANCELLED', 'The Windows prompt was closed without an answer.']],
  ['DeviceNotPresent', ['DEVICE_UNAVAILABLE', 'Windows Hello has no way to check you on this PC.']],
  ['NotConfiguredForUser', ['DEPENDENCY_MISSING', 'Windows Hello is not set up for this account. Open Settings > Accounts > Sign-in options and set up a PIN, a fingerprint or face sign-in.']],
  ['DisabledByPolicy', ['PLATFORM_RESTRICTION', 'Windows Hello is switched off by a policy on this PC.']],
  ['DeviceBusy', ['DEVICE_UNAVAILABLE', 'Windows Hello is busy with another prompt.']],
  ['RetriesExhausted', ['PERMISSION_DENIED', 'Windows did not confirm you after several tries. Start the prompt again.']],
  ['TimedOut', ['TIMED_OUT', 'The Windows prompt was not answered in time.']],
]);

const NO_ANSWER = 'Windows gave no answer that could be read, so nothing is proved.';
const NOT_STARTED = 'Windows PowerShell did not start. It is part of Windows; enable Windows PowerShell 5.1 and try again.';

/** Always by its full path under the Windows folder, never by a PATH lookup. */
function powershellPath(env = process.env) {
  return path.win32.join(env.SystemRoot || env.windir || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/** True inside the running app. Plain Node (the test runner, a script) is not the app. */
const insideApp = () => Boolean(process.versions && process.versions.electron);

/**
 * Runs one of the two fixed scripts and nothing else. Resolves `{ code, stdout, timedOut, error }`
 * and never rejects. The script travels as an encoded command, so no quoting rule of any shell
 * applies to it.
 */
function runPowerShell({ script, timeoutMs }, { spawnImpl = spawn, env = process.env, inApp = insideApp } = {}) {
  return new Promise((resolve) => {
    const refuse = (error) => resolve({ code: null, stdout: '', timedOut: false, error });
    // Only the two scripts of this file are ever started: text from anywhere else is not run.
    if (script !== CHECK_SCRIPT && script !== REQUEST_SCRIPT) { refuse('not_a_fixed_script'); return; }
    // The prompt is only started from the running app.
    if (script === REQUEST_SCRIPT && !inApp()) { refuse('not_in_app'); return; }
    let out = '';
    let tooMuch = false;
    let done = false;
    let timer = null;
    const finish = (answer) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(answer);
    };
    let child;
    try {
      child = spawnImpl(powershellPath(env), [...ARGS, Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (err) {
      finish({ code: null, stdout: '', timedOut: false, error: String(err?.code || 'spawn_failed') });
      return;
    }
    if (!child || typeof child.on !== 'function') { finish({ code: null, stdout: '', timedOut: false, error: 'spawn_failed' }); return; }
    // First of all: a start that fails is reported as an 'error' event, and one nobody listens
    // to would take the whole app down.
    child.on('error', (err) => finish({ code: null, stdout: '', timedOut: false, error: String(err?.code || 'spawn_failed') }));
    if (!child.stdout) { finish({ code: null, stdout: '', timedOut: false, error: 'spawn_failed' }); return; }
    timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      finish({ code: null, stdout: '', timedOut: true, error: '' });
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (out.length + chunk.length > MAX_OUTPUT) tooMuch = true;
      else out += chunk;
    });
    child.on('close', (code) => finish(tooMuch ? { code, stdout: '', timedOut: false, error: 'too_much_output' } : { code, stdout: out, timedOut: false, error: '' }));
  });
}

/**
 * The one name a script answered with, or '' when the output is anything but exactly that:
 * a clean exit and one line `os-auth:<Name>`. (A byte-order mark in front is the console's, not
 * the script's.)
 */
function readAnswer(out) {
  if (!out || out.error || out.timedOut === true || out.code !== 0 || typeof out.stdout !== 'string') return '';
  const lines = out.stdout.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line !== '');
  if (lines.length !== 1) return '';
  const found = /^os-auth:([A-Za-z]{1,32})$/.exec(lines[0]);
  return found ? found[1] : '';
}

/** A run with nothing to read: the script did not come back in time, or was never started. */
function notRun(out) {
  if (out && out.timedOut === true) return new PlatformError('TIMED_OUT', 'Windows did not answer in time.');
  if (out && out.error === 'not_in_app') return new PlatformError('PLATFORM_RESTRICTION', 'The Windows prompt is only started from the running app.');
  if (out && out.error && out.error !== 'too_much_output') return new PlatformError('DEPENDENCY_MISSING', NOT_STARTED);
  return null;
}

/**
 * @param {object} [o]
 * @param {(job: { script: string, timeoutMs: number }) => Promise<object>} [o.run]  a fake runner, for tests
 * @param {Function} [o.spawnImpl]  a fake spawn under the real runner, for tests
 * @param {object} [o.env]
 */
function createAdapter({ run = null, spawnImpl = spawn, env = process.env } = {}) {
  const start = typeof run === 'function' ? run : (job) => runPowerShell(job, { spawnImpl, env });

  return {
    method: METHOD,

    /** `{ state }`: available, not_set_up, no_device, policy or busy. Shows nothing. */
    async availability() {
      const out = await start({ script: CHECK_SCRIPT, timeoutMs: CHECK_KILL_MS });
      const failed = notRun(out);
      if (failed) throw failed;
      const state = AVAILABILITY.get(readAnswer(out));
      if (!state) throw new PlatformError('VERIFICATION_FAILED', NO_ANSWER);
      return { state };
    },

    /** Resolves `{ verified: true }` only when Windows itself answered "Verified". */
    async prompt() {
      const out = await start({ script: REQUEST_SCRIPT, timeoutMs: PROMPT_KILL_MS });
      const failed = notRun(out);
      if (failed) throw failed;
      const name = readAnswer(out);
      if (name === 'Verified') return { verified: true };
      const refusal = REFUSALS.get(name);
      if (refusal) throw new PlatformError(refusal[0], refusal[1]);
      throw new PlatformError('VERIFICATION_FAILED', NO_ANSWER);
    },
  };
}

module.exports = { createAdapter, runPowerShell, readAnswer, powershellPath, CHECK_SCRIPT, REQUEST_SCRIPT, REASON, METHOD, ARGS, CHECK_KILL_MS, PROMPT_KILL_MS };
