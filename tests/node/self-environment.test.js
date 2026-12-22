'use strict';
// Self-awareness SW-04 (docs/SELF_AWARENESS_PLAN.md): the environment report. Fakes and a fake clock.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const {
  createEnvironment, SWITCH, PARTS, mailState, calendarState, homeState, connectorsState, plainState,
  INTERNET_TTL_MS, INTERNET_FAIL_TTL_MS,
} = require('../../electron/services/self/environment');
const { createDoctor } = require('../../electron/services/doctor');
const { createSystemMetrics } = require('../../electron/services/system-metrics');
const { createSupervisor } = require('../../electron/services/supervisor');

const ON = { 'self.enabled': true, 'self.environment.enabled': true };
const config = (values) => (key) => values[key];
const KEY = `sk-ant-api03-${'A1b2C3d4'.repeat(5)}`;
const GB = 1024 ** 3;

const SAMPLE = {
  ok: true, at: 900,
  cpu: { percent: 12.5, cores: 8 },
  memory: { totalBytes: 16 * GB, usedBytes: 9 * GB },
  disk: { totalBytes: 500 * GB, freeBytes: 120 * GB },
  battery: { percent: 80, charging: true },
  gpu: { name: 'RTX 4070', percent: 30 },
  network: { online: true },
  app: { cpuPercent: 1.5, memoryBytes: 400_000_000, processes: 6 },
  activeApp: 'Secret Diary',
};
const DOCTOR = {
  ok: true, at: 950,
  checks: [
    { id: 'key', status: 'ok', code: 'key_present' },
    { id: 'engine', status: 'ok', code: 'engine_running' },
    { id: 'database', status: 'ok', code: 'db_open' },
    { id: 'disk', status: 'ok', code: 'disk_ok', data: { gb: 120 } },
    { id: 'network', status: 'ok', code: 'net_ok' },
    { id: 'clock', status: 'ok', code: 'clock_ok' },
  ],
};
const MAIL = { ok: true, icsCalendars: 0, providers: [{ id: 'google', connected: true, address: 'owner@example.com', error: '' }, { id: 'microsoft', connected: false, error: '' }] };

/** Every source answering; `calls` counts how often each was asked; `clock.t` is the time. */
function world(over = {}) {
  const calls = {};
  const clock = { t: 1000 };
  const count = (name) => { calls[name] = (calls[name] || 0) + 1; };
  const base = {
    getConfig: config(ON),
    people: () => ({ enabled: false }),
    metrics: async () => SAMPLE,
    engines: () => [{ name: 'voice', state: 'running', restarts: 0, lastExitCode: null, lastError: null, since: 500 }],
    providerHealth: () => ({ providers: { anthropic: { state: 'closed', calls: 10, ok: 10, fail: 0, streak: 0, avg_latency_ms: 420, last_error: null, last_ts: 1, retry_in: 0 } } }),
    database: () => ({ ok: true, enabled: true, ready: true, paused: false }),
    doctor: async () => DOCTOR,
    services: { mail: () => MAIL, calendar: () => MAIL, home: () => ({ ok: true, configured: true, url: 'http://ha.lan:8123' }), connectors: () => ({ ok: true, connectors: [] }) },
    localOnly: () => false,
    fetch: async () => ({ success: true, status: 200, data: '' }),
    internetUrl: () => 'https://account.example.com/auth/v1/health',
    ...over,
  };
  const deps = { now: () => clock.t };
  for (const [name, value] of Object.entries(base)) {
    if (name === 'services' && value && typeof value === 'object') deps.services = Object.fromEntries(Object.entries(value).map(([id, fn]) => [id, (...a) => { count(`services.${id}`); return fn(...a); }]));
    else if (typeof value === 'function') deps[name] = (...a) => { count(name); return value(...a); };
    else deps[name] = value;
  }
  return { deps, calls, clock };
}

