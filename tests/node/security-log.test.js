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
  assert.deepEqual(JSON.parse(lines[0]), {
    ts: '2026-12-02T10:00:00.000Z', kind: 'ipc_refused', channel: 'keys:save', from: 'https://evil.example/', count: 2, ok: false,
  });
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
  const log = createSecurityLog({ dir, maxBytes: 400 });
  for (let i = 0; i < 60; i += 1) log.record('nav_blocked', { url: `https://site${i}.example/${'p'.repeat(60)}`, i });
  const files = fs.readdirSync(dir).sort();
  assert.deepEqual(files, ['security.log', 'security.log.1', 'security.log.2', 'security.log.3']);
  for (const name of files) assert.ok(fs.statSync(path.join(dir, name)).size <= 400, name);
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
