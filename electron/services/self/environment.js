'use strict';
/**
 * Self-awareness SW-04 (docs/SELF_AWARENESS_PLAN.md): one health report from the readings the app
 * already takes. Nothing is measured a second time here; each part asks the service that owns it.
 *
 *   system     system-metrics.js `sample()`: CPU, memory, disk, battery, GPU, online, the app's
 *              own processes. The focused app's name is left out on purpose, and no list of
 *              running programs is read anywhere (plan section 7, decision 4).
 *   engines    supervisor.js `status()` of each engine process
 *   providers  the brain providers' health, as the engine reports it (provider_health.py summary)
 *   database   the memory service's `status()`: open or not
 *   doctor     doctor.js `run()`: the self-check's own verdicts
 *   internet   one small request through safe-fetch.js, cached; in local-only mode it is not made
 *              and the part says "local_only"
 *   services   mail, calendar, smart home, connectors and any other service, from their own
 *              status calls: connected, not connected, failing, or configured (set up, but the
 *              service has no live check to report)
 *   summary    what needs attention, taken only from the states above
 *
 * A part that could not be read is `{ at, ok: false, reason }` with reason "not_measured" (no
 * source, or it had no answer), "error", "timeout" or "local_only". A number that was not read is
 * null and listed in the part's `unread`; it is never 0 and never estimated.
 *
 * Every source is injected. Off unless app config "self.enabled" and "self.environment.enabled"
 * are both true: then no source is called and no request is made. With People on, only the Owner
 * and Admins get an answer (read-guard.js). Read-only: nothing here starts, stops or repairs
 * anything, and no address, account name, connector name or URL is put in the report.
 */

const { gate, notRead, cleanText, finite, redactor, timed, failureReason, warn } = require('./read-guard');

const SWITCH = 'self.environment.enabled';

// First values, not measured: how long one source may take, and how long an internet answer is reused.
const SOURCE_TIMEOUT_MS = 8000;      // system metrics, provider health, a service's status
const DOCTOR_TIMEOUT_MS = 20000;     // the doctor gives each of its own checks 6 s
const INTERNET_TIMEOUT_MS = 5000;
const INTERNET_TTL_MS = 5 * 60 * 1000;      // a reply is reused for 5 minutes
const INTERNET_FAIL_TTL_MS = 60 * 1000;     // no reply is asked again after 1 minute
const INTERNET_MAX_BYTES = 64 * 1024;

const ENGINE_STATES = ['running', 'stopped', 'restarting', 'backoff', 'failed'];
const PROVIDER_STATES = ['closed', 'open', 'half_open'];
const DOCTOR_STATUSES = ['ok', 'warn', 'fail', 'skip'];
const SERVICE_STATES = ['connected', 'not_connected', 'failing', 'configured'];
const PARTS = ['system', 'engines', 'providers', 'database', 'doctor', 'internet', 'services'];
// safe-fetch.js refusals: the request was never sent, so they say nothing about the internet.
const NOT_SENT = ['invalid_url', 'protocol_refused', 'credentials_refused', 'address_refused', 'method_refused'];

// ── services: each service's own status, read into one of SERVICE_STATES ────

/** mail-calendar/index.js status(): an account is connected, and its last call failed or not. */
function mailState(s) {
  if (!s || !Array.isArray(s.providers)) return null;
  const connected = s.providers.filter((p) => p && p.connected === true);
  if (!connected.length) return { state: 'not_connected', accounts: 0 };
  const failing = connected.filter((p) => typeof p.error === 'string' && p.error).length;
  return { state: failing ? 'failing' : 'connected', accounts: connected.length, failing };
}

/** The same status: a calendar comes from a connected account or from a calendar link. */
function calendarState(s) {
  const mail = mailState(s);
  if (!mail) return null;
  // The count of calendar files and links. A status without it was not read: null, never 0.
  const links = typeof s.icsCalendars === 'number' && Number.isFinite(s.icsCalendars) && s.icsCalendars >= 0 ? s.icsCalendars : null;
  const unread = links == null ? { linksReason: 'not_measured' } : null;
  if (mail.state === 'not_connected') {
    // No account: connected or not hangs on that count alone.
    if (links == null) return { state: null, reason: 'not_measured', accounts: 0, links: null, ...unread };
    return links > 0 ? { state: 'connected', accounts: 0, links } : { state: 'not_connected', accounts: 0, links: 0 };
  }
  return { ...mail, links, ...unread };
}