test('the report joins every part, each with its time, and is plain JSON', async () => {
  const { deps } = world();
  const r = await createEnvironment(deps).read();
  assert.equal(r.ok, true);
  assert.equal(r.at, 1000);
  assert.equal(r.localOnly, false);
  for (const part of PARTS) {
    assert.equal(r[part].ok, true, part);
    assert.equal(typeof r[part].at, 'number', part);
  }
  assert.deepEqual(r.system, {
    at: 900, ok: true,
    cpu: { percent: 12.5, cores: 8 },
    memory: { totalBytes: 16 * GB, usedBytes: 9 * GB },
    disk: { totalBytes: 500 * GB, freeBytes: 120 * GB },
    battery: { percent: 80, charging: true },
    gpu: { name: 'RTX 4070', percent: 30 },
    online: true,
    app: { cpuPercent: 1.5, memoryBytes: 400_000_000, processes: 6 },
    unread: {},
  });
  assert.deepEqual(r.engines.items, [{ name: 'voice', state: 'running', restarts: 0, lastExitCode: null, lastError: null, since: 500 }]);
  assert.deepEqual(r.providers.items, [{ id: 'anthropic', state: 'closed', calls: 10, okCalls: 10, failedCalls: 0, failStreak: 0, avgLatencyMs: 420, lastError: null, retryInSeconds: 0 }]);
  assert.deepEqual(r.database, { at: 1000, ok: true, enabled: true, open: true, paused: false, detail: null });
  assert.equal(r.doctor.at, 950);
  assert.deepEqual(r.doctor.counts, { ok: 6, warn: 0, fail: 0, skip: 0 });
  assert.deepEqual(r.doctor.checks[3], { id: 'disk', status: 'ok', code: 'disk_ok', data: { gb: 120 } });
  assert.deepEqual(r.internet, { at: 1000, ok: true, reachable: true, status: 200, code: null, cached: false });
  assert.deepEqual(r.services.items, [
    { id: 'mail', state: 'connected', accounts: 1, failing: 0 },
    { id: 'calendar', state: 'connected', accounts: 1, failing: 0, links: 0 },
    { id: 'home', state: 'configured' },
    { id: 'connectors', state: 'not_connected', total: 0, enabled: 0, connected: 0, failing: 0, untested: 0 },
  ]);
  assert.deepEqual(r.summary, { at: 1000, ok: true, state: 'ok', problems: [], attention: [], unread: [] });
  assert.deepEqual(JSON.parse(JSON.stringify(r)), r);
});

test('"how healthy is your system?": problems and warnings come from the parts\' own states', async () => {
  const { deps } = world({
    engines: () => [{ name: 'voice', state: 'failed', restarts: 5, lastExitCode: 1, lastError: 'boom', since: 1 }, { name: 'computer', state: 'restarting', restarts: 1, since: 2 }],
    providerHealth: () => ({ providers: { openai: { state: 'open', calls: 5, ok: 1, fail: 4, streak: 4, avg_latency_ms: null, last_error: 'timeout', retry_in: 42 }, groq: { state: 'half_open', calls: 2, ok: 1, fail: 1, streak: 0 } } }),
    database: () => ({ ok: false, enabled: true, ready: false }),
    doctor: async () => ({ at: 1, checks: [{ id: 'disk', status: 'fail', code: 'disk_full', data: { gb: 0.2 } }, { id: 'phone_cert', status: 'warn', code: 'cert_soon', data: { days: 3 } }, { id: 'key', status: 'ok', code: 'key_present' }] }),
    fetch: async () => ({ error: 'Could not resolve', code: 'dns_failed' }),
    services: { mail: () => ({ providers: [{ connected: true, error: 'token expired' }] }) },
  });
  const r = await createEnvironment(deps).read();
  assert.equal(r.summary.state, 'problem');
  assert.deepEqual(r.summary.problems, [
    { part: 'engines', code: 'engine_failed', id: 'voice' },
    { part: 'database', code: 'db_closed' },
    { part: 'doctor', code: 'disk_full', id: 'disk' },
  ]);
  assert.deepEqual(r.summary.attention, [
    { part: 'engines', code: 'engine_restarting', id: 'computer' },
    { part: 'providers', code: 'provider_skipped', id: 'openai' },
    { part: 'providers', code: 'provider_recovering', id: 'groq' },
    { part: 'doctor', code: 'cert_soon', id: 'phone_cert' },
    { part: 'internet', code: 'no_reply' },
    { part: 'services', code: 'service_failing', id: 'mail' },
  ]);
  assert.equal(r.database.open, false);
  assert.deepEqual(r.internet, { at: 1000, ok: true, reachable: false, status: null, code: 'dns_failed', cached: false });
  assert.equal(r.providers.items[0].avgLatencyMs, null, 'no latency measured is null, not 0');
  assert.equal(r.providers.items[1].retryInSeconds, null);
  assert.deepEqual(r.doctor.counts, { ok: 1, warn: 1, fail: 1, skip: 0 });
});

