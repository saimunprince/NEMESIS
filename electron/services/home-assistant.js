'use strict';
// Ported from the owner's ERIX repo (core/home/homeassistant.py and the trust gate of core/home/engine.py).
/**
 * Smart home (B4): the user's own Home Assistant on their network, through its REST API.
 *
 * Off until the user enters their Home Assistant address and a long-lived access token in
 * Settings → Smart home. Rules:
 *   - The address and the token are kept only in the OS-encrypted key store (key-store.js, one
 *     file `home-assistant.json` in the profile folder). The token never goes back to the window.
 *   - Plain http is accepted (Home Assistant usually runs on the home network without https);
 *     the window warns plainly when the address is neither https nor a home-network address.
 *   - Every request goes to that one address only: fixed paths, the token as a bearer header, a
 *     time-out, a size cap, no redirects followed.
 *   - What Jarvis may see and change is an allowlist the user sets: per kind of device (domain)
 *     off / see only / control, optionally narrowed to some areas and to some devices. Nothing
 *     outside it is shown to the brain or changed. Only a fixed set of actions per kind exists
 *     (ACTIONS below); the brain can never name a Home Assistant service or service data itself.
 *   - Locks, alarm panels, covers (garage doors, gates, blinds), heating / cooling and scenes are
 *     never changed without the user pressing Approve on the app's approval banner, every time
 *     (`askUser`, answered in the main process). Those actions go to the security log.
 *   - While Jarvis is locked or signed out (`isLocked`), everything is refused; it is checked
 *     again after every wait.
 *   - While a request to Home Assistant runs, the window's privacy strip shows "Smart home"
 *     (event { type: 'busy' }).
 */
const path = require('path');
const { recordRisk } = require('./security-log');
const { saveObject } = require('./durable-save');

const FILE = 'home-assistant.json';
const TIMEOUT_MS = 10000;
const MAX_BYTES = 8 * 1024 * 1024;
const AREA_TTL_MS = 5 * 60 * 1000;
// The brain's tool call waits at most 90 s (engine bridge): the question, then the request, fit in that.
const APPROVAL_SECS = 40;
const MAX_LIST = 60;
const MAX_TEST_LIST = 500;
const MAX_TOKEN = 1000;
const MAX_AREAS = 50;
const MAX_ENTITIES = 300;
const ENTITY_ID = /^([a-z_]{2,40})\.([a-z0-9_]{1,120})$/;

/**
 * The kinds of device Jarvis knows. `risk`:
 *   safe     off / read / control
 *   approve  off / read / approve   (every change waits for the user's Approve)
 *   read     off / read              (sensors: nothing to change)
 */
const DOMAINS = {
  light: { risk: 'safe', def: 'control' },
  switch: { risk: 'safe', def: 'control' },
  media_player: { risk: 'safe', def: 'control' },
  fan: { risk: 'safe', def: 'off' },
  climate: { risk: 'approve', def: 'read' },
  lock: { risk: 'approve', def: 'off' },
  alarm_control_panel: { risk: 'approve', def: 'off' },
  cover: { risk: 'approve', def: 'off' },
  scene: { risk: 'approve', def: 'off' },
  sensor: { risk: 'read', def: 'off' },
  binary_sensor: { risk: 'read', def: 'off' },
};
const MODES = { safe: ['off', 'read', 'control'], approve: ['off', 'read', 'approve'], read: ['off', 'read'] };

/**
 * The only actions there are, per domain → the Home Assistant service, and how `value` / `option`
 * become service data. Nothing else is ever sent.
 *   value:  { key, min, max, scale? }   a number from the brain (scale: multiply before sending)
 *   option: { key, values: {word: sent} }
 */
