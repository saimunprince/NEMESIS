'use strict';
// Proof by the system's own prompt (docs/MULTI_USER_IDENTITY_PLAN.md 5.8): the Windows and macOS
// adapters, the platform API in front of them, the identity half (os-proof.js) and the channels.
//
// Everything here runs on fakes: a fake script runner, a fake spawn, a fake systemPreferences.
// No prompt is ever shown and the real PowerShell is never started by this file.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const { invoke } = require('./_ipc-electron-stub');
const { ShimDatabase } = require('./_memory-sqlite-shim');
const { IdentityService, CONSENT_TEXT_VERSION } = require('../../electron/services/identity/service');
const { registerIdentityHandlers } = require('../../electron/main/ipc/identity-handlers');
const { createOsProof, META_KEY, CHECK_FRESH_MS } = require('../../electron/services/identity/os-proof');
const { createOsAuth, CAPABILITY, STATES, ADAPTERS } = require('../../electron/platform/os-auth');
const win = require('../../electron/platform/adapters/windows/os-auth');
const mac = require('../../electron/platform/adapters/macos/os-auth');
const lin = require('../../electron/platform/adapters/linux/os-auth');
const C = require('../../electron/platform/contract');
const { describe: describePc } = require('../../electron/platform');
const { resolveCapabilities, RULES } = require('../../electron/platform/capabilities');

const PIN = '482915';
const PIN2 = '730264';
const PIN3 = '915038';

const DESC = {
  windows: describePc({ platform: 'win32', arch: 'x64', env: {} }),
  macos: describePc({ platform: 'darwin', arch: 'arm64', env: {} }),
  x11: describePc({ platform: 'linux', arch: 'x64', env: { XDG_SESSION_TYPE: 'x11' } }),
  wayland: describePc({ platform: 'linux', arch: 'x64', env: { XDG_SESSION_TYPE: 'wayland' } }),
  other: describePc({ platform: 'freebsd', arch: 'x64', env: {} }),
};

// ── fakes ────────────────────────────────────────────────────────────────────

/** What the real runner gives back for a script that printed one answer and ended cleanly. */
const said = (name) => ({ code: 0, stdout: `os-auth:${name}\r\n`, timedOut: false, error: '' });
const printed = (stdout, extra = {}) => ({ code: 0, stdout, timedOut: false, error: '', ...extra });

/** Stands in for PowerShell: remembers every job and answers from `check` and `prompt`. */
function fakeRunner({ check = said('Available'), prompt = said('Verified') } = {}) {
  const runner = {
    jobs: [],
    check,
    prompt,
    /** Runs while the "prompt is open", before its answer comes back. */
    whileOpen: null,
    run: async (job) => {
      runner.jobs.push(job);
      if (job.script === win.CHECK_SCRIPT) return runner.check;
      if (job.script === win.REQUEST_SCRIPT) {
        if (runner.whileOpen) await runner.whileOpen();
        return runner.prompt;
      }
      throw new Error('a script that is not one of the two fixed ones');
    },
    checks: () => runner.jobs.filter((job) => job.script === win.CHECK_SCRIPT).length,
    prompts: () => runner.jobs.filter((job) => job.script === win.REQUEST_SCRIPT).length,
  };
  return runner;
}

/** The whole chain below the service, as on Windows, down to the fake runner. */
const windowsAuth = (runner) => createOsAuth({ desc: DESC.windows, options: { run: runner.run } });

function fakeSpawn() {
  const calls = [];
  const spawnImpl = (file, args, options) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stdout.setEncoding = () => {};
    child.killed = false;
    child.kill = () => { child.killed = true; };
    calls.push({ file, args, options, child });
    return child;
  };
  return { calls, spawnImpl };
}

function fakeTouchId({ can = true } = {}) {
  const system = {
    can,
    reasons: [],
    answer: () => Promise.resolve(),
    canPromptTouchID: () => system.can,
    promptTouchID: (reason) => { system.reasons.push(reason); return system.answer(); },
  };
  return system;
}

const codeOf = async (promise) => {
  try { await promise; return 'RESOLVED'; } catch (err) { return err instanceof C.PlatformError ? err.code : `THREW ${err && err.message}`; }
};

function memoryKeyStore() {
  const files = new Map();
  return {
    readObject: (file) => (files.has(file) ? JSON.parse(files.get(file)) : null),
    writeObject: (file, data) => { files.set(file, JSON.stringify(data)); },
  };
}

/** A made-up "person": a direction in space; readings are that direction plus a little noise. */
function person(seed, dim = 128) {
  let s = seed * 9973 + 17;
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648 - 0.5; };
  const base = Array.from({ length: dim }, rnd);
  return (noise = 0.05, n = 1) => Array.from({ length: n }, () => base.map((v) => v + rnd() * noise));
}

// Every temp folder and open database of this file: closed and removed when the file is done.
const made = [];
test.after(() => {
  for (const { service, dir } of made) {
    try { service.close(); } catch { /* already closed */ }
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* left to the system's own cleanup */ }
  }
});

