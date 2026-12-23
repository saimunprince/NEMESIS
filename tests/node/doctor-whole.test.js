'use strict';
// Self-check, the whole app A to Z (electron/services/doctor.js, the checks after the first twelve).
// Every source is a fake: no app, no network, no key.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const d = require('../../electron/services/doctor');

const NOW = Date.parse('2026-12-23T12:00:00Z');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-'));

test('ids: the first twelve, then the groups; every group id is a check id and none repeats', () => {
  assert.deepEqual(d.GROUPS.basics, d.BASIC_IDS);
  assert.deepEqual(d.IDS, Object.values(d.GROUPS).flat());
  assert.equal(d.IDS.length, 33);
  assert.equal(new Set(d.IDS).size, d.IDS.length);
  assert.deepEqual(d.MAIN_IDS, d.IDS.filter((id) => id !== 'microphone'));
});

test('engine answers its health address', () => {
  assert.equal(d.checkEngineAnswers(null).status, 'skip');
  assert.deepEqual(d.checkEngineAnswers({ state: 'idle', running: false }), { id: 'engine_answers', status: 'ok', code: 'answers_idle' });
  assert.equal(d.checkEngineAnswers({ state: 'ready', running: true, httpStatus: 200 }).code, 'answers_ok');
  assert.equal(d.checkEngineAnswers({ state: 'ready', running: true, health: { error: 'ECONNREFUSED' } }).status, 'fail');
  assert.equal(d.checkEngineAnswers({ state: 'ready', running: true, httpStatus: 500 }).code, 'answers_no');
});

test('program folders: voice and python are needed, the others only warn', () => {
  assert.deepEqual(d.checkRuntimes({ voice: true, python: true, computer: true, wake: true }), { id: 'runtimes', status: 'ok', code: 'runtimes_ok', data: { total: 4 } });
  assert.deepEqual(d.checkRuntimes({ voice: true, python: true, computer: false, wake: true }), { id: 'runtimes', status: 'warn', code: 'runtimes_missing', data: { part: 'computer', n: 1 } });
  assert.deepEqual(d.checkRuntimes({ voice: true, python: false, computer: false, wake: true }).data, { part: 'python', n: 2 });
  assert.equal(d.checkRuntimes({ voice: false, python: true, computer: true, wake: true }).status, 'fail');
  assert.equal(d.checkRuntimes(null).status, 'skip');
});

test('offline speech: files looked for, nothing loaded; missing is a fail only when speech must work offline', () => {
  const dir = tmp();
  assert.deepEqual(d.missingSpeechParts(dir), ['ears', 'voice_en', 'voice_bn', 'wake_model']);
  for (const [folder, files] of Object.values(d.SPEECH_PARTS)) {
    fs.mkdirSync(path.join(dir, folder), { recursive: true });
    for (const f of files) fs.writeFileSync(path.join(dir, folder, f), '');
  }
  assert.deepEqual(d.missingSpeechParts(dir), []);
  fs.rmSync(path.join(dir, 'vits-mimic3-bn-multi_low', 'tokens.txt'));
  assert.deepEqual(d.missingSpeechParts(dir), ['voice_bn']);

  assert.deepEqual(d.checkSpeechModels({ missing: [] }), { id: 'speech_models', status: 'ok', code: 'models_ok', data: { total: 4 } });
  assert.deepEqual(d.checkSpeechModels({ missing: ['voice_bn'], speech: 'cloud' }), { id: 'speech_models', status: 'warn', code: 'models_missing_cloud', data: { part: 'voice_bn', n: 1 } });
  assert.equal(d.checkSpeechModels({ missing: ['ears'], speech: 'offline' }).status, 'fail');
  assert.equal(d.checkSpeechModels({ missing: ['ears'], speech: 'cloud', localOnly: true }).code, 'models_missing_needed');
  assert.equal(d.checkSpeechModels({ missing: ['C:\\secret'], speech: 'cloud' }).data.part, 'ears');
  assert.equal(d.checkSpeechModels(null).status, 'skip');
});

const cfg = (over = {}) => ({
  mode: 'custom', provider: 'anthropic', fallback: [], ollama: { url: '', set: false },
  keys: { gemini: { set: false }, geminiBackup: { set: false }, anthropic: { set: true, hint: '…abcd' }, groq: { set: false }, openrouter: { set: false } },
  ...over,
});