/** home-assistant.js status(): it knows "set up", not "reachable", so that is all that is said. */
function homeState(s) {
  if (!s || typeof s.configured !== 'boolean') return null;
  return { state: s.configured ? 'configured' : 'not_connected' };
}

/** mcp/connectors.js list(): counts only, no names. */
function connectorsState(s) {
  const list = Array.isArray(s) ? s : s && Array.isArray(s.connectors) ? s.connectors : null;
  if (!list) return null;
  const on = list.filter((c) => c && c.enabled === true);
  const stateOf = (c) => (c.status && typeof c.status.state === 'string' ? c.status.state : 'untested');
  const counts = {
    total: list.length,
    enabled: on.length,
    connected: on.filter((c) => stateOf(c) === 'connected').length,
    failing: on.filter((c) => stateOf(c) === 'error').length,
  };
  counts.untested = counts.enabled - counts.connected - counts.failing;
  if (!counts.enabled) return { state: 'not_connected', ...counts };
  if (counts.failing) return { state: 'failing', ...counts };
  if (counts.connected) return { state: 'connected', ...counts };
  return { state: null, reason: 'not_measured', ...counts }; // switched on, never tested
}

/** Any other service: `{ state }` in SERVICE_STATES, or `{ connected: boolean, failing?: boolean }`. */
function plainState(s) {
  if (!s || typeof s !== 'object') return null;
  if (SERVICE_STATES.includes(s.state)) return { state: s.state };
  if (typeof s.connected !== 'boolean') return null;
  if (!s.connected) return { state: 'not_connected' };
  return { state: s.failing === true ? 'failing' : 'connected' };
}

const SERVICE_READERS = { mail: mailState, calendar: calendarState, home: homeState, connectors: connectorsState };

// ── the report ──────────────────────────────────────────────────────────────

/**
 * @param {object} deps  every source is optional; a missing one makes its part "not_measured"
 * @param {(key: string) => unknown} deps.getConfig   app config; "self.enabled", "self.environment.enabled"
 * @param {() => { enabled: boolean } | null} deps.people   the identity service's status()
 * @param {() => Promise<object>} [deps.metrics]      system-metrics.js `sample`
 * @param {() => object[]} [deps.engines]             supervisor `status()` of each engine process
 * @param {() => object | null | Promise<object | null>} [deps.providerHealth]
 *        provider_health.py `summary()` as the engine sent it: `{ providers: { <id>: {...} } }`
 * @param {() => object | null} [deps.database]       the memory service's `status()`
 * @param {() => Promise<{ at: number, checks: object[] }>} [deps.doctor]   doctor.js `run`
 * @param {Record<string, () => unknown>} [deps.services]
 *        id -> that service's own status call. Known ids: mail, calendar (both take the mail
 *        service's status), home, connectors (its `list()`); any other id answers
 *        `{ state }` or `{ connected, failing? }`
 * @param {() => boolean} deps.localOnly              local-only.js `enabled`
 * @param {(req: { url: string, method: string }, options: object) => Promise<object>} [deps.fetch]
 *        safe-fetch.js `safeFetch`
 * @param {() => string} [deps.internetUrl]           the https address to ask (the app's own
 *        account server); none = the internet part is "not_measured"
 * @param {(text: string) => string} [deps.redact]    default: ./redact.js
 * @param {() => number} [deps.now]
 * @param {{ warn?: Function }} [deps.log]
 * @param {{ sourceTimeoutMs?: number, doctorTimeoutMs?: number, internetTimeoutMs?: number,
 *           internetTtlMs?: number, internetFailTtlMs?: number }} [options]
 */
