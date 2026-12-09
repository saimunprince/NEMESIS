'use strict';
// Ported from the owner's ai-os repo (src/infrastructure/tools/builtin/knowledge-tools.ts).
/**
 * "My documents": meaning search over folders the user picked (P12, gap A12).
 *
 *   pick folders (Settings) → walk them (file-content-search.js listFiles: fs-policy read rules,
 *   secret files skipped) → extract text (doc-extract.js: .txt .md .pdf .docx) → chunk (ai-os
 *   chunkText: 1200 characters, 150 overlap, ≤ 300 chunks a file) → embed each chunk with the
 *   user's own embedding server (memory/embeddings.js ollamaEmbed, same URL and model as memory
 *   meaning search) → search_my_documents: the top passages with file + page / section / line.
 *
 * Privacy rules, all enforced here:
 *   - Off by default. Nothing is read until the user switches it on and adds a folder; folders come
 *     only from the main-process folder picker, never from a path the page (or the brain) sends.
 *   - The index lives in <userData>/doc-index/ (never readable through fs-policy) and holds the
 *     text of the chunks, so passages can be shown without opening the files again.
 *   - Text leaves the PC only when the embedding server is not on this PC (embeddings.js embedPlace
 *     'remote', the LAN included) AND the user said yes for exactly that address. Until then the
 *     index is built without meaning vectors and search uses plain words, and says so.
 *   - Face Lock: nothing runs, nothing is searched while locked; checked again after every await.
 *   - What comes back is the user's files' text: the brain gets it as untrusted data (agent.py
 *     UNTRUSTED_APP_TOOLS, taint.py DOCUMENTS).
 *
 * No Electron here: the folder, database opener, policy, lock and embedder come from outside.
 */
const fs = require('fs');
const path = require('path');
const { listFiles } = require('./file-content-search');
const { extractParts, DOC_EXTS } = require('./doc-extract');
const {
  EMBED, ollamaEmbed, embedPlace, cleanModel, normalize, cosine, toBlob, fromBlob, prefixFor,
} = require('./memory/embeddings');

const LIMITS = {
  maxFolders: 10,
  maxDepth: 8,
  maxFilesPerFolder: 5000,
  maxChunksPerFile: 300, // ai-os MAX_CHUNKS
  maxTotalChunks: 20000,
  batchSize: 16,
  embedTimeoutMs: 30000,
  queryTimeoutMs: 4000,
  maxQueryChars: 500,
  maxResults: 10,
  passageChars: 900,
  minSim: 0.35,
  refreshMs: 12 * 60 * 60 * 1000,
  startDelayMs: 60 * 1000,
  checkEveryMs: 60 * 60 * 1000,
};

/**
 * Split text into overlapping chunks on whitespace/newline boundaries, so each stored unit is a
 * coherent, embeddable passage. Overlap keeps context across chunk edges. (ai-os, unchanged.)
 */
function chunkText(text, maxChars = 1200, overlap = 150) {
  return chunkSpans(text, maxChars, overlap).map((c) => c.text);
}

/** chunkText with where each chunk starts in `text` (for line numbers). */
function chunkSpans(text, maxChars = 1200, overlap = 150) {
  const chunks = [];
  const s = String(text || '');
  let i = 0;
  while (i < s.length) {
    let end = Math.min(i + maxChars, s.length);
    if (end < s.length) {
      const brk = Math.max(s.lastIndexOf('\n', end), s.lastIndexOf(' ', end));
      if (brk > i + maxChars * 0.5) end = brk;
    }
    const raw = s.slice(i, end);
    const chunk = raw.trim();
    if (chunk) chunks.push({ start: i + (raw.length - raw.trimStart().length), text: chunk });
    if (end >= s.length) break;
    i = end - overlap;
  }
  return chunks;
}

const SCHEMA = `
  create table if not exists files (
    path text primary key, folder text not null, kind text, size integer, mtime real,
    chunks integer not null default 0, indexed_at integer, error text);
  create index if not exists files_folder on files(folder);
  create table if not exists chunks (
    id integer primary key autoincrement, path text not null, ord integer not null,
    page integer, section text, line integer, text text not null);
  create index if not exists chunks_path on chunks(path);
  create table if not exists vectors (
    chunk_id integer not null, model text not null, vec blob not null, primary key (chunk_id, model));
  create table if not exists meta (key text primary key, value text);
`;