test('only warnings gives "attention"', async () => {
  const { deps } = world({ doctor: async () => ({ at: 1, checks: [{ id: 'disk', status: 'warn', code: 'disk_low', data: { gb: 1.5 } }] }) });
  const r = await createEnvironment(deps).read();
  assert.equal(r.summary.state, 'attention');
  assert.deepEqual(r.summary.problems, []);
});

test('each source failing: that part is not read with its reason, the others still answer', async () => {
  const boom = () => { throw new Error('boom'); };
  const cases = {
    system: { metrics: async () => { throw new Error('boom'); } },
    engines: { engines: boom },
    providers: { providerHealth: boom },
    database: { database: boom },
    doctor: { doctor: async () => { throw new Error('boom'); } },
    internet: { fetch: async () => { throw new Error('boom'); } },
  };
  for (const [part, over] of Object.entries(cases)) {
    const warned = [];
    const { deps } = world({ ...over, log: { warn: (m) => warned.push(m) } });
    const r = await createEnvironment(deps).read();
    assert.equal(r.ok, true, part);
    assert.deepEqual(r[part], { at: 1000, ok: false, reason: 'error' }, part);
    for (const other of PARTS.filter((p) => p !== part)) assert.equal(r[other].ok, true, `${part}: ${other} still read`);
    assert.deepEqual(r.summary.unread, [{ part, reason: 'error' }], part);
    assert.equal(r.summary.state, 'partial', `${part}: not "ok" while a part is missing`);
    assert.equal(warned.length, 1, part);
  }
});

test('each source missing or empty: "not_measured", never a zero', async () => {
  const cases = {
    system: [{ metrics: undefined }, { metrics: async () => null }],
    engines: [{ engines: undefined }, { engines: () => [] }, { engines: () => [null] }],
    providers: [{ providerHealth: undefined }, { providerHealth: () => null }, { providerHealth: () => ({}) }],
    database: [{ database: undefined }, { database: () => null }],
    doctor: [{ doctor: undefined }, { doctor: async () => ({ ok: true }) }],
    internet: [{ fetch: undefined }, { internetUrl: undefined }, { internetUrl: () => '' }, { internetUrl: () => 'http://plain.example.com/' }],
    services: [{ services: undefined }, { services: {} }],
  };
  for (const [part, list] of Object.entries(cases)) {
    for (const over of list) {
      const { deps } = world(over);
      const r = await createEnvironment(deps).read();
      assert.deepEqual(r[part], { at: 1000, ok: false, reason: 'not_measured' }, `${part} ${JSON.stringify(Object.keys(over))}`);
    }
  }
});

test('nothing readable at all is "unknown", not healthy', async () => {
  const r = await createEnvironment({ getConfig: config(ON), people: () => ({ enabled: false }), localOnly: () => false, now: () => 7 }).read();
  assert.equal(r.ok, true);
  assert.equal(r.summary.state, 'unknown');
  assert.equal(r.summary.ok, false);
  assert.equal(r.summary.reason, 'not_measured');
  assert.equal(r.summary.unread.length, PARTS.length);
});

