'use strict';

// D3: optional meaning search through the owner's Ollama (embeddings.js),
// schema v3, hybrid ranking in search.js and the service's background indexer.
// Store/search tests run on node:sqlite (_memory-sqlite-shim.js); service tests
// use the real better-sqlite3 (it loads in plain Node since v13).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { openMemoryDb, closeMemoryDb } = require('../../electron/services/memory/db');
const { MIGRATIONS, SCHEMA_VERSION } = require('../../electron/services/memory/schema');
const { MemoryStore } = require('../../electron/services/memory/store');
const { MemorySearch } = require('../../electron/services/memory/search');
const { MemoryContext } = require('../../electron/services/memory/context');
const {
  EMBED, EmbeddingIndex, MemoryVectors, cleanEmbedBaseUrl, ollamaEmbed, normalize, cosine, toBlob, fromBlob, prefixFor,
} = require('../../electron/services/memory/embeddings');

// ── a deterministic fake embedding model ────────────────────────────────────
//
// Words in one concept group share a dimension, so "automobile" lands near
// "sedan" the way a real model would put them. Other words hash to their own
// dimension. Prefixes ("search_query: ") are stripped first.

const DIM = 64;
const CONCEPTS = [
  ['sedan', 'automobile', 'vehicle', 'drive', 'drives', 'honda', 'civic'],
  ['physician', 'doctor', 'clinic', 'appointment'],
  ['canine', 'dog', 'puppy', 'pet'],
];
const conceptOf = new Map();
CONCEPTS.forEach((words, i) => words.forEach((w) => conceptOf.set(w, i)));
const hashDim = (w) => { let h = 7; for (const c of w) h = (h * 31 + c.charCodeAt(0)) % 100003; return CONCEPTS.length + (h % (DIM - CONCEPTS.length)); };

function fakeVector(text) {
  const v = new Array(DIM).fill(0);
  const words = String(text).toLowerCase().replace(/^search_(query|document): /, '').match(/[a-z]+/g) || [];
  for (const w of words) {
    if (w.length < 3) continue;
    const c = conceptOf.get(w);
    if (c != null) v[c] += 3; else v[hashDim(w)] += 1;
  }
  return v;
}

function fakeEmbed(calls = []) {
  return async (texts, opts) => { calls.push({ texts, opts }); return texts.map(fakeVector); };
}

// ── helpers ─────────────────────────────────────────────────────────────────

function freshStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-mem-emb-'));
  const { db } = openMemoryDb(dir, { driver: ShimDatabase });
  let clock = Date.UTC(2026, 10, 1);
  const store = new MemoryStore(db, { now: () => clock });
  store.tick = (ms = 1000) => { clock += ms; return clock; };
  t.after(() => closeMemoryDb(db));
  return store;
}

function seed(store) {
  const add = (text) => { store.tick(); return store.addMemory({ text, type: 'fact', origin: 'stated' }).id; };
  return {
    car: add('My sedan is a red Honda Civic'),
    tea: add('Prince likes green tea in the morning'),
    city: add('Prince lives in Dhaka with his family'),
    work: add('Works on the Jarvis desktop app every evening'),
  };
}

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-mem-emb-svc-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* windows lock */ } });
  return dir;
}

// ── schema v3 ───────────────────────────────────────────────────────────────

test('schema is at least v3 and v3 only adds memory_vectors', () => {
  assert.ok(SCHEMA_VERSION >= 3);
  assert.equal(MIGRATIONS.length, SCHEMA_VERSION);
  assert.match(String(MIGRATIONS[2]), /create table if not exists memory_vectors/);
  assert.doesNotMatch(String(MIGRATIONS[2]), /\b(drop|rename|alter)\b|delete from/i);
});

