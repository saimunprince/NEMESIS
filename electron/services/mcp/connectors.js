'use strict';
// Per-connector trust levels follow the owner's red-hawk repo (core/mcp_client.py, its trust gate).
/**
 * User-added MCP connectors (B1): the user adds an MCP server in Settings → Connectors (a program
 * on this PC, or a remote server by URL) and Jarvis's agent brain can use its tools.
 *
 *   - Off by default: there are none until the user adds one, and each can be switched off or removed.
 *   - The settings file (connectors.json) holds no secret. Tokens and environment values the user
 *     marked secret live in the key store (connectors-secrets.json, encrypted with the OS store);
 *     neither is ever logged, sent to the renderer or to the engine.
 *   - A local command is shown as the exact command line before it is added and needs a confirm;
 *     shell launchers and anything the command policy (command-policy.js) refuses are never added.
 *   - Nothing runs while Jarvis is locked or signed out (`isLocked`), checked again after every wait.
 *   - The engine (jarvis_voice/connectors.py) asks for a call; it already decided with the user
 *     (ask every time / ask for writes / allow all). Here the call is checked again (connector on,
 *     tool known), run, cut to MAX_RESULT_CHARS and handed back as plain data: the engine wraps it
 *     as untrusted text.
 *   - While a remote connector works, the privacy strip shows "Using <name>" ('busy' events).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { MCPClient } = require('./client');
const { StdioTransport, resolveCommand, launchPlan } = require('./stdio');
const { HttpTransport } = require('./http');

const FILE = 'connectors.json';
const SECRETS_FILE = 'connectors-secrets.json';
const MAX_CONNECTORS = 20;
const MAX_NAME = 40;
const MAX_ARGS = 40;
const MAX_ARG = 1000;
const MAX_ENV = 30;
const MAX_ENV_VALUE = 4000;
const MAX_URL = 2000;
const MAX_TOKEN = 8000;
const MAX_RESULT_CHARS = 20_000;
const MAX_ENGINE_TOOLS = 64;
const MAX_SCHEMA_CHARS = 8000;
const MAX_TOOL_NAME = 40;
const IDLE_CLOSE_MS = 5 * 60_000;
const CONNECT_TIMEOUT_MS = 30_000;
const CALL_TIMEOUT_MS = 60_000;
const POLICIES = ['ask', 'reads', 'all'];
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const HEADER_NAME = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;
const FORBIDDEN_HEADERS = new Set(['host', 'content-length', 'content-type', 'accept', 'connection', 'transfer-encoding', 'mcp-session-id', 'mcp-protocol-version', 'cookie']);

// Programs that are a shell or run arbitrary scripts / system changes: never a connector.
const SHELLS = new Set([
  'cmd', 'command', 'powershell', 'powershell_ise', 'pwsh', 'bash', 'sh', 'zsh', 'fish', 'dash', 'ksh', 'csh', 'tcsh', 'wsl', 'wslhost',
  'wscript', 'cscript', 'mshta', 'rundll32', 'regsvr32', 'certutil', 'bitsadmin', 'msiexec', 'reg', 'regedit', 'schtasks', 'sc', 'net', 'net1',
  'format', 'diskpart', 'bcdedit', 'vssadmin', 'wmic', 'taskkill', 'runas', 'sudo', 'doas', 'su', 'pkexec', 'osascript', 'explorer', 'start',
]);
// Interpreters with a flag that runs code typed on the command line itself.
const INLINE_CODE = {
  node: ['-e', '--eval', '-p', '--print'],
  deno: ['eval'],
  bun: ['-e', '--eval', '-p', '--print'],
  python: ['-c'], python3: ['-c'], py: ['-c'], pythonw: ['-c'],
  perl: ['-e', '-E'], ruby: ['-e'], php: ['-r'],
};

const LOCKED = { ok: false, code: 'locked', message: 'Jarvis is locked or signed out.' };
const fail = (code, message, extra) => ({ ok: false, code, message, ...(extra || null) });

const baseName = (cmd) => path.basename(String(cmd || '').replace(/\\/g, '/')).toLowerCase().replace(/\.(exe|cmd|bat|com|ps1|sh)$/i, '');
const quoteArg = (a) => (a === '' || /[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
/** The command line exactly as it is shown to the user (and checked by the command policy). */
const commandLine = (command, args) => [command, ...args].map(quoteArg).join(' ');