test('a source that never answers is "timeout"', async (t) => {
  // The read's wait timers are unref'd: with sources that never answer, nothing else keeps this
  // test's event loop alive and node:test would cancel the rest of the file.
  const keepAlive = setInterval(() => {}, 1000);
  t.after(() => clearInterval(keepAlive));
  const never = () => new Promise(() => {});
  const { deps } = world({ metrics: never, doctor: never, providerHealth: never, fetch: never, services: { mail: never, home: () => ({ configured: false }) } });
  const r = await createEnvironment(deps, { sourceTimeoutMs: 20, doctorTimeoutMs: 20, internetTimeoutMs: 20 }).read();
  for (const part of ['system', 'doctor', 'providers', 'internet']) assert.deepEqual(r[part], { at: 1000, ok: false, reason: 'timeout' }, part);
  assert.deepEqual(r.services.items, [{ id: 'mail', state: null, reason: 'timeout' }, { id: 'home', state: 'not_connected' }]);
  assert.equal(r.engines.ok, true);
});

test('system numbers that were not measured are null and listed', async () => {
  const { deps } = world({ metrics: async () => ({ ok: true, at: 5, cpu: { percent: null, cores: 4 }, memory: null, disk: null, battery: null, gpu: { name: 'Intel UHD', percent: null }, network: null, app: null }) });
  const s = (await createEnvironment(deps).read()).system;
  assert.equal(s.ok, true);
  assert.equal(s.cpu.percent, null);
  assert.equal(s.cpu.cores, 4);
  assert.equal(s.memory, null);
  assert.equal(s.disk, null);
  assert.equal(s.battery, null);
  assert.equal(s.online, null, 'not false');
  assert.deepEqual(s.gpu, { name: 'Intel UHD', percent: null });
  assert.deepEqual(s.unread, { cpuPercent: 'not_measured', memory: 'not_measured', disk: 'not_measured', battery: 'not_measured', online: 'not_measured', app: 'not_measured' });
  const odd = world({ metrics: async () => ({ cpu: { percent: NaN, cores: '8' }, memory: { totalBytes: 'lots', usedBytes: 1 } }) });
  const o = (await createEnvironment(odd.deps).read()).system;
  assert.equal(o.cpu.percent, null);
  assert.equal(o.cpu.cores, null);
  assert.equal(o.memory, null);
});

test('no running programs: the focused app is dropped and nothing lists processes', async () => {
  const { deps } = world();
  const out = JSON.stringify(await createEnvironment(deps).read());
  assert.equal(out.includes('Secret Diary'), false);
  assert.equal(out.includes('activeApp'), false);
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'services', 'self', 'environment.js'), 'utf8');
  const code = src.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
  assert.equal(/activeApp|tasklist|processes\(\)|ps-list|process-tree|child_process|spawn|\bexec\b/.test(code), false);
});

test('internet: one request, then the cached answer until it is old', async () => {
  const { deps, calls, clock } = world();
  const env = createEnvironment(deps);
  const first = await env.readPart('internet');
  assert.deepEqual(first, { at: 1000, ok: true, reachable: true, status: 200, code: null, cached: false });
  clock.t += INTERNET_TTL_MS - 1;
  const second = await env.readPart('internet');
  assert.deepEqual(second, { at: 1000, ok: true, reachable: true, status: 200, code: null, cached: true }, 'the time is the time of the request');
  assert.equal(calls.fetch, 1);
  clock.t += 1;
  const third = await env.readPart('internet');
  assert.equal(third.cached, false);
  assert.equal(third.at, clock.t);
  assert.equal(calls.fetch, 2);
});