const ACTIONS = {
  light: {
    turn_on: { value: { key: 'brightness_pct', min: 1, max: 100, optional: true } },
    turn_off: {},
    toggle: {},
  },
  switch: { turn_on: {}, turn_off: {}, toggle: {} },
  fan: {
    turn_on: {},
    turn_off: {},
    toggle: {},
    set_percentage: { value: { key: 'percentage', min: 0, max: 100 } },
  },
  media_player: {
    turn_on: {},
    turn_off: {},
    media_play: {},
    media_pause: {},
    media_stop: {},
    media_next_track: {},
    media_previous_track: {},
    volume_set: { value: { key: 'volume_level', min: 0, max: 100, scale: 0.01 } },
    volume_mute: { option: { key: 'is_volume_muted', values: { on: true, off: false } } },
  },
  climate: {
    turn_on: {},
    turn_off: {},
    // In the unit Home Assistant is set to (°C or °F): a range wide enough for both.
    set_temperature: { value: { key: 'temperature', min: 5, max: 95 } },
    set_hvac_mode: { option: { key: 'hvac_mode', values: { off: 'off', heat: 'heat', cool: 'cool', heat_cool: 'heat_cool', auto: 'auto', dry: 'dry', fan_only: 'fan_only' } } },
  },
  lock: { lock: {}, unlock: {} },
  alarm_control_panel: { alarm_arm_home: {}, alarm_arm_away: {}, alarm_arm_night: {}, alarm_disarm: {} },
  cover: {
    open_cover: {},
    close_cover: {},
    stop_cover: {},
    set_cover_position: { value: { key: 'position', min: 0, max: 100 } },
  },
  scene: { turn_on: {} },
  sensor: {},
  binary_sensor: {},
};
const ALL_ACTIONS = [...new Set(Object.values(ACTIONS).flatMap((a) => Object.keys(a)))].sort();

// ── from ERIX core/home/homeassistant.py ──
// Home Assistant has no garage / alarm / door domain: garage doors and gates are `cover`, panels
// are `alarm_control_panel`. A cover's device_class says what it opens; one with no (or an
// unknown) device_class is treated as a door, because "I cannot tell what this opens" asks first.
const SENSITIVE_DOMAINS = { alarm_control_panel: 'alarm', lock: 'lock', camera: 'camera' };
const SENSITIVE_COVERS = { garage: 'garage', gate: 'garage', door: 'door' };
const BENIGN_COVERS = new Set(['blind', 'curtain', 'shade', 'shutter', 'window', 'awning']);

function kindFor(domain, deviceClass) {
  if (domain === 'cover') {
    const dc = String(deviceClass || '').toLowerCase().trim();
    if (SENSITIVE_COVERS[dc]) return SENSITIVE_COVERS[dc];
    return BENIGN_COVERS.has(dc) ? 'cover' : 'door';
  }
  return SENSITIVE_DOMAINS[domain] || domain;
}

const KIND_WORDS = { garage: 'garage door', door: 'door or gate', cover: 'blind or cover', alarm: 'alarm', lock: 'lock', climate: 'heating / cooling', scene: 'scene', media_player: 'media player', binary_sensor: 'sensor', alarm_control_panel: 'alarm' };

const MESSAGES = {
  locked: 'Jarvis is locked. Unlock it first.',
  not_configured: 'Home Assistant is not connected. The user can connect it in Settings → Smart home.',
  url_invalid: 'That address does not look right. It should look like http://192.168.1.20:8123 or https://home.example.com.',
  token_invalid: 'That access token does not look right.',
  token_needed: 'The address changed: enter the access token again, so it is never sent to a different address.',
  unauthorized: 'Home Assistant did not accept the access token.',
  forbidden: 'Home Assistant refused this (the user on that token may not be an administrator).',
  not_found: 'Home Assistant does not know that.',
  bad_request: 'Home Assistant refused the request.',
  server_error: 'Home Assistant had a problem. Try again later.',
  network: 'Could not reach Home Assistant at that address. Is it on, and is this PC on the same network?',
  local_only_refused: 'NOT ALLOWED: Local-only mode is on, and this Home Assistant address is not on this PC or its local network, so it was not contacted. The user can turn Local-only mode off in Settings > Safety > Local-only mode.',
  timeout: 'Home Assistant did not answer in time.',
  too_large: 'Home Assistant’s answer was too large.',
  redirect: 'Home Assistant answered with a redirect, which is not followed. Use the address it redirects to.',
  not_allowed: 'That device is not one Jarvis may see or control. The user can change this in Settings → Smart home.',
  read_only: 'Jarvis may see that device but not change it. The user can change this in Settings → Smart home.',
  action_invalid: 'That action does not exist for this kind of device.',
  value_invalid: 'That value is not valid for this action.',
  entity_invalid: 'That is not a Home Assistant entity id (like light.kitchen).',
  declined: 'The user did not approve it on screen (or did not answer in time), so it was not done.',
  allow_invalid: 'That allowlist is not valid.',
  secure_storage_unavailable: 'Secure storage is not available on this PC, so nothing was saved.',
  secure_storage_unprotected: 'This PC has no protected key store (no keyring answers), so the access token was not saved. Set up a keyring (GNOME Keyring or KWallet), restart Jarvis and save again.',
  key_file_unreadable: 'The saved Home Assistant file could not be read, so it was left as it is.',
  write_failed: 'The Home Assistant settings could not be written to disk, so nothing was saved. The earlier settings stay.',
  failed: 'It did not work.',
};