function isLoopbackHost(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '::1' || /^127(?:\.\d{1,3}){3}$/.test(h);
}

/** Exposed tool names: safe characters, short, unique within the connector. */
function exposedNames(tools) {
  const used = new Set();
  return tools.map((tool) => {
    let base = String(tool.name).replace(/[^A-Za-z0-9_-]/g, '_').replace(/^[^A-Za-z]+/, '').slice(0, MAX_TOOL_NAME) || 'tool';
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n += 1) name = `${base.slice(0, MAX_TOOL_NAME - 4)}_${n}`;
    used.add(name.toLowerCase());
    return name;
  });
}

/** An MCP tool result as plain text for the engine (images and audio are named, not passed on). */
function formatResult(raw) {
  const parts = [];
  for (const block of Array.isArray(raw?.content) ? raw.content : []) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
    else if (block.type === 'image') parts.push(`[an image (${String(block.mimeType || 'image').slice(0, 40)}) was returned; it is not shown]`);
    else if (block.type === 'audio') parts.push('[audio was returned; it is not played]');
    else if (block.type === 'resource' && block.resource && typeof block.resource === 'object') {
      const uri = String(block.resource.uri || '').slice(0, 300);
      parts.push(typeof block.resource.text === 'string' ? `${uri ? `[${uri}]\n` : ''}${block.resource.text}` : `[a file was returned: ${uri || 'no name'}]`);
    } else if (block.type === 'resource_link') parts.push(`[link: ${String(block.name || '').slice(0, 120)} ${String(block.uri || '').slice(0, 300)}]`);
  }
  if (parts.length === 0 && raw && raw.structuredContent !== undefined) {
    try { parts.push(JSON.stringify(raw.structuredContent)); } catch { /* not JSON */ }
  }
  let text = parts.join('\n').trim();
  let cut = 0;
  if (text.length > MAX_RESULT_CHARS) {
    cut = text.length - MAX_RESULT_CHARS;
    text = `${text.slice(0, MAX_RESULT_CHARS)}\n… [${cut} more characters were cut]`;
  }
  return { ok: raw?.isError !== true, text: text || (raw?.isError ? 'The tool reported an error.' : 'Done (the tool returned nothing).'), cut };
}

function clampSchema(schema) {
  try {
    const text = JSON.stringify(schema);
    if (text.length <= MAX_SCHEMA_CHARS) return JSON.parse(text);
  } catch { /* fall through */ }
  // Too big or not JSON: the model gets a free-form object (the server still checks its own input).
  return { type: 'object', properties: {}, additionalProperties: true };
}

/**
 * @param {object} o
 * @param {string} o.userDataDir
 * @param {object} o.keyStore  electron/services/key-store.js (readObject / writeObject / encryptionAvailable)
 * @param {() => boolean} [o.isLocked]  Face Lock / signed out (main's heldOrLocked)
 * @param {(event: object) => void} [o.emit]  'connectors:event' to the window
 * @param {(area: string, fields: object) => void} [o.recordRisk]
 * @param {(command: string) => {allowed: boolean, reason?: string}} [o.checkCommand]
 * @param {Function} [o.spawn] [o.resolve] [o.fetchImpl]  injected for tests
 */
/**
 * A connector's error for the page and the log (plan F7): the message and the server's last
 * output lines both go through the log redaction, since either can carry a URL with a token or
 * a key. If the redaction cannot load, only "failed" leaves.
 */
function connectorErrorText(err, redact = (() => { try { return require('../log-redact').redact; } catch { return null; } })()) {
  if (!redact) return 'failed';
  const base = redact(String(err?.message || err || 'failed').slice(0, 300));
  const tail = String(err?.stderr || '').trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' ').slice(0, 240);
  const redacted = redact(tail);
  return redacted && err?.code !== 'timeout' ? `${base} ${redacted}`.trim() : base;
}