function setup({ osAuth, ownerName = 'Owner One' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-os-proof-'));
  const audit = [];
  const events = [];
  const clock = { t: 1_800_000_000_000 };
  const state = { account: 'acct1' };
  const service = new IdentityService({
    rootDir: dir,
    ownerProvider: () => state.account,
    loadDriver: () => ShimDatabase,
    keyStore: memoryKeyStore(),
    isProtected: () => true,
    audit: (kind, fields) => audit.push({ kind, ...fields }),
    send: (event) => events.push(event),
    now: () => clock.t,
    log: { warn() {} },
    ...(osAuth === undefined ? {} : { osAuth }),
  });
  made.push({ service, dir });
  return { service, audit, events, clock, state, ownerName };
}

/** People on, with an Owner who has just proved themselves by PIN. */
function ready(options) {
  const ctx = setup(options);
  assert.equal(ctx.service.setEnabled({ enabled: true, ownerName: ctx.ownerName, pin: PIN }).ok, true);
  ctx.owner = ctx.service.listProfiles().profiles[0];
  return ctx;
}

/** People on, the switch on, and no proof left: where a person would reach for the prompt. */
function switchedOn(runner = fakeRunner(), options = {}) {
  const ctx = ready({ osAuth: windowsAuth(runner), ...options });
  const set = ctx.service.setOsProof({ on: true });
  assert.equal(set.ok, true, set.reason);
  ctx.service.endProof();
  ctx.audit.length = 0;
  ctx.runner = runner;
  return ctx;
}

function addPerson(ctx, name, role = 'family', pin = PIN2) {
  const saved = ctx.service.saveProfile({ name, role, pin });
  assert.equal(saved.ok, true, saved.reason);
  return saved.profile;
}

function enrolFace(ctx, profile, who) {
  assert.equal(ctx.service.setConsent({ profileId: profile.id, modality: 'face', granted: true, textVersion: CONSENT_TEXT_VERSION }).ok, true);
  const r = ctx.service.enrollFace({ profileId: profile.id, templates: who(0.05, 5) });
  assert.equal(r.ok, true, r.reason);
}

const proofState = (ctx) => ctx.service.status().state;
const osAuthEntries = (ctx) => ctx.audit.filter((e) => e.kind === 'identity_auth' && e.method === 'os');

// ── the Windows adapter: what counts as an answer ────────────────────────────

test('windows: each answer of the availability check has its own state, and only the check script is run for it', async () => {
  const table = [['Available', 'available'], ['NotConfiguredForUser', 'not_set_up'], ['DeviceNotPresent', 'no_device'], ['DisabledByPolicy', 'policy'], ['DeviceBusy', 'busy']];
  for (const [name, state] of table) {
    const runner = fakeRunner({ check: said(name) });
    assert.deepEqual(await win.createAdapter({ run: runner.run }).availability(), { state }, name);
    assert.equal(runner.jobs.length, 1);
    assert.equal(runner.jobs[0].script, win.CHECK_SCRIPT);
    assert.equal(runner.jobs[0].timeoutMs, win.CHECK_KILL_MS);
    assert.ok(STATES.includes(state));
  }
  // An answer that is not one of Windows's is no answer, not "available".
  for (const stdout of ['', 'Available\r\n', 'os-auth:Verified\r\n', 'os-auth:available\r\n', 'os-auth:constructor\r\n', 'os-auth:Error\r\n', 'os-auth:Available\r\nos-auth:Available\r\n']) {
    assert.equal(await codeOf(win.createAdapter({ run: fakeRunner({ check: printed(stdout) }).run }).availability()), 'VERIFICATION_FAILED', JSON.stringify(stdout));
  }
});

test('windows: the prompt is a yes only for the exact answer "Verified" from a clean run', async () => {
  const runner = fakeRunner();
  assert.deepEqual(await win.createAdapter({ run: runner.run }).prompt(), { verified: true });
  assert.equal(runner.jobs[0].script, win.REQUEST_SCRIPT);
  assert.equal(runner.jobs[0].timeoutMs, win.PROMPT_KILL_MS);
  // The byte-order mark some consoles put in front is not part of the answer.
  assert.deepEqual(await win.createAdapter({ run: fakeRunner({ prompt: printed('\uFEFFos-auth:Verified\r\n') }).run }).prompt(), { verified: true });

  // Every other answer Windows documents is a refusal with its own code.
  const refusals = [
    ['Canceled', 'USER_CANCELLED'], ['RetriesExhausted', 'PERMISSION_DENIED'], ['NotConfiguredForUser', 'DEPENDENCY_MISSING'],
    ['DisabledByPolicy', 'PLATFORM_RESTRICTION'], ['DeviceNotPresent', 'DEVICE_UNAVAILABLE'], ['DeviceBusy', 'DEVICE_UNAVAILABLE'],
    ['TimedOut', 'TIMED_OUT'],
  ];
  for (const [name, code] of refusals) {
    assert.equal(await codeOf(win.createAdapter({ run: fakeRunner({ prompt: said(name) }).run }).prompt()), code, name);
  }
});

test('windows: a timeout, a PowerShell that did not start and every kind of unexpected output are "not proved"', async () => {
  const cases = [
    ['stopped after the wait', { code: null, stdout: '', timedOut: true, error: '' }, 'TIMED_OUT'],
    ['a timeout with an answer beside it', printed('os-auth:Verified\r\n', { timedOut: true }), 'TIMED_OUT'],
    ['PowerShell is not there', { code: null, stdout: '', timedOut: false, error: 'ENOENT' }, 'DEPENDENCY_MISSING'],
    ['an error with an answer beside it', printed('os-auth:Verified\r\n', { error: 'EPIPE' }), 'DEPENDENCY_MISSING'],
    ['started outside the app', { code: null, stdout: '', timedOut: false, error: 'not_in_app' }, 'PLATFORM_RESTRICTION'],
    ['no output', printed(''), 'VERIFICATION_FAILED'],
    ['the bare word', printed('Verified\r\n'), 'VERIFICATION_FAILED'],
    ['lower case', printed('os-auth:verified\r\n'), 'VERIFICATION_FAILED'],
    ['words after it', printed('os-auth:Verified now\r\n'), 'VERIFICATION_FAILED'],
    ['a space before it', printed(' os-auth:Verified\r\n'), 'VERIFICATION_FAILED'],
    ['a space after it', printed('os-auth:Verified \r\n'), 'VERIFICATION_FAILED'],
    ['a refusal, then a yes', printed('os-auth:Canceled\r\nos-auth:Verified\r\n'), 'VERIFICATION_FAILED'],
    ['the yes twice', printed('os-auth:Verified\r\nos-auth:Verified\r\n'), 'VERIFICATION_FAILED'],
    ['a warning line first', printed('WARNING: something\r\nos-auth:Verified\r\n'), 'VERIFICATION_FAILED'],
    ['console noise around it', printed('#< CLIXML\r\n<Objs Version="1.1.0.1"></Objs>\r\nos-auth:Verified\r\n'), 'VERIFICATION_FAILED'],
    ['the script gave up', printed('os-auth:Error\r\n'), 'VERIFICATION_FAILED'],
    ['a word of the other question', printed('os-auth:Available\r\n'), 'VERIFICATION_FAILED'],
    ['an unknown word', printed('os-auth:Maybe\r\n'), 'VERIFICATION_FAILED'],
    ['a name every object has', printed('os-auth:constructor\r\n'), 'VERIFICATION_FAILED'],
    ['a failed exit', printed('os-auth:Verified\r\n', { code: 1 }), 'VERIFICATION_FAILED'],
    ['no exit code', printed('os-auth:Verified\r\n', { code: null }), 'VERIFICATION_FAILED'],
    ['too much output', { code: 0, stdout: '', timedOut: false, error: 'too_much_output' }, 'VERIFICATION_FAILED'],
    ['bytes, not text', printed(Buffer.from('os-auth:Verified\r\n')), 'VERIFICATION_FAILED'],
    ['nothing came back', null, 'VERIFICATION_FAILED'],
    ['a number came back', 7, 'VERIFICATION_FAILED'],
    ['true came back', true, 'VERIFICATION_FAILED'],
  ];
  for (const [label, out, code] of cases) {
    assert.equal(await codeOf(win.createAdapter({ run: fakeRunner({ prompt: out }).run }).prompt()), code, label);
  }
  // readAnswer is the one reader of a run: only one clean line gives a name, and none of these is the yes.
  assert.equal(win.readAnswer(said('Verified')), 'Verified');
  for (const [label, out] of cases) assert.notEqual(win.readAnswer(out), 'Verified', label);
  for (const out of [printed(''), printed('Verified\r\n'), printed(' os-auth:Verified\r\n'), printed('os-auth:Verified \r\n'), printed('os-auth:Verified\r\nos-auth:Verified\r\n'), printed('os-auth:Verified\r\n', { code: 1 }), null]) {
    assert.equal(win.readAnswer(out), '');
  }
});

// ── the Windows adapter: the scripts and how they are started ────────────────

test('windows: the two scripts are fixed text, and the prompt shows one fixed sentence', () => {
  assert.equal(typeof win.CHECK_SCRIPT, 'string');
  assert.equal(typeof win.REQUEST_SCRIPT, 'string');
  // The check never asks for a prompt; the request asks once, with the fixed sentence.
  assert.equal(win.CHECK_SCRIPT.includes('RequestVerificationAsync'), false);
  assert.equal(win.CHECK_SCRIPT.split('CheckAvailabilityAsync()').length, 2);
  assert.equal(win.REQUEST_SCRIPT.split('RequestVerificationAsync(').length, 2);
  assert.ok(win.REQUEST_SCRIPT.includes(`RequestVerificationAsync('${win.REASON}')`));
  assert.match(win.REASON, /^[A-Za-z .]+$/, 'nothing in the sentence can end the quoted string it sits in');
  assert.equal(win.REASON, 'Your assistant wants to make sure it is you.');
  assert.doesNotMatch(win.REASON, /jarvis/i, 'no product or assistant name: a rename never has to reach the script');
  // No placeholder was left in, and nothing is read from the environment, a file or the input.
  for (const script of [win.CHECK_SCRIPT, win.REQUEST_SCRIPT]) {
    for (const leftover of ['${', 'undefined', '[object', '__']) assert.equal(script.includes(leftover), false, leftover);
    assert.doesNotMatch(script, /\$env:|\$args|\$input|Get-Content|Read-Host|Invoke-Expression|iex\b|Start-Process|DownloadString/i);
    // The only quoted texts are the ones written in the adapter.
    const quoted = [...script.matchAll(/'([^']*)'/g)].map((m) => m[1]);
    for (const text of quoted) assert.match(text, /^(Stop|AsTask|IAsyncOperation`1|os-auth:(TimedOut|Error)?|System\.Runtime\.WindowsRuntime, Version=4\.0\.0\.0, Culture=neutral, PublicKeyToken=b77a5c561934e089|Your assistant wants to make sure it is you\.)$/, text);
  }
  // Loading the file again gives the same text: it is not built from anything that changes.
  const file = require.resolve('../../electron/platform/adapters/windows/os-auth');
  const first = { check: win.CHECK_SCRIPT, request: win.REQUEST_SCRIPT };
  delete require.cache[file];
  const again = require(file);
  assert.equal(again.CHECK_SCRIPT, first.check);
  assert.equal(again.REQUEST_SCRIPT, first.request);
});

test('windows runner: PowerShell by its full path, fixed arguments, the script as an encoded command, no shell', async () => {
  const fake = fakeSpawn();
  const running = win.runPowerShell({ script: win.CHECK_SCRIPT, timeoutMs: 5_000 }, { spawnImpl: fake.spawnImpl, env: { SystemRoot: 'D:\\Win' } });
  assert.equal(fake.calls.length, 1);
  const { file, args, options, child } = fake.calls[0];
  assert.equal(file, 'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.deepEqual(args.slice(0, 4), ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand']);
  assert.equal(args.length, 5);
  assert.equal(Buffer.from(args[4], 'base64').toString('utf16le'), win.CHECK_SCRIPT);
  assert.deepEqual(options, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  child.stdout.emit('data', 'os-auth:Avail');
  child.stdout.emit('data', 'able\r\n');
  child.emit('close', 0);
  assert.deepEqual(await running, said('Available'));
  // With no SystemRoot the Windows folder is the usual one; PATH is never searched.
  assert.equal(win.powershellPath({}), 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.equal(win.powershellPath({ PATH: 'C:\\evil', Path: 'C:\\evil' }), 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
});

test('windows runner: it starts the two fixed scripts and no other text', async () => {
  for (const script of ['Write-Output os-auth:Verified', `${win.REQUEST_SCRIPT} `, `${win.CHECK_SCRIPT}\n# more`, '', null, undefined, 7, { toString: () => win.REQUEST_SCRIPT }]) {
    for (const inApp of [() => true, () => false]) {
      const fake = fakeSpawn();
      const out = await win.runPowerShell({ script, timeoutMs: 5_000 }, { spawnImpl: fake.spawnImpl, inApp });
      assert.deepEqual(out, { code: null, stdout: '', timedOut: false, error: 'not_a_fixed_script' });
      assert.equal(fake.calls.length, 0, 'nothing was started');
    }
  }
});

test('windows runner: the prompt is only started from the running app, so never by a test run', async () => {
  // As this suite runs (plain Node, the default): refused before anything is started.
  assert.equal(process.versions.electron, undefined, 'this suite runs under plain Node');
  const plain = fakeSpawn();
  assert.deepEqual(await win.runPowerShell({ script: win.REQUEST_SCRIPT, timeoutMs: 5_000 }, { spawnImpl: plain.spawnImpl }), { code: null, stdout: '', timedOut: false, error: 'not_in_app' });
  assert.equal(plain.calls.length, 0);
  // The adapter as the app builds it (no fake runner) goes through the same refusal.
  const built = fakeSpawn();
  assert.equal(await codeOf(win.createAdapter({ spawnImpl: built.spawnImpl }).prompt()), 'PLATFORM_RESTRICTION');
  assert.equal(built.calls.length, 0);
  // And the whole chain from the platform API down: a failure, nothing started.
  const chain = fakeSpawn();
  const answer = await createOsAuth({ desc: DESC.windows, options: { spawnImpl: chain.spawnImpl } }).prompt();
  assert.equal(answer.success, false);
  assert.equal(answer.errorCode, 'PLATFORM_RESTRICTION');
  assert.equal(chain.calls.length, 0);

  // Inside the app it is started, with the request script.
  const app = fakeSpawn();
  const running = win.runPowerShell({ script: win.REQUEST_SCRIPT, timeoutMs: 5_000 }, { spawnImpl: app.spawnImpl, inApp: () => true });
  assert.equal(app.calls.length, 1);
  assert.equal(Buffer.from(app.calls[0].args[4], 'base64').toString('utf16le'), win.REQUEST_SCRIPT);
  app.calls[0].child.stdout.emit('data', 'os-auth:Canceled\r\n');
  app.calls[0].child.emit('close', 0);
  assert.deepEqual(await running, said('Canceled'));
  // The harmless question may be asked from anywhere.
  const check = fakeSpawn();
  const asked = win.runPowerShell({ script: win.CHECK_SCRIPT, timeoutMs: 5_000 }, { spawnImpl: check.spawnImpl, inApp: () => false });
  assert.equal(check.calls.length, 1);
  check.calls[0].child.emit('close', 0);
  await asked;
});

test('windows runner: a script that does not come back is stopped, and a late answer changes nothing', async () => {
  const fake = fakeSpawn();
  const running = win.runPowerShell({ script: win.CHECK_SCRIPT, timeoutMs: 15 }, { spawnImpl: fake.spawnImpl });
  const out = await running;
  assert.deepEqual(out, { code: null, stdout: '', timedOut: true, error: '' });
  assert.equal(fake.calls[0].child.killed, true);
  fake.calls[0].child.stdout.emit('data', 'os-auth:Available\r\n');
  fake.calls[0].child.emit('close', 0);
  assert.equal(win.readAnswer(out), '');

  // A spawn that fails, a child that reports an error, and far too much output.
  const thrown = await win.runPowerShell({ script: win.CHECK_SCRIPT, timeoutMs: 5_000 }, { spawnImpl: () => { throw Object.assign(new Error('no'), { code: 'EACCES' }); } });
  assert.deepEqual(thrown, { code: null, stdout: '', timedOut: false, error: 'EACCES' });
  const broken = fakeSpawn();
  const failing = win.runPowerShell({ script: win.CHECK_SCRIPT, timeoutMs: 5_000 }, { spawnImpl: broken.spawnImpl });
  broken.calls[0].child.emit('error', Object.assign(new Error('gone'), { code: 'ENOENT' }));
  assert.deepEqual(await failing, { code: null, stdout: '', timedOut: false, error: 'ENOENT' });
  // A child that came back without its output (the system is out of handles): no crash, and
  // the 'error' event that follows has a listener.
  let bare = null;
  const handleless = win.runPowerShell({ script: win.CHECK_SCRIPT, timeoutMs: 5_000 }, { spawnImpl: () => { bare = new EventEmitter(); return bare; } });
  assert.equal(bare.listenerCount('error'), 1);
  bare.emit('error', Object.assign(new Error('too many'), { code: 'EMFILE' }));
  assert.deepEqual(await handleless, { code: null, stdout: '', timedOut: false, error: 'spawn_failed' });
  assert.deepEqual(await win.runPowerShell({ script: win.CHECK_SCRIPT, timeoutMs: 5_000 }, { spawnImpl: () => null }), { code: null, stdout: '', timedOut: false, error: 'spawn_failed' });
  const loud = fakeSpawn();
  const flooding = win.runPowerShell({ script: win.CHECK_SCRIPT, timeoutMs: 5_000 }, { spawnImpl: loud.spawnImpl });
  loud.calls[0].child.stdout.emit('data', 'os-auth:Available\r\n');
  loud.calls[0].child.stdout.emit('data', 'x'.repeat(5_000));
  loud.calls[0].child.emit('close', 0);
  assert.deepEqual(await flooding, { code: 0, stdout: '', timedOut: false, error: 'too_much_output' });
});

// ── the macOS adapter (a fake systemPreferences; never run on a Mac) ─────────

test('macos: Touch ID is a yes only when the system promise resolves, with one fixed sentence', async () => {
  const system = fakeTouchId();
  const adapter = mac.createAdapter({ systemPreferences: system });
  assert.deepEqual(await adapter.availability(), { state: 'available' });
  assert.deepEqual(await adapter.prompt(), { verified: true });
  assert.deepEqual(system.reasons, [mac.REASON]);
  assert.match(mac.REASON, /^[a-z ]+$/);

  // A refusal or a closed prompt (Electron rejects for both).
  system.answer = () => Promise.reject(new Error('Canceled by user.'));
  assert.equal(await codeOf(adapter.prompt()), 'PERMISSION_DENIED');
  system.answer = () => { throw new Error('boom'); };
  assert.equal(await codeOf(adapter.prompt()), 'PERMISSION_DENIED');

  // Not usable: nothing is shown.
  system.reasons.length = 0;
  for (const can of [false, 'yes', 1, null, undefined]) {
    system.can = can;
    assert.deepEqual(await adapter.availability(), { state: 'not_ready' });
    assert.equal(await codeOf(adapter.prompt()), 'DEVICE_UNAVAILABLE');
  }
  assert.equal(system.reasons.length, 0);
});

test('macos: a prompt nobody answers times out, and its late yes does not count', async () => {
  const system = fakeTouchId();
  let finish = null;
  system.answer = () => new Promise((resolve) => { finish = resolve; });
  const adapter = mac.createAdapter({ systemPreferences: system, timeoutMs: 15 });
  assert.equal(await codeOf(adapter.prompt()), 'TIMED_OUT');
  finish();
  await new Promise((resolve) => setTimeout(resolve, 5));
  // Outside the app there is no systemPreferences: a typed failure, not a crash.
  assert.equal(await codeOf(mac.createAdapter().prompt()), 'PLATFORM_RESTRICTION');
  assert.equal(await codeOf(mac.createAdapter({ systemPreferences: { canPromptTouchID: () => true } }).availability()), 'PLATFORM_RESTRICTION');
});

// ── the platform API: one adapter per system, contract results, no fake success ──

test('platform: offered on Windows and macOS; on Linux only with the fprintd tools; the capability rule says the same', () => {
  const NONE = () => '';
  for (const [name, desc] of Object.entries(DESC)) {
    const loaded = [];
    const adapters = { windows: () => { loaded.push('windows'); return win; }, macos: () => { loaded.push('macos'); return mac; }, linux: () => { loaded.push('linux'); return lin; } };
    const api = createOsAuth({ desc, adapters, which: NONE });
    const rule = RULES[CAPABILITY]({ desc, which: NONE });
    const wanted = name === 'windows' || name === 'macos';
    assert.equal(api.supported, wanted, name);
    assert.equal(rule.status === 'Implemented but not manually verified', wanted, name);
    assert.equal(api.reason, wanted ? '' : rule.reason, name);
    assert.deepEqual(loaded, [], 'no adapter is loaded before it is used');
    assert.equal(Object.prototype.hasOwnProperty.call(ADAPTERS, desc.os), name !== 'other', 'an adapter file exists for each system the rule can offer it on');
    // The capability is part of what the app reports about itself.
    const reported = resolveCapabilities({ desc, secrets: { available: true, backend: '', protected: true }, which: NONE }).capabilities[CAPABILITY];
    assert.deepEqual(reported, rule);
    assert.notEqual(reported.status, 'Verified');
  }
  assert.ok(C.CAPABILITIES.includes(CAPABILITY));
  // Linux without fprintd: a dependency, with polkit named as not used and why.
  const without = RULES[CAPABILITY]({ desc: DESC.x11, which: NONE });
  assert.equal(without.status, 'Requires dependency');
  assert.match(without.reason, /polkit.*administrator, not the person signed in/);
  assert.match(without.fix, /fprintd/);
  // With both tools on PATH: offered, never "Verified".
  const tools = (n) => (['fprintd-list', 'fprintd-verify'].includes(n) ? `/usr/bin/${n}` : '');
  const withTools = RULES[CAPABILITY]({ desc: DESC.wayland, which: tools });
  assert.equal(withTools.status, 'Implemented but not manually verified');
  assert.equal(createOsAuth({ desc: DESC.wayland, which: tools, adapters: { linux: () => lin } }).supported, true);
  // One tool alone is not enough.
  assert.equal(RULES[CAPABILITY]({ desc: DESC.wayland, which: (n) => (n === 'fprintd-verify' ? '/usr/bin/fprintd-verify' : '') }).status, 'Requires dependency');
});

test('platform: Linux without fprintd answers "not offered" with the reason, and no adapter is touched', async () => {
  for (const desc of [DESC.x11, DESC.wayland, DESC.other]) {
    const adapters = { windows: () => { throw new Error('must not load'); }, macos: () => { throw new Error('must not load'); }, linux: () => { throw new Error('must not load'); } };
    const api = createOsAuth({ desc, adapters, which: () => '' });
    for (const answer of [await api.availability(), await api.prompt()]) {
      assert.equal(answer.success, false);
      assert.equal(answer.errorCode, 'UNSUPPORTED_CAPABILITY');
      assert.equal(answer.errorMessage, api.reason);
      assert.deepEqual(C.problems(answer), []);
    }
  }
  // An OS name that every object has as a property is not an adapter.
  assert.equal(createOsAuth({ desc: { os: 'constructor', environment: 'unknown' } }).supported, false);
});

// ── Linux: fprintd ───────────────────────────────────────────────────────────

const FP_TOOLS = (n) => (['fprintd-list', 'fprintd-verify'].includes(n) ? `/usr/bin/${n}` : '');
const FP_LIST_OK = 'found 1 devices\nDevice at /net/reactivated/Fprint/Device/0\nUsing device /net/reactivated/Fprint/Device/0\nFingerprints for user someone on Synaptics Sensors (press):\n - #0: right-index-finger\n';
const FP_VERIFY_OK = 'Using device /net/reactivated/Fprint/Device/0\nListing enrolled fingers:\n - #0: right-index-finger\nVerify started!\nVerifying: right-index-finger\nVerify result: verify-match (done)\n';
const fpRun = (answers) => {
  const jobs = [];
  const run = async (job) => { jobs.push(job); const a = answers[job.kind]; return typeof a === 'function' ? a(job) : a; };
  run.jobs = jobs;
  return run;
};
const linuxAuth = (run) => createOsAuth({ desc: DESC.wayland, which: FP_TOOLS, options: { run, user: 'someone' } });

test('linux fprintd: availability reads the enrolment of this account only, and shows nothing', async () => {
  const run = fpRun({ list: { code: 0, stdout: FP_LIST_OK, timedOut: false, error: '' } });
  const there = await linuxAuth(run).availability();
  assert.deepEqual(C.problems(there), []);
  assert.equal(there.success, true);
  assert.deepEqual(there.result, { available: true, state: 'available' });
  assert.equal(there.executionMethod, lin.METHOD);
  assert.deepEqual(run.jobs.map((j) => [j.kind, j.user]), [['list', 'someone']], 'only the list question, with this account\'s name');
  const cases = [
    ['User someone has no fingers enrolled for Synaptics Sensors.\n', 0, 'not_set_up'],
    ['No devices available\n', 1, 'no_device'],
    ['something else\n', 1, 'not_ready'],
  ];
  for (const [stdout, code, state] of cases) {
    const r = await linuxAuth(fpRun({ list: { code, stdout, timedOut: false, error: '' } })).availability();
    assert.deepEqual(r.result, { available: false, state }, stdout);
  }
  const slow = await linuxAuth(fpRun({ list: { code: null, stdout: '', timedOut: true, error: '' } })).availability();
  assert.equal(slow.success, false);
  assert.equal(slow.errorCode, 'TIMED_OUT');
  // A user name that is not a plain name is never passed on.
  assert.equal(lin.safeUser('someone; rm -rf'), '');
  assert.equal(lin.safeUser('-rf'), '');
  assert.equal(lin.safeUser('some.one_2'), 'some.one_2');
});

test('linux fprintd: only exit 0 with "verify-match (done)" proves; everything else fails', async () => {
  const yes = await linuxAuth(fpRun({ verify: { code: 0, stdout: FP_VERIFY_OK, timedOut: false, error: '' } })).prompt();
  assert.deepEqual(C.problems(yes), []);
  assert.equal(yes.success, true);
  assert.equal(yes.verificationStatus, 'verified');
  const noes = [
    [{ code: 1, stdout: FP_VERIFY_OK.replace('verify-match', 'verify-no-match'), timedOut: false, error: '' }, 'PERMISSION_DENIED'],
    [{ code: 1, stdout: FP_VERIFY_OK, timedOut: false, error: '' }, 'VERIFICATION_FAILED'],
    [{ code: 0, stdout: 'Verify started!\n', timedOut: false, error: '' }, 'VERIFICATION_FAILED'],
    [{ code: 0, stdout: 'Verify result: verify-match (done) and more\n', timedOut: false, error: '' }, 'VERIFICATION_FAILED'],
    [{ code: 1, stdout: 'Verify result: verify-disconnected (done)\n', timedOut: false, error: '' }, 'DEVICE_UNAVAILABLE'],
    [{ code: 1, stdout: 'No fingers enrolled for this device.\n', timedOut: false, error: '' }, 'DEPENDENCY_MISSING'],
    [{ code: null, stdout: '', timedOut: true, error: '' }, 'TIMED_OUT'],
    [{ code: null, stdout: '', timedOut: false, error: 'not_installed' }, 'DEPENDENCY_MISSING'],
    [{ code: null, stdout: '', timedOut: false, error: 'too_much_output' }, 'VERIFICATION_FAILED'],
  ];
  for (const [answer, code] of noes) {
    const no = await linuxAuth(fpRun({ verify: answer })).prompt();
    assert.equal(no.success, false, JSON.stringify(answer));
    assert.equal(no.errorCode, code, JSON.stringify(answer));
    assert.deepEqual(C.problems(no), []);
  }
});

test('linux fprintd: the real runner never starts the verify outside the app, nor an unknown command', async () => {
  let spawned = 0;
  const spawnImpl = () => { spawned += 1; throw new Error('must not spawn'); };
  const notApp = await lin.runTool({ kind: 'verify', timeoutMs: 100 }, { spawnImpl, inApp: () => false, which: FP_TOOLS });
  assert.equal(notApp.error, 'not_in_app');
  const other = await lin.runTool({ kind: 'shell', timeoutMs: 100 }, { spawnImpl, inApp: () => true, which: FP_TOOLS });
  assert.equal(other.error, 'not_a_fixed_command');
  const badUser = await lin.runTool({ kind: 'list', user: '--help', timeoutMs: 100 }, { spawnImpl, inApp: () => true, which: FP_TOOLS });
  assert.equal(badUser.error, 'bad_user');
  const missing = await lin.runTool({ kind: 'list', user: 'someone', timeoutMs: 100 }, { spawnImpl, inApp: () => true, which: () => '' });
  assert.equal(missing.error, 'not_installed');
  assert.equal(spawned, 0);
  // Under the test runner the default is "not the app".
  const adapter = lin.createAdapter({ which: FP_TOOLS, user: 'someone' });
  await assert.rejects(adapter.prompt(), (err) => err.code === 'PLATFORM_RESTRICTION');
});

test('platform: every answer keeps the contract; a yes is "verified" and nothing else is a success', async () => {
  const yes = await windowsAuth(fakeRunner()).prompt();
  assert.deepEqual(C.problems(yes), []);
  assert.deepEqual({ success: yes.success, status: yes.verificationStatus, result: yes.result, platform: yes.platform, capability: yes.capability, method: yes.executionMethod },
    { success: true, status: 'verified', result: { verified: true }, platform: 'windows', capability: CAPABILITY, method: win.METHOD });

  const there = await windowsAuth(fakeRunner()).availability();
  assert.deepEqual(C.problems(there), []);
  assert.deepEqual({ success: there.success, status: there.verificationStatus, result: there.result }, { success: true, status: 'not-applicable', result: { available: true, state: 'available' } });
  const notThere = await windowsAuth(fakeRunner({ check: said('NotConfiguredForUser') })).availability();
  assert.deepEqual(notThere.result, { available: false, state: 'not_set_up' });
  assert.equal(notThere.success, true, 'the question was answered; the answer is no');

  for (const name of ['Canceled', 'RetriesExhausted', 'NotConfiguredForUser', 'DisabledByPolicy', 'DeviceNotPresent', 'DeviceBusy', 'TimedOut', 'Error', 'Maybe']) {
    const no = await windowsAuth(fakeRunner({ prompt: said(name) })).prompt();
    assert.equal(no.success, false, name);
    assert.equal(no.result, null, name);
    assert.deepEqual(C.problems(no), [], name);
  }
  const mac1 = await createOsAuth({ desc: DESC.macos, options: { systemPreferences: fakeTouchId() } }).prompt();
  assert.deepEqual(C.problems(mac1), []);
  assert.equal(mac1.success, true);
  assert.equal(mac1.platform, 'macos');
});

test('platform: an adapter that answers anything but the system\'s own yes never comes back as a success', async () => {
  const broken = (prompt, availability = async () => ({ state: 'available' })) => createOsAuth({
    desc: DESC.windows,
    adapters: { windows: () => ({ createAdapter: () => ({ method: 'broken', prompt, availability }) }) },
  });
  for (const payload of [undefined, null, true, 'verified', {}, { verified: 'yes' }, { verified: 1 }, { ok: true }, []]) {
    const answer = await broken(async () => payload).prompt();
    assert.equal(answer.success, false, JSON.stringify(payload));
    assert.equal(answer.errorCode, 'VERIFICATION_FAILED');
    assert.deepEqual(C.problems(answer), []);
  }
  // A crash keeps its text to itself: the answer is a fixed sentence.
  const crashed = await broken(async () => { throw new Error('C:\\Users\\someone\\secret path'); }).prompt();
  assert.equal(crashed.errorCode, 'VERIFICATION_FAILED');
  assert.equal(crashed.errorMessage.includes('someone'), false);
  const badCode = await broken(async () => { throw new C.PlatformError('NOT_A_CODE', 'x'); }).prompt();
  assert.equal(badCode.errorCode, 'VERIFICATION_FAILED');
  // An adapter that cannot even be built.
  const unbuilt = createOsAuth({ desc: DESC.windows, adapters: { windows: () => { throw new Error('no file'); } } });
  assert.equal((await unbuilt.prompt()).success, false);
  assert.equal((await unbuilt.availability()).success, false);
  // The same for the question: a state nobody defined is no answer.
  for (const state of [undefined, 'yes', 'Available', 'constructor']) {
    const answer = await broken(async () => ({ verified: true }), async () => ({ state })).availability();
    assert.equal(answer.success, false, String(state));
  }
});

// ── identity: off by default ─────────────────────────────────────────────────

test('off by default: with People off nothing is asked, shown or written', async () => {
  const runner = fakeRunner();
  const ctx = setup({ osAuth: windowsAuth(runner) });
  assert.deepEqual(ctx.service.status().osProof, { supported: true, available: false, on: false, reason: 'not_checked' });
  assert.deepEqual(await ctx.service.osProofStatus(), { ok: true, osProof: { supported: true, available: false, on: false, reason: 'not_checked' } });
  assert.deepEqual(await ctx.service.proveByOs(), { ok: false, reason: 'disabled' });
  assert.deepEqual(ctx.service.setOsProof({ on: true }), { ok: false, reason: 'disabled' });
  assert.equal(runner.jobs.length, 0, 'the system was not even asked whether it has a prompt');
  assert.deepEqual(ctx.audit, []);
  assert.deepEqual(ctx.events, []);
  assert.equal(ctx.service.decide('manage_people', { channel: 'typed' }).reason, 'identity_off');
});

test('off by default: with People on and the switch off the prompt is refused and never started', async () => {
  const runner = fakeRunner();
  const ctx = ready({ osAuth: windowsAuth(runner) });
  ctx.service.endProof();
  ctx.audit.length = 0;
  assert.equal(ctx.service.status().osProof.on, false);
  assert.deepEqual(await ctx.service.proveByOs(), { ok: false, reason: 'os_proof_off' });
  assert.equal(runner.jobs.length, 0);
  assert.equal(proofState(ctx).authenticated, false);
  assert.deepEqual(ctx.audit, []);
});

test('a service that was handed no prompt reports "not offered" and behaves as before', async () => {
  const ctx = ready();
  assert.deepEqual(ctx.service.status().osProof, { supported: false, available: false, on: false, reason: 'not_offered' });
  assert.deepEqual(await ctx.service.osProofStatus(), { ok: true, osProof: { supported: false, available: false, on: false, reason: 'not_offered' } });
  assert.deepEqual(ctx.service.setOsProof({ on: true }), { ok: false, reason: 'not_offered' });
  assert.deepEqual(await ctx.service.proveByOs(), { ok: false, reason: 'os_proof_off' });
  // Even with the setting written by hand there is nothing to show.
  ctx.service.store.meta.set(META_KEY, '1');
  assert.deepEqual(await ctx.service.proveByOs(), { ok: false, reason: 'not_offered' });
  assert.equal(proofState(ctx).proofMethod, 'pin', 'the PIN proof from switching on is untouched');
});

test('Linux without fprintd: not offered, with the reason, and the switch cannot be put on', async () => {
  const ctx = ready({ osAuth: createOsAuth({ desc: DESC.wayland, which: () => '' }) });
  assert.deepEqual(ctx.service.status().osProof, { supported: false, available: false, on: false, reason: 'not_offered' });
  assert.deepEqual((await ctx.service.osProofStatus()).osProof.reason, 'not_offered');
  assert.deepEqual(ctx.service.setOsProof({ on: true }), { ok: false, reason: 'not_offered' });
  ctx.service.store.meta.set(META_KEY, '1');
  assert.deepEqual(await ctx.service.proveByOs(), { ok: false, reason: 'not_offered' });
});

// ── identity: is it there ────────────────────────────────────────────────────

test('availability: asked only when the page asks, remembered for a while, and reported in status()', async () => {
  const runner = fakeRunner();
  const ctx = ready({ osAuth: windowsAuth(runner) });
  assert.equal(runner.jobs.length, 0, 'switching People on asks nothing');
  assert.deepEqual(ctx.service.status().osProof, { supported: true, available: false, on: false, reason: 'not_checked' });

  assert.deepEqual(await ctx.service.osProofStatus(), { ok: true, osProof: { supported: true, available: true, on: false, reason: '' } });
  assert.equal(runner.checks(), 1);
  assert.equal(runner.prompts(), 0, 'asking shows nothing');
  assert.deepEqual(ctx.service.status().osProof, { supported: true, available: true, on: false, reason: '' });

  // Two callers at once share one question; a recent answer is reused.
  await Promise.all([ctx.service.osProofStatus(), ctx.service.osProofStatus()]);
  assert.equal(runner.checks(), 1);
  ctx.clock.t += CHECK_FRESH_MS;
  runner.check = said('NotConfiguredForUser');
  const [a, b] = await Promise.all([ctx.service.osProofStatus(), ctx.service.osProofStatus()]);
  assert.equal(runner.checks(), 2);
  assert.deepEqual(a.osProof, { supported: true, available: false, on: false, reason: 'not_set_up' });
  assert.deepEqual(b, a);
});

test('availability: every "no" has its reason, and a timeout or unreadable output is not "available"', async () => {
  const table = [
    [said('DeviceNotPresent'), 'no_device'], [said('DisabledByPolicy'), 'policy'], [said('DeviceBusy'), 'busy'], [said('NotConfiguredForUser'), 'not_set_up'],
    [{ code: null, stdout: '', timedOut: true, error: '' }, 'timeout'],
    [{ code: null, stdout: '', timedOut: false, error: 'ENOENT' }, 'error'],
    [printed('os-auth:Verified\r\n'), 'error'], [printed('Available'), 'error'], [printed(''), 'error'], [null, 'error'],
  ];
  const runner = fakeRunner();
  const ctx = ready({ osAuth: windowsAuth(runner) });
  for (const [check, reason] of table) {
    runner.check = check;
    ctx.clock.t += CHECK_FRESH_MS;
    assert.deepEqual((await ctx.service.osProofStatus()).osProof, { supported: true, available: false, on: false, reason }, reason);
  }
  assert.equal(runner.checks(), table.length);
  assert.equal(runner.prompts(), 0);

  // A prompt layer that breaks its own promises is "error" too, never "available".
  const layer = { supported: true, availability: null, prompt: async () => null };
  const loose = ready({ osAuth: layer });
  const lies = [
    async () => { throw new Error('x'); }, async () => null, async () => true, async () => ({ success: true }),
    async () => ({ success: true, result: { available: true, state: 'busy' } }),
    async () => ({ success: true, result: { available: 'yes', state: 'available' } }),
    async () => ({ success: true, result: { available: false, state: 'available' } }),
    async () => ({ success: false, result: { available: true, state: 'available' }, errorCode: 'VERIFICATION_FAILED' }),
  ];
  for (const availability of lies) {
    layer.availability = availability;
    loose.clock.t += CHECK_FRESH_MS;
    assert.deepEqual((await loose.service.osProofStatus()).osProof, { supported: true, available: false, on: false, reason: 'error' });
  }
});

// ── identity: the switch ─────────────────────────────────────────────────────

test('the switch: only the Owner, only after the Owner\'s PIN', async () => {
  const runner = fakeRunner();
  const ctx = ready({ osAuth: windowsAuth(runner) });
  const admin = addPerson(ctx, 'Admin Two', 'admin', PIN2);

  assert.deepEqual(ctx.service.setOsProof({ on: 'yes' }), { ok: false, reason: 'bad_input' });
  assert.deepEqual(ctx.service.setOsProof({}), { ok: false, reason: 'bad_input' });
  assert.deepEqual(ctx.service.setOsProof(), { ok: false, reason: 'bad_input' });

  // Nobody proved.
  ctx.service.endProof();
  assert.deepEqual(ctx.service.setOsProof({ on: true }), { ok: false, reason: 'prove_first' });
  // An Admin may manage people, but this decides what can prove the Owner.
  assert.equal(ctx.service.authenticate({ profileId: admin.id, pin: PIN2 }).ok, true);
  assert.deepEqual(ctx.service.setOsProof({ on: true }), { ok: false, reason: 'owner_only' });
  assert.equal(ctx.service.status().osProof.on, false);

  // The Owner, by PIN.
  assert.equal(ctx.service.authenticate({ profileId: ctx.owner.id, pin: PIN }).ok, true);
  ctx.audit.length = 0;
  ctx.events.length = 0;
  const on = ctx.service.setOsProof({ on: true });
  assert.equal(on.ok, true);
  assert.equal(on.status.osProof.on, true);
  assert.deepEqual(ctx.audit, [{ kind: 'identity_change', what: 'os_proof_on', by: ctx.owner.id }]);
  assert.deepEqual(ctx.events.map((e) => e.type), ['changed']);
  // Saying the same again writes nothing.
  assert.equal(ctx.service.setOsProof({ on: true }).ok, true);
  assert.equal(ctx.audit.length, 1);
  assert.equal(runner.jobs.length, 0, 'the switch itself starts nothing');

  // A proof made by the prompt cannot change what the prompt may do: the PIN is asked.
  ctx.service.endProof();
  assert.equal((await ctx.service.proveByOs()).ok, true);
  assert.equal(proofState(ctx).proofMethod, 'os');
  assert.deepEqual(ctx.service.setOsProof({ on: false }), { ok: false, reason: 'pin_needed' });
  assert.equal(ctx.service.status().osProof.on, true);
  // An Admin cannot switch it off either.
  assert.equal(ctx.service.authenticate({ profileId: admin.id, pin: PIN2 }).ok, true);
  assert.deepEqual(ctx.service.setOsProof({ on: false }), { ok: false, reason: 'owner_only' });

  assert.equal(ctx.service.authenticate({ profileId: ctx.owner.id, pin: PIN }).ok, true);
  ctx.audit.length = 0;
  assert.equal(ctx.service.setOsProof({ on: false }).ok, true);
  assert.deepEqual(ctx.audit, [{ kind: 'identity_change', what: 'os_proof_off', by: ctx.owner.id }]);
  ctx.service.endProof();
  assert.deepEqual(await ctx.service.proveByOs(), { ok: false, reason: 'os_proof_off' });
});

test('the switch is kept per signed-in account, and switching People off and on does not turn it on', async () => {
  const ctx = switchedOn();
  assert.equal(ctx.service.status().osProof.on, true);
  ctx.state.account = 'acct2';
  ctx.service.accountChanged();
  assert.equal(ctx.service.setEnabled({ enabled: true, ownerName: 'Owner Two', pin: PIN3 }).ok, true);
  assert.equal(ctx.service.status().osProof.on, false, 'another account starts with it off');
  ctx.state.account = 'acct1';
  ctx.service.accountChanged();
  assert.equal(ctx.service.status().osProof.on, true);

  // People off: the switch reads off and the prompt is refused; back on, it is as the Owner left it.
  assert.equal(ctx.service.authenticate({ profileId: ctx.owner.id, pin: PIN }).ok, true);
  assert.equal(ctx.service.setEnabled({ enabled: false }).ok, true);
  assert.equal(ctx.service.status().osProof.on, false);
  assert.deepEqual(await ctx.service.proveByOs(), { ok: false, reason: 'disabled' });
});

// ── identity: the proof ──────────────────────────────────────────────────────

test('success: the system says yes and the Owner is proved, exactly as by PIN', async () => {
  const ctx = switchedOn();
  assert.equal(proofState(ctx).authenticated, false);
  assert.equal(ctx.service.decide('manage_people', { channel: 'typed', quiet: true }).effect, 'deny', 'nobody is recognised yet');

  const r = await ctx.service.proveByOs();
  assert.equal(r.ok, true, r.reason);
  assert.equal(ctx.runner.prompts(), 1);
  const state = r.status.state;
  assert.deepEqual({ state: state.state, profileId: state.profileId, authenticated: state.authenticated, proofMethod: state.proofMethod, role: state.role },
    { state: 'authenticated', profileId: ctx.owner.id, authenticated: true, proofMethod: 'os', role: 'owner' });
  assert.equal(ctx.service.decide('manage_people', { channel: 'typed' }).effect, 'allow');
  assert.equal(ctx.service.decide('credentials', { channel: 'typed' }).effect, 'allow');
  // The audit entry: the method, and nothing else about the prompt.
  assert.deepEqual(osAuthEntries(ctx), [{ kind: 'identity_auth', ok: true, profile: ctx.owner.id, method: 'os' }]);

  // The same window a PIN gives.
  const osWindow = state.proofUntil - ctx.clock.t;
  ctx.service.endProof();
  const pin = ctx.service.authenticate({ profileId: ctx.owner.id, pin: PIN });
  assert.equal(pin.status.state.proofUntil - ctx.clock.t, osWindow);
  assert.equal(osWindow, ctx.service.fusion.times.proofMs);
});

test('the proof ends exactly when a PIN proof ends: the same event, the same outcome, whichever way it was made', async () => {
  const me = person(1);
  const kid = person(2);
  const stranger = person(9);
  const myVoice = person(1, 192);
  const kidVoice = person(2, 192);
  const strangerVoice = person(9, 192);
  const VOICE_MODEL = { name: 'm1', version: '1' };
  const prepare = () => {
    const ctx = ready({ osAuth: windowsAuth(fakeRunner()) });
    ctx.kid = addPerson(ctx, 'Kid');
    enrolFace(ctx, ctx.owner, me);
    enrolFace(ctx, ctx.kid, kid);
    for (const [profile, who] of [[ctx.owner, myVoice], [ctx.kid, kidVoice]]) {
      assert.equal(ctx.service.setConsent({ profileId: profile.id, modality: 'voice', granted: true, textVersion: CONSENT_TEXT_VERSION }).ok, true);
      assert.equal(ctx.service.enrollVoice({ profileId: profile.id, templates: who(0.05, 4), model: VOICE_MODEL }).ok, true);
    }
    assert.equal(ctx.service.setOsProof({ on: true }).ok, true);
    ctx.service.endProof();
    return ctx;
  };
  // What happens, and whether a proof is over after it.
  const events = [
    ['the timer runs out', (ctx) => { ctx.clock.t += ctx.service.fusion.times.proofMs; }, true],
    ['one millisecond before the timer', (ctx) => { ctx.clock.t += ctx.service.fusion.times.proofMs - 1; }, false],
    ['the screen locks', (ctx) => ctx.service.reset('lock-screen'), true],
    ['the PC sleeps', (ctx) => ctx.service.reset('suspend'), true],
    ['the app locks', (ctx) => ctx.service.reset('app_locked'), true],
    ['"end proof"', (ctx) => ctx.service.endProof(), true],
    ['sign-out', (ctx) => ctx.service.accountChanged(), true],
    ['People is switched off', (ctx) => ctx.service.setEnabled({ enabled: false }), true],
    ['another person alone at the screen', (ctx) => ctx.service.observeFaces({ faces: [kid(0.05, 3)] }), true],
    // D1/D3: a voice never ends a proof; that speech is simply not the proven person's.
    ['somebody else speaks', (ctx) => ctx.service.observeVoice({ probes: kidVoice(0.05, 1), model: VOICE_MODEL }), false],
    ['a voice nobody enrolled speaks', (ctx) => ctx.service.observeVoice({ probes: strangerVoice(0.05, 1), model: VOICE_MODEL }), false],
    ['the Owner is seen', (ctx) => ctx.service.observeFaces({ faces: [me(0.05, 3)] }), false],
    ['the Owner speaks', (ctx) => ctx.service.observeVoice({ probes: myVoice(0.05, 1), model: VOICE_MODEL }), false],
    // D3: the Owner has face samples, so a look with faces and not the Owner's ends the proof.
    ['a face nobody enrolled is seen', (ctx) => ctx.service.observeFaces({ faces: [stranger(0.05, 3)] }), true],
    ['the Owner and another person are seen', (ctx) => ctx.service.observeFaces({ faces: [me(0.05, 3), kid(0.05, 3)] }), false],
    ['the camera goes off', (ctx) => ctx.service.cameraOff(), false],
  ];
  // Everything about the state but how the proof was made.
  const seen = (ctx) => {
    const view = (channel) => {
      const s = ctx.service.fusion.snapshot(channel);
      return { state: s.state, owner: s.profileId === ctx.owner.id, authenticated: s.authenticated, left: s.proofUntil ? s.proofUntil - ctx.clock.t : 0, basis: s.basis, conflict: s.conflict };
    };
    return {
      typed: view('typed'),
      voice: view('voice'),
      manage: ctx.service.decide('manage_people', { channel: 'typed', quiet: true }).effect,
      spoken: ctx.service.decide('payments', { quiet: true }).effect,
      ended: ctx.service.fusion.lastProofEnd(),
    };
  };
  // Two households that differ in nothing but the way the Owner proves.
  const homes = { os: prepare(), pin: prepare() };
  for (const [name, happen, over] of events) {
    const after = {};
    for (const how of ['os', 'pin']) {
      const ctx = homes[how];
      // The same start for every event: People on, nobody seen, nobody heard, nobody proved.
      if (!ctx.service.isEnabled()) assert.equal(ctx.service.setEnabled({ enabled: true, pin: PIN }).ok, true);
      ctx.service.reset('next_event');
      // Looks are at least 2 s apart (service.js LOOK_MIN_GAP_MS): every event's look counts.
      ctx.clock.t += 2_000;
      assert.equal(proofState(ctx).authenticated, false);
      const proved = how === 'os' ? await ctx.service.proveByOs() : ctx.service.authenticate({ profileId: ctx.owner.id, pin: PIN });
      assert.equal(proved.ok, true, `${name}, ${how}: ${proved.reason}`);
      assert.equal(proofState(ctx).proofMethod, how);
      assert.equal(proofState(ctx).authenticated, true);
      happen(ctx);
      assert.equal(proofState(ctx).authenticated, !over, `${name}: a proof made by ${how} is ${over ? 'over' : 'still there'}`);
      assert.equal(proofState(ctx).proofMethod, over ? '' : how);
      after[how] = seen(ctx);
    }
    assert.deepEqual(after.os, after.pin, name);
  }
});

test('refusal: a closed prompt, too many tries and "not set up" prove nobody', async () => {
  const table = [['Canceled', 'cancelled'], ['RetriesExhausted', 'not_proved'], ['NotConfiguredForUser', 'unavailable'], ['DisabledByPolicy', 'unavailable'], ['DeviceNotPresent', 'unavailable'], ['DeviceBusy', 'unavailable']];
  const ctx = switchedOn();
  for (const [name, reason] of table) {
    ctx.runner.prompt = said(name);
    ctx.audit.length = 0;
    const shown = ctx.runner.prompts();
    assert.deepEqual(await ctx.service.proveByOs(), { ok: false, reason }, name);
    assert.equal(ctx.runner.prompts(), shown + 1, name);
    assert.equal(proofState(ctx).authenticated, false, name);
    assert.equal(proofState(ctx).profileId, null, name);
    assert.deepEqual(osAuthEntries(ctx), [{ kind: 'identity_auth', ok: false, profile: ctx.owner.id, method: 'os' }], name);
    assert.equal(ctx.audit.some((e) => e.kind === 'identity_auth' && e.ok === true), false);
  }
  // A refusal leaves nothing behind: the next yes still counts.
  ctx.runner.prompt = said('Verified');
  assert.equal((await ctx.service.proveByOs()).ok, true);
});

test('refusal: after "cannot be used" the system is asked again instead of trusting the old answer', async () => {
  const runner = fakeRunner();
  const ctx = switchedOn(runner);
  assert.equal((await ctx.service.osProofStatus()).osProof.available, true);
  runner.prompt = said('NotConfiguredForUser');
  runner.check = said('NotConfiguredForUser');
  assert.deepEqual(await ctx.service.proveByOs(), { ok: false, reason: 'unavailable' });
  assert.equal(ctx.service.status().osProof.available, false);
  assert.deepEqual((await ctx.service.osProofStatus()).osProof, { supported: true, available: false, on: true, reason: 'not_set_up' });
  assert.equal(runner.checks(), 2, 'asked again, inside the time an answer is normally reused');
});

test('timeout: a prompt nobody answers proves nobody', async () => {
  for (const prompt of [{ code: null, stdout: '', timedOut: true, error: '' }, said('TimedOut')]) {
    const ctx = switchedOn(fakeRunner({ prompt }));
    assert.deepEqual(await ctx.service.proveByOs(), { ok: false, reason: 'timeout' });
    assert.equal(proofState(ctx).authenticated, false);
    assert.deepEqual(osAuthEntries(ctx), [{ kind: 'identity_auth', ok: false, profile: ctx.owner.id, method: 'os' }]);
  }
});

test('garbage output: anything but the one exact answer proves nobody', async () => {
  const outputs = [
    printed(''), printed('Verified\r\n'), printed('os-auth:verified\r\n'), printed('os-auth:Verified now\r\n'), printed(' os-auth:Verified\r\n'),
    printed('os-auth:Canceled\r\nos-auth:Verified\r\n'), printed('os-auth:Verified\r\nos-auth:Verified\r\n'), printed('junk\r\nos-auth:Verified\r\n'),
    printed('os-auth:Error\r\n'), printed('os-auth:Available\r\n'), printed('os-auth:Maybe\r\n'), printed('os-auth:constructor\r\n'), printed('{"verified":true}\r\n'),
    printed('os-auth:Verified\r\n', { code: 1 }), printed('os-auth:Verified\r\n', { code: null }), printed('os-auth:Verified\r\n', { error: 'EPIPE' }),
    { code: 0, stdout: '', timedOut: false, error: 'too_much_output' }, printed(Buffer.from('os-auth:Verified\r\n')), null, undefined, 7, true, 'os-auth:Verified',
  ];
  const runner = fakeRunner();
  const ctx = switchedOn(runner);
  for (const prompt of outputs) {
    // Set here, not through the fake's options: an undefined option would bring its own "Verified" back.
    runner.prompt = prompt;
    ctx.audit.length = 0;
    const label = String(JSON.stringify(prompt));
    const shown = runner.prompts();
    const r = await ctx.service.proveByOs();
    assert.equal(runner.prompts(), shown + 1, label);
    assert.equal(r.ok, false, label);
    assert.ok(['not_proved', 'unavailable'].includes(r.reason), `${label} -> ${r.reason}`);
    assert.equal(proofState(ctx).authenticated, false, label);
    assert.equal(proofState(ctx).profileId, null, label);
    assert.equal(ctx.audit.some((e) => e.kind === 'identity_auth' && e.ok === true), false, label);
    assert.deepEqual(osAuthEntries(ctx), [{ kind: 'identity_auth', ok: false, profile: ctx.owner.id, method: 'os' }], label);
  }
});

test('a prompt layer that lies about its own answer proves nobody', async () => {
  const answers = [
    undefined, null, true, 'verified', {},
    { success: true },
    { success: true, verificationStatus: 'verified' },
    { success: true, verificationStatus: 'verified', result: {} },
    { success: true, verificationStatus: 'verified', result: { verified: 'yes' } },
    { success: true, verificationStatus: 'unverified', result: { verified: true } },
    { success: 'true', verificationStatus: 'verified', result: { verified: true } },
    { success: false, verificationStatus: 'verified', result: { verified: true }, errorCode: 'USER_CANCELLED' },
  ];
  const layer = { supported: true, availability: async () => null, prompt: async () => null, shown: 0 };
  const ctx = ready({ osAuth: layer });
  assert.equal(ctx.service.setOsProof({ on: true }).ok, true);
  ctx.service.endProof();
  for (const answer of answers) {
    const label = String(JSON.stringify(answer));
    layer.prompt = async () => { layer.shown += 1; return answer; };
    const r = await ctx.service.proveByOs();
    assert.equal(r.ok, false, label);
    assert.equal(proofState(ctx).authenticated, false, label);
    assert.equal(ctx.audit.some((e) => e.kind === 'identity_auth' && e.ok === true && e.method === 'os'), false, label);
  }
  assert.equal(layer.shown, answers.length, 'each of them was really asked');
  // A prompt that throws.
  layer.prompt = async () => { throw new Error('x'); };
  assert.deepEqual(await ctx.service.proveByOs(), { ok: false, reason: 'not_proved' });
  // And it can be used again afterwards: the "prompt is open" mark was cleared.
  assert.deepEqual(await ctx.service.proveByOs(), { ok: false, reason: 'not_proved' });
  // The whole and honest answer is the only one that counts.
  layer.prompt = async () => ({ success: true, verificationStatus: 'verified', result: { verified: true } });
  assert.equal((await ctx.service.proveByOs()).ok, true);
});

// ── identity: who is at the screen ───────────────────────────────────────────

test('a different person at the screen: the prompt is not shown', async () => {
  const kid = person(2);
  const runner = fakeRunner();
  const ctx = ready({ osAuth: windowsAuth(runner) });
  const child = addPerson(ctx, 'Kid');
  enrolFace(ctx, child, kid);
  assert.equal(ctx.service.setOsProof({ on: true }).ok, true);
  ctx.service.endProof();
  ctx.audit.length = 0;

  ctx.service.observeFaces({ faces: [kid(0.05, 3)] });
  assert.equal(ctx.service.fusion.snapshot('typed').profileId, child.id, 'the typed channel recognises the other person');
  assert.deepEqual(await ctx.service.proveByOs(), { ok: false, reason: 'other_person' });
  assert.equal(runner.prompts(), 0, 'no prompt was put on the screen');
  assert.equal(proofState(ctx).authenticated, false);
  assert.deepEqual(osAuthEntries(ctx), [{ kind: 'identity_auth', ok: false, profile: ctx.owner.id, method: 'os' }]);

  // The same when that person is recognised by their own PIN instead of their face.
  ctx.service.cameraOff();
  assert.equal(ctx.service.authenticate({ profileId: child.id, pin: PIN2 }).ok, true);
  assert.deepEqual(await ctx.service.proveByOs(), { ok: false, reason: 'other_person' });
  assert.equal(runner.prompts(), 0);
  assert.equal(proofState(ctx).profileId, child.id, 'their own proof is left alone');
});

test('a different person sits down while the prompt is open: its yes does not count', async () => {
  const kid = person(2);
  const runner = fakeRunner();
  const ctx = ready({ osAuth: windowsAuth(runner) });
  const child = addPerson(ctx, 'Kid');
  enrolFace(ctx, child, kid);
  assert.equal(ctx.service.setOsProof({ on: true }).ok, true);
  ctx.service.endProof();
  ctx.audit.length = 0;

  runner.whileOpen = () => { ctx.service.observeFaces({ faces: [kid(0.05, 3)] }); };
  assert.deepEqual(await ctx.service.proveByOs(), { ok: false, reason: 'other_person' });
  assert.equal(runner.prompts(), 1);
  assert.equal(proofState(ctx).authenticated, false);
  assert.equal(ctx.audit.some((e) => e.kind === 'identity_auth' && e.ok === true), false);
});

test('the Owner at the screen, a stranger, two faces or nobody: the prompt is shown', async () => {
  const me = person(1);
  const kid = person(2);
  const stranger = person(9);
  const looks = {
    'nobody seen': () => [],
    'the Owner': () => [me(0.05, 3)],
    'a face nobody enrolled': () => [stranger(0.05, 3)],
    'the Owner and someone else': () => [me(0.05, 3), kid(0.05, 3)],
  };
  const runner = fakeRunner();
  const ctx = ready({ osAuth: windowsAuth(runner) });
  enrolFace(ctx, ctx.owner, me);
  enrolFace(ctx, addPerson(ctx, 'Kid'), kid);
  assert.equal(ctx.service.setOsProof({ on: true }).ok, true);
  for (const [name, faces] of Object.entries(looks)) {
    // Nobody seen and nobody proved, then this look.
    ctx.service.reset('next_look');
    ctx.service.observeFaces({ faces: faces() });
    assert.equal(proofState(ctx).authenticated, false, name);
    const shown = runner.prompts();
    const r = await ctx.service.proveByOs();
    assert.equal(r.ok, true, `${name}: ${r.reason}`);
    assert.equal(runner.prompts(), shown + 1, name);
    assert.equal(r.status.state.profileId, ctx.owner.id, name);
    assert.equal(r.status.state.proofMethod, 'os', name);
  }
});

// ── identity: only the Owner, and nothing from the caller ────────────────────

test('only the Owner is ever proved, whatever the caller sends and whoever else exists', async () => {
  const runner = fakeRunner();
  const ctx = ready({ osAuth: windowsAuth(runner) });
  const admin = addPerson(ctx, 'Admin Two', 'admin', PIN2);
  const child = addPerson(ctx, 'Kid', 'family', PIN3);
  assert.equal(ctx.service.setOsProof({ on: true }).ok, true);

  for (const sent of [undefined, { profileId: child.id }, { profileId: admin.id, method: 'pin' }, { id: child.id, ownerId: admin.id }, child.id, [admin.id]]) {
    ctx.service.endProof();
    ctx.audit.length = 0;
    const r = await ctx.service.proveByOs(sent);
    assert.equal(r.ok, true, r.reason);
    assert.equal(r.status.state.profileId, ctx.owner.id);
    assert.equal(r.status.state.role, 'owner');
    assert.deepEqual(osAuthEntries(ctx), [{ kind: 'identity_auth', ok: true, profile: ctx.owner.id, method: 'os' }]);
  }
  assert.equal(ctx.service.proveByOs.length, 0, 'the method has no parameter to pass a person in');

  // Someone else who is proved does not become the Owner through it.
  for (const [who, pin] of [[admin, PIN2], [child, PIN3]]) {
    assert.equal(ctx.service.authenticate({ profileId: who.id, pin }).ok, true);
    const before = runner.prompts();
    assert.deepEqual(await ctx.service.proveByOs(), { ok: false, reason: 'other_person' });
    assert.equal(runner.prompts(), before);
    assert.equal(proofState(ctx).profileId, who.id);
  }
  // In every entry this file made for the prompt, the profile is the Owner.
  for (const entry of ctx.audit.filter((e) => e.method === 'os')) assert.equal(entry.profile, ctx.owner.id);
});

test('no script text is built from input: names, payloads and settings never reach the runner', async () => {
  const hostile = "Owner'; Remove-Item C:\\ -Recurse; $x='";
  const runner = fakeRunner();
  const ctx = ready({ osAuth: windowsAuth(runner), ownerName: hostile });
  assert.equal(ctx.owner.name, hostile);
  assert.equal(ctx.service.saveProfile({ id: ctx.owner.id, name: hostile, nickname: '$(calc.exe)', relationship: '`n; iex', style: '"; Start-Process cmd' }).ok, true);
  addPerson(ctx, "Kid'); Write-Host pwned #");
  assert.equal(ctx.service.setOsProof({ on: true, reason: 'x', script: 'y' }).ok, true);
  await ctx.service.osProofStatus({ script: 'calc.exe', reason: hostile });
  ctx.service.endProof();
  assert.equal((await ctx.service.proveByOs({ reason: hostile, script: 'calc.exe', message: hostile })).ok, true);
  ctx.service.endProof();
  runner.prompt = said('Canceled');
  await ctx.service.proveByOs(hostile);

  assert.equal(runner.checks(), 1);
  assert.equal(runner.prompts(), 2);
  for (const job of runner.jobs) {
    // A job is a fixed script and a time limit, nothing more.
    assert.deepEqual(Object.keys(job).sort(), ['script', 'timeoutMs']);
    assert.ok(job.script === win.CHECK_SCRIPT || job.script === win.REQUEST_SCRIPT);
    for (const text of ['Owner', 'Remove-Item', 'calc', 'Kid', 'pwned', 'iex', 'Start-Process']) assert.equal(job.script.includes(text), false, text);
  }
  // And what would go on the command line is the same bytes every time.
  const fake = fakeSpawn();
  const first = win.runPowerShell({ script: win.REQUEST_SCRIPT, timeoutMs: 5 }, { spawnImpl: fake.spawnImpl, inApp: () => true });
  const second = win.runPowerShell({ script: win.REQUEST_SCRIPT, timeoutMs: 5 }, { spawnImpl: fake.spawnImpl, inApp: () => true, env: { SystemRoot: 'C:\\Windows', USERNAME: hostile } });
  await Promise.all([first, second]);
  assert.deepEqual(fake.calls[0].args, fake.calls[1].args);
});

test('one prompt at a time: a second ask while one is open is "busy"', async () => {
  const runner = fakeRunner();
  const ctx = switchedOn(runner);
  let second = null;
  runner.whileOpen = async () => {
    runner.whileOpen = null;
    second = await ctx.service.proveByOs();
    // The question is not asked either while the prompt is up.
    await ctx.service.osProofStatus();
  };
  const first = await ctx.service.proveByOs();
  assert.deepEqual(second, { ok: false, reason: 'busy' });
  assert.equal(first.ok, true);
  assert.equal(runner.prompts(), 1);
  assert.equal(runner.checks(), 0);
  // Afterwards it can be asked again.
  ctx.service.endProof();
  assert.equal((await ctx.service.proveByOs()).ok, true);
  assert.equal(runner.prompts(), 2);
});

// ── identity: things that change while the prompt is open ────────────────────

test('the switch or People going off while the prompt is open: its yes does not count', async () => {
  // The Owner switches it off (with their PIN) while the prompt is still up.
  const a = switchedOn();
  a.runner.whileOpen = () => {
    assert.equal(a.service.authenticate({ profileId: a.owner.id, pin: PIN }).ok, true);
    assert.equal(a.service.setOsProof({ on: false }).ok, true);
  };
  assert.deepEqual(await a.service.proveByOs(), { ok: false, reason: 'os_proof_off' });
  assert.equal(proofState(a).proofMethod, 'pin', 'only the PIN proof exists');
  assert.equal(a.audit.some((e) => e.kind === 'identity_auth' && e.method === 'os' && e.ok === true), false);

  // People is switched off.
  const b = switchedOn();
  b.runner.whileOpen = () => {
    assert.equal(b.service.authenticate({ profileId: b.owner.id, pin: PIN }).ok, true);
    assert.equal(b.service.setEnabled({ enabled: false }).ok, true);
  };
  assert.deepEqual(await b.service.proveByOs(), { ok: false, reason: 'disabled' });
  assert.equal(proofState(b).authenticated, false);
});

test('another account signs in while the prompt is open: nobody is proved in either', async () => {
  const runner = fakeRunner();
  const ctx = switchedOn(runner);
  // A second account on this PC, with People and the switch on as well.
  ctx.state.account = 'acct2';
  ctx.service.accountChanged();
  assert.equal(ctx.service.setEnabled({ enabled: true, ownerName: 'Owner Two', pin: PIN3 }).ok, true);
  const otherOwner = ctx.service.listProfiles().profiles[0];
  assert.equal(ctx.service.setOsProof({ on: true }).ok, true);
  ctx.state.account = 'acct1';
  ctx.service.accountChanged();
  ctx.audit.length = 0;

  runner.whileOpen = () => { ctx.state.account = 'acct2'; ctx.service.accountChanged(); };
  assert.deepEqual(await ctx.service.proveByOs(), { ok: false, reason: 'interrupted' });
  assert.equal(proofState(ctx).authenticated, false);
  assert.notEqual(otherOwner.id, ctx.owner.id);
  assert.equal(ctx.audit.some((e) => e.kind === 'identity_auth' && e.ok === true), false);

  // An account with People off: the answer finds nothing to prove.
  const solo = switchedOn();
  solo.runner.whileOpen = () => { solo.state.account = 'someone-else'; solo.service.accountChanged(); };
  assert.deepEqual(await solo.service.proveByOs(), { ok: false, reason: 'disabled' });
});

// ── the audit log ────────────────────────────────────────────────────────────

test('audit: the existing kinds only, and an entry for the prompt carries the method and nothing of the prompt', async () => {
  const runner = fakeRunner();
  const ctx = ready({ osAuth: windowsAuth(runner) });
  ctx.audit.length = 0;
  ctx.service.setOsProof({ on: true });
  ctx.service.endProof();
  await ctx.service.osProofStatus();
  await ctx.service.proveByOs();
  ctx.service.endProof();
  for (const prompt of [said('Canceled'), said('RetriesExhausted'), printed('junk'), { code: null, stdout: '', timedOut: true, error: '' }]) {
    runner.prompt = prompt;
    await ctx.service.proveByOs();
  }
  const kinds = new Set(ctx.audit.map((e) => e.kind));
  for (const kind of kinds) assert.ok(['identity_change', 'identity_auth', 'identity_state', 'identity_policy'].includes(kind), kind);
  const entries = osAuthEntries(ctx);
  assert.equal(entries.length, 5);
  for (const entry of entries) assert.deepEqual(Object.keys(entry).sort(), ['kind', 'method', 'ok', 'profile']);
  assert.deepEqual(entries.map((e) => e.ok), [true, false, false, false, false]);
  const text = JSON.stringify(ctx.audit);
  for (const never of ['os-auth', 'Verified', 'Canceled', 'junk', 'powershell', PIN, win.REASON]) assert.equal(text.includes(never), false, never);
});

// ── os-proof.js by itself ────────────────────────────────────────────────────

test('os-proof.js: a prompt layer that is not whole is "not offered"', () => {
  const service = { isEnabled: () => false, now: () => 0 };
  for (const osAuth of [null, undefined, {}, { supported: true }, { supported: 'yes', prompt: async () => null, availability: async () => null }, { supported: true, prompt: async () => null }, { supported: false, prompt: async () => null, availability: async () => null }]) {
    assert.deepEqual(createOsProof(service, { osAuth }).info(), { supported: false, available: false, on: false, reason: 'not_offered' });
  }
  assert.equal(META_KEY, 'os_proof');
});

// ── the channels ─────────────────────────────────────────────────────────────

const mainContents = { id: 'main' };
const otherContents = { id: 'player' };
const mainWindow = () => ({ isDestroyed: () => false, webContents: mainContents });

test('channels: main window only, and the prompt takes nothing from the page', async () => {
  const calls = [];
  const spy = {
    osProofStatus: (...args) => { calls.push(['osProofStatus', args]); return { ok: true, osProof: { supported: true, available: true, on: false, reason: '' } }; },
    setOsProof: (...args) => { calls.push(['setOsProof', args]); return { ok: true }; },
    proveByOs: (...args) => { calls.push(['proveByOs', args]); return { ok: true }; },
    proveBy: (...args) => { calls.push(['proveBy', args]); return { ok: true }; },
  };
  let available = true;
  registerIdentityHandlers({ getIdentityService: () => (available ? spy : null), getMainWindow: mainWindow });

  assert.deepEqual(await invoke('identity:os-proof-status', { script: 'calc.exe' }, mainContents), { ok: true, osProof: { supported: true, available: true, on: false, reason: '' } });
  assert.deepEqual(await invoke('identity:prove-os', { profileId: 'a1b2c3d4e5f60718', reason: "'; calc.exe", script: 'x' }, mainContents), { ok: true });
  assert.deepEqual(await invoke('identity:prove-os', 'a1b2c3d4e5f60718', mainContents), { ok: true });
  assert.deepEqual(await invoke('identity:set-os-proof', { on: true, profileId: 'a1b2c3d4e5f60718', reason: 'x' }, mainContents), { ok: true });
  assert.deepEqual(await invoke('identity:set-os-proof', { on: false }, mainContents), { ok: true });
  assert.deepEqual(calls, [
    ['osProofStatus', []],
    ['proveByOs', []],
    ['proveByOs', []],
    ['setOsProof', [{ on: true }]],
    ['setOsProof', [{ on: false }]],
  ]);

  calls.length = 0;
  for (const bad of [undefined, null, {}, { on: 'true' }, { on: 1 }, { on: null }, 'on', [true]]) {
    assert.deepEqual(await invoke('identity:set-os-proof', bad, mainContents), { ok: false, reason: 'bad_input' }, JSON.stringify(bad));
  }
  for (const channel of ['identity:os-proof-status', 'identity:set-os-proof', 'identity:prove-os']) {
    assert.deepEqual(await invoke(channel, { on: true }, otherContents), { ok: false, reason: 'forbidden' }, channel);
  }
  assert.deepEqual(calls, [], 'nothing reached the service');

  available = false;
  for (const channel of ['identity:os-proof-status', 'identity:set-os-proof', 'identity:prove-os']) {
    assert.deepEqual(await invoke(channel, { on: true }, mainContents), { ok: false, reason: 'unavailable' }, channel);
  }
  // A service that throws is an error reply, not a crash.
  registerIdentityHandlers({ getIdentityService: () => ({ proveByOs: async () => { throw new Error('disk'); } }), getMainWindow: mainWindow });
  assert.deepEqual(await invoke('identity:prove-os', undefined, mainContents), { ok: false, reason: 'error' });
});

test('channels: from the page to a proved Owner, over the real service and a fake runner', async () => {
  const runner = fakeRunner();
  const ctx = ready({ osAuth: windowsAuth(runner) });
  const child = addPerson(ctx, 'Kid');
  registerIdentityHandlers({ getIdentityService: () => ctx.service, getMainWindow: mainWindow });

  assert.deepEqual((await invoke('identity:os-proof-status', undefined, mainContents)).osProof, { supported: true, available: true, on: false, reason: '' });
  assert.deepEqual(await invoke('identity:prove-os', undefined, mainContents), { ok: false, reason: 'os_proof_off' });
  assert.equal((await invoke('identity:set-os-proof', { on: true }, mainContents)).ok, true);
  assert.equal((await invoke('identity:status', undefined, otherContents)).osProof.on, true, 'every window may read the status');
  await invoke('identity:end-proof', undefined, mainContents);

  const proved = await invoke('identity:prove-os', { profileId: child.id }, mainContents);
  assert.equal(proved.ok, true, proved.reason);
  assert.equal(proved.status.state.profileId, ctx.owner.id);
  assert.equal(proved.status.state.proofMethod, 'os');
  assert.equal(runner.prompts(), 1);
  // Nothing the page gets back holds the script or the system's raw answer.
  assert.equal(JSON.stringify(proved).includes('os-auth'), false);
});

test('the three channels are on the page\'s allowlist, and the app hands the service the platform\'s prompt', () => {
  const preload = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'preload.js'), 'utf8');
  const allowed = new Set([...preload.matchAll(/^\s+'([a-zA-Z0-9:_-]+)',\r?$/gm)].map((m) => m[1]));
  for (const channel of ['identity:os-proof-status', 'identity:set-os-proof', 'identity:prove-os']) assert.ok(allowed.has(channel), channel);

  // The app's own factory: the service gets the platform layer's prompt, and building it starts nothing.
  const { createIdentityService } = require('../../electron/services/identity');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-os-proof-app-'));
  const service = createIdentityService({ userDataDir: dir, ownerProvider: () => 'acct', isProtected: () => true, audit: () => {}, send: () => {}, log: { warn() {} } });
  made.push({ service, dir });
  assert.equal(service.osProof.info().supported, createOsAuth().supported);
  assert.equal(service.osProof.info().on, false);
  assert.deepEqual(service.status().osProof, { supported: createOsAuth().supported, available: false, on: false, reason: createOsAuth().supported ? 'not_checked' : 'not_offered' });
});