const fail = (code, extra = {}) => ({ ok: false, code, message: MESSAGES[code] || MESSAGES.failed, ...extra });
const coded = (code, status) => Object.assign(new Error(MESSAGES[code] || code), { code, status });

// ── address checks ──

function privateIpv4(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if ([a, b, Number(m[3]), Number(m[4])].some((n) => n > 255)) return null;
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}

/** Is this host on the home network (or this PC)? Names: localhost, single-label names, .local / .lan / .home / .home.arpa / .internal. */
function isPrivateHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;
  const v4 = privateIpv4(host);
  if (v4 !== null) return v4;
  if (host.includes(':')) return host === '::1' || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host);
  if (host === 'localhost' || !host.includes('.')) return true;
  return /\.(local|lan|home|home\.arpa|internal|localdomain)$/.test(host);
}

/** The base address, cleaned: { ok, base, https, local, warn } or { ok:false }. */
function checkUrl(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch { return { ok: false }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false };
  if (u.username || u.password || !u.hostname || u.search || u.hash) return { ok: false };
  const pathPart = u.pathname.replace(/\/+$/, '');
  const base = `${u.protocol}//${u.host}${pathPart}`;
  const https = u.protocol === 'https:';
  const local = isPrivateHost(u.hostname);
  return { ok: true, base, origin: u.origin, https, local, warn: !https && !local };
}

// ── the one network path ──

async function readCapped(res, maxBytes) {
  const declared = Number(res.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw coded('too_large');
  const reader = res.body && typeof res.body.getReader === 'function' ? res.body.getReader() : null;
  if (!reader) {
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) throw coded('too_large');
    return text;
  }
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      try { await reader.cancel(); } catch { /* gone */ }
      throw coded('too_large');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function statusCode(status) {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status >= 500) return 'server_error';
  return 'bad_request';
}

/**
 * The parsed answer of one request to the user's Home Assistant, or throws { code }.
 * `apiPath` is always one of this file's fixed paths.
 */
async function haRequest({ fetchImpl, base, token, method = 'GET', apiPath, json, text = false, timeoutMs = TIMEOUT_MS }) {
  if (typeof fetchImpl !== 'function') throw coded('network');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers = { Authorization: `Bearer ${token}`, Accept: text ? 'text/plain' : 'application/json' };
    let body;
    if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
    let res;
    try {
      res = await fetchImpl(`${base}${apiPath}`, { method, headers, body, redirect: 'manual', signal: controller.signal });
    } catch (err) {
      // Local-only mode (services/local-only.js): main's fetch guard refused an address outside the network.
      const refused = err?.code === 'local_only_refused' || err?.cause?.code === 'local_only_refused';
      throw coded(err?.name === 'AbortError' ? 'timeout' : (refused ? 'local_only_refused' : 'network'));
    }
    const status = Number(res.status) || 0;
    if (res.type === 'opaqueredirect' || (status >= 300 && status < 400)) throw coded('redirect', status);
    let raw;
    try { raw = await readCapped(res, MAX_BYTES); } catch (err) {
      if (err?.code === 'too_large') throw err;
      throw coded(err?.name === 'AbortError' ? 'timeout' : 'network');
    }
    if (status < 200 || status >= 300) throw coded(statusCode(status), status);
    if (text) return raw;
    if (!raw) return null;
    try { return JSON.parse(raw); } catch { throw coded('bad_request', status); }
  } finally {
    clearTimeout(timer);
  }
}