test('chosen brain: a key saved (never its value), an Ollama that answers, Jarvis Cloud signed in', () => {
  const ok = d.checkBrain(cfg());
  assert.deepEqual(ok, { id: 'brain', status: 'ok', code: 'brain_key', data: { brain: 'anthropic' } });
  assert.ok(!JSON.stringify(ok).includes('abcd'), 'no part of a key leaves');
  assert.equal(d.checkBrain(cfg({ provider: 'gemini' })).code, 'brain_no_key');
  assert.equal(d.checkBrain(cfg(), { localOnly: true }).code, 'brain_needs_local');
  assert.equal(d.checkBrain(cfg({ mode: 'cloud', cloud: { signedIn: true } })).code, 'brain_cloud');
  assert.equal(d.checkBrain(cfg({ mode: 'cloud', cloud: { signedIn: false } })).status, 'fail');
  const lan = cfg({ provider: 'ollama', ollama: { url: 'http://192.168.1.5:11434', set: true } });
  assert.deepEqual(d.checkBrain(lan, { ollama: { ok: true, models: 3 } }).data, { brain: 'ollama', models: 3 });
  assert.equal(d.checkBrain(lan, { ollama: { ok: true, models: 0 } }).status, 'warn');
  assert.equal(d.checkBrain(lan, { ollama: { ok: false } }).code, 'brain_local_down');
  assert.equal(d.checkBrain(lan, { ollama: null }).code, 'brain_remote');
  assert.equal(d.checkBrain(cfg({ provider: 'ollama' })).code, 'brain_no_address');
  assert.equal(d.checkBrain(cfg({ provider: 'mystery' })).data.brain, 'unknown');
  assert.equal(d.checkBrain(null).status, 'skip');
});

test('spare brains: how many are ready, and the first that is not', () => {
  assert.equal(d.checkFallback(cfg()).code, 'fallback_none');
  assert.deepEqual(d.checkFallback(cfg({ fallback: ['anthropic'] })), { id: 'brain_fallback', status: 'ok', code: 'fallback_ok', data: { total: 1 } });
  assert.deepEqual(d.checkFallback(cfg({ fallback: ['anthropic', 'gemini'] })).data, { ready: 1, total: 2, brain: 'gemini' });
  assert.equal(d.checkFallback(cfg({ fallback: ['anthropic'] }), { localOnly: true }).status, 'warn');
  const withOllama = cfg({ fallback: ['ollama'], ollama: { url: 'http://localhost:11434', set: true } });
  assert.equal(d.checkFallback(withOllama, { ollama: { ok: true, models: 1 } }).status, 'ok');
  assert.equal(d.checkFallback(withOllama, { ollama: { ok: false } }).status, 'warn');
  assert.equal(d.checkFallback(cfg({ mode: 'cloud' })).code, 'fallback_cloud');
  assert.equal(d.checkFallback(null).status, 'skip');
});

test('Ollama probe: one GET of /api/tags, only to an address on this PC or network', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => { calls.push([url, opts.method]); return { ok: true, json: async () => ({ models: [{}, {}] }) }; };
  const isLocalUrl = (u) => /localhost|192\.168\./.test(u);
  assert.deepEqual(await d.probeOllama('http://192.168.10.41:11434/', { fetchImpl, isLocalUrl }), { ok: true, models: 2 });
  assert.deepEqual(calls, [['http://192.168.10.41:11434/api/tags', 'GET']]);
  assert.equal(await d.probeOllama('https://ollama.example.com', { fetchImpl, isLocalUrl }), null);
  assert.equal(calls.length, 1, 'a remote address is not contacted');
  assert.deepEqual(await d.probeOllama('http://localhost:11434', { fetchImpl: async () => { throw new Error('refused'); }, isLocalUrl }), { ok: false });
  assert.deepEqual(await d.probeOllama('http://localhost:11434', { fetchImpl: async () => ({ ok: false }), isLocalUrl }), { ok: false });
  assert.equal(await d.probeOllama('', { fetchImpl, isLocalUrl }), null);
});

test('JSON files are read, never written; settings files', () => {
  const dir = tmp();
  const good = path.join(dir, 'a.json');
  const bad = path.join(dir, 'b.json');
  fs.writeFileSync(good, '{"x":1}');
  fs.writeFileSync(bad, '{nope');
  const before = fs.readdirSync(dir).sort();
  assert.deepEqual(d.readJsonState(good), { state: 'ok', data: { x: 1 } });
  assert.deepEqual(d.readJsonState(bad), { state: 'bad' });
  assert.deepEqual(d.readJsonState(path.join(dir, 'none.json')), { state: 'missing' });
  assert.deepEqual(d.readJsonState(good, { maxBytes: 2 }), { state: 'bad' });
  assert.deepEqual(fs.readdirSync(dir).sort(), before, 'no copy, no new file');
  assert.equal(fs.readFileSync(bad, 'utf8'), '{nope', 'a broken file is left as it is');

  assert.deepEqual(d.checkSettingsFiles([{ state: 'ok' }, { state: 'missing' }]), { id: 'settings_files', status: 'ok', code: 'settings_ok', data: { total: 2 } });
  assert.deepEqual(d.checkSettingsFiles([{ state: 'ok' }, { state: 'bad' }]).data, { n: 1, total: 2 });
  assert.equal(d.checkSettingsFiles(null).status, 'skip');
});

