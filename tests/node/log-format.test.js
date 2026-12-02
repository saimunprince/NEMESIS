'use strict';
// B5: one app log line format (ISO time, level, [component], message, key=value…, cid=…)
// and no key or token ever reaches a written line.
const test = require('node:test');
const assert = require('node:assert/strict');

const { createLogger, consoleLine, formatLine, formatFields, splitTag, MAX_LINE } = require('../../electron/services/log');

// Built at run time so this file itself holds no key-shaped literal for scanners.
const SECRETS = {
  gemini: 'AIza' + 'SyD3x4mPl3K3yV4lu3_abcdefghij1234',
  anthropic: 'sk-ant-' + 'api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
  openrouter: 'sk-or-' + 'v1-0123456789abcdef0123456789abcdef0123456789abcdef',
  openai: 'sk-' + 'proj-AbCdEfGhIjKlMnOpQrStUv0123456789',
  groq: 'gsk_' + 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
  jwt: 'eyJ' + 'hbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ' + 'zdWIiOiIxMjM0NTY3ODkwIiwicm9sZSI6InNlcnZpY2Vfcm9sZSJ9.' + 'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
  bearer: 'opaqueSessionToken1234567890abcdef',
};
const LINE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z (INFO |WARN |ERROR) \[[^\]]+\] /;

function assertClean(lines) {
  const all = lines.join('\n');
  for (const [name, secret] of Object.entries(SECRETS)) {
    assert.ok(!all.includes(secret), `${name} key leaked: ${all}`);
    // Not even a long piece of it.
    assert.ok(!all.includes(secret.slice(4, 24)), `${name} key fragment leaked: ${all}`);
  }
}

test('consoleLine: ISO time, level, component tag, message', () => {
  const at = new Date('2026-12-02T10:15:04.123Z');
  assert.equal(consoleLine('INFO', ['[VoiceBeta] engine ready port', 51234], at), '2026-12-02T10:15:04.123Z INFO  [VoiceBeta] engine ready port 51234');
  assert.equal(consoleLine('WARN', ['no tag here'], at), '2026-12-02T10:15:04.123Z WARN  [main] no tag here');
  assert.equal(consoleLine('ERROR', ['[UNCAUGHT EXCEPTION]', 'boom'], at), '2026-12-02T10:15:04.123Z ERROR [UNCAUGHT EXCEPTION] boom');
  assert.match(consoleLine('BOGUS', ['x']), LINE_RE);
});

test('consoleLine: Error stacks stay readable as indented continuation lines', () => {
  const line = consoleLine('ERROR', ['[Cron] failed', new Error('bad thing')]);
  const [first, ...rest] = line.split('\n');
  assert.match(first, LINE_RE);
  assert.ok(first.includes('Error: bad thing'));
  assert.ok(rest.length > 0 && rest.every((l) => l.startsWith('    ')));
});

test('formatFields: key=value pairs, quoting, cid last, capped', () => {
  assert.equal(formatFields({ cid: 'v-abc123', port: 5, name: 'two words', skip: undefined, none: null }), ' port=5 name="two words" cid=v-abc123');
  assert.equal(formatFields({ correlation_id: 'w-1' }), ' cid=w-1');
  assert.equal(formatFields(null), '');
  const long = formatFields({ v: 'x'.repeat(5000) });
  assert.ok(long.length < 400);
  const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`k${i}`, i]));
  assert.equal(formatFields(many).trim().split(' ').length, 16);
  assert.equal(formatFields({ 'bad key!': 1 }), ' bad_key_=1');
});

test('splitTag', () => {
  assert.deepEqual(splitTag('[Tasks] queued'), { tag: 'Tasks', message: 'queued' });
  assert.deepEqual(splitTag('plain'), { tag: 'main', message: 'plain' });
  assert.deepEqual(splitTag('[not a tag because of ] chars] x').tag, 'not a tag because of ');
});

test('formatLine caps very long lines', () => {
  const line = formatLine({ message: 'y'.repeat(MAX_LINE * 2) });
  assert.ok(line.length <= MAX_LINE + 1);
});