// ── mapping (ERIX HomeAssistant._to_device, narrowed) ──

const KEEP_ATTRS = ['unit_of_measurement', 'device_class', 'current_temperature', 'temperature', 'target_temp_low', 'target_temp_high', 'hvac_action', 'current_position', 'percentage', 'media_title', 'media_artist', 'source'];

/**
 * One state → what Jarvis shows. Only a few plain attributes are kept: Home Assistant attributes
 * can carry things that must not leave here (entity_picture URLs hold an access token).
 */
function toEntity(s, areaOf) {
  const id = String(s?.entity_id || '');
  const m = ENTITY_ID.exec(id);
  if (!m) return null;
  const domain = m[1];
  const attrs = s.attributes && typeof s.attributes === 'object' ? s.attributes : {};
  const info = {};
  for (const k of KEEP_ATTRS) {
    const v = attrs[k];
    if (typeof v === 'number' && Number.isFinite(v)) info[k] = v;
    else if (typeof v === 'string' && v) info[k] = v.slice(0, 120);
  }
  if (typeof attrs.brightness === 'number') info.brightness_pct = Math.round((attrs.brightness / 255) * 100);
  if (typeof attrs.volume_level === 'number') info.volume_pct = Math.round(attrs.volume_level * 100);
  if (typeof attrs.is_volume_muted === 'boolean') info.muted = attrs.is_volume_muted;
  const name = typeof attrs.friendly_name === 'string' && attrs.friendly_name.trim() ? attrs.friendly_name.trim().slice(0, 120) : id;
  return {
    id,
    name,
    domain,
    kind: kindFor(domain, attrs.device_class),
    area: (areaOf && areaOf.get(id)) || '',
    state: String(s.state ?? '').slice(0, 60),
    info,
  };
}

function defaultAllow() {
  return { domains: Object.fromEntries(Object.entries(DOMAINS).map(([d, spec]) => [d, spec.def])), areas: [], entities: [] };
}

/** A stored or new allowlist, cleaned: unknown domains and modes dropped. null = not valid. */
function cleanAllow(raw, base = defaultAllow()) {
  if (!raw || typeof raw !== 'object') return null;
  const out = { domains: { ...base.domains }, areas: [...base.areas], entities: [...base.entities] };
  if (raw.domains !== undefined) {
    if (!raw.domains || typeof raw.domains !== 'object' || Array.isArray(raw.domains)) return null;
    for (const [d, mode] of Object.entries(raw.domains)) {
      if (!DOMAINS[d] || !MODES[DOMAINS[d].risk].includes(mode)) return null;
      out.domains[d] = mode;
    }
  }
  if (raw.areas !== undefined) {
    if (!Array.isArray(raw.areas) || raw.areas.length > MAX_AREAS) return null;
    const list = raw.areas.map((a) => (typeof a === 'string' ? a.trim() : '')).filter(Boolean);
    if (list.some((a) => a.length > 100)) return null;
    out.areas = [...new Set(list)];
  }
  if (raw.entities !== undefined) {
    if (!Array.isArray(raw.entities) || raw.entities.length > MAX_ENTITIES) return null;
    const list = raw.entities.map((e) => (typeof e === 'string' ? e.trim().toLowerCase() : ''));
    if (list.some((e) => { const m = ENTITY_ID.exec(e); return !m || !DOMAINS[m[1]]; })) return null;
    out.entities = [...new Set(list)];
  }
  return out;
}

/** Is this entity inside the allowlist? Areas unknown + areas chosen = not visible (fail closed). */
function allowed(entity, allow, areasKnown) {
  const mode = allow.domains[entity.domain];
  if (!DOMAINS[entity.domain] || !mode || mode === 'off') return false;
  if (allow.areas.length) {
    if (!areasKnown) return false;
    const area = entity.area.toLowerCase();
    if (!allow.areas.some((a) => a.toLowerCase() === area)) return false;
  }
  if (allow.entities.length && !allow.entities.includes(entity.id)) return false;
  return true;
}