test('internet: no reply is asked again sooner; two reads at once make one request', async () => {
  let release;
  const { deps, calls, clock } = world({ fetch: () => new Promise((resolve) => { release = () => resolve({ error: 'x', code: 'ECONNREFUSED' }); }) });
  const env = createEnvironment(deps);
  const a = env.readPart('internet');
  const b = env.readPart('internet');
  await new Promise((r) => setImmediate(r));
  release();
  assert.deepEqual(await a, await b);
  assert.equal((await a).reachable, false);
  assert.equal(calls.fetch, 1);
  clock.t += INTERNET_FAIL_TTL_MS - 1;
  assert.equal((await env.readPart('internet')).cached, true);
  assert.equal(calls.fetch, 1);
  clock.t += 1;
  const again = env.readPart('internet');
  await new Promise((r) => setImmediate(r));
  release();
  assert.equal((await again).cached, false);
  assert.equal(calls.fetch, 2);
});

test('internet: the request goes through the safe fetch, small and bounded; any HTTP reply counts as reached', async () => {
  const seen = [];
  const { deps } = world({ fetch: async (req, options) => { seen.push({ req, options }); return { error: 'Request failed with status code 401', status: 401, data: '' }; } });
  const r = await createEnvironment(deps).readPart('internet');
  assert.deepEqual(r, { at: 1000, ok: true, reachable: true, status: 401, code: null, cached: false });
  assert.deepEqual(seen[0].req, { url: 'https://account.example.com/auth/v1/health', method: 'GET' }, 'no headers, no body');
  assert.equal(seen[0].options.timeoutMs, 5000);
  assert.ok(seen[0].options.maxBytes <= 64 * 1024);
  assert.ok(seen[0].options.maxRedirects <= 2);
  const big = world({ fetch: async () => ({ error: 'too large', code: 'too_large' }) });
  assert.equal((await createEnvironment(big.deps).readPart('internet')).reachable, true);
});

test('internet: a request the safe fetch refused to send says nothing about the internet', async () => {
  for (const code of ['address_refused', 'protocol_refused', 'invalid_url', 'credentials_refused']) {
    const { deps, calls } = world({ fetch: async () => ({ error: 'refused', code }) });
    const env = createEnvironment(deps);
    assert.deepEqual(await env.readPart('internet'), { at: 1000, ok: false, reason: 'error' }, code);
    await env.readPart('internet');
    assert.equal(calls.fetch, 2, 'a refusal is not cached as an answer');
  }
});

test('local-only: no request at all, the part says so, and it is not counted as a gap', async () => {
  const { deps, calls } = world({ localOnly: () => true });
  const r = await createEnvironment(deps).read();
  assert.equal(r.localOnly, true);
  assert.deepEqual(r.internet, { at: 1000, ok: false, reason: 'local_only' });
  assert.equal(calls.fetch, undefined);
  assert.equal(calls.internetUrl, undefined);
  assert.equal(r.summary.state, 'ok');
  assert.deepEqual(r.summary.unread, []);
  // The doctor's server checks would be a refused request: shown as not made, whatever it answered.
  const down = world({ localOnly: () => true, doctor: async () => ({ at: 1, checks: [{ id: 'network', status: 'fail', code: 'net_down' }, { id: 'clock', status: 'skip', code: 'clock_unknown' }, { id: 'key', status: 'ok', code: 'key_present' }] }) });
  const d = await createEnvironment(down.deps).read();
  assert.deepEqual(d.doctor.checks, [{ id: 'network', status: 'skip', code: 'local_only' }, { id: 'clock', status: 'skip', code: 'local_only' }, { id: 'key', status: 'ok', code: 'key_present' }]);
  assert.deepEqual(d.summary.problems, []);
});

test('local-only: an answer cached before the switch is not shown; an unknown switch makes no request', async () => {
  let local = false;
  const { deps, calls } = world({ localOnly: () => local });
  const env = createEnvironment(deps);
  assert.equal((await env.readPart('internet')).reachable, true);
  local = true;
  assert.deepEqual(await env.readPart('internet'), { at: 1000, ok: false, reason: 'local_only' });
  assert.equal(calls.fetch, 1);
  for (const localOnly of [undefined, () => { throw new Error('x'); }, () => null, () => 'off']) {
    const w = world({ localOnly });
    const r = await createEnvironment(w.deps).read();
    assert.equal(r.internet.reason, 'local_only');
    assert.equal(w.calls.fetch, undefined);
  }
});

