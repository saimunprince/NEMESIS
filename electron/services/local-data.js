'use strict';
/**
 * Local data store for Notes and To-dos.
 *
 * The renderer talks to its notes/tasks tables through a PostgREST-style client. Jarvis has no
 * hosted backend, so this service answers the same requests from a JSON file in the profile
 * folder: 127.0.0.1 only, random port, random per-launch API key. Nothing leaves the PC.
 *
 * Supported: GET (filters eq/neq/is/in/gt/gte/lt/lte, order, limit, single-object accept),
 * POST (insert, upsert with merge or ignore), PATCH, DELETE.
 */
const fs = require('fs');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const b64url = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
const RESERVED = new Set(['select', 'order', 'limit', 'offset', 'on_conflict', 'columns']);
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_PATTERN = 1000;

/**
 * PostgREST `like` / `ilike`: `*` and `%` match any run of characters, everything else is literal.
 * No RegExp (security review E-27: `.*` chains backtrack polynomially). The pattern is split at
 * the wildcards and the pieces are found left to right with indexOf, which is correct for
 * star-only globs and never backtracks.
 */
function wildcardMatch(pattern, text, ignoreCase = false) {
  let p = String(pattern);
  let t = String(text);
  if (p.length > MAX_PATTERN) return false;
  if (ignoreCase) { p = p.toLowerCase(); t = t.toLowerCase(); }
  const parts = p.split(/[*%]/);
  if (parts.length === 1) return p === t;
  const first = parts[0];
  const last = parts[parts.length - 1];
  if (first.length + last.length > t.length) return false;
  if (!t.startsWith(first) || !t.endsWith(last)) return false;
  let pos = first.length;
  const end = t.length - last.length;
  for (let i = 1; i < parts.length - 1; i++) {
    const piece = parts[i];
    if (!piece) continue;
    const at = t.indexOf(piece, pos);
    if (at < 0 || at + piece.length > end) return false;
    pos = at + piece.length;
  }
  return true;
}

/** A copy of a request body without `__proto__` / `constructor` / `prototype` keys, at any depth. */
function stripUnsafeKeys(value, depth = 0) {
  if (Array.isArray(value)) return value.map((v) => stripUnsafeKeys(v, depth + 1));
  if (!value || typeof value !== 'object' || depth > 32) return value;
  const out = {};
  for (const k of Object.keys(value)) {
    if (UNSAFE_KEYS.has(k)) continue;
    out[k] = stripUnsafeKeys(value[k], depth + 1);
  }
  return out;
}