/** The service data for one action, built here from the fixed table. { data } or { error }. */
function serviceFor(domain, action, value, option) {
  const spec = ACTIONS[domain]?.[action];
  if (!spec) return { error: 'action_invalid' };
  const data = {};
  if (spec.value) {
    if (value === undefined || value === null || value === '') {
      if (!spec.value.optional) return { error: 'value_invalid' };
    } else {
      const n = Number(value);
      if (!Number.isFinite(n) || n < spec.value.min || n > spec.value.max) return { error: 'value_invalid' };
      data[spec.value.key] = spec.value.scale ? Math.round(n * spec.value.scale * 1000) / 1000 : n;
    }
  } else if (value !== undefined && value !== null && value !== '') return { error: 'value_invalid' };
  if (spec.option) {
    const word = String(option ?? '').trim().toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(spec.option.values, word)) return { error: 'value_invalid' };
    data[spec.option.key] = spec.option.values[word];
  } else if (option !== undefined && option !== null && option !== '') return { error: 'value_invalid' };
  return { data };
}

/** The approval banner's words for an action. */
function describe(entity, action, data) {
  const what = KIND_WORDS[entity.kind] || KIND_WORDS[entity.domain] || entity.domain;
  const verb = {
    lock: 'Lock', unlock: 'Unlock', open_cover: 'Open', close_cover: 'Close', stop_cover: 'Stop',
    set_cover_position: `Set to ${data.position}% open:`, alarm_arm_home: 'Arm (home)', alarm_arm_away: 'Arm (away)',
    alarm_arm_night: 'Arm (night)', alarm_disarm: 'Disarm', turn_on: 'Turn on', turn_off: 'Turn off',
    set_temperature: `Set to ${data.temperature}°:`, set_hvac_mode: `Switch to "${data.hvac_mode}" mode:`,
  }[action] || action;
  return `${verb} the ${what} "${entity.name}"`;
}

/**
 * @param {object} o
 * @param {string} o.userDataDir
 * @param {object} o.keyStore                  key-store.js (readObject / writeObject / encryptionAvailable)
 * @param {() => boolean} [o.isLocked]         Face Lock, or signed out (main passes heldOrLocked)
 * @param {(q:{summary:string,detail:string,timeoutSecs:number}) => Promise<boolean>} [o.askUser]  the approval banner
 * @param {(event:object) => any} [o.emit]     → the window ('home:event')
 * @param {Function} [o.fetchImpl]
 */