test('key safe: names and yes/no only', () => {
  assert.equal(d.checkSecretStore({ available: true, protected: true, weakFiles: [], sessionOnlyFiles: [] }).code, 'secrets_ok');
  assert.equal(d.checkSecretStore({ available: true, protected: false }).code, 'secrets_weak');
  assert.deepEqual(d.checkSecretStore({ available: true, protected: true, weakFiles: ['voice_beta.json'], sessionOnlyFiles: [] }).data, { n: 1 });
  assert.equal(d.checkSecretStore({ available: false }).status, 'fail');
  assert.ok(!JSON.stringify(d.checkSecretStore({ available: true, protected: true, weakFiles: ['voice_beta.json'] })).includes('voice_beta'));
  assert.equal(d.checkSecretStore(null).status, 'skip');
});

test('People', () => {
  assert.equal(d.checkPeople({ enabled: false }).code, 'people_off');
  assert.equal(d.checkPeople({ enabled: true, available: true, hasOwner: true }).code, 'people_ok');
  assert.equal(d.checkPeople({ enabled: true, available: true, hasOwner: false }).status, 'warn');
  assert.equal(d.checkPeople({ enabled: true, available: false }).code, 'people_unavailable');
  assert.equal(d.checkPeople({ enabled: false, fault: 'marker_without_store' }).status, 'fail');
  assert.equal(d.checkPeople({ enabled: true, available: true, hasOwner: true, keysLost: true }).code, 'people_fault');
  assert.equal(d.checkPeople(null).status, 'skip');
});

test('routines, reminders and connectors: counts only', () => {
  assert.deepEqual(d.checkRoutines({ running: true, file: { state: 'ok', data: { routines: [{}, {}] } } }).data, { n: 2 });
  assert.equal(d.checkRoutines({ running: true, file: { state: 'missing' } }).code, 'routines_none');
  assert.equal(d.checkRoutines({ running: true, file: { state: 'bad' } }).status, 'warn');
  assert.equal(d.checkRoutines({ running: false, file: { state: 'missing' } }).status, 'fail');
  assert.equal(d.checkRoutines(null).status, 'skip');

  assert.deepEqual(d.checkReminders({ state: 'ok', count: 3 }), { id: 'reminders', status: 'ok', code: 'reminders_ok', data: { n: 3 } });
  assert.equal(d.checkReminders({ state: 'missing' }).code, 'reminders_none');
  assert.equal(d.checkReminders({ state: 'bad' }).status, 'warn');
  assert.equal(d.checkReminders(null).status, 'skip');

  const list = (connectors) => ({ running: true, file: { state: 'ok', data: { connectors } } });
  assert.equal(d.checkConnectors({ running: true, file: { state: 'missing' } }).code, 'mcp_none');
  assert.deepEqual(d.checkConnectors(list([{ id: 'a1', enabled: true, status: { state: 'connected' } }, { id: 'b2', enabled: false }])).data, { on: 1, total: 2 });
  const err = d.checkConnectors(list([{ id: 'a1', name: 'secret-host', enabled: true, status: { state: 'error', error: 'token=xyz' } }]));
  assert.deepEqual([err.status, err.code, err.data], ['warn', 'mcp_error', { n: 1, total: 1 }]);
  assert.ok(!JSON.stringify(err).includes('xyz') && !JSON.stringify(err).includes('secret-host'));
  assert.equal(d.checkConnectors({ running: false, file: { state: 'ok', data: { connectors: [{ id: 'a1' }] } } }).code, 'mcp_not_started');
  assert.equal(d.checkConnectors({ running: true, file: { state: 'bad' } }).code, 'mcp_bad');
  assert.equal(d.checkConnectors(null).status, 'skip');
});

