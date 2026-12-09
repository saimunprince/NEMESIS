'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createSecurityLog } = require('../../electron/services/security-log');

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'seclog-'));

test('record appends one JSON line with ts, kind and fields', () => {
  const dir = tempDir();
  const log = createSecurityLog({ dir, now: () => new Date('2026-12-02T10:00:00Z') });
  const entry = log.record('ipc_refused', { channel: 'keys:save', from: 'https://evil.example/', count: 2, ok: false });
  assert.equal(entry.kind, 'ipc_refused');
  const lines = fs.readFileSync(path.join(dir, 'security.log'), 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  const { prev, hash, ...rest } = JSON.parse(lines[0]);
  assert.deepEqual(rest, {
    ts: '2026-12-02T10:00:00.000Z', kind: 'ipc_refused', channel: 'keys:save', from: 'https://evil.example/', count: 2, ok: false,
  });
  assert.equal(prev, '0'.repeat(64), 'the first entry of a new log links to the genesis value');
  assert.match(hash, /^[0-9a-f]{64}$/);
});

test('creates the folder when missing', () => {
  const dir = path.join(tempDir(), 'logs', 'deeper');
  const log = createSecurityLog({ dir });
  assert.ok(log.record('sign_in', { method: 'google' }));
  assert.equal(log.recent(5).length, 1);
});

test('secrets are redacted and long values capped', () => {
  const dir = tempDir();
  const log = createSecurityLog({ dir });
  log.record('key_saved', {
    provider: 'openai',
    detail: 'saved sk-proj-abcdefghijklmnopqrstuvwxyz0123456789 ok',
    url: 'https://x.example/?api_key=SECRETVALUE123',
    nested: { token: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc' },
    long: 'a'.repeat(5000),
  });
  const raw = fs.readFileSync(path.join(dir, 'security.log'), 'utf8');
  assert.ok(!raw.includes('sk-proj-abcdefghij'), raw);
  assert.ok(!raw.includes('SECRETVALUE123'), raw);
  assert.ok(!raw.includes('eyJhbGciOiJIUzI1NiJ9'), raw);
  const [entry] = log.recent(1);
  assert.match(entry.detail, /<openai-key>/);
  assert.ok(entry.long.length <= 501);
});

test('a custom redact is used; ts/kind cannot be overridden; correlation id kept as cid', () => {
  const dir = tempDir();
  const log = createSecurityLog({ dir, redact: (t) => t.replace(/hunter2/g, '<pw>') });
  const entry = log.record('approval', { ts: 'fake', kind: 'fake', summary: 'pw hunter2', correlationId: 'abc-1' });
  assert.notEqual(entry.ts, 'fake');
  assert.equal(entry.kind, 'approval');
  assert.equal(entry.summary, 'pw <pw>');
  assert.equal(entry.cid, 'abc-1');
});

test('unknown kind is still written, marked', () => {
  const log = createSecurityLog({ dir: tempDir() });
  const entry = log.record('weird_kind', {});
  assert.equal(entry.kind, 'weird_kind');
  assert.equal(entry.unknownKind, true);
});

test('rotates at the size limit and keeps only 3 old files', () => {
  const dir = tempDir();
  const log = createSecurityLog({ dir, maxBytes: 800 }); // lines carry prev + hash (~150 chars)
  for (let i = 0; i < 60; i += 1) log.record('nav_blocked', { url: `https://site${i}.example/${'p'.repeat(60)}`, i });
  const files = fs.readdirSync(dir).sort();
  assert.deepEqual(files, ['security.log', 'security.log.1', 'security.log.2', 'security.log.3']);
  for (const name of files) assert.ok(fs.statSync(path.join(dir, name)).size <= 800, name);
  const last = log.recent(3);
  assert.deepEqual(last.map((e) => e.i), [57, 58, 59]);
  // recent() reaches back into old files when the current one is short.
  const many = log.recent(8);
  assert.deepEqual(many.map((e) => e.i), [52, 53, 54, 55, 56, 57, 58, 59]);
});

test('never throws: bad dir, broken redact, circular fields, bad input', () => {
  const file = path.join(tempDir(), 'a-file');
  fs.writeFileSync(file, 'x');
  const blocked = createSecurityLog({ dir: path.join(file, 'sub') }); // parent is a file
  assert.doesNotThrow(() => blocked.record('tool_denied', { tool: 'Bash' }));
  assert.equal(blocked.record('tool_denied', { tool: 'Bash' }), null);
  assert.deepEqual(blocked.recent(5), []);

  const log = createSecurityLog({ dir: tempDir(), redact: () => { throw new Error('boom'); } });
  const circular = {}; circular.self = circular;
  assert.doesNotThrow(() => log.record('command_blocked', { circular, fn: () => 1, nil: null }));
  assert.doesNotThrow(() => log.record(undefined, 'not an object'));
  assert.doesNotThrow(() => log.recent('abc'));
  const entries = log.recent(10);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].circular, '[redaction failed]');
  assert.equal(entries[0].fn, undefined);
});