function createConnectors({ userDataDir, keyStore, isLocked, emit, recordRisk, checkCommand, spawn, resolve, fetchImpl, idleMs = IDLE_CLOSE_MS, log = console } = {}) {
  if (!userDataDir) throw new Error('userDataDir is required');
  const file = path.join(userDataDir, FILE);
  const secretsFile = path.join(userDataDir, SECRETS_FILE);
  const locked = () => { try { return Boolean(isLocked?.()); } catch { return true; } };
  const send = (e) => { try { emit?.(e); } catch { /* window gone */ } };
  const risk = (fields) => { try { recordRisk?.('connector', fields); } catch { /* the log never stops a call */ } };
  const policyCheck = typeof checkCommand === 'function' ? checkCommand : require('../command-policy').checkCommand;
  const resolveCmd = typeof resolve === 'function' ? resolve : resolveCommand;
  const live = new Map(); // id -> { client, transport, timer, connecting }
  const busy = new Map(); // id -> running calls

  // ── storage ──
  function readAll() {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      return Array.isArray(raw?.connectors) ? raw.connectors.filter((c) => c && typeof c.id === 'string') : [];
    } catch {
      return [];
    }
  }
  function writeAll(list) {
    fs.mkdirSync(userDataDir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, connectors: list }, null, 2));
    fs.renameSync(tmp, file);
  }
  function readSecrets() {
    try { return keyStore?.readObject?.(secretsFile)?.secrets || {}; } catch { return {}; }
  }
  function writeSecrets(all) {
    keyStore.writeObject(secretsFile, { secrets: all });
  }
  const secretsOf = (id) => readSecrets()[id] || {};

  function publicView(c) {
    return {
      id: c.id,
      name: c.name,
      kind: c.kind,
      ...(c.kind === 'local'
        ? { command: c.command, args: c.args, commandLine: commandLine(c.command, c.args), env: (c.env || []).map((e) => ({ name: e.name, secret: e.secret === true, value: e.secret ? '' : e.value })) }
        : { url: c.url, host: safeHost(c.url), tokenHeader: c.tokenHeader || '', hasToken: c.hasToken === true }),
      remote: c.kind === 'remote' && !isLoopbackUrl(c.url),
      policy: c.policy,
      enabled: c.enabled === true,
      tools: (c.tools || []).map((t) => ({ name: t.remote, description: t.description, readOnly: t.readOnly === true })),
      status: c.status || { state: 'untested' },
      addedAt: c.addedAt || 0,
    };
  }

  // ── validation ──
  function cleanDraft(draft) {
    const d = draft && typeof draft === 'object' ? draft : {};
    const name = String(d.name ?? '').replace(/\s+/g, ' ').trim();
    if (!name || name.length > MAX_NAME) return fail('bad_name', `Give the connector a name (up to ${MAX_NAME} characters).`);
    const policy = POLICIES.includes(d.policy) ? d.policy : 'ask';
    if (d.kind === 'local') {
      const command = String(d.command ?? '').trim();
      if (!command || command.length > 260 || /[\r\n\0]/.test(command)) return fail('bad_command', 'Enter the program to run (for example npx or the full path of the server).');
      const args = Array.isArray(d.args) ? d.args.map((a) => String(a ?? '')) : [];
      if (args.length > MAX_ARGS || args.some((a) => a.length > MAX_ARG || /[\r\n\0]/.test(a))) return fail('bad_args', `Up to ${MAX_ARGS} arguments, each on one line.`);
      const env = [];
      for (const e of Array.isArray(d.env) ? d.env : []) {
        const n = String(e?.name ?? '').trim();
        const v = String(e?.value ?? '');
        if (!n && !v) continue;
        if (!ENV_NAME.test(n)) return fail('bad_env', `"${n.slice(0, 40)}" is not a valid variable name.`);
        if (v.length > MAX_ENV_VALUE || /[\0]/.test(v)) return fail('bad_env', `The value of ${n} is too long.`);
        if (env.some((x) => x.name.toLowerCase() === n.toLowerCase())) return fail('bad_env', `${n} is set twice.`);
        env.push({ name: n, value: v, secret: e?.secret === true });
      }
      if (env.length > MAX_ENV) return fail('bad_env', `Up to ${MAX_ENV} variables.`);
      return { ok: true, draft: { name, kind: 'local', command, args, env, policy } };
    }
    if (d.kind === 'remote') {
      const url = String(d.url ?? '').trim();
      let parsed;
      try { parsed = new URL(url); } catch { return fail('bad_url', 'Enter the server’s full address, starting with https://.'); }
      if (url.length > MAX_URL) return fail('bad_url', 'The address is too long.');
      if (parsed.username || parsed.password) return fail('bad_url', 'Put the token in the token box, not in the address.');
      if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname))) {
        return fail('bad_url', 'Only https:// addresses (http:// only for a server on this PC).');
      }
      const token = String(d.token ?? '').trim();
      if (token.length > MAX_TOKEN || /[\r\n\0]/.test(token)) return fail('bad_token', 'The token is too long or has line breaks.');
      const tokenHeader = String(d.tokenHeader ?? '').trim();
      if (tokenHeader && (!HEADER_NAME.test(tokenHeader) || FORBIDDEN_HEADERS.has(tokenHeader.toLowerCase()))) return fail('bad_header', 'That header name cannot be used.');
      return { ok: true, draft: { name, kind: 'remote', url: parsed.toString(), token, tokenHeader, policy } };
    }
    return fail('bad_kind', 'Choose a program on this PC or a remote server.');
  }

  /** Why a local command is refused ('' = fine). */
  function commandProblem(command, args) {
    const base = baseName(command);
    if (SHELLS.has(base)) return `${base} is a shell or system tool. A connector must be the MCP server program itself (for example npx, node, uvx, python or the server’s .exe).`;
    const inline = INLINE_CODE[base];
    if (inline && args.some((a) => inline.includes(a.toLowerCase()))) return `This runs code typed on the command line (${base} ${args.find((a) => inline.includes(a.toLowerCase()))}). Point to the server’s script or package instead.`;
    const verdict = policyCheck(commandLine(command, args));
    if (!verdict || verdict.allowed !== true) return `Jarvis’s command safety check refused this command line: ${verdict?.reason || 'not allowed'}.`;
    return '';
  }

  /** What would be added, shown to the user before they confirm. */
  function preview(draft) {
    if (locked()) return LOCKED;
    const c = cleanDraft(draft);
    if (!c.ok) return c;
    const d = c.draft;
    if (d.kind === 'remote') {
      const host = safeHost(d.url);
      return { ok: true, kind: 'remote', url: d.url, host, remote: !isLoopbackUrl(d.url), hasToken: Boolean(d.token) };
    }
    const problem = commandProblem(d.command, d.args);
    if (problem) return fail('refused', problem);
    const resolved = resolveCmd(d.command, process.env);
    let launcher = '';
    if (resolved) {
      try { launchPlan(resolved, d.args); } catch (err) { return fail('refused', err.message); }
      if (/\.(cmd|bat)$/i.test(resolved)) launcher = 'cmd';
    }
    return {
      ok: true,
      kind: 'local',
      commandLine: commandLine(d.command, d.args),
      resolved: resolved || '',
      found: Boolean(resolved),
      launcher,
      envNames: d.env.map((e) => e.name),
    };
  }

  // ── connections ──
  function transportFor(c) {
    const secrets = secretsOf(c.id);
    if (c.kind === 'local') {
      const env = {};
      for (const e of c.env || []) env[e.name] = e.secret ? String(secrets.env?.[e.name] ?? '') : String(e.value ?? '');
      // A server that stops on its own is forgotten — only if it is still the live one (a Test may have replaced it).
      const t = new StdioTransport({ command: c.command, args: c.args, env, timeoutMs: CONNECT_TIMEOUT_MS, spawn, resolve: resolveCmd, onExit: () => { if (live.get(c.id)?.transport === t) drop(c.id); } });
      return t;
    }
    const headers = {};
    if (secrets.token) {
      const header = c.tokenHeader || 'Authorization';
      headers[header] = header.toLowerCase() === 'authorization' && !/^\w+\s/.test(secrets.token) ? `Bearer ${secrets.token}` : secrets.token;
    }
    return new HttpTransport({ url: c.url, headers, timeoutMs: CONNECT_TIMEOUT_MS, fetchImpl });
  }

  function drop(id) {
    const entry = live.get(id);
    if (!entry) return;
    live.delete(id);
    clearTimeout(entry.timer);
    try { entry.client?.close(); } catch { /* gone */ }
  }

  function touch(id) {
    const entry = live.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => drop(id), idleMs);
    entry.timer.unref?.();
  }

  /** A fresh client: start, handshake, list the tools. Closed again on failure. */
  async function open(c) {
    const transport = transportFor(c);
    const client = new MCPClient(transport, { name: 'jarvis', version: '1.0' });
    try {
      if (typeof transport.start === 'function') transport.start();
      await client.initialize({ timeoutMs: CONNECT_TIMEOUT_MS });
      const tools = await client.listTools({ timeoutMs: CONNECT_TIMEOUT_MS });
      return { client, transport, tools };
    } catch (err) {
      const tail = typeof transport.stderrTail === 'function' ? transport.stderrTail() : '';
      client.close();
      throw Object.assign(err instanceof Error ? err : new Error(String(err)), { stderr: tail });
    }
  }

  async function connection(c) {
    const have = live.get(c.id);
    if (have?.client && !have.client.closed) { touch(c.id); return have; }
    if (have?.connecting) return have.connecting;
    const connecting = open(c).then((opened) => {
      const entry = { ...opened, timer: null };
      live.set(c.id, entry);
      touch(c.id);
      return entry;
    }, (err) => { live.delete(c.id); throw err; });
    live.set(c.id, { connecting });
    return connecting;
  }

  const errorText = connectorErrorText;

  function setBusy(c, on) {
    const n = Math.max(0, (busy.get(c.id) || 0) + (on ? 1 : -1));
    if (n === 0) busy.delete(c.id); else busy.set(c.id, n);
    const remote = c.kind === 'remote' && !isLoopbackUrl(c.url);
    send({ type: 'busy', id: c.id, name: c.name, remote, host: remote ? safeHost(c.url) : '', running: n > 0 });
  }

  function update(id, fn) {
    const list = readAll();
    const i = list.findIndex((c) => c.id === id);
    if (i < 0) return null;
    list[i] = fn({ ...list[i] }) || list[i];
    writeAll(list);
    send({ type: 'changed' });
    return list[i];
  }

  // ── public ──
  function list() {
    if (locked()) return LOCKED;
    return { ok: true, connectors: readAll().map(publicView), max: MAX_CONNECTORS, secureStorage: secureStorage() };
  }

  function secureStorage() {
    try { return keyStore?.encryptionAvailable ? Boolean(keyStore.encryptionAvailable()) : false; } catch { return false; }
  }

  async function add(draft, { confirmLine } = {}) {
    if (locked()) return LOCKED;
    const c = cleanDraft(draft);
    if (!c.ok) return c;
    const d = c.draft;
    const all = readAll();
    if (all.length >= MAX_CONNECTORS) return fail('too_many', `Up to ${MAX_CONNECTORS} connectors.`);
    if (all.some((x) => x.name.toLowerCase() === d.name.toLowerCase())) return fail('bad_name', 'There is already a connector with this name.');
    if (d.kind === 'local') {
      const problem = commandProblem(d.command, d.args);
      if (problem) return fail('refused', problem);
      // The user confirmed exactly this command line (preview → confirm); anything else is not added.
      if (confirmLine !== commandLine(d.command, d.args)) return fail('not_confirmed', 'Confirm the exact command line first.');
    }
    const id = crypto.randomBytes(3).toString('hex');
    const secret = {};
    if (d.kind === 'local' && d.env.some((e) => e.secret && e.value)) secret.env = Object.fromEntries(d.env.filter((e) => e.secret).map((e) => [e.name, e.value]));
    if (d.kind === 'remote' && d.token) secret.token = d.token;
    if (Object.keys(secret).length > 0) {
      try {
        writeSecrets({ ...readSecrets(), [id]: secret });
      } catch (err) {
        return fail(err?.code === 'secure_storage_unavailable' ? 'no_secure_storage' : 'secret_failed', err?.code === 'secure_storage_unavailable'
          ? 'Secure storage is not available on this PC, so the token / secret values were not saved and the connector was not added.'
          : 'The token could not be saved, so the connector was not added.');
      }
    }
    const entry = {
      id,
      name: d.name,
      kind: d.kind,
      ...(d.kind === 'local'
        ? { command: d.command, args: d.args, env: d.env.map((e) => (e.secret ? { name: e.name, secret: true } : { name: e.name, value: e.value })) }
        : { url: d.url, tokenHeader: d.tokenHeader, hasToken: Boolean(d.token) }),
      policy: d.policy,
      enabled: true,
      tools: [],
      status: { state: 'untested' },
      addedAt: Date.now(),
    };
    writeAll([...all, entry]);
    risk({ what: 'added', connector: id, kind: d.kind });
    log.info?.(`[connectors] added ${id} (${d.kind})`);
    send({ type: 'changed' });
    const tested = await test(id);
    const now = readAll().find((x) => x.id === id);
    return { ok: true, connector: now ? publicView(now) : publicView(entry), test: tested };
  }

  function set(id, patch = {}) {
    if (locked()) return LOCKED;
    const p = patch && typeof patch === 'object' ? patch : {};
    if (p.policy !== undefined && !POLICIES.includes(p.policy)) return fail('bad_policy', 'Unknown permission choice.');
    if (p.name !== undefined) {
      const n = String(p.name).replace(/\s+/g, ' ').trim();
      if (!n || n.length > MAX_NAME) return fail('bad_name', `Give the connector a name (up to ${MAX_NAME} characters).`);
      if (readAll().some((x) => x.id !== id && x.name.toLowerCase() === n.toLowerCase())) return fail('bad_name', 'There is already a connector with this name.');
    }
    const next = update(id, (c) => ({
      ...c,
      ...(p.enabled !== undefined ? { enabled: p.enabled === true } : null),
      ...(p.policy !== undefined ? { policy: p.policy } : null),
      ...(p.name !== undefined ? { name: String(p.name).replace(/\s+/g, ' ').trim() } : null),
    }));
    if (!next) return fail('not_found', 'That connector no longer exists.');
    if (p.enabled === false) drop(id);
    risk({ what: 'changed', connector: id, enabled: next.enabled, policy: next.policy });
    return { ok: true, connector: publicView(next) };
  }

  function remove(id) {
    if (locked()) return LOCKED;
    const all = readAll();
    if (!all.some((c) => c.id === id)) return fail('not_found', 'That connector no longer exists.');
    drop(id);
    writeAll(all.filter((c) => c.id !== id));
    const secrets = readSecrets();
    if (secrets[id]) {
      delete secrets[id];
      try { writeSecrets(secrets); } catch (err) { log.warn?.('[connectors] secret not removed:', err?.code || 'failed'); }
    }
    risk({ what: 'removed', connector: id });
    send({ type: 'changed' });
    return { ok: true };
  }

  /** Connect fresh, list the tools, save them and the status. */
  async function test(id) {
    if (locked()) return LOCKED;
    const c = readAll().find((x) => x.id === id);
    if (!c) return fail('not_found', 'That connector no longer exists.');
    drop(id);
    setBusy(c, true);
    let result;
    try {
      const entry = await connection(c);
      if (locked()) { drop(id); return LOCKED; }
      const names = exposedNames(entry.tools);
      const tools = entry.tools.map((t, i) => ({ name: names[i], remote: t.name, description: t.description, readOnly: t.readOnly, schema: clampSchema(t.inputSchema) }));
      const status = { state: 'connected', toolCount: tools.length, at: Date.now(), server: String(entry.client.serverInfo?.name || '').slice(0, 80) };
      update(id, (x) => ({ ...x, tools, status }));
      result = { ok: true, status, tools: tools.map((t) => ({ name: t.remote, description: t.description, readOnly: t.readOnly })) };
    } catch (err) {
      if (locked()) return LOCKED;
      const status = { state: 'error', error: errorText(err), at: Date.now() };
      update(id, (x) => ({ ...x, status }));
      log.warn?.(`[connectors] test ${id} failed: ${err?.code || 'error'}`);
      result = fail('test_failed', status.error, { status });
    } finally {
      setBusy(c, false);
    }
    return result;
  }

  /** What the engine offers the brain: on connectors that were tested, with their tools (no secrets). */
  function forEngine() {
    if (locked()) return [];
    return readAll()
      .filter((c) => c.enabled === true && Array.isArray(c.tools) && c.tools.length > 0)
      .map((c) => ({
        id: c.id,
        name: c.name,
        kind: c.kind === 'local' ? 'local' : 'remote',
        remote: c.kind === 'remote' && !isLoopbackUrl(c.url),
        policy: POLICIES.includes(c.policy) ? c.policy : 'ask',
        tools: c.tools.slice(0, MAX_ENGINE_TOOLS).map((t) => ({ name: t.name, description: t.description, read_only: t.readOnly === true, schema: t.schema })),
      }));
  }

  /** One call from the engine. Never throws: { ok, text, code? }. */
  async function call(id, toolName, args) {
    if (locked()) return { ...LOCKED, text: 'Jarvis is locked or signed out, so the connector was not used.' };
    const c = readAll().find((x) => x.id === id);
    if (!c || c.enabled !== true) return { ok: false, code: 'off', text: 'This connector is switched off or was removed in Settings → Connectors.' };
    const tool = (c.tools || []).find((t) => t.name === toolName);
    if (!tool) return { ok: false, code: 'unknown_tool', text: `The connector ${c.name} has no tool ${String(toolName).slice(0, 60)}. Ask the user to press Test in Settings → Connectors.` };
    setBusy(c, true);
    try {
      const entry = await connection(c);
      if (locked()) return { ...LOCKED, text: 'Jarvis was locked while connecting, so the connector was not used.' };
      const raw = await entry.client.callTool(tool.remote, args && typeof args === 'object' && !Array.isArray(args) ? args : {}, { timeoutMs: CALL_TIMEOUT_MS });
      touch(id);
      // Locked while the server worked: its answer is dropped, not shown.
      if (locked()) return { ...LOCKED, text: 'Jarvis was locked while the connector worked, so its answer was dropped.' };
      const out = formatResult(raw);
      risk({ what: 'call', connector: id, tool: tool.name, outcome: out.ok ? 'ok' : 'tool_error' });
      if (c.status?.state !== 'connected') update(id, (x) => ({ ...x, status: { ...(x.status || {}), state: 'connected', toolCount: (x.tools || []).length, at: Date.now() } }));
      return out;
    } catch (err) {
      drop(id);
      const text = errorText(err);
      risk({ what: 'call', connector: id, tool: tool.name, outcome: String(err?.code || 'error').slice(0, 30) });
      log.warn?.(`[connectors] call ${id}/${tool.name} failed: ${err?.code || 'error'}`);
      update(id, (x) => ({ ...x, status: { state: 'error', error: text, at: Date.now() } }));
      return { ok: false, code: String(err?.code || 'failed'), text: `${c.name} did not work: ${text}` };
    } finally {
      setBusy(c, false);
    }
  }

  function busyNow() {
    const all = readAll();
    return [...busy.keys()].map((id) => all.find((c) => c.id === id)).filter(Boolean).map((c) => {
      const remote = c.kind === 'remote' && !isLoopbackUrl(c.url);
      return { id: c.id, name: c.name, remote, host: remote ? safeHost(c.url) : '' };
    });
  }

  function shutdown() {
    for (const id of [...live.keys()]) drop(id);
  }

  return { list, preview, add, set, remove, test, forEngine, call, busyNow, shutdown, _live: live };
}

function safeHost(url) {
  try { return new URL(url).host; } catch { return ''; }
}
function isLoopbackUrl(url) {
  try { return isLoopbackHost(new URL(url).hostname); } catch { return false; }
}

module.exports = { createConnectors, connectorErrorText, formatResult, exposedNames, commandLine, isLoopbackHost, MAX_RESULT_CHARS, POLICIES, SHELLS };