test('off by default: no source is called, no request is made', async () => {
  for (const values of [{}, { 'self.enabled': true }, { 'self.environment.enabled': true }, { 'self.enabled': 'true', 'self.environment.enabled': 'true' }, { 'self.enabled': true, 'self.identity.enabled': true }]) {
    const { deps, calls } = world({ getConfig: config(values) });
    const env = createEnvironment(deps);
    assert.deepEqual(await env.read(), { at: 1000, ok: false, reason: 'off' });
    for (const part of PARTS) assert.deepEqual(await env.readPart(part), { at: 1000, ok: false, reason: 'off' });
    assert.deepEqual(Object.keys(calls), ['getConfig'], JSON.stringify(values));
  }
  const { deps, calls } = world({ getConfig: () => { throw new Error('gone'); } });
  assert.equal((await createEnvironment(deps).read()).reason, 'off');
  assert.deepEqual(Object.keys(calls), ['getConfig']);
});

test('People on: only the Owner and Admins are answered, and a refused read asks nothing', async () => {
  const { deps, calls } = world({ people: () => ({ enabled: true }) });
  const env = createEnvironment(deps);
  for (const role of ['trusted', 'family', 'custom', 'guest', undefined, 'Admin']) {
    assert.deepEqual(await env.read({ role }), { at: 1000, ok: false, reason: 'not_allowed' }, String(role));
    assert.deepEqual(await env.readPart('system', { role }), { at: 1000, ok: false, reason: 'not_allowed' });
  }
  assert.deepEqual(Object.keys(calls).sort(), ['getConfig', 'people']);
  assert.equal((await env.read({ role: 'owner' })).ok, true);
  assert.equal((await env.readPart('database', { role: 'admin' })).open, true);
  const unknown = world({ people: () => { throw new Error('locked'); } });
  assert.equal((await createEnvironment(unknown.deps).read({ role: 'owner' })).reason, 'not_allowed');
});

test('an unknown part name is refused', async () => {
  const { deps } = world();
  assert.deepEqual(await createEnvironment(deps).readPart('programs'), { at: 1000, ok: false, reason: 'error' });
  assert.deepEqual(await createEnvironment(deps).readPart('constructor'), { at: 1000, ok: false, reason: 'error' });
});