function createEnvironment(deps = {}, options = {}) {
  const now = typeof deps.now === 'function' ? deps.now : Date.now;
  const redact = redactor(deps.redact);
  const text = (value, max = 80) => cleanText(redact, value, max);
  const sourceMs = options.sourceTimeoutMs || SOURCE_TIMEOUT_MS;
  const doctorMs = options.doctorTimeoutMs || DOCTOR_TIMEOUT_MS;
  const internetMs = options.internetTimeoutMs || INTERNET_TIMEOUT_MS;
  const ttlMs = options.internetTtlMs || INTERNET_TTL_MS;
  const failTtlMs = options.internetFailTtlMs || INTERNET_FAIL_TTL_MS;

  const blocked = (role) => gate({ getConfig: deps.getConfig, people: deps.people, switchKey: SWITCH, role });
  const failed = (name, err) => {
    warn(deps.log, `[Self] environment: ${name} could not be read (${String(err && (err.code || err.message)).slice(0, 120)})`);
    return notRead(now(), failureReason(err));
  };

  /** Local-only on? Unknown counts as on: no request is made unless the switch clearly says off. */
  function localOnlyNow() {
    try { return typeof deps.localOnly === 'function' ? deps.localOnly() !== false : true; } catch { return true; }
  }

  async function system() {
    if (typeof deps.metrics !== 'function') return notRead(now(), 'not_measured');
    let s;
    try { s = await timed(deps.metrics, sourceMs); } catch (err) { return failed('system metrics', err); }
    if (!s || typeof s !== 'object') return notRead(now(), 'not_measured');
    const unread = {};
    const miss = (name) => { unread[name] = 'not_measured'; return null; };
    const cpuPercent = finite(s.cpu && s.cpu.percent);
    const cores = finite(s.cpu && s.cpu.cores);
    const memory = s.memory && finite(s.memory.totalBytes) != null && finite(s.memory.usedBytes) != null
      ? { totalBytes: s.memory.totalBytes, usedBytes: s.memory.usedBytes } : null;
    const disk = s.disk && finite(s.disk.totalBytes) != null && finite(s.disk.freeBytes) != null
      ? { totalBytes: s.disk.totalBytes, freeBytes: s.disk.freeBytes } : null;
    // `charging` is true or false only when the sample said so; anything else is null with a reason.
    const charging = s.battery && typeof s.battery.charging === 'boolean' ? s.battery.charging : null;
    const battery = s.battery && finite(s.battery.percent) != null
      ? { percent: s.battery.percent, charging } : null;
    if (battery && charging == null) unread.batteryCharging = 'not_measured';
    const gpu = s.gpu && typeof s.gpu === 'object' ? { name: text(s.gpu.name), percent: finite(s.gpu.percent) } : null;
    const app = s.app && typeof s.app === 'object'
      ? { cpuPercent: finite(s.app.cpuPercent), memoryBytes: finite(s.app.memoryBytes), processes: finite(s.app.processes) } : null;
    const online = s.network && typeof s.network.online === 'boolean' ? s.network.online : null;
    return {
      at: finite(s.at) != null ? s.at : now(),
      ok: true,
      cpu: { percent: cpuPercent == null ? miss('cpuPercent') : cpuPercent, cores: cores == null ? miss('cpuCores') : cores },
      memory: memory || miss('memory'),
      disk: disk || miss('disk'),
      battery: battery || miss('battery'),
      gpu: gpu || miss('gpu'),
      // What Chromium says about the network adapter. Whether a server answers is `internet`.
      online: online == null ? miss('online') : online,
      app: app || miss('app'),
      unread,
    };
  }

  function engines() {
    if (typeof deps.engines !== 'function') return notRead(now(), 'not_measured');
    let list;
    try { list = deps.engines(); } catch (err) { return failed('engines', err); }
    const items = (Array.isArray(list) ? list : []).filter((s) => s && typeof s === 'object' && typeof s.name === 'string').map((s) => ({
      name: text(s.name),
      state: ENGINE_STATES.includes(s.state) ? s.state : null,
      restarts: finite(s.restarts),
      lastExitCode: finite(s.lastExitCode),
      lastError: text(s.lastError, 200),
      since: finite(s.since),
    }));
    if (!items.length) return notRead(now(), 'not_measured');
    return { at: now(), ok: true, items };
  }

  async function providers() {
    if (typeof deps.providerHealth !== 'function') return notRead(now(), 'not_measured');
    let raw;
    try { raw = await timed(deps.providerHealth, sourceMs); } catch (err) { return failed('provider health', err); }
    const map = raw && typeof raw === 'object' && raw.providers && typeof raw.providers === 'object' ? raw.providers : null;
    if (!map) return notRead(now(), 'not_measured');
    const items = Object.entries(map).filter(([, p]) => p && typeof p === 'object').map(([id, p]) => ({
      id: text(id),
      state: PROVIDER_STATES.includes(p.state) ? p.state : null,
      calls: finite(p.calls),
      okCalls: finite(p.ok),
      failedCalls: finite(p.fail),
      failStreak: finite(p.streak),
      avgLatencyMs: finite(p.avg_latency_ms),
      lastError: text(p.last_error),
      retryInSeconds: finite(p.retry_in),
    }));
    // An empty list is a real answer: the engine has called no provider yet.
    return { at: now(), ok: true, items };
  }

  function database() {
    if (typeof deps.database !== 'function') return notRead(now(), 'not_measured');
    let s;
    try { s = deps.database(); } catch (err) { return failed('database', err); }
    if (!s || typeof s !== 'object') return notRead(now(), 'not_measured');
    const enabled = s.enabled !== false;
    return {
      at: now(),
      ok: true,
      enabled,
      open: Boolean(enabled && s.ok && s.ready),
      paused: typeof s.paused === 'boolean' ? s.paused : null,
      detail: enabled ? null : text(s.reason, 120),
    };
  }

  async function doctor(localOnly) {
    if (typeof deps.doctor !== 'function') return notRead(now(), 'not_measured');
    let run;
    try { run = await timed(deps.doctor, doctorMs); } catch (err) { return failed('doctor', err); }
    if (!run || !Array.isArray(run.checks)) return notRead(now(), 'not_measured');
    const checks = run.checks.filter((c) => c && typeof c.id === 'string' && DOCTOR_STATUSES.includes(c.status)).map((c) => {
      // Local-only: the doctor's server request is refused before it leaves, so its "network down"
      // would be a wrong reading. The two checks that depend on it are shown as not made.
      if (localOnly && (c.id === 'network' || c.id === 'clock')) return { id: c.id, status: 'skip', code: 'local_only' };
      const data = {};
      for (const [key, value] of Object.entries(c.data && typeof c.data === 'object' ? c.data : {})) {
        if (typeof value === 'number' && Number.isFinite(value)) data[key] = value;
        else if (typeof value === 'string') data[key] = text(value, 64);
      }
      return { id: text(c.id, 40), status: c.status, code: text(c.code, 40), ...(Object.keys(data).length ? { data } : null) };
    });
    const counts = { ok: 0, warn: 0, fail: 0, skip: 0 };
    for (const c of checks) counts[c.status] += 1;
    return { at: finite(run.at) != null ? run.at : now(), ok: true, checks, counts };
  }

  // ── internet: one request, reused ──
  let lastInternet = null;   // { at, reachable, status, code }
  let pendingInternet = null;

  async function askInternet(url) {
    const res = await timed(() => deps.fetch({ url, method: 'GET' }, { timeoutMs: internetMs, maxBytes: INTERNET_MAX_BYTES, maxRedirects: 2 }), internetMs + 1000);
    if (!res || typeof res !== 'object') throw new Error('no answer from the fetch');
    const status = finite(res.status);
    // Any HTTP reply means a server was reached, whatever it said; so does a reply that was too big.
    if (res.success === true || status != null || res.code === 'too_large') return { reachable: true, status, code: null };
    if (NOT_SENT.includes(res.code)) { const err = new Error(String(res.code)); err.code = res.code; throw err; }
    return { reachable: false, status: null, code: text(String(res.code || 'failed'), 40) };
  }

  async function internet(localOnly = localOnlyNow()) {
    // Local-only first: no request, and an answer cached before the switch is not shown as current.
    if (localOnly) return notRead(now(), 'local_only');
    if (typeof deps.fetch !== 'function' || typeof deps.internetUrl !== 'function') return notRead(now(), 'not_measured');
    const fresh = lastInternet && now() - lastInternet.at < (lastInternet.reachable ? ttlMs : failTtlMs);
    if (fresh) return { at: lastInternet.at, ok: true, reachable: lastInternet.reachable, status: lastInternet.status, code: lastInternet.code, cached: true };
    if (!pendingInternet) {
      pendingInternet = (async () => {
        let url;
        try { url = deps.internetUrl(); } catch (err) { return failed('internet address', err); }
        if (typeof url !== 'string' || !/^https:\/\//i.test(url)) return notRead(now(), 'not_measured');
        try {
          const answer = await askInternet(url);
          lastInternet = { at: now(), ...answer };
          return { at: lastInternet.at, ok: true, ...answer, cached: false };
        } catch (err) {
          return failed('internet', err);
        }
      })().finally(() => { pendingInternet = null; });
    }
    return pendingInternet;
  }

  async function services() {
    const sources = deps.services && typeof deps.services === 'object' ? Object.entries(deps.services).filter(([, fn]) => typeof fn === 'function') : [];
    if (!sources.length) return notRead(now(), 'not_measured');
    const items = await Promise.all(sources.map(async ([id, fn]) => {
      const name = text(id, 40);
      let raw;
      try { raw = await timed(fn, sourceMs); } catch (err) {
        warn(deps.log, `[Self] environment: service ${name} could not be read (${String(err && (err.code || err.message)).slice(0, 120)})`);
        return { id: name, state: null, reason: failureReason(err) };
      }
      let read = null;
      try { read = (SERVICE_READERS[id] || plainState)(raw); } catch { read = null; }
      if (!read) return { id: name, state: null, reason: 'not_measured' };
      return { id: name, ...read };
    }));
    return { at: now(), ok: true, items };
  }

  /** What needs attention, only from states the parts above carry. No threshold of its own. */
  function summarise(parts) {
    const problems = [];
    const attention = [];
    const unread = [];
    for (const name of PARTS) {
      const p = parts[name];
      if (p.ok) continue;
      // "local_only" is a choice the user made, not a gap in the report.
      if (p.reason !== 'local_only') unread.push({ part: name, reason: p.reason });
    }
    if (parts.engines.ok) {
      for (const e of parts.engines.items) {
        if (e.state === 'failed') problems.push({ part: 'engines', code: 'engine_failed', id: e.name });
        else if (e.state === 'restarting' || e.state === 'backoff') attention.push({ part: 'engines', code: 'engine_restarting', id: e.name });
      }
    }
    if (parts.providers.ok) {
      for (const p of parts.providers.items) {
        if (p.state === 'open') attention.push({ part: 'providers', code: 'provider_skipped', id: p.id });
        else if (p.state === 'half_open') attention.push({ part: 'providers', code: 'provider_recovering', id: p.id });
      }
    }
    if (parts.database.ok && parts.database.enabled && !parts.database.open) problems.push({ part: 'database', code: 'db_closed' });
    if (parts.doctor.ok) {
      for (const c of parts.doctor.checks) {
        if (c.status === 'fail') problems.push({ part: 'doctor', code: c.code, id: c.id });
        else if (c.status === 'warn') attention.push({ part: 'doctor', code: c.code, id: c.id });
      }
    }
    if (parts.internet.ok && parts.internet.reachable === false) attention.push({ part: 'internet', code: 'no_reply' });
    if (parts.services.ok) {
      for (const s of parts.services.items) if (s.state === 'failing') attention.push({ part: 'services', code: 'service_failing', id: s.id });
    }
    const readAny = PARTS.some((name) => parts[name].ok);
    let state = 'ok';
    if (!readAny) state = 'unknown';
    else if (problems.length) state = 'problem';
    else if (attention.length) state = 'attention';
    else if (unread.length) state = 'partial'; // nothing wrong in what was read, but not everything was read
    return { at: now(), ok: readAny, ...(readAny ? null : { reason: 'not_measured' }), state, problems, attention, unread };
  }

  const READERS = { system, engines, providers, database, doctor: () => doctor(localOnlyNow()), internet: () => internet(), services };

  /** One part by name ('system', 'engines', 'providers', 'database', 'doctor', 'internet', 'services'). */
  async function readPart(name, opts = {}) {
    const reason = blocked(opts && opts.role);
    if (reason) return notRead(now(), reason);
    if (!PARTS.includes(name)) return notRead(now(), 'error');
    try { return await READERS[name](); } catch (err) { return failed(name, err); }
  }

  /**
   * The whole report. `role`: the asking person's People role; only looked at when People is on.
   * Never throws: a part that fails is reported as not read and the others still answer.
   * @param {{ role?: string }} [opts]
   */
  async function read(opts = {}) {
    const at = now();
    const reason = blocked(opts && opts.role);
    if (reason) return notRead(at, reason);
    const localOnly = localOnlyNow();
    const safe = (name, fn) => Promise.resolve().then(fn).catch((err) => failed(name, err));
    const [sys, eng, prov, db, doc, net, svc] = await Promise.all([
      safe('system', system),
      safe('engines', engines),
      safe('providers', providers),
      safe('database', database),
      safe('doctor', () => doctor(localOnly)),
      safe('internet', () => internet(localOnly)),
      safe('services', services),
    ]);
    const parts = { system: sys, engines: eng, providers: prov, database: db, doctor: doc, internet: net, services: svc };
    return { at, ok: true, localOnly, ...parts, summary: summarise(parts) };
  }

  return { read, readPart };
}

module.exports = {
  createEnvironment, SWITCH, PARTS, SERVICE_STATES,
  mailState, calendarState, homeState, connectorsState, plainState,
  INTERNET_TTL_MS, INTERNET_FAIL_TTL_MS,
};
