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