test('services: each status is read into one plain state, with no address or name', async () => {
  assert.equal(mailState(null), null);
  assert.deepEqual(mailState({ providers: [] }), { state: 'not_connected', accounts: 0 });
  assert.deepEqual(mailState({ providers: [{ connected: true, error: '' }, { connected: true, error: 'x' }] }), { state: 'failing', accounts: 2, failing: 1 });
  assert.deepEqual(calendarState({ providers: [{ connected: false }], icsCalendars: 2 }), { state: 'connected', accounts: 0, links: 2 });
  assert.deepEqual(calendarState({ providers: [{ connected: false }], icsCalendars: 0 }), { state: 'not_connected', accounts: 0, links: 0 });
  assert.equal(homeState({}), null);
  assert.deepEqual(homeState({ configured: true }), { state: 'configured' }, 'set up is not called connected: the service has no live check');
  assert.deepEqual(homeState({ configured: false }), { state: 'not_connected' });
  const list = [
    { name: 'Notion', enabled: true, status: { state: 'connected' } },
    { name: 'Broken', enabled: true, status: { state: 'error', error: 'x' } },
    { name: 'New', enabled: true },
    { name: 'Off', enabled: false, status: { state: 'connected' } },
  ];
  assert.deepEqual(connectorsState({ connectors: list }), { state: 'failing', total: 4, enabled: 3, connected: 1, failing: 1, untested: 1 });
  assert.deepEqual(connectorsState([list[0]]), { state: 'connected', total: 1, enabled: 1, connected: 1, failing: 0, untested: 0 });
  assert.deepEqual(connectorsState([list[2]]), { state: null, reason: 'not_measured', total: 1, enabled: 1, connected: 0, failing: 0, untested: 1 }, 'never tested is not "connected"');
  assert.equal(connectorsState('x'), null);
  assert.deepEqual(plainState({ connected: true }), { state: 'connected' });
  assert.deepEqual(plainState({ connected: true, failing: true }), { state: 'failing' });
  assert.deepEqual(plainState({ connected: false }), { state: 'not_connected' });
  assert.deepEqual(plainState({ state: 'failing', token: 'x' }), { state: 'failing' });
  assert.equal(plainState({ state: 'great' }), null);
  assert.equal(plainState({ running: true }), null);

  const { deps } = world({
    services: {
      mail: () => MAIL,
      connectors: () => ({ connectors: [{ name: 'My Private Server', url: 'https://internal.example.com/mcp', enabled: true, status: { state: 'connected' } }] }),
      home: () => ({ configured: true, url: 'http://ha.lan:8123' }),
      phone: () => ({ connected: true }),
      boards: () => 'nonsense',
      watch: () => { throw new Error('boom'); },
    },
  });
  const r = await createEnvironment(deps).read();
  assert.deepEqual(r.services.items.map((s) => [s.id, s.state, s.reason]), [
    ['mail', 'connected', undefined], ['connectors', 'connected', undefined], ['home', 'configured', undefined],
    ['phone', 'connected', undefined], ['boards', null, 'not_measured'], ['watch', null, 'error'],
  ]);
  const out = JSON.stringify(r);
  for (const secret of ['owner@example.com', 'My Private Server', 'internal.example.com', 'ha.lan']) assert.equal(out.includes(secret), false, secret);
});

test('key-shaped text never leaves the report', async () => {
  const { deps } = world({
    engines: () => [{ name: 'voice', state: 'failed', lastError: `spawn failed: OPENAI_API_KEY=${'s'.repeat(30)} ${KEY}`, restarts: 1 }],
    providerHealth: () => ({ providers: { [`p ${KEY}`]: { state: 'open', last_error: `Bearer ${'t'.repeat(40)}` } } }),
    database: () => ({ ok: true, enabled: false, ready: false, reason: `cannot open: password=${'p'.repeat(20)}` }),
    doctor: async () => ({ at: 1, checks: [{ id: 'tools', status: 'warn', code: 'tools_failing', data: { name: `tool ${KEY}`, rate: 40, calls: 9, extra: { nested: KEY } } }] }),
    metrics: async () => ({ ...SAMPLE, gpu: { name: `GPU ${KEY}`, percent: 1 } }),
    fetch: async () => ({ error: 'x', code: `token=${'u'.repeat(30)}` }),
  });
  const r = await createEnvironment(deps).read();
  const out = JSON.stringify(r);
  for (const secret of [KEY, 'A1b2C3d4A1b2', 'ssssssss', 'tttttttt', 'pppppppp', 'uuuuuuuu']) assert.equal(out.includes(secret), false, secret);
  assert.match(r.engines.items[0].lastError, /<redacted>/);
  assert.deepEqual(Object.keys(r.doctor.checks[0].data), ['name', 'rate', 'calls'], 'only numbers and short texts are kept');
  assert.equal(r.database.open, false);
  assert.match(r.database.detail, /<redacted>/);
});

