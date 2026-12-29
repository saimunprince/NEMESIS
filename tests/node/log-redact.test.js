'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { redact } = require('../../electron/services/log-redact');

const leaks = (out, secret) => out.includes(secret);

test('provider keys are removed', () => {
  const cases = [
    'AIzaSyD3x4mpl3K3yV4lu3Abcdefghijklmno12',
    'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_xyz',
    'sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
    'sk-AbCdEfGhIjKlMnOpQrStUv0123',
    'sk-or-v1-0123456789abcdef0123456789abcdef0123456789abcdef',
    'gsk_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
    'sb_secret_AbCdEfGhIjKlMnOp_0123456789',
  ];
  for (const secret of cases) {
    const out = redact(`[Main] using key ${secret} now`);
    assert.ok(!leaks(out, secret), `${secret} leaked: ${out}`);
    assert.match(out, /^\[Main\] using key <[\w-]+> now$/);
  }
});

test('JWTs (Supabase access and service-role) are removed', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIiwiaXNzIjoic3VwYWJhc2UifQ.c2lnbmF0dXJlX3BhcnRfMTIzNDU2Nzg5MA';
  const out = redact(`token ${jwt} end`);
  assert.ok(!leaks(out, jwt));
  assert.ok(!out.includes('c2lnbmF0dXJl'));
  assert.equal(out, 'token <jwt> end');
});

test('Bearer tokens are removed', () => {
  assert.equal(redact('Authorization: Bearer abcdef0123456789.xyz'), 'Authorization: Bearer <token>');
  assert.ok(!redact('bearer opaqueTokenValue123').includes('opaqueTokenValue123'));
});

test('generic key= / token= query params are removed', () => {
  const out = redact('GET https://x.example/api?key=abc123secretvalue&q=weather&access_token=zzz999yyy');
  assert.ok(!out.includes('abc123secretvalue'));
  assert.ok(!out.includes('zzz999yyy'));
  assert.ok(out.includes('q=weather'));
  const json = redact('{"apiKey":"plainsecret1234","name":"Jarvis"}');
  assert.ok(!json.includes('plainsecret1234'));
  assert.ok(json.includes('"name":"Jarvis"'));
  assert.ok(!redact('password: hunter2hunter2').includes('hunter2hunter2'));
});

test('ordinary log lines are left alone', () => {
  const lines = [
    '[Main] window ready in 412 ms',
    '[IPC] auth-save failed: disk full',
    '[Main][net] GET mainFrame http://127.0.0.1:47821/index.html',
    'keys: gemini=true openrouter=false',
  ];
  for (const l of lines) assert.equal(redact(l), l);
});

test('never throws on odd input', () => {
  assert.equal(redact(undefined), 'undefined');
  assert.equal(redact(42), '42');
  assert.equal(typeof redact({ toString() { throw new Error('x'); } }), 'string');
});

// ── SEC-15, the log side (29 Dec 2026): a PIN or one-time code that is named in a line ──────────
test('a named PIN, passcode or one-time code is removed from a log line, the words around it stay', () => {
  const cases = [
    ['[FaceLock] verify failed pin=482913 purpose=unlock', '482913', '[FaceLock] verify failed pin=<redacted> purpose=unlock'],
    ['[IPC] identity:pin-set failed: {"pin":"482913","ticket":"x"}', '482913', null],
    ['[Voice] heard: my PIN is 4821', '4821', '[Voice] heard: my PIN is <redacted>'],
    ['[Browser] otp 55 12 00 typed into the page', '55 12 00', '[Browser] otp <redacted> typed into the page'],
    ['passcode: 9911', '9911', 'passcode: <redacted>'],
    ['Verification code: 889900.', '889900', 'Verification code: <redacted>.'],
    ['one-time password 73 91 04', '73 91 04', 'one-time password <redacted>'],
    ['security code 123', '123', 'security code <redacted>'],
    ['otp_code=551200&next=/home', '551200', 'otp_code=<redacted>&next=/home'],
  ];
  for (const [line, secret, want] of cases) {
    const out = redact(line);
    assert.ok(!leaks(out, secret), `${secret} leaked: ${out}`);
    if (want) assert.equal(out, want);
  }
});

test('numbers that are not a PIN stay readable: ports, sizes, board pins, counts', () => {
  for (const line of [
    '[Cockpit] link on 127.0.0.1:47931', 'pinLength: 6', 'PIN length 6, 5 tries left', 'GPIO pin 13 high', '[Boards] pin 2 = 1023',
    'pinned 2024 items', 'spin 3000 rpm', 'Timeout after 30 s on port 4512', 'status code 404', 'exit code 3221225477', 'zip code 90210',
  ]) assert.equal(redact(line), line);
});

test('the security log and Problems use the same rule (one file: mask-rules.json)', () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-pin-log-'));
  try {
    const { createSecurityLog } = require('../../electron/services/security-log');
    const log = createSecurityLog({ dir, asDefault: false });
    log.record('risky_action', { what: 'browser_fill', note: 'typed otp 482913 into the bank page', pin: 'PIN: 7391' });
    const text = fs.readFileSync(path.join(dir, 'security.log'), 'utf8');
    assert.equal(/482913|7391/.test(text), false);
    assert.match(text, /typed otp <redacted> into the bank page/);
    const { createProblems } = require('../../electron/services/problems');
    const p = createProblems({ dir, now: () => Date.UTC(2026, 11, 29, 9) });
    p.record({ kind: 'error', source: 'main', title: 'Unlock failed for pin=482913', detail: 'args: {"pin":"482913"}' });
    assert.equal(JSON.stringify(p.items()).includes('482913'), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