function defaultOpenDb(file) {
  const { loadDriver, getDriverError } = require('./memory/db');
  const Driver = loadDriver();
  if (!Driver) throw Object.assign(new Error(`database driver unavailable: ${getDriverError()?.message || 'unknown'}`), { code: 'no_database' });
  return new Driver(file);
}

const norm = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
function inside(root, target) {
  const rel = path.relative(norm(root), norm(target));
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Words of a query: letters and digits in any script (Bangla too), 2+ characters, at most 8. */
function queryTerms(query) {
  const words = String(query || '').toLowerCase().match(/[\p{L}\p{M}\p{N}_]{2,}/gu) || [];
  return [...new Set(words)].slice(0, 8);
}

/**
 * @param {{
 *   dir: string,
 *   policy: { check: (p: string, mode: string) => { path: string, exists: boolean, isDir: boolean }, readFilter: () => (p: string) => boolean },
 *   isLocked?: () => boolean,
 *   getEmbedder?: () => { url?: string, model?: string },
 *   embed?: (texts: string[], o: { model: string, purpose: string, timeoutMs: number }) => Promise<number[][]>,
 *   fetchImpl?: Function, openDb?: (file: string) => object, extract?: typeof extractParts,
 *   emit?: (event: object) => void, now?: () => number, log?: object, limits?: Partial<typeof LIMITS>,
 * }} o
 */
function createDocIndex(o) {
  const dir = o.dir;
  const L = { ...LIMITS, ...(o.limits || {}) };
  const now = o.now || (() => Date.now());
  const log = o.log || console;
  const emit = (event) => { try { o.emit?.(event); } catch { /* window gone */ } };
  const extract = o.extract || extractParts;
  const openDb = o.openDb || defaultOpenDb;
  const settingsFile = path.join(dir, 'settings.json');
  const locked = () => { try { return Boolean(o.isLocked?.()); } catch { return true; } };

  let db = null;
  let dbError = '';
  let running = null;
  let progress = null; // { done, total, folder }
  let vecCache = null; // { model, map: Map<id, Float32Array> }
  let embedState = { code: '', at: 0 };
  let timers = [];
  let closed = false;

  // ── settings ──────────────────────────────────────────────────────────────
  function readSettings() {
    let raw = null;
    try { raw = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); } catch { raw = null; }
    const s = raw && typeof raw === 'object' ? raw : {};
    const folders = Array.isArray(s.folders) ? s.folders.filter((f) => typeof f === 'string' && path.isAbsolute(f)).slice(0, L.maxFolders) : [];
    return { enabled: s.enabled === true, folders, remoteAllowedFor: typeof s.remoteAllowedFor === 'string' ? s.remoteAllowedFor : '' };
  }
  function writeSettings(next) {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${settingsFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 1), 'utf8');
    fs.renameSync(tmp, settingsFile);
  }

  // ── database ──────────────────────────────────────────────────────────────
  function database() {
    if (db) return db;
    if (closed) return null;
    try {
      fs.mkdirSync(dir, { recursive: true });
      db = openDb(path.join(dir, 'index.db'));
      try { db.pragma('journal_mode = WAL'); } catch { /* shim / read-only */ }
      db.exec(SCHEMA);
      dbError = '';
    } catch (err) {
      db = null;
      dbError = err && err.code === 'no_database' ? 'no_database' : 'db_failed';
      log.warn?.('[DocIndex] database:', err?.message || err);
    }
    return db;
  }
  const getMeta = (key) => {
    const d = database();
    const row = d && d.prepare('select value from meta where key = ?').get(key);
    try { return row ? JSON.parse(row.value) : null; } catch { return null; }
  };
  const setMeta = (key, value) => {
    database()?.prepare('insert into meta(key, value) values (?, ?) on conflict(key) do update set value = excluded.value').run(key, JSON.stringify(value));
  };

  function dropFile(d, file) {
    d.prepare('delete from vectors where chunk_id in (select id from chunks where path = ?)').run(file);
    d.prepare('delete from chunks where path = ?').run(file);
    d.prepare('delete from files where path = ?').run(file);
  }

  // ── embedder ──────────────────────────────────────────────────────────────
  function embedder() {
    let cfg = {};
    try { cfg = o.getEmbedder?.() || {}; } catch { cfg = {}; }
    const place = embedPlace(cfg.url || '');
    const model = cleanModel(cfg.model) || EMBED.defaultModel;
    const settings = readSettings();
    const allowed = place.place === 'local' || (place.place === 'remote' && settings.remoteAllowedFor === place.base);
    // Text goes only to a server on this PC, or to the one address the user said yes to.
    return { ...place, model, allowed, usable: allowed };
  }

  async function embedTexts(texts, purpose, timeoutMs, e) {
    const prefix = prefixFor(e.model, purpose);
    const input = texts.map((t) => prefix + t);
    let out;
    if (o.embed) {
      out = await o.embed(input, { model: e.model, purpose, timeoutMs });
    } else {
      out = await ollamaEmbed({ baseUrl: e.base, model: e.model, texts: input, timeoutMs, fetchImpl: o.fetchImpl });
    }
    if (!Array.isArray(out) || out.length !== texts.length) throw Object.assign(new Error('wrong number of vectors'), { code: 'bad_response' });
    return out;
  }

  // ── status ────────────────────────────────────────────────────────────────
  function counts(model) {
    const d = database();
    if (!d) return { files: 0, chunks: 0, vectors: 0, failed: 0, perFolder: new Map() };
    const files = Number(d.prepare('select count(*) as n from files').get().n) || 0;
    const failed = Number(d.prepare('select count(*) as n from files where error is not null').get().n) || 0;
    const chunks = Number(d.prepare('select count(*) as n from chunks').get().n) || 0;
    const vectors = Number(d.prepare('select count(*) as n from vectors where model = ?').get(model).n) || 0;
    const perFolder = new Map(d.prepare('select folder, count(*) as files, sum(chunks) as chunks from files group by folder').all()
      .map((r) => [r.folder, { files: Number(r.files) || 0, chunks: Number(r.chunks) || 0 }]));
    return { files, chunks, vectors, failed, perFolder };
  }

  function status() {
    const s = readSettings();
    const e = embedder();
    const c = counts(e.model);
    return {
      ok: true,
      enabled: s.enabled,
      locked: locked(),
      database: dbError || 'ok',
      folders: s.folders.map((f) => ({ path: f, ...(c.perFolder.get(f) || { files: 0, chunks: 0 }) })),
      files: c.files,
      chunks: c.chunks,
      vectors: c.vectors,
      failed: c.failed,
      running: !!running,
      progress: running ? progress : null,
      lastRun: getMeta('last_run'),
      embedder: {
        place: e.place,
        host: e.host,
        model: e.model,
        allowed: e.allowed,
        problem: embedState.code || '',
      },
      // What a search would use right now.
      mode: e.usable && c.vectors > 0 && !embedState.code ? 'meaning' : 'words',
      limits: { folders: L.maxFolders, chunks: L.maxTotalChunks },
    };
  }

  // ── folders and switches ──────────────────────────────────────────────────
  function setEnabled(on) {
    const s = readSettings();
    writeSettings({ ...s, enabled: on === true });
    if (on === true && s.folders.length) kick(0);
    emit({ type: 'changed' });
    return status();
  }

  /** The user said yes (or no) to sending document text to the embedding server at this address. */
  function allowRemote(on) {
    const s = readSettings();
    const e = embedder();
    if (on === true && e.place !== 'remote') return { ok: false, code: 'not_remote' };
    writeSettings({ ...s, remoteAllowedFor: on === true ? e.base : '' });
    embedState = { code: '', at: 0 };
    if (on === true && s.enabled) kick(0);
    emit({ type: 'changed' });
    return status();
  }

  /** `picked` comes from the main-process folder dialog only. */
  function addFolder(picked) {
    if (locked()) return { ok: false, code: 'locked' };
    let checked;
    try {
      checked = o.policy.check(String(picked || ''), 'read');
    } catch (err) {
      return { ok: false, code: 'refused', message: String(err?.message || 'That folder cannot be used.') };
    }
    if (!checked.exists || !checked.isDir) return { ok: false, code: 'not_folder' };
    if (path.dirname(checked.path) === checked.path) return { ok: false, code: 'drive_root' };
    const s = readSettings();
    if (s.folders.some((f) => inside(f, checked.path))) return { ok: false, code: 'already_covered' };
    const kept = s.folders.filter((f) => !inside(checked.path, f)); // a parent replaces its children
    if (kept.length >= L.maxFolders) return { ok: false, code: 'too_many' };
    writeSettings({ ...s, folders: [...kept, checked.path] });
    if (s.enabled) kick(0);
    emit({ type: 'changed' });
    return status();
  }

  function removeFolder(folder) {
    if (locked()) return { ok: false, code: 'locked' };
    const s = readSettings();
    const target = s.folders.find((f) => norm(f) === norm(String(folder || '')));
    if (!target) return { ok: false, code: 'unknown_folder' };
    writeSettings({ ...s, folders: s.folders.filter((f) => f !== target) });
    const d = database();
    if (d) {
      const rows = d.prepare('select path from files where folder = ?').all(target);
      d.transaction(() => rows.forEach((r) => dropFile(d, r.path)))();
      vecCache = null;
    }
    emit({ type: 'changed' });
    return status();
  }

  // ── indexing ──────────────────────────────────────────────────────────────
  function run({ full = false } = {}) {
    if (running) return running;
    running = runOnce(full).finally(() => {
      running = null;
      progress = null;
      emit({ type: 'busy', reading: false, sending: '' });
      emit({ type: 'changed' });
    });
    return running;
  }

  function stopReason(s) {
    if (closed) return 'closed';
    if (locked()) return 'locked';
    if (!readSettings().enabled) return 'off';
    if (!s.folders.length) return 'no_folders';
    return '';
  }

  async function runOnce(full) {
    const started = now();
    const s = readSettings();
    const early = stopReason(s);
    if (early) return { ok: false, code: early };
    const d = database();
    if (!d) return { ok: false, code: dbError || 'db_failed' };
    const e0 = embedder();
    emit({ type: 'busy', reading: true, sending: '' });
    const tally = { added: 0, updated: 0, removed: 0, failed: 0, unchanged: 0, full: !!full };
    let reason = '';
    const isReadable = o.policy.readFilter();
    let total = Number(d.prepare('select count(*) as n from chunks').get().n) || 0;

    outer:
    for (const folder of s.folders) {
      try {
        const checked = o.policy.check(folder, 'read');
        if (!checked.exists || !checked.isDir) throw new Error('missing');
      } catch {
        log.warn?.('[DocIndex] a folder can no longer be read; its entries stay until it is removed');
        continue;
      }
      const { files, truncated } = listFiles({
        basePath: folder, exts: DOC_EXTS, isReadable, maxDepth: L.maxDepth, maxFiles: L.maxFilesPerFolder,
        shouldStop: () => !!stopReason(readSettings()),
      });
      progress = { done: 0, total: files.length };
      const seen = new Set();
      for (const f of files) {
        reason = stopReason(readSettings());
        if (reason) break outer;
        seen.add(f.path);
        progress.done += 1;
        const row = d.prepare('select size, mtime, error, folder from files where path = ?').get(f.path);
        if (!full && row && Number(row.size) === f.size && Number(row.mtime) === f.mtimeMs && !row.error) {
          if (row.folder !== folder) d.prepare('update files set folder = ? where path = ?').run(folder, f.path);
          tally.unchanged += 1;
          continue;
        }
        let parts = null;
        let error = null;
        let kind = path.extname(f.path).slice(1).toLowerCase();
        try {
          const got = await extract(f.path);
          parts = got.parts;
          kind = got.kind;
        } catch (err) {
          error = String(err?.code || 'unreadable').slice(0, 40);
        }
        // The lock may have come on while the file was read.
        reason = stopReason(readSettings());
        if (reason) break outer;
        const chunks = [];
        for (const p of parts || []) {
          for (const c of chunkSpans(p.text)) {
            if (chunks.length >= L.maxChunksPerFile) break;
            const line = Number.isFinite(p.line) ? p.line + (p.text.slice(0, c.start).match(/\n/g) || []).length : null;
            chunks.push({ text: c.text, page: Number.isFinite(p.page) ? p.page : null, section: p.section || null, line });
          }
        }
        const before = row ? Number(d.prepare('select count(*) as n from chunks where path = ?').get(f.path).n) || 0 : 0;
        if (!error && total - before + chunks.length > L.maxTotalChunks) error = 'index_full';
        if (!error && parts && !chunks.length) error = 'no_text';
        d.transaction(() => {
          dropFile(d, f.path);
          d.prepare('insert into files(path, folder, kind, size, mtime, chunks, indexed_at, error) values (?, ?, ?, ?, ?, ?, ?, ?)')
            .run(f.path, folder, kind, f.size, f.mtimeMs, error ? 0 : chunks.length, now(), error);
          if (!error) {
            const ins = d.prepare('insert into chunks(path, ord, page, section, line, text) values (?, ?, ?, ?, ?, ?)');
            chunks.forEach((c, i) => ins.run(f.path, i, c.page, c.section, c.line, c.text));
          }
        })();
        total = total - before + (error ? 0 : chunks.length);
        vecCache = null;
        if (error) tally.failed += 1;
        else if (row) tally.updated += 1;
        else tally.added += 1;
      }
      if (!truncated) {
        const gone = d.prepare('select path from files where folder = ?').all(folder).filter((r) => !seen.has(r.path));
        if (gone.length) {
          d.transaction(() => gone.forEach((r) => dropFile(d, r.path)))();
          tally.removed += gone.length;
          vecCache = null;
        }
      }
    }

    // Meaning vectors, only where the user's embedding server may get the text.
    let embedded = 0;
    if (!reason && e0.usable) {
      const out = await embedMissing(d);
      embedded = out.embedded;
      if (out.reason) reason = out.reason;
    }
    const last = { at: now(), durationMs: now() - started, ...tally, embedded, reason: reason || '' };
    if (reason !== 'closed') setMeta('last_run', last);
    return { ok: !reason || reason === 'embed_failed', ...last };
  }

  async function embedMissing(d) {
    const e = embedder();
    d.prepare('delete from vectors where model != ?').run(e.model);
    let embedded = 0;
    for (;;) {
      const why = stopReason(readSettings());
      if (why) return { embedded, reason: why };
      const rows = d.prepare(`select c.id, c.text from chunks c left join vectors v on v.chunk_id = c.id and v.model = ?
        where v.chunk_id is null order by c.id limit ?`).all(e.model, L.batchSize);
      if (!rows.length) break;
      emit({ type: 'busy', reading: true, sending: e.place === 'remote' ? e.host : '' });
      let vectors;
      try {
        vectors = await embedTexts(rows.map((r) => r.text), 'document', L.embedTimeoutMs, e);
      } catch (err) {
        embedState = { code: String(err?.code || 'error'), at: now() };
        log.warn?.(`[DocIndex] meaning vectors paused (${embedState.code})`);
        return { embedded, reason: 'embed_failed' };
      }
      const why2 = stopReason(readSettings());
      if (why2) return { embedded, reason: why2 };
      const put = d.prepare('insert into vectors(chunk_id, model, vec) values (?, ?, ?) on conflict(chunk_id, model) do update set vec = excluded.vec');
      d.transaction(() => rows.forEach((r, i) => {
        const v = vectors[i];
        if (Array.isArray(v) && v.length && v.length <= EMBED.maxDim && v.every(Number.isFinite)) put.run(r.id, e.model, toBlob(normalize(v)));
      }))();
      embedded += rows.length;
      embedState = { code: '', at: now() };
      vecCache = null;
      await new Promise((resolve) => setImmediate(resolve));
    }
    emit({ type: 'busy', reading: true, sending: '' });
    return { embedded, reason: '' };
  }

  // ── search ────────────────────────────────────────────────────────────────
  function loadVectors(d, model) {
    if (vecCache && vecCache.model === model) return vecCache.map;
    const map = new Map();
    for (const r of d.prepare('select chunk_id, vec from vectors where model = ?').all(model)) {
      const v = fromBlob(r.vec);
      if (v) map.set(Number(r.chunk_id), v);
    }
    vecCache = { model, map };
    return map;
  }

  async function search(rawQuery, rawLimit) {
    const query = String(rawQuery || '').trim().slice(0, L.maxQueryChars);
    const limit = Math.max(1, Math.min(L.maxResults, Math.floor(Number(rawLimit) || 5)));
    if (!query) return { ok: false, code: 'no_query' };
    if (locked()) return { ok: false, code: 'locked' };
    const s = readSettings();
    if (!s.enabled) return { ok: false, code: 'off' };
    if (!s.folders.length) return { ok: false, code: 'no_folders' };
    const d = database();
    if (!d) return { ok: false, code: dbError || 'db_failed' };
    const chunkCount = Number(d.prepare('select count(*) as n from chunks').get().n) || 0;
    if (!chunkCount) return { ok: false, code: running ? 'indexing' : 'empty' };

    // Words: every chunk holding at least one query word, scored by how many it holds.
    const terms = queryTerms(query);
    const wordRank = [];
    if (terms.length) {
      const where = terms.map(() => 'instr(lower(text), ?) > 0').join(' or ');
      const rows = d.prepare(`select id, text from chunks where ${where} limit 4000`).all(...terms);
      const phrase = query.toLowerCase();
      for (const r of rows) {
        const lower = String(r.text).toLowerCase();
        const hit = terms.filter((t) => lower.includes(t)).length;
        wordRank.push({ id: Number(r.id), score: hit / terms.length + (terms.length > 1 && lower.includes(phrase) ? 0.5 : 0) });
      }
      wordRank.sort((a, b) => b.score - a.score);
    }

    // Meaning: only through the embedder the user allowed.
    const e = embedder();
    let mode = 'words';
    let reason = '';
    const meaningRank = [];
    if (!e.usable) {
      reason = e.place === 'remote' ? 'remote_not_allowed' : 'no_embedder';
    } else {
      const vectors = loadVectors(d, e.model);
      if (!vectors.size) reason = 'not_embedded_yet';
      else {
        try {
          const [values] = await embedTexts([query], 'query', L.queryTimeoutMs, e);
          if (locked()) return { ok: false, code: 'locked' };
          const q = normalize(values);
          for (const [id, v] of vectors) {
            const sim = cosine(q, v);
            if (sim >= L.minSim) meaningRank.push({ id, sim });
          }
          meaningRank.sort((a, b) => b.sim - a.sim);
          mode = 'meaning';
          embedState = { code: '', at: now() };
        } catch (err) {
          embedState = { code: String(err?.code || 'error'), at: now() };
          reason = 'embedder_down';
        }
      }
    }

    // Reciprocal rank fusion: meaning first, words help.
    const fused = new Map();
    const add = (id, score, how, sim) => {
      const cur = fused.get(id) || { id, score: 0, how: new Set(), sim: null };
      cur.score += score;
      cur.how.add(how);
      if (sim != null) cur.sim = sim;
      fused.set(id, cur);
    };
    meaningRank.slice(0, 30).forEach((h, i) => add(h.id, 1 / (10 + i), 'meaning', h.sim));
    wordRank.slice(0, 30).forEach((h, i) => add(h.id, (mode === 'meaning' ? 0.5 : 1) / (10 + i), 'words', null));
    const top = [...fused.values()].sort((a, b) => b.score - a.score);

    const readable = o.policy.readFilter();
    const one = d.prepare('select c.id, c.path, c.page, c.section, c.line, c.text, f.kind from chunks c join files f on f.path = c.path where c.id = ?');
    const results = [];
    for (const h of top) {
      if (results.length >= limit) break;
      const r = one.get(h.id);
      if (!r || !readable(r.path)) continue;
      const text = String(r.text);
      results.push({
        path: r.path,
        name: path.basename(r.path),
        kind: r.kind || '',
        page: r.page == null ? null : Number(r.page),
        section: r.section || '',
        line: r.line == null ? null : Number(r.line),
        text: text.length > L.passageChars ? `${text.slice(0, L.passageChars - 1)}…` : text,
        how: h.how.size > 1 ? 'both' : [...h.how][0],
        similarity: h.sim == null ? null : Math.round(h.sim * 1000) / 1000,
      });
    }
    const vectorsNow = mode === 'meaning' ? loadVectors(d, e.model).size : 0;
    return {
      ok: true,
      mode,
      reason,
      partial: mode === 'meaning' && vectorsNow < chunkCount,
      sentTo: mode === 'meaning' && e.place === 'remote' ? e.host : '',
      lastRun: getMeta('last_run'),
      results,
    };
  }

  // ── background refresh ────────────────────────────────────────────────────
  function kick(delayMs) {
    const t = setTimeout(() => {
      timers = timers.filter((x) => x !== t);
      run().catch((err) => log.warn?.('[DocIndex] run failed:', err?.message || err));
    }, delayMs);
    if (t.unref) t.unref();
    timers.push(t);
  }

  /** Re-check the folders now and then while the app is open (only when on and unlocked). */
  function start() {
    const check = () => {
      const s = readSettings();
      if (!s.enabled || !s.folders.length || locked() || running) return;
      const last = getMeta('last_run');
      if (!last || now() - Number(last.at || 0) >= L.refreshMs) run().catch(() => {});
    };
    const first = setTimeout(check, L.startDelayMs);
    const every = setInterval(check, L.checkEveryMs);
    [first, every].forEach((t) => t.unref && t.unref());
    timers.push(first, every);
  }

  function stop() {
    closed = true;
    timers.forEach((t) => { clearTimeout(t); clearInterval(t); });
    timers = [];
    const close = () => { try { db?.close(); } catch { /* already closed */ } db = null; };
    if (running) running.finally(close); else close();
  }

  return { status, setEnabled, allowRemote, addFolder, removeFolder, run, search, start, stop, _settings: readSettings };
}

module.exports = { createDocIndex, chunkText, chunkSpans, queryTerms, LIMITS };