test('with the real doctor, metrics and supervisor behind it (fake inputs)', async () => {
  const sup = createSupervisor({ name: 'voice', now: () => 400 });
  sup.started();
  const core = (user, idle) => ({ times: { user, nice: 0, sys: 0, irq: 0, idle } });
  let i = 0;
  const readings = [[core(100, 900)], [core(125, 975)]];
  const metrics = createSystemMetrics({ os: { cpus: () => readings[Math.min(i++, 1)], totalmem: () => 8 * GB, freemem: () => 2 * GB, homedir: () => '/home/u' }, now: () => 1000 });
  const doctor = createDoctor({
    hasKey: () => false, engineStatus: () => sup.status(), databaseStatus: () => ({ ok: true, enabled: true, ready: true }),
    statfs: async () => ({ bavail: 1000, bsize: 4096 }), skillCounts: () => ({ folders: 2, loaded: 2 }), probeServer: async () => null,
    phoneCert: () => null, lastCrash: () => null, now: () => 1000,
  });
  const { deps } = world({ metrics: () => metrics.sample(), doctor: () => doctor.run(), engines: () => [sup.status()] });
  const env = createEnvironment(deps);
  const first = await env.read();
  assert.equal(first.system.cpu.percent, null, 'the first sample has no CPU number');
  assert.equal(first.system.unread.cpuPercent, 'not_measured');
  assert.deepEqual(first.system.memory, { totalBytes: 8 * GB, usedBytes: 6 * GB });
  assert.equal(first.system.disk, null, 'no disk source');
  assert.deepEqual(first.engines.items, [{ name: 'voice', state: 'running', restarts: 0, lastExitCode: null, lastError: null, since: 400 }]);
  const byId = Object.fromEntries(first.doctor.checks.map((c) => [c.id, c]));
  assert.equal(byId.key.status, 'fail');
  assert.equal(byId.disk.status, 'fail');
  assert.equal(byId.engine.code, 'engine_running');
  assert.equal(first.summary.state, 'problem');
  assert.deepEqual(first.summary.problems, [{ part: 'doctor', code: 'key_missing', id: 'key' }, { part: 'doctor', code: 'disk_full', id: 'disk' }]);
  assert.equal((await env.read()).system.cpu.percent, 25);
});

test('the switch name, and every dependency is injected', () => {
  assert.equal(SWITCH, 'self.environment.enabled');
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'services', 'self', 'environment.js'), 'utf8');
  const code = src.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
  const required = [...code.matchAll(/require\(([^)]*)\)/g)].map((m) => m[1].replace(/['"]/g, ''));
  assert.deepEqual(required, ['./read-guard']);
  assert.equal(/writeFile|appendFile|process\.platform|process\.env|globalThis\.fetch|\bhttps?\.request/.test(code), false);
});

// ── a value that was not read is null with a reason, never 0 or false ────────

test('calendar: a count of calendar files that was not read is null, and with no account the state is not known', () => {
  assert.deepEqual(calendarState({ providers: [{ connected: false }] }), { state: null, reason: 'not_measured', accounts: 0, links: null, linksReason: 'not_measured' });
  for (const bad of ['2', NaN, -1, null, undefined]) {
    const got = calendarState({ providers: [], icsCalendars: bad });
    assert.deepEqual([got.state, got.links, got.linksReason], [null, null, 'not_measured'], String(bad));
  }
  // With an account the calendar is connected either way; the count stays unread.
  const withAccount = calendarState({ providers: [{ connected: true, error: '' }] });
  assert.deepEqual([withAccount.state, withAccount.accounts, withAccount.links, withAccount.linksReason], ['connected', 1, null, 'not_measured']);
  assert.equal('linksReason' in calendarState({ providers: [{ connected: true, error: '' }], icsCalendars: 0 }), false);
});

test('battery: "charging" is true or false only when the sample said so', async () => {
  const sample = (battery) => async () => ({ ...SAMPLE, battery });
  const read = async (battery) => (await createEnvironment(world({ metrics: sample(battery) }).deps).read()).system;
  let s = await read({ percent: 55 });
  assert.deepEqual(s.battery, { percent: 55, charging: null });
  assert.equal(s.unread.batteryCharging, 'not_measured');
  s = await read({ percent: 55, charging: 'yes' });
  assert.equal(s.battery.charging, null);
  s = await read({ percent: 55, charging: false });
  assert.deepEqual(s.battery, { percent: 55, charging: false });
  assert.equal(s.unread && 'batteryCharging' in s.unread, false);
  s = await read({ percent: 55, charging: true });
  assert.equal(s.battery.charging, true);
});