test('recent skips torn lines and returns [] for an empty log', () => {
  const dir = tempDir();
  const log = createSecurityLog({ dir });
  assert.deepEqual(log.recent(5), []);
  log.record('sign_out', {});
  fs.appendFileSync(path.join(dir, 'security.log'), '{"torn":\n');
  log.record('skill_saved', { name: 'x' });
  assert.deepEqual(log.recent(5).map((e) => e.kind), ['sign_out', 'skill_saved']);
});

// ── Tamper-evident chain (P4, ported from red-hawk core/risk_gate.py) ──────

const { recordRisk, resetDefaultLog, GENESIS } = require('../../electron/services/security-log');
const logFile = (dir, name = 'security.log') => path.join(dir, name);
const rewrite = (dir, fn, name) => {
  const lines = fs.readFileSync(logFile(dir, name), 'utf8').split('\n').filter(Boolean);
  fs.writeFileSync(logFile(dir, name), `${fn(lines).join('\n')}\n`);
};

test('chain: a clean log verifies; recent() hides prev/hash', () => {
  const dir = tempDir();
  const log = createSecurityLog({ dir });
  for (let i = 0; i < 5; i += 1) log.record('approval', { i });
  assert.deepEqual(log.verify(), { ok: true, intact: true, entries: 5, chained: 5, legacy: 0 });
  const [first] = log.recent(1);
  assert.equal(first.prev, undefined);
  assert.equal(first.hash, undefined);
  // An empty log is intact too.
  assert.deepEqual(createSecurityLog({ dir: tempDir() }).verify(), { ok: true, intact: true, entries: 0, chained: 0, legacy: 0 });
});

test('chain: editing an entry breaks it at that entry', () => {
  const dir = tempDir();
  const log = createSecurityLog({ dir, now: () => new Date('2026-12-09T08:00:00Z') });
  for (let i = 0; i < 4; i += 1) log.record('tool_denied', { tool: `t${i}` });
  rewrite(dir, (lines) => { lines[2] = lines[2].replace('"t2"', '"t9"'); return lines; });
  const r = log.verify();
  assert.equal(r.intact, false);
  assert.equal(r.brokenAt, 3);
  assert.equal(r.reason, 'edited');
  assert.equal(r.ts, '2026-12-09T08:00:00.000Z');
});

test('chain: a removed or reordered entry breaks it at the next one', () => {
  const dir = tempDir();
  const log = createSecurityLog({ dir });
  for (let i = 0; i < 4; i += 1) log.record('approval', { i });
  rewrite(dir, (lines) => lines.filter((_, i) => i !== 1));
  let r = log.verify();
  assert.equal(r.intact, false);
  assert.equal(r.brokenAt, 2);
  assert.equal(r.reason, 'missing_or_reordered');

  const dir2 = tempDir();
  const log2 = createSecurityLog({ dir: dir2 });
  for (let i = 0; i < 3; i += 1) log2.record('approval', { i });
  rewrite(dir2, (lines) => [lines[0], lines[2], lines[1]]);
  r = log2.verify();
  assert.equal(r.intact, false);
  assert.equal(r.brokenAt, 2);
});

