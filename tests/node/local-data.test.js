'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createLocalData, wildcardMatch, stripUnsafeKeys } = require('../../electron/services/local-data');

test('wildcardMatch: like / ilike semantics', () => {
  assert.equal(wildcardMatch('buy*', 'buy milk'), true);
  assert.equal(wildcardMatch('%milk%', 'buy milk today'), true);
  assert.equal(wildcardMatch('*MILK*', 'buy milk', true), true);
  assert.equal(wildcardMatch('*MILK*', 'buy milk', false), false);
  assert.equal(wildcardMatch('a*b*c', 'axxbyyc'), true);
  assert.equal(wildcardMatch('a*b*c', 'axxcyyb'), false);
  assert.equal(wildcardMatch('ab*ba', 'aba'), false);
  assert.equal(wildcardMatch('exact', 'exact'), true);
  assert.equal(wildcardMatch('exact', 'exactly'), false);
  assert.equal(wildcardMatch('a.c', 'abc'), false); // regex signs are literal
  assert.equal(wildcardMatch('(x)+', '(x)+'), true);
  assert.equal(wildcardMatch('*', ''), true);
});

test('wildcardMatch: no catastrophic backtracking', () => {
  const pattern = '*a'.repeat(200) + 'b';
  const text = 'a'.repeat(50000);
  const t0 = Date.now();
  assert.equal(wildcardMatch(pattern, text), false);
  assert.ok(Date.now() - t0 < 200, `took ${Date.now() - t0} ms`);
  assert.equal(wildcardMatch('*'.repeat(2000), 'x'), false); // over the pattern cap
});

test('stripUnsafeKeys removes __proto__ / constructor / prototype at any depth', () => {
  const body = JSON.parse('{"title":"t","__proto__":{"polluted":1},"constructor":{"prototype":{"x":1}},"nested":{"__proto__":{"y":1},"ok":2},"list":[{"__proto__":{"z":1},"v":3}]}');
  const clean = stripUnsafeKeys(body);
  assert.deepEqual(Object.keys(clean).sort(), ['list', 'nested', 'title']);
  assert.ok(!Object.prototype.hasOwnProperty.call(clean.nested, '__proto__'));
  assert.equal(clean.nested.ok, 2);
  assert.ok(!Object.prototype.hasOwnProperty.call(clean.list[0], '__proto__'));
  assert.equal(clean.list[0].v, 3);
});

test('HTTP: like filter, PATCH with __proto__ does not change the row prototype', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-'));
  const store = createLocalData({ userDataDir: dir, log: { warn() {} } });
  const base = await store.start();
  const { anonKey } = store.config();
  const h = { apikey: anonKey, 'content-type': 'application/json', prefer: 'return=representation' };
  try {
    let r = await fetch(`${base}/rest/v1/notes`, { method: 'POST', headers: h, body: JSON.stringify([{ title: 'Buy milk' }, { title: 'Call mom' }]) });
    assert.equal(r.status, 201);
    r = await fetch(`${base}/rest/v1/notes?title=ilike.*MILK*`, { headers: h });
    const found = await r.json();
    assert.deepEqual(found.map((n) => n.title), ['Buy milk']);
    r = await fetch(`${base}/rest/v1/notes?title=eq.Buy%20milk`, { method: 'PATCH', headers: h, body: '{"__proto__":{"isAdmin":true},"pinned":true}' });
    const [row] = await r.json();
    assert.equal(row.pinned, true);
    assert.equal(row.isAdmin, undefined);
    assert.equal({}.isAdmin, undefined);
    const rows = store.rows('notes');
    assert.equal(Object.getPrototypeOf(rows.find((n) => n.title === 'Buy milk')), Object.prototype);
    r = await fetch(`${base}/rest/v1/__proto__`, { headers: h });
    assert.equal(r.status, 404);
    r = await fetch(`${base}/rest/v1/constructor`, { method: 'POST', headers: h, body: '{"a":1}' });
    assert.equal(r.status, 404);
  } finally { store.stop(); }
});

test('a missing file is a first run; an unreadable one is set aside, not overwritten', async () => {
  const quiet = { warn() {}, log() {} };
  const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-localdata-'));
  createLocalData({ userDataDir: fresh, log: quiet });
  assert.deepEqual(fs.readdirSync(fresh), [], 'first run: nothing set aside');

  for (const text of ['{"userId":"u1","tables":{"notes":[{"id":"n1","title":"keep me"}', '[]', '']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-localdata-'));
    const file = path.join(dir, 'local-data.json');
    fs.writeFileSync(file, text);
    const warned = [];
    createLocalData({ userDataDir: dir, log: { warn: (...a) => warned.push(a.join(' ')), log() {} } });
    const kept = fs.readdirSync(dir);
    assert.equal(kept.length, 1, text);
    assert.match(kept[0], /^local-data\.json\.corrupt-\d+$/);
    assert.equal(fs.readFileSync(path.join(dir, kept[0]), 'utf8'), text, 'the bytes are kept as they were');
    assert.equal(warned.length, 1);
  }

  // A good file is loaded and left alone.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-localdata-'));
  fs.writeFileSync(path.join(dir, 'local-data.json'), JSON.stringify({ userId: 'u1', tables: { notes: [{ id: 'n1' }] } }));
  createLocalData({ userDataDir: dir, log: quiet });
  assert.deepEqual(fs.readdirSync(dir), ['local-data.json']);
});

test('order: nullsfirst / nullslast are honoured like PostgREST (the Done list puts undated rows last)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-'));
  const store = createLocalData({ userDataDir: dir, log: { warn() {} } });
  const base = await store.start();
  const { anonKey } = store.config();
  const h = { apikey: anonKey, 'content-type': 'application/json', prefer: 'return=representation' };
  try {
    await fetch(`${base}/rest/v1/tasks`, { method: 'POST', headers: h, body: JSON.stringify([
      { title: 'a', completed_at: '2026-12-01T10:00:00Z' }, { title: 'none', completed_at: null }, { title: 'b', completed_at: '2026-12-02T10:00:00Z' },
    ]) });
    const titles = async (order) => (await (await fetch(`${base}/rest/v1/tasks?order=${order}`, { headers: h })).json()).map((r) => r.title);
    assert.deepEqual(await titles('completed_at.desc.nullslast'), ['b', 'a', 'none']);
    assert.deepEqual(await titles('completed_at.desc'), ['none', 'b', 'a'], 'PostgREST default: desc puts nulls first');
    assert.deepEqual(await titles('completed_at.asc'), ['a', 'b', 'none']);
    assert.deepEqual(await titles('completed_at.asc.nullsfirst'), ['none', 'a', 'b']);
  } finally { store.stop(); }
});