function createLocalData({ userDataDir, log = console }) {
  const file = path.join(userDataDir, 'local-data.json');
  const apiKey = crypto.randomBytes(24).toString('hex');
  let db = { userId: crypto.randomUUID(), tables: {} };
  let server = null;
  let baseUrl = null;
  let saveTimer = null;

  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || !parsed.tables) throw new Error('not a local-data file');
    db = { userId: parsed.userId || db.userId, tables: parsed.tables };
  } catch (err) {
    // Only a missing file is a first run. Anything else (unreadable, cut short, not JSON) is the
    // user's notes and to-dos in a state this code cannot read: the file is set aside before an
    // empty store is started, because the next save writes over `file`.
    if (err?.code !== 'ENOENT') {
      const aside = `${file}.corrupt-${Date.now()}`;
      try {
        try { fs.renameSync(file, aside); } catch { fs.copyFileSync(file, aside); }
        log.warn(`[LocalData] local-data.json could not be read (${err?.message || err}); kept as ${path.basename(aside)}, starting empty`);
      } catch (moveErr) {
        log.warn(`[LocalData] local-data.json could not be read (${err?.message || err}) and could not be set aside:`, moveErr?.message || moveErr);
      }
    }
  }

  const flush = () => {
    saveTimer = null;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(db));
      fs.renameSync(tmp, file);
    } catch (err) { log.warn('[LocalData] save failed:', err?.message || err); }
  };
  const save = () => { if (!saveTimer) saveTimer = setTimeout(flush, 150); };
  const table = (name) => {
    if (!Object.prototype.hasOwnProperty.call(db.tables, name) || !Array.isArray(db.tables[name])) db.tables[name] = [];
    return db.tables[name];
  };

  const coerce = (raw) => (raw === 'null' ? null : raw === 'true' ? true : raw === 'false' ? false : raw);
  const cmp = (a, b) => {
    if (a == null && b == null) return 0;
    if (a == null) return 1;
    if (b == null) return -1;
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    if (typeof a === 'boolean' || typeof b === 'boolean') return Number(Boolean(a)) - Number(Boolean(b));
    const na = Number(a), nb = Number(b);
    if (a !== '' && b !== '' && Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
    return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
  };
  function test(row, col, expr) {
    let negate = false;
    let rest = expr;
    if (rest.startsWith('not.')) { negate = true; rest = rest.slice(4); }
    const dot = rest.indexOf('.');
    const op = dot < 0 ? rest : rest.slice(0, dot);
    const raw = dot < 0 ? '' : rest.slice(dot + 1);
    const value = row[col] === undefined ? null : row[col];
    let ok;
    switch (op) {
      case 'eq': ok = String(value) === raw && value !== null; break;
      case 'neq': ok = String(value) !== raw; break;
      case 'is': ok = value === coerce(raw); break;
      case 'in': ok = raw.replace(/^\(|\)$/g, '').split(',').map((s) => s.replace(/^"|"$/g, '')).includes(String(value)); break;
      case 'gt': ok = value !== null && cmp(value, raw) > 0; break;
      case 'gte': ok = value !== null && cmp(value, raw) >= 0; break;
      case 'lt': ok = value !== null && cmp(value, raw) < 0; break;
      case 'lte': ok = value !== null && cmp(value, raw) <= 0; break;
      case 'like': case 'ilike':
        ok = value !== null && wildcardMatch(raw, String(value), op === 'ilike'); break;
      default: ok = true;
    }
    return negate ? !ok : ok;
  }
  const matcher = (query) => {
    const filters = [...query.entries()].filter(([k]) => !RESERVED.has(k) && !UNSAFE_KEYS.has(k));
    return (row) => filters.every(([col, expr]) => test(row, col, expr));
  };
  function shape(rows, query) {
    let out = rows.slice();
    const order = query.get('order');
    if (order) {
      // PostgREST: nulls last when ascending, first when descending, unless nullsfirst / nullslast says otherwise.
      const keys = order.split(',').map((part) => {
        const [col, ...mods] = part.split('.');
        const desc = mods.includes('desc');
        return { col, desc, nullsFirst: mods.includes('nullsfirst') ? true : mods.includes('nullslast') ? false : desc };
      });
      out.sort((a, b) => {
        for (const k of keys) {
          const an = a[k.col] == null, bn = b[k.col] == null;
          if (an || bn) { if (an && bn) continue; return (an ? -1 : 1) * (k.nullsFirst ? 1 : -1); }
          const c = cmp(a[k.col], b[k.col]);
          if (c) return k.desc ? -c : c;
        }
        return 0;
      });
    }
    const offset = Number(query.get('offset')) || 0;
    const limit = query.has('limit') ? Number(query.get('limit')) : null;
    if (offset || limit !== null) out = out.slice(offset, limit !== null ? offset + limit : undefined);
    const select = query.get('select');
    if (select && select !== '*') {
      const cols = select.split(',').map((s) => s.trim().split(':').pop()).filter(Boolean);
      out = out.map((r) => Object.fromEntries(cols.map((c) => [c, r[c] === undefined ? null : r[c]])));
    }
    return out;
  }
  const defaults = (name, row) => {
    const now = new Date().toISOString();
    const base = { id: crypto.randomUUID(), user_id: db.userId, created_at: now, updated_at: now };
    if (name === 'notes') Object.assign(base, { title: '', body: '', pinned: false });
    if (name === 'tasks') Object.assign(base, { title: '', notes: null, status: 'open', due_at: null, all_day: false, completed_at: null, archived_at: null, source: 'app', position: -Date.now() / 1000 });
    return { ...base, ...row };
  };

  function send(res, status, body, extra = {}) {
    const payload = body === undefined ? '' : JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS,HEAD',
      'Access-Control-Expose-Headers': 'Content-Range',
      ...extra,
    });
    res.end(payload);
  }
  function reply(req, res, rows, status) {
    const prefer = String(req.headers.prefer || '');
    const single = String(req.headers.accept || '').includes('vnd.pgrst.object');
    if (req.method !== 'GET' && !prefer.includes('return=representation')) return send(res, status === 200 ? 204 : status);
    if (single) {
      if (rows.length !== 1) return send(res, 406, { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned', details: `The result contains ${rows.length} rows`, hint: null });
      return send(res, status, rows[0]);
    }
    return send(res, status, rows, { 'Content-Range': rows.length ? `0-${rows.length - 1}/*` : '*/*' });
  }

  function handle(req, res, rawBody) {
    const url = new URL(req.url, 'http://127.0.0.1');
    const body = stripUnsafeKeys(rawBody);
    if (req.method === 'OPTIONS') return send(res, 204);
    if (req.headers.apikey !== apiKey) return send(res, 401, { message: 'Invalid API key' });
    const m = /^\/rest\/v1\/([A-Za-z0-9_]+)$/.exec(url.pathname);
    if (!m) return send(res, 404, { code: 'PGRST100', message: 'Not available in the local store' });
    const name = m[1];
    if (UNSAFE_KEYS.has(name)) return send(res, 404, { code: 'PGRST100', message: 'Not available in the local store' });
    const rows = table(name);
    const match = matcher(url.searchParams);
    const prefer = String(req.headers.prefer || '');

    if (req.method === 'GET' || req.method === 'HEAD') return reply(req, res, shape(rows.filter(match), url.searchParams), 200);

    if (req.method === 'POST') {
      const incoming = Array.isArray(body) ? body : [body || {}];
      const key = url.searchParams.get('on_conflict') || 'id';
      const touched = [];
      for (const item of incoming) {
        const existing = item[key] != null ? rows.find((r) => r[key] === item[key]) : null;
        if (existing) {
          if (prefer.includes('resolution=ignore-duplicates')) continue;
          if (prefer.includes('resolution=merge-duplicates')) { Object.assign(existing, item, { updated_at: item.updated_at || new Date().toISOString() }); touched.push(existing); continue; }
          return send(res, 409, { code: '23505', message: 'duplicate key value violates unique constraint' });
        }
        const row = defaults(name, item);
        rows.push(row);
        touched.push(row);
      }
      save();
      return reply(req, res, shape(touched, new URLSearchParams({ select: url.searchParams.get('select') || '*' })), 201);
    }
    if (req.method === 'PATCH') {
      const touched = rows.filter(match);
      for (const row of touched) Object.assign(row, body || {}, { updated_at: (body && body.updated_at) || new Date().toISOString() });
      save();
      return reply(req, res, shape(touched, new URLSearchParams({ select: url.searchParams.get('select') || '*' })), 200);
    }
    if (req.method === 'DELETE') {
      const gone = rows.filter(match);
      db.tables[name] = rows.filter((r) => !match(r));
      save();
      return reply(req, res, gone, 200);
    }
    return send(res, 405, { message: 'Method not allowed' });
  }

  function start() {
    if (server) return Promise.resolve(baseUrl);
    return new Promise((resolve, reject) => {
      server = http.createServer((req, res) => {
        const chunks = [];
        let size = 0;
        req.on('data', (c) => { size += c.length; if (size > 4 * 1024 * 1024) req.destroy(); else chunks.push(c); });
        req.on('end', () => {
          let body;
          try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined; } catch { return send(res, 400, { message: 'Invalid JSON' }); }
          try { handle(req, res, body); } catch (err) { log.warn('[LocalData] request failed:', err?.message || err); send(res, 500, { message: 'Local store error' }); }
        });
      });
      // Change feed: there is only this PC, so nothing is ever pushed. Joins and heartbeats are
      // acknowledged so the client keeps one quiet socket instead of reconnecting forever.
      const wss = new WebSocketServer({ noServer: true });
      wss.on('connection', (socket) => {
        socket.on('message', (raw) => {
          try {
            const msg = JSON.parse(String(raw));
            const [joinRef, ref, topic, event, payload] = Array.isArray(msg) ? msg : [msg.join_ref, msg.ref, msg.topic, msg.event, msg.payload];
            if (event !== 'phx_join' && event !== 'heartbeat' && event !== 'phx_leave' && event !== 'access_token') return;
            const changes = (payload?.config?.postgres_changes || []).map((c, i) => ({ ...c, id: i + 1 }));
            // The phone channel needs the account's server: signed out there is no phone to reach,
            // so the join is refused and Settings does not claim to be "ready for calls".
            const refused = event === 'phx_join' && String(topic || '').startsWith('realtime:remote-');
            const body = refused
              ? { status: 'error', response: { reason: 'Sign in to connect your phone.' } }
              : { status: 'ok', response: event === 'phx_join' ? { postgres_changes: changes } : {} };
            socket.send(JSON.stringify(Array.isArray(msg) ? [joinRef, ref, topic, 'phx_reply', body] : { join_ref: joinRef, ref, topic, event: 'phx_reply', payload: body }));
          } catch { /* ignore malformed frames */ }
        });
        socket.on('error', () => {});
      });
      server.on('upgrade', (req, sock, head) => {
        let ok = false;
        try { const u = new URL(req.url, 'http://127.0.0.1'); ok = u.pathname === '/realtime/v1/websocket' && u.searchParams.get('apikey') === apiKey; } catch { /* ignore */ }
        if (!ok) return sock.destroy();
        wss.handleUpgrade(req, sock, head, (ws) => wss.emit('connection', ws, req));
      });
      server.on('error', reject);
      server.listen(0, '127.0.0.1', () => { baseUrl = `http://127.0.0.1:${server.address().port}`; resolve(baseUrl); });
    });
  }

  return {
    start,
    stop() { if (saveTimer) { clearTimeout(saveTimer); flush(); } try { server?.close(); } catch { /* ignore */ } server = null; },
    config: () => (baseUrl ? { url: baseUrl, anonKey: apiKey } : { url: null, anonKey: null }),
    /** A local, unsigned session token: the renderer only reads `sub` from it. */
    token() {
      const now = Math.floor(Date.now() / 1000);
      return `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url({ sub: db.userId, role: 'authenticated', iat: now, exp: now + 86400 * 365 })}.local`;
    },
    userId: () => db.userId,
    /** A copy of one table's rows (used once, to carry them into the account on first sign-in). */
    rows: (name) => (Object.prototype.hasOwnProperty.call(db.tables, name) && Array.isArray(db.tables[name]) ? db.tables[name] : []).map((row) => ({ ...row })),
  };
}

module.exports = { createLocalData, wildcardMatch, stripUnsafeKeys };