test('v2 file upgrades to the latest: data kept, a .bak-v2 copy made, vectors table usable', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-mem-v2v3-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* lock */ } });
  const v2 = openMemoryDb(dir, { driver: ShimDatabase, migrations: MIGRATIONS.slice(0, 2) });
  assert.equal(v2.migrated.to, 2);
  const store = new MemoryStore(v2.db, { now: () => Date.UTC(2026, 10, 1) });
  const { id } = store.addMemory({ text: 'Has a dog named Bruno', type: 'fact', origin: 'stated' });
  assert.equal(v2.db.prepare("select count(*) as n from sqlite_master where name = 'memory_vectors'").get().n, 0);
  closeMemoryDb(v2.db);

  const up = openMemoryDb(dir, { driver: ShimDatabase });
  t.after(() => closeMemoryDb(up.db));
  assert.deepEqual(up.migrated, { from: 2, to: SCHEMA_VERSION, applied: SCHEMA_VERSION - 2 });
  assert.ok(up.preMigrationBackup && up.preMigrationBackup.endsWith('.bak-v2'));
  assert.ok(fs.existsSync(up.preMigrationBackup));
  const again = new MemoryStore(up.db, { now: () => Date.UTC(2026, 10, 2) });
  assert.equal(again.getMemory(id).text_original, 'Has a dog named Bruno');

  const vectors = new MemoryVectors(up.db);
  vectors.put(id, 'm', [3, 4], again.getMemory(id).content_hash, 1);
  const row = up.db.prepare('select dim, vec from memory_vectors where memory_id = ?').get(id);
  assert.equal(row.dim, 2);
  assert.deepEqual([...fromBlob(row.vec)].map((x) => Number(x.toFixed(3))), [0.6, 0.8]);
  // Hard delete of the memory removes its vector (on delete cascade).
  again.forgetMemory(id, { hard: true });
  assert.equal(up.db.prepare('select count(*) as n from memory_vectors').get().n, 0);
});

// ── helpers ─────────────────────────────────────────────────────────────────

test('vector helpers: normalize, cosine, blob round trip', () => {
  const a = normalize([1, 0, 0]);
  const b = normalize([1, 1, 0]);
  assert.ok(Math.abs(cosine(a, b) - Math.SQRT1_2) < 1e-6);
  assert.equal(cosine(a, normalize([1, 0])), 0, 'different lengths never match');
  assert.deepEqual([...normalize([0, 0])], [0, 0]);
  const back = fromBlob(toBlob(b));
  assert.ok(back instanceof Float32Array);
  assert.equal(cosine(back, b).toFixed(6), cosine(b, b).toFixed(6));
  // Unaligned source buffer still decodes.
  const raw = Buffer.concat([Buffer.from([9]), toBlob(a)]).subarray(1);
  assert.deepEqual([...fromBlob(raw)], [...a]);
});

test('base URL rules match the voice brain: http(s) only, LAN allowed, no credentials', () => {
  assert.equal(cleanEmbedBaseUrl('http://192.168.10.249:11434/'), 'http://192.168.10.249:11434');
  assert.equal(cleanEmbedBaseUrl('https://ollama.example.com/v1'), 'https://ollama.example.com');
  assert.equal(cleanEmbedBaseUrl('http://localhost:11434'), 'http://localhost:11434');
  assert.equal(cleanEmbedBaseUrl(''), '');
  assert.equal(cleanEmbedBaseUrl('file:///etc/passwd'), null);
  assert.equal(cleanEmbedBaseUrl('ftp://10.0.0.2'), null);
  assert.equal(cleanEmbedBaseUrl('http://user:pw@10.0.0.2:11434'), null);
  assert.equal(cleanEmbedBaseUrl('http://10.0.0.2:11434/?x=1'), null);
  assert.equal(cleanEmbedBaseUrl('not a url'), null);
  // Same answers as voice-beta-manager.js cleanOllamaUrl.
  let cleanOllamaUrl = null;
  try { ({ cleanOllamaUrl } = require('../../electron/services/voice-beta-manager')); } catch { /* optional */ }
  if (cleanOllamaUrl) {
    for (const v of ['http://192.168.10.249:11434/', 'https://a.b/v1', 'file:///x', 'http://u:p@h', 'http://h/?q', '', 'x']) {
      assert.equal(cleanEmbedBaseUrl(v), cleanOllamaUrl(v), v);
    }
  }
});

test('nomic gets task prefixes, other models do not', () => {
  assert.equal(prefixFor('nomic-embed-text', 'query'), 'search_query: ');
  assert.equal(prefixFor('nomic-embed-text:latest', 'document'), 'search_document: ');
  assert.equal(prefixFor('mxbai-embed-large', 'query'), '');
});

// ── Ollama HTTP client (fake server on 127.0.0.1) ───────────────────────────

function fakeOllama(t, handler) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => handler(req, res, body ? JSON.parse(body) : null));
    });
    server.listen(0, '127.0.0.1', () => {
      t.after(() => server.close());
      resolve(`http://127.0.0.1:${server.address().port}`);
    });
  });
}