test('emergency stop, sign-in, Face Lock, local-only', () => {
  assert.equal(d.checkEmergencyStop({ shortcut: { wanted: false, registered: false } }).code, 'estop_idle');
  assert.equal(d.checkEmergencyStop({ shortcut: { wanted: true, registered: true } }).code, 'estop_ready');
  assert.equal(d.checkEmergencyStop({ shortcut: { wanted: true, registered: false, conflict: true } }).status, 'fail');
  assert.equal(d.checkEmergencyStop(null).status, 'skip');

  assert.equal(d.checkSignIn({ configured: false }).code, 'signin_none');
  const inn = d.checkSignIn({ configured: true, signedIn: true, email: 'someone@example.com' });
  assert.equal(inn.code, 'signin_ok');
  assert.ok(!JSON.stringify(inn).includes('example.com'), 'never who');
  assert.equal(d.checkSignIn({ configured: true, signedIn: false }).status, 'warn');
  assert.equal(d.checkSignIn({ configured: true, signedIn: true, sessionSaved: false }).code, 'signin_not_saved');
  assert.equal(d.checkSignIn(null).status, 'skip');

  assert.equal(d.checkFaceLock({ supported: true, enabled: false }).code, 'facelock_off');
  assert.equal(d.checkFaceLock({ supported: false, enabled: false }).code, 'facelock_unsupported');
  assert.equal(d.checkFaceLock({ enabled: true, locked: true, lockoutMs: 0 }).code, 'facelock_locked');
  assert.deepEqual(d.checkFaceLock({ enabled: true, lockoutMs: 90_000 }).data, { minutes: 2 });
  assert.equal(d.checkFaceLock(null).status, 'skip');

  assert.equal(d.checkLocalOnly({ ok: true, on: true }).code, 'local_only_on');
  assert.equal(d.checkLocalOnly({ ok: true, on: false }).code, 'local_only_off');
  assert.equal(d.checkLocalOnly(null).status, 'skip');
});

test('update key: none, a real Ed25519 public key, a broken one', () => {
  assert.equal(d.checkUpdateKey([]).code, 'update_key_none');
  assert.equal(d.checkUpdateKey([]).status, 'skip');
  const { publicKey } = crypto.generateKeyPairSync('ed25519');
  const b64 = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  assert.deepEqual(d.checkUpdateKey([b64]), { id: 'update_key', status: 'ok', code: 'update_key_ok', data: { n: 1 } });
  assert.equal(d.checkUpdateKey([b64, 'not a key']).status, 'fail');
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  assert.equal(d.checkUpdateKey([rsa]).code, 'update_key_bad');
  assert.equal(d.checkUpdateKey(require('../../electron/services/update-signature').RELEASE_KEYS.slice()).status, 'skip', 'no release key yet: skipped, not a warning on every PC');
  assert.equal(d.checkUpdateKey(null).status, 'skip');
});

test('startup, notifications, logs, problems, licences', async () => {
  assert.equal(d.checkStartup({ supported: true, enabled: true }).code, 'startup_on');
  assert.equal(d.checkStartup({ supported: true, enabled: false }).code, 'startup_off');
  assert.equal(d.checkStartup({ supported: true, enabled: false, blockedBySystem: true }).status, 'warn');
  assert.equal(d.checkStartup({ supported: false }).code, 'startup_unsupported');
  assert.equal(d.checkStartup({ supported: true, error: 'read' }).status, 'skip');

  assert.equal(d.checkNotifications({ supported: true }).code, 'notify_ok');
  assert.equal(d.checkNotifications({ supported: false }).status, 'warn');
  assert.equal(d.checkNotifications(null).status, 'skip');

  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'a.log'), Buffer.alloc(1024 * 1024));
  fs.mkdirSync(path.join(dir, 'old'));
  fs.writeFileSync(path.join(dir, 'old', 'b.log'), Buffer.alloc(512 * 1024));
  assert.deepEqual(await d.folderSize(dir), { bytes: 1.5 * 1024 * 1024, files: 2 });
  assert.equal(await d.folderSize(path.join(dir, 'none')), null);
  assert.deepEqual(d.checkLogs({ bytes: 1.5 * 1024 * 1024 }), { id: 'logs', status: 'ok', code: 'logs_ok', data: { mb: 1.5 } });
  assert.equal(d.checkLogs({ bytes: 600 * 1024 * 1024 }).status, 'warn');
  assert.equal(d.checkLogs(null).status, 'skip');

  assert.equal(d.checkProblems({ error: 0, failed: 0, unmet: 0, warning: 0 }).code, 'problems_none');
  assert.deepEqual(d.checkProblems({ error: 0, failed: 0, unmet: 1, warning: 2 }).data, { n: 3 });
  assert.deepEqual(d.checkProblems({ error: 2, failed: 1, unmet: 0, warning: 5 }), { id: 'problems', status: 'warn', code: 'problems_some', data: { n: 3 } });
  assert.equal(d.checkProblems(null).status, 'skip');

  assert.deepEqual(d.checkLicenses({ files: 1 }), { id: 'licenses', status: 'ok', code: 'licenses_ok', data: { n: 1 } });
  assert.equal(d.checkLicenses(null).code, 'licenses_missing');
  assert.equal(d.checkLicenses({ files: 0 }).status, 'warn');
});