function createHomeAssistant({
  userDataDir,
  keyStore,
  isLocked = () => false,
  askUser = async () => false,
  emit = () => {},
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  log = console,
} = {}) {
  if (!userDataDir) throw new Error('home-assistant: userDataDir is required');
  if (!keyStore) throw new Error('home-assistant: keyStore is required');
  const file = path.join(userDataDir, FILE);
  let busy = 0;
  let generation = 0;
  let areaCache = null; // { gen, at, map: Map | null }

  const locked = () => { try { return Boolean(isLocked()); } catch { return true; } };
  const safeEmit = (event) => { try { emit(event); } catch { /* no window */ } };
  const warn = (msg) => { try { (log.warn || log.log).call(log, `[Home] ${msg}`); } catch { /* ignore */ } };
  function begin() { busy += 1; if (busy === 1) safeEmit({ type: 'busy', busy: true }); }
  function end() { busy = Math.max(0, busy - 1); if (busy === 0) safeEmit({ type: 'busy', busy: false }); }

  function load() {
    try {
      const rec = keyStore.readObject(file);
      return rec && typeof rec === 'object' ? rec : {};
    } catch { return {}; }
  }
  const allowOf = (rec) => cleanAllow(rec.allow || {}, defaultAllow()) || defaultAllow();

  /**
   * Remediation S02: resolves once the file is on disk: null, or the code of what went wrong
   * (secure_storage_unavailable, secure_storage_unprotected, key_file_unreadable, write_failed).
   * On failure the earlier file stays as it was. A file there that cannot be read is not written
   * over (key_file_unreadable, a copy at .bak) unless `replace`: the user's whole new value (a new
   * address with its token, Forget), which keeps nothing from the old file.
   */
  async function store(rec, { replace = false } = {}) {
    const out = await saveObject(keyStore, file, { url: String(rec.url || ''), token: String(rec.token || ''), allow: rec.allow || defaultAllow(), updatedAt: now() }, { ifUnreadable: replace ? 'replace' : 'refuse' });
    if (out.replacedUnreadable) warn(`${FILE} could not be read; it was replaced (a copy is at ${FILE}.bak)`);
    return out.ok ? null : out.code;
  }

  function connection() {
    const rec = load();
    const url = checkUrl(rec.url);
    if (!url.ok || !rec.token) return null;
    return { base: url.base, token: String(rec.token), gen: generation };
  }

  /** One request, with the privacy flag on while it runs. */
  async function call(conn, opts) {
    begin();
    try { return await haRequest({ fetchImpl, base: conn.base, token: conn.token, ...opts }); } finally { end(); }
  }

  // Which area each entity is in: Home Assistant's REST API has no area list, so a read-only
  // template (POST /api/template) names them. If that is not available, areas are "Unavailable".
  const AREA_TEMPLATE = "{% for s in states %}{{ s.entity_id }}\t{{ area_name(s.entity_id) or '' }}\n{% endfor %}";
  async function areas(conn, force = false) {
    if (!force && areaCache && areaCache.gen === conn.gen && now() - areaCache.at < AREA_TTL_MS) return areaCache.map;
    let map = null;
    try {
      const text = await call(conn, { method: 'POST', apiPath: '/api/template', json: { template: AREA_TEMPLATE }, text: true });
      map = new Map();
      for (const row of String(text || '').split('\n')) {
        const [id, area] = row.split('\t');
        if (id && ENTITY_ID.test(id.trim()) && area && area.trim()) map.set(id.trim(), area.trim().slice(0, 100));
      }
    } catch (err) {
      if (err?.code === 'unauthorized') throw err;
      map = null;
    }
    areaCache = { gen: conn.gen, at: now(), map };
    return map;
  }

  async function allStates(conn) {
    const list = await call(conn, { apiPath: '/api/states' });
    return Array.isArray(list) ? list : [];
  }

  const codeOf = (err) => (err && typeof err.code === 'string' && MESSAGES[err.code] ? err.code : 'failed');

  function status() {
    const rec = load();
    const isLockedNow = locked();
    let secure = true;
    try { secure = keyStore.encryptionAvailable ? Boolean(keyStore.encryptionAvailable()) : true; } catch { secure = false; }
    const url = checkUrl(rec.url);
    return {
      ok: true,
      locked: isLockedNow,
      secure,
      busy: busy > 0,
      configured: Boolean(url.ok && rec.token),
      url: isLockedNow || !url.ok ? '' : url.base,
      hasToken: Boolean(rec.token),
      urlWarning: Boolean(url.ok && url.warn),
      https: Boolean(url.ok && url.https),
      allow: isLockedNow ? defaultAllow() : allowOf(rec),
      domains: Object.fromEntries(Object.entries(DOMAINS).map(([d, spec]) => [d, { risk: spec.risk, modes: MODES[spec.risk] }])),
    };
  }

  /** Save the address (and the token, when given). A new address needs the token again. */
  async function setConnection({ url, token } = {}) {
    if (locked()) return fail('locked');
    const checked = checkUrl(url);
    if (!checked.ok) return fail('url_invalid');
    const rec = load();
    const newToken = typeof token === 'string' ? token.trim() : '';
    if (newToken && (newToken.length > MAX_TOKEN || /\s/.test(newToken))) return fail('token_invalid');
    const old = checkUrl(rec.url);
    const sameOrigin = old.ok && old.origin === checked.origin;
    if (!newToken && !(rec.token && sameOrigin)) return fail('token_needed');
    // A new token is the user's whole new value; keeping the old token needs the old file read.
    const err = await store({ url: checked.base, token: newToken || rec.token, allow: allowOf(rec) }, { replace: Boolean(newToken) });
    if (err) return fail(err);
    generation += 1;
    areaCache = null;
    safeEmit({ type: 'changed' });
    return status();
  }

  /** Forget the address, the token and the allowlist. */
  async function forget() {
    if (locked()) return fail('locked');
    generation += 1;
    areaCache = null;
    // Overwritten with an empty record (not deleted): the key store may still be writing the old one.
    const err = await store({}, { replace: true });
    if (err) { warn(`could not clear ${FILE} (${err})`); return fail(err); }
    safeEmit({ type: 'changed' });
    return status();
  }

  async function setAllow(raw = {}) {
    if (locked()) return fail('locked');
    const rec = load();
    const next = cleanAllow(raw, allowOf(rec));
    if (!next) return fail('allow_invalid');
    const err = await store({ ...rec, allow: next });
    if (err) return fail(err);
    safeEmit({ type: 'changed' });
    return status();
  }

  /** Settings → Test: the version, how many entities there are, how many Jarvis may see, the areas. */
  async function test() {
    if (locked()) return fail('locked');
    const conn = connection();
    if (!conn) return fail('not_configured');
    let config;
    let states;
    let areaMap;
    try {
      config = await call(conn, { apiPath: '/api/config' });
      states = await allStates(conn);
      areaMap = await areas(conn, true);
    } catch (err) {
      return fail(codeOf(err));
    }
    if (locked()) return fail('locked');
    if (conn.gen !== generation) return fail('not_configured');
    const allow = allowOf(load());
    const entities = states.map((s) => toEntity(s, areaMap)).filter(Boolean);
    const known = entities.filter((e) => DOMAINS[e.domain]);
    const visible = known.filter((e) => allowed(e, allow, areaMap !== null));
    const areaNames = areaMap ? [...new Set([...areaMap.values()])].sort((a, b) => a.localeCompare(b)) : null;
    return {
      ok: true,
      version: typeof config?.version === 'string' ? config.version.slice(0, 40) : '',
      locationName: typeof config?.location_name === 'string' ? config.location_name.slice(0, 100) : '',
      total: entities.length,
      visible: visible.length,
      areas: areaNames,
      entities: known.slice(0, MAX_TEST_LIST).map((e) => ({ id: e.id, name: e.name, domain: e.domain, area: e.area })),
      more: Math.max(0, known.length - MAX_TEST_LIST),
    };
  }

  /**
   * home_state: the allowed entities, optionally narrowed by a word, an area, a domain or one id.
   * `times` (boards/service.js, A6) adds `at` to each: Home Assistant's own epoch ms for the value
   * (last_reported, else last_updated; 0 when it gave none). Off for home_state, whose shape stays.
   */
  async function readState({ query = '', area = '', domain = '', entity = '', max = 30, times = false } = {}) {
    if (locked()) return fail('locked');
    const conn = connection();
    if (!conn) return fail('not_configured');
    if (entity && !ENTITY_ID.test(entity)) return fail('entity_invalid');
    let states;
    let areaMap;
    try {
      states = await allStates(conn);
      areaMap = await areas(conn);
    } catch (err) {
      return fail(codeOf(err));
    }
    if (locked()) return fail('locked');
    if (conn.gen !== generation) return fail('not_configured');
    const rec = load();
    const allow = allowOf(rec);
    let list = states.map((s) => toEntity(s, areaMap)).filter((e) => e && allowed(e, allow, areaMap !== null));
    const visibleCount = list.length;
    if (entity) list = list.filter((e) => e.id === entity);
    if (domain) list = list.filter((e) => e.domain === domain);
    if (area) { const a = area.toLowerCase(); list = list.filter((e) => e.area.toLowerCase() === a); }
    if (query) {
      const words = query.toLowerCase().split(/\s+/).filter(Boolean);
      list = list.filter((e) => { const hay = `${e.name} ${e.id} ${e.area}`.toLowerCase(); return words.every((w) => hay.includes(w)); });
    }
    const limit = Math.max(1, Math.min(MAX_LIST, Number(max) || 30));
    const timeOf = new Map();
    if (times === true) {
      for (const st of Array.isArray(states) ? states : []) {
        const t = Date.parse(String(st?.last_reported || st?.last_updated || ''));
        if (Number.isFinite(t) && t > 0) timeOf.set(String(st.entity_id || ''), t);
      }
    }
    return {
      ok: true,
      entities: list.slice(0, limit).map((e) => ({ ...e, mode: allow.domains[e.domain], ...(times === true ? { at: timeOf.get(e.id) || 0 } : null) })),
      matched: list.length,
      visible: visibleCount,
      areasKnown: areaMap !== null,
    };
  }

  async function ask(summary, detail) {
    try { return (await askUser({ summary, detail, timeoutSecs: APPROVAL_SECS })) === true; } catch { return false; }
  }

  /** home_action: one action from the fixed table, on one allowed entity. Risky kinds ask first, every time. */
  async function action({ entity, action: act, value, option } = {}) {
    if (locked()) return fail('locked');
    const conn = connection();
    if (!conn) return fail('not_configured');
    const m = ENTITY_ID.exec(String(entity || ''));
    if (!m) return fail('entity_invalid');
    const domain = m[1];
    const allow = allowOf(load());
    const mode = DOMAINS[domain] ? allow.domains[domain] : 'off';
    if (!mode || mode === 'off') return fail('not_allowed');
    if (mode === 'read') return fail('read_only');
    const built = serviceFor(domain, String(act || ''), value, option);
    if (built.error) return fail(built.error);
    // Is it there, and inside the allowlist (areas, devices)? The same answer when it does not exist.
    let current;
    let areaMap;
    try {
      const s = await call(conn, { apiPath: `/api/states/${entity}` });
      areaMap = await areas(conn);
      current = toEntity(s, areaMap);
    } catch (err) {
      if (err?.code === 'not_found') return fail('not_allowed');
      return fail(codeOf(err));
    }
    if (!current || current.id !== entity || !allowed(current, allow, areaMap !== null)) return fail('not_allowed');
    if (locked()) return fail('locked');
    if (conn.gen !== generation) return fail('not_configured');

    const risky = mode === 'approve';
    if (risky) {
      const summary = `Home Assistant: ${describe(current, act, built.data)}?`;
      const detail = [
        `Device: ${current.name} (${current.id})`,
        ...(current.area ? [`Area: ${current.area}`] : []),
        `Now: ${current.state || 'unknown'}`,
        `Action: ${domain}.${act}${Object.keys(built.data).length ? ` ${JSON.stringify(built.data)}` : ''}`,
      ].join('\n');
      const approved = await ask(summary, detail);
      // Tamper-evident log: which device and what, never the address or the token.
      recordRisk('home_action', { domain, service: act, entity: current.id, approved });
      if (!approved) return fail('declined');
      // The wait was long: check everything again before the house changes.
      if (locked()) return fail('locked');
      const again = connection();
      if (!again || again.gen !== conn.gen) return fail('not_configured');
      const nowAllow = allowOf(load());
      if (nowAllow.domains[domain] !== 'approve' || !allowed(current, nowAllow, areaMap !== null)) return fail('not_allowed');
    }

    try {
      await call(conn, { method: 'POST', apiPath: `/api/services/${domain}/${act}`, json: { entity_id: entity, ...built.data } });
    } catch (err) {
      if (risky) recordRisk('home_action', { domain, service: act, entity: current.id, done: false, code: codeOf(err) });
      return fail(codeOf(err));
    }
    if (risky) recordRisk('home_action', { domain, service: act, entity: current.id, done: true });
    let after = null;
    try {
      after = toEntity(await call(conn, { apiPath: `/api/states/${entity}` }), areaMap);
    } catch { after = null; }
    if (locked()) return { ok: true, done: true, entity: null, approved: risky };
    return { ok: true, done: true, entity: after ? { ...after, mode } : null, approved: risky };
  }

  return { status, setConnection, forget, setAllow, test, readState, action };
}

module.exports = {
  createHomeAssistant,
  checkUrl,
  isPrivateHost,
  kindFor,
  toEntity,
  cleanAllow,
  defaultAllow,
  allowed,
  serviceFor,
  DOMAINS,
  MODES,
  ACTIONS,
  ALL_ACTIONS,
  MESSAGES,
};