test('ollamaEmbed: posts {model,input} to /api/embed and reads embeddings', async (t) => {
  let seen = null;
  const base = await fakeOllama(t, (req, res, body) => {
    seen = { url: req.url, method: req.method, body };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ model: body.model, embeddings: body.input.map((_, i) => [i + 1, 0.5]) }));
  });
  const out = await ollamaEmbed({ baseUrl: base, model: 'nomic-embed-text', texts: ['a', 'b'], timeoutMs: 2000 });
  assert.deepEqual(out, [[1, 0.5], [2, 0.5]]);
  assert.equal(seen.url, '/api/embed');
  assert.equal(seen.method, 'POST');
  assert.deepEqual(seen.body.input, ['a', 'b']);
  assert.equal(seen.body.model, 'nomic-embed-text');
});

test('ollamaEmbed: missing model, refused URL, unreachable and timeout have clear codes', async (t) => {
  const base = await fakeOllama(t, (req, res, body) => {
    if (body.model === 'slow') return setTimeout(() => res.end('{}'), 2000);
    res.statusCode = 404;
    res.end(JSON.stringify({ error: `model "${body.model}" not found, try pulling it first` }));
  });
  await assert.rejects(ollamaEmbed({ baseUrl: base, model: 'nope', texts: ['a'], timeoutMs: 2000 }), { code: 'model_missing' });
  await assert.rejects(ollamaEmbed({ baseUrl: 'file:///c:/x', model: 'm', texts: ['a'], timeoutMs: 100 }), { code: 'bad_url' });
  await assert.rejects(ollamaEmbed({ baseUrl: '', model: 'm', texts: ['a'], timeoutMs: 100 }), { code: 'no_url' });
  await assert.rejects(ollamaEmbed({ baseUrl: 'http://127.0.0.1:1', model: 'm', texts: ['a'], timeoutMs: 2000 }), { code: 'unreachable' });
  const t0 = Date.now();
  await assert.rejects(ollamaEmbed({ baseUrl: base, model: 'slow', texts: ['a'], timeoutMs: 150 }), { code: 'timeout' });
  assert.ok(Date.now() - t0 < 1000);
});

// ── indexer ─────────────────────────────────────────────────────────────────

test('indexer embeds missing memories in batches, then only changed ones', async (t) => {
  const store = freshStore(t);
  const ids = seed(store);
  const calls = [];
  const idx = new EmbeddingIndex({ db: store.db, now: () => store.now(), embed: fakeEmbed(calls), getModel: () => 'fake-embed' });
  assert.deepEqual(idx.status().indexed, 0);
  const first = await idx.run();
  assert.equal(first.indexed, 4);
  assert.deepEqual({ indexed: idx.status().indexed, total: idx.status().total }, { indexed: 4, total: 4 });
  assert.equal((await idx.run()).indexed, 0, 'nothing left to do');
  store.updateMemory(ids.tea, { text: 'Prince prefers black coffee now' });
  calls.length = 0;
  assert.equal((await idx.run()).indexed, 1, 'edited memory is embedded again');
  assert.match(calls[0].texts[0], /black coffee/);
  // Soft-forgotten memories lose their vector.
  store.forgetMemory(ids.city);
  await idx.run();
  assert.equal(store.db.prepare('select count(*) as n from memory_vectors where memory_id = ?').get(ids.city).n, 0);
  assert.equal(idx.status().total, 3);
});

test('indexer backs off when Ollama fails, and model_missing waits longer', async (t) => {
  const store = freshStore(t);
  seed(store);
  let clock = 1000000;
  let fail = 'unreachable';
  let attempts = 0;
  const embed = async (texts) => {
    attempts += 1;
    if (fail) { const e = new Error(fail); e.code = fail; throw e; }
    return texts.map(fakeVector);
  };
  const idx = new EmbeddingIndex({ db: store.db, now: () => clock, embed, getModel: () => 'fake' });
  assert.equal((await idx.run()).reason, 'unreachable');
  assert.equal(idx.status().state, 'down');
  assert.equal((await idx.run()).reason, 'backoff', 'no request inside the back-off window');
  assert.equal(attempts, 1);
  clock += EMBED.backoffBaseMs + 1;
  await idx.run();
  assert.equal(attempts, 2);
  assert.ok(idx.nextTryAt - clock >= EMBED.backoffBaseMs * 2 - 1, 'second failure doubles the wait');
  fail = 'model_missing';
  await idx.run({ force: true });
  assert.equal(idx.status().state, 'model_missing');
  assert.ok(idx.nextTryAt - clock >= EMBED.modelMissingRetryMs - 1);
  // Query vectors are not even attempted while backing off.
  assert.equal(await idx.queryVector('anything'), null);
  assert.equal(attempts, 3);
  fail = null;
  const ok = await idx.run({ force: true });
  assert.equal(ok.indexed, 4);
  assert.equal(idx.status().state, 'ready');
});