test('createLogger with a sink: structured line with cid', () => {
  const lines = [];
  const log = createLogger('VoiceBeta', { write: (level, line) => lines.push([level, line]) });
  log.info('work started', { task: 't-1', cid: 'w-9f00aa' });
  log.warn('slow');
  log.error('failed', { code: 503 });
  assert.equal(lines.length, 3);
  assert.deepEqual(lines.map(([l]) => l), ['INFO', 'WARN', 'ERROR']);
  for (const [, line] of lines) assert.match(line, LINE_RE);
  assert.ok(lines[0][1].endsWith('[VoiceBeta] work started task=t-1 cid=w-9f00aa'));
});

test('keys never reach written lines: console path (main.js) and createLogger path', () => {
  const written = [];
  // Provider keys and JWTs have a recognisable shape; an opaque session token is only caught next to "Bearer" / "token=".
  const values = Object.entries(SECRETS).filter(([name]) => name !== 'bearer').map(([, v]) => v);
  // main.js path: every console.* call becomes consoleLine(level, args).
  written.push(consoleLine('INFO', ['[Keys] saved', ...values]));
  written.push(consoleLine('WARN', [`[Http] Authorization: Bearer ${SECRETS.bearer}`]));
  written.push(consoleLine('ERROR', [new Error(`request failed key=${SECRETS.gemini} url=https://x/?key=${SECRETS.gemini}`)]));
  written.push(consoleLine('INFO', [{ headers: { 'x-api-key': SECRETS.anthropic, authorization: `Bearer ${SECRETS.openrouter}` }, token: SECRETS.jwt }]));
  written.push(consoleLine('INFO', [`[Groq] ${SECRETS.groq} and ${SECRETS.openai}`]));
  // createLogger path: secrets in the message and in field values.
  const log = createLogger('Test', { write: (_level, line) => written.push(line) });
  log.info(`using ${SECRETS.anthropic}`, { key: SECRETS.gemini, jwt: SECRETS.jwt, cid: 'v-123abc' });
  log.error('provider said no', { body: JSON.stringify({ apiKey: SECRETS.openrouter, groq: SECRETS.groq }) });
  log.warn('env', { OPENAI: SECRETS.openai, auth: `Bearer ${SECRETS.bearer}` });
  assertClean(written);
  // The placeholders show what was there.
  const all = written.join('\n');
  for (const tag of ['<google-key>', '<anthropic-key>', '<openrouter-key>', '<groq-key>', '<jwt>', '<token>']) assert.ok(all.includes(tag), `${tag} missing`);
  assert.ok(all.includes('cid=v-123abc'));
});

test('createLogger default path writes through console.* (already redacted)', () => {
  const seen = [];
  const orig = { log: console.log, warn: console.warn, error: console.error };
  console.log = (...a) => seen.push(['log', a.join(' ')]);
  console.warn = (...a) => seen.push(['warn', a.join(' ')]);
  console.error = (...a) => seen.push(['error', a.join(' ')]);
  try {
    const log = createLogger('Cron');
    log.info('ran', { job: 'daily', cid: 't-abcd' });
    log.warn(`key ${SECRETS.gemini}`);
    log.error('x', { token: SECRETS.groq });
  } finally {
    Object.assign(console, orig);
  }
  assert.deepEqual(seen.map(([m]) => m), ['log', 'warn', 'error']);
  assert.equal(seen[0][1], '[Cron] ran job=daily cid=t-abcd');
  assertClean(seen.map(([, l]) => l));
  // And the file logger formats such a line with the right tag.
  assert.match(consoleLine('INFO', [seen[0][1]]), /\[Cron\] ran job=daily cid=t-abcd$/);
});

test('logger never throws on odd input', () => {
  const circular = {}; circular.self = circular;
  assert.doesNotThrow(() => consoleLine('INFO', [circular, Symbol('s'), undefined, null, 1n]));
  const log = createLogger('X', { write: () => { throw new Error('disk'); } });
  assert.doesNotThrow(() => log.info('a', circular));
});