test('chain: a forged line without a hash after the chain began is caught', () => {
  const dir = tempDir();
  const log = createSecurityLog({ dir });
  log.record('approval', { i: 1 });
  fs.appendFileSync(logFile(dir), '{"ts":"2026-01-01T00:00:00.000Z","kind":"approval","i":2}\n');
  log.record('approval', { i: 3 });
  const r = log.verify();
  assert.equal(r.intact, false);
  assert.equal(r.brokenAt, 2);
  assert.equal(r.reason, 'unchained');
});

test('chain: entries cut off the end are caught while the app runs', () => {
  const dir = tempDir();
  const log = createSecurityLog({ dir });
  for (let i = 0; i < 3; i += 1) log.record('approval', { i });
  rewrite(dir, (lines) => lines.slice(0, 2));
  const r = log.verify();
  assert.equal(r.intact, false);
  assert.equal(r.reason, 'cut_at_end');
  assert.equal(r.brokenAt, 3);
});

test('chain: old entries from before the chain stay readable and are anchored, nothing is lost', () => {
  const dir = tempDir();
  const old = [
    '{"ts":"2026-12-01T10:00:00.000Z","kind":"ipc_refused","channel":"keys:save"}',
    '{"ts":"2026-12-01T11:00:00.000Z","kind":"nav_blocked","url":"https://x.example/"}',
  ];
  fs.writeFileSync(logFile(dir), `${old.join('\n')}\n`);
  const log = createSecurityLog({ dir });
  log.record('approval', { i: 1 });
  log.record('approval', { i: 2 });
  assert.deepEqual(log.recent(10).map((e) => e.kind), ['ipc_refused', 'nav_blocked', 'approval', 'approval']);
  assert.deepEqual(log.verify(), { ok: true, intact: true, entries: 4, chained: 2, legacy: 2 });
  // The first chained entry links to the last old line, so that line is covered.
  const third = JSON.parse(fs.readFileSync(logFile(dir), 'utf8').split('\n')[2]);
  assert.notEqual(third.prev, GENESIS);
  rewrite(dir, (lines) => { lines[1] = lines[1].replace('x.example', 'y.example'); return lines; });
  assert.equal(log.verify().intact, false);
});

test('chain: survives rotation and a restart (new process reads the end from disk)', () => {
  const dir = tempDir();
  const log = createSecurityLog({ dir, maxBytes: 800 });
  for (let i = 0; i < 12; i += 1) log.record('nav_blocked', { i });
  assert.ok(fs.existsSync(logFile(dir, 'security.log.1')));
  assert.equal(log.verify().intact, true);
  const again = createSecurityLog({ dir, maxBytes: 800 });
  for (let i = 12; i < 40; i += 1) again.record('nav_blocked', { i });
  // The oldest files were dropped by rotation: the oldest kept entry starts the check.
  const r = again.verify();
  assert.equal(r.intact, true, JSON.stringify(r));
  assert.ok(r.entries < 40);
  // Deleting a middle rotated file breaks the chain.
  fs.rmSync(logFile(dir, 'security.log.2'));
  assert.equal(again.verify().intact, false);
});

test('chain: callers cannot forge prev/hash through fields', () => {
  const dir = tempDir();
  const log = createSecurityLog({ dir });
  log.record('approval', { prev: 'x', hash: 'y'.repeat(64) });
  const line = fs.readFileSync(logFile(dir), 'utf8').trim();
  assert.equal((line.match(/"hash"/g) || []).length, 1);
  assert.equal(log.verify().intact, true);
});

test('recordRisk writes a risky_action to the default log; no-op without one', () => {
  resetDefaultLog();
  assert.equal(recordRisk('computer', { what: 'task' }), null);
  const dir = tempDir();
  const log = createSecurityLog({ dir });
  const entry = recordRisk('routine', { id: 'r-abc123', outcome: 'ok', area: 'spoofed' });
  assert.equal(entry.kind, 'risky_action');
  assert.equal(entry.area, 'routine');
  assert.equal(log.recent(1)[0].id, 'r-abc123');
  assert.equal(log.verify().intact, true);
  resetDefaultLog();
});