test('indexer pauses while a voice session is busy', async (t) => {
  const store = freshStore(t);
  seed(store);
  let busy = true;
  const idx = new EmbeddingIndex({ db: store.db, embed: fakeEmbed(), getModel: () => 'fake', isBusy: () => busy });
  assert.deepEqual(await idx.run(), { indexed: 0, reason: 'busy' });
  busy = false;
  assert.equal((await idx.run()).indexed, 4);
});

// ── hybrid ranking ──────────────────────────────────────────────────────────

test('hybrid ranking finds a memory asked about in other words; FTS-only does not', async (t) => {
  const store = freshStore(t);
  const ids = seed(store);
  const idx = new EmbeddingIndex({ db: store.db, embed: fakeEmbed(), getModel: () => 'fake-embed' });
  await idx.run();
  const search = new MemorySearch(store);
  search.vectors = idx.vectors;
  const query = 'which automobile do I own';

  const plain = search.recall({ query, kinds: ['memory'] });
  assert.ok(!plain.items.some((i) => i.id === ids.car), `FTS alone should miss it: ${JSON.stringify(plain.items.map((i) => i.text))}`);

  const queryVec = await idx.queryVector(query);
  assert.ok(queryVec);
  const hybrid = search.recall({ query, kinds: ['memory'], queryVec, vecModel: 'fake-embed' });
  assert.equal(hybrid.items[0] && hybrid.items[0].id, ids.car);
  assert.ok(hybrid.items[0].channels.includes('vec'));
  assert.ok(hybrid.items[0].semantic >= EMBED.weakSim);
  // Meaning alone (no shared word) is "maybe", never a sure FOUND.
  assert.equal(hybrid.status, 'WEAK');
});

test('hybrid keeps exact word matches on top and status unchanged', async (t) => {
  const store = freshStore(t);
  const ids = seed(store);
  const idx = new EmbeddingIndex({ db: store.db, embed: fakeEmbed(), getModel: () => 'fake-embed' });
  await idx.run();
  const search = new MemorySearch(store);
  search.vectors = idx.vectors;
  const query = 'green tea morning';
  const plain = search.recall({ query, kinds: ['memory'] });
  const hybrid = search.recall({ query, kinds: ['memory'], queryVec: await idx.queryVector(query), vecModel: 'fake-embed' });
  assert.equal(plain.items[0].id, ids.tea);
  assert.equal(hybrid.items[0].id, ids.tea);
  assert.equal(hybrid.status, plain.status);
});

test('provenance unchanged: a guess found by meaning is still marked (maybe)', async (t) => {
  const store = freshStore(t);
  const made = store.addMemory({ text: 'Probably owns a puppy', type: 'fact', origin: 'inferred' });
  store.addMemory({ text: 'Lives near the river', type: 'fact', origin: 'stated' });
  const idx = new EmbeddingIndex({ db: store.db, embed: fakeEmbed(), getModel: () => 'fake-embed' });
  await idx.run();
  const search = new MemorySearch(store);
  search.vectors = idx.vectors;
  const query = 'does he have a canine';
  const res = search.recall({ query, kinds: ['memory'], queryVec: await idx.queryVector(query), vecModel: 'fake-embed' });
  const hit = res.items.find((i) => i.id === made.id);
  assert.ok(hit, JSON.stringify(res));
  assert.equal(hit.tentative, true);
  const text = new MemoryContext(store, search).formatRecall(res, { mind: 'voice', now: store.now() });
  assert.match(text, /\(maybe\) Probably owns a puppy/);
  // Proactive (unasked) recall never surfaces a meaning-only guess.
  const pro = search.recall({ query, kinds: ['memory'], purpose: 'proactive', queryVec: await idx.queryVector(query), vecModel: 'fake-embed' });
  assert.equal(pro.status, 'NONE');
});

test('vectors of another scope or another model are not used', async (t) => {
  const store = freshStore(t);
  const { id } = store.addMemory({ text: 'My sedan is blue', type: 'fact', origin: 'stated', scope: 'character:luna' });
  const idx = new EmbeddingIndex({ db: store.db, embed: fakeEmbed(), getModel: () => 'fake-embed' });
  await idx.run();
  const q = await idx.queryVector('automobile');
  assert.equal(idx.vectors.nearest(q, { model: 'fake-embed', scopes: ['user'] }).length, 0);
  assert.equal(idx.vectors.nearest(q, { model: 'fake-embed', scopes: ['user', 'character:luna'] })[0].id, id);
  assert.equal(idx.vectors.nearest(q, { model: 'other-model', scopes: ['user', 'character:luna'] }).length, 0);
});