test('run: every check in order; old sources alone still work (new checks read "could not check")', async () => {
  const doc = d.createDoctor({
    hasKey: () => true, engineStatus: () => ({ state: 'running' }), databaseStatus: () => ({ ok: true, ready: true }),
    statfs: async () => ({ bavail: 10 * 1024 ** 3, bsize: 1 }), skillCounts: () => ({ folders: 0, loaded: 0 }),
    probeServer: async () => null, phoneCert: () => null, lastCrash: () => null, now: () => NOW,
  }, { timeoutMs: 100 });
  const out = await doc.run();
  assert.deepEqual(out.checks.map((c) => c.id), d.MAIN_IDS);
  const by = Object.fromEntries(out.checks.map((c) => [c.id, c]));
  for (const id of d.IDS.slice(12)) assert.equal(by[id].status, 'skip', id);
});

test('run: whole-app sources; Ollama asked once for brain and spares; a hanging source does not stop the rest', async () => {
  let probes = 0;
  const since = [];
  const doc = d.createDoctor({
    hasKey: () => true, engineStatus: () => ({ state: 'running' }), databaseStatus: () => ({ ok: true, ready: true }),
    statfs: async () => ({ bavail: 10 * 1024 ** 3, bsize: 1 }), skillCounts: () => ({ folders: 0, loaded: 0 }),
    probeServer: async () => null, phoneCert: () => null, lastCrash: () => null, now: () => NOW,
    engineHealth: async () => ({ state: 'ready', running: true, httpStatus: 200 }),
    runtimes: () => ({ voice: true, python: true, computer: true, wake: true }),
    speechModels: () => [],
    voiceConfig: () => cfg({ provider: 'ollama', fallback: ['ollama', 'anthropic'], ollama: { url: 'http://localhost:11434', set: true } }),
    localOnly: () => ({ ok: true, on: false }),
    probeOllama: async () => { probes += 1; return { ok: true, models: 2 }; },
    settingsFiles: () => [{ state: 'ok' }],
    secretStore: () => ({ available: true, protected: true, weakFiles: [], sessionOnlyFiles: [] }),
    people: () => ({ enabled: false }),
    routines: () => ({ running: true, file: { state: 'missing' } }),
    reminders: () => new Promise(() => {}),
    connectors: () => ({ running: true, file: { state: 'missing' } }),
    emergencyStop: () => ({ shortcut: { wanted: false } }),
    account: () => ({ configured: true, signedIn: true }),
    faceLock: () => ({ supported: true, enabled: false }),
    releaseKeys: () => [],
    startup: () => ({ supported: true, enabled: false }),
    notifications: () => ({ supported: true }),
    logsSize: async () => ({ bytes: 1024, files: 1 }),
    problems: (s) => { since.push(s); return { error: 0, failed: 0, unmet: 0, warning: 0 }; },
    licenses: async () => ({ files: 1 }),
  }, { timeoutMs: 100 });
  const out = await doc.run();
  const by = Object.fromEntries(out.checks.map((c) => [c.id, c]));
  assert.equal(probes, 1, 'one Ollama question per run');
  assert.equal(by.brain.code, 'brain_local_ok');
  assert.equal(by.brain_fallback.status, 'ok');
  assert.equal(by.reminders.code, 'timed_out');
  // "Problems today": from local midnight, so older (already fixed) errors stop counting.
  assert.deepEqual(since, [d.startOfToday(NOW)]);
  assert.ok(d.startOfToday(NOW) <= NOW && NOW - d.startOfToday(NOW) < 24 * 3600 * 1000);
  assert.equal(new Date(d.startOfToday(NOW)).getHours(), 0);
  assert.equal(by.update_key.status, 'skip');
  for (const c of out.checks) assert.ok(['ok', 'warn', 'fail', 'skip'].includes(c.status), c.id);
  for (const c of out.checks.filter((x) => d.IDS.indexOf(x.id) >= 12 && x.id !== 'reminders' && x.id !== 'update_key')) assert.equal(c.status, 'ok', `${c.id}: ${c.code}`);
  for (const c of out.checks) for (const v of Object.values(c.data || {})) assert.ok(typeof v === 'number' || (typeof v === 'string' && v.length <= 64), c.id);
});