// ── service: Ollama down = FTS result unchanged and fast ────────────────────

const { MemoryService } = require('../../electron/services/memory/service');

function service(t, now = () => Date.UTC(2026, 10, 5)) {
  const svc = new MemoryService({ baseDir: tmpDir(t), now });
  assert.equal(svc.init().ok, true, svc.reason);
  t.after(() => svc.shutdown());
  for (const text of ['My sedan is a red Honda Civic', 'Prince likes green tea in the morning', 'Prince lives in Dhaka']) {
    svc.remember({ text, source: 'user' });
  }
  return svc;
}

const strip = (r) => ({ status: r.status, ids: r.items.map((i) => i.id), text: r.text });

test('service: no URL set = recallHybrid is plain recall; status says off', async (t) => {
  const svc = service(t);
  const st = svc.status().embeddings;
  assert.equal(st.enabled, false);
  assert.equal(st.state, 'off');
  assert.equal(st.model, 'nomic-embed-text');
  const a = svc.recall({ query: 'green tea' });
  const b = await svc.recallHybrid({ query: 'green tea' });
  assert.deepEqual(strip(b), strip(a));
  assert.equal(b.semantic, false);
});

test('service: Ollama unreachable = same FTS answer, fast, and the next recall does not wait', async (t) => {
  const svc = service(t);
  svc.setEmbeddings({ getBaseUrl: () => 'http://127.0.0.1:1' });
  const plain = svc.recall({ query: 'green tea' });
  const t0 = Date.now();
  const r1 = await svc.recallHybrid({ query: 'green tea' });
  const took1 = Date.now() - t0;
  assert.deepEqual(strip(r1), strip(plain));
  assert.ok(took1 < 800, `took ${took1} ms`);
  const st = svc.status().embeddings;
  assert.equal(st.state, 'down');
  assert.ok(st.lastError);
  const t1 = Date.now();
  await svc.recallHybrid({ query: 'green tea' });
  assert.ok(Date.now() - t1 < 100, 'inside back-off: no network wait');
});

test('service: a hanging Ollama costs at most the query budget', async (t) => {
  const svc = service(t);
  svc.setEmbeddings({ embed: () => new Promise(() => {}) });
  const plain = svc.recall({ query: 'Dhaka' });
  const t0 = Date.now();
  const r = await svc.recallHybrid({ query: 'Dhaka' });
  const took = Date.now() - t0;
  assert.deepEqual(strip(r), strip(plain));
  assert.ok(took >= EMBED.queryTimeoutMs - 50 && took < 900, `took ${took} ms`);
  assert.equal(svc.status().embeddings.state, 'down');
});

test('service: with an embedder, memories index in the background and recall goes hybrid', async (t) => {
  const svc = service(t);
  const calls = [];
  svc.setEmbeddings({ embed: fakeEmbed(calls), model: 'fake-embed' });
  assert.equal((await svc.indexEmbeddings()).indexed, 3);
  let st = svc.status().embeddings;
  assert.deepEqual({ indexed: st.indexed, total: st.total, model: st.model, state: st.state }, { indexed: 3, total: 3, model: 'fake-embed', state: 'ready' });
  // remember() does not wait for the vector; the indexer catches up.
  svc.remember({ text: 'Visits the physician every March', source: 'user' });
  st = svc.status().embeddings;
  assert.equal(st.total, 4);
  await svc.indexEmbeddings();
  assert.equal(svc.status().embeddings.indexed, 4);

  const r = await svc.recallHybrid({ query: 'when is my doctor appointment' });
  assert.equal(r.semantic, true);
  assert.match(r.items[0].text, /physician/);
  // Caller-supplied vectors are ignored.
  const forged = await svc.recallHybrid({ query: 'zzz', queryVec: [1, 2, 3], vecModel: 'fake-embed' });
  assert.equal(forged.items.length, 0);
});

test('service: model setting is saved, and clearing it returns to the default', (t) => {
  const svc = service(t);
  assert.equal(svc.setEmbeddingModel('mxbai-embed-large').model, 'mxbai-embed-large');
  assert.equal(svc.status().embeddings.model, 'mxbai-embed-large');
  assert.equal(svc.setEmbeddingModel('bad model; drop').ok, false);
  assert.equal(svc.setEmbeddingModel('').model, 'nomic-embed-text');
});
