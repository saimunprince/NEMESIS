'use strict';
// Clean-room black-box tests for electron/services/static-server.js (docs/cleanroom/services-b.md, section 5).
// A real http server on 127.0.0.1 over a temp "dist" folder; raw request paths so nothing is normalised.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createStaticHandler } = require('../../electron/services/static-server');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-sb-static-'));
const dist = path.join(root, 'dist');
fs.mkdirSync(path.join(dist, 'next', 'assets'), { recursive: true });
fs.writeFileSync(path.join(dist, 'next', 'index.html'), '<!doctype html><title>x</title>');
fs.writeFileSync(path.join(dist, 'next', 'assets', 'app.js'), 'console.log(1)');
fs.writeFileSync(path.join(dist, 'next', 'my file.css'), 'body{}');
fs.writeFileSync(path.join(dist, 'next', 'worker.mjs'), 'export {}');
fs.writeFileSync(path.join(dist, 'next', 'model.wasm'), Buffer.from([0, 97, 115, 109]));
fs.writeFileSync(path.join(dist, 'next', 'hand.task'), 'task');
fs.writeFileSync(path.join(dist, 'next', 'data.bin'), 'bin');
fs.writeFileSync(path.join(dist, 'next', 'clip.mp3'), Buffer.alloc(100, 7));
fs.writeFileSync(path.join(dist, 'next', 'big.json'), Buffer.alloc(50, 0x20));
fs.writeFileSync(path.join(root, 'secret.txt'), 'top secret');

let server;
let port;
test.before(async () => {
  server = http.createServer(createStaticHandler({ distPath: dist }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
});
test.after(() => {
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
});

function get(rawPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: rawPath, method: 'GET', headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('a page file: 200, its type, a weak validator, no-cache and its length; a matching validator is 304', async () => {
  const r = await get('/next/index.html');
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-type'], 'text/html');
  assert.equal(r.headers['cache-control'], 'no-cache');
  assert.match(r.headers.etag, /^W\/"[0-9a-f]+-[0-9a-f]+"$/);
  const size = fs.statSync(path.join(dist, 'next', 'index.html')).size;
  assert.ok(r.headers.etag.startsWith(`W/"${size.toString(16)}-`));
  assert.equal(Number(r.headers['content-length']), size);
  assert.equal(r.body.toString(), '<!doctype html><title>x</title>');

  const again = await get('/next/index.html', { 'if-none-match': r.headers.etag });
  assert.equal(again.status, 304);
  assert.equal(again.body.length, 0);
  assert.equal(again.headers.etag, r.headers.etag);
  assert.equal(again.headers['cache-control'], 'no-cache');

  const other = await get('/next/index.html', { 'if-none-match': 'W/"0-0"' });
  assert.equal(other.status, 200);
});

test('content types by extension, with a query cut off and %20 decoded', async () => {
  const cases = [
    ['/next/assets/app.js?v=3', 'application/javascript'],
    ['/next/worker.mjs', 'application/javascript'],
    ['/next/my%20file.css', 'text/css'],
    ['/next/model.wasm', 'application/wasm'],
    ['/next/hand.task', 'application/octet-stream'],
    ['/next/data.bin', 'application/octet-stream'],
    ['/next/big.json', 'application/json'],
  ];
  for (const [p, type] of cases) {
    const r = await get(p);
    assert.equal(r.status, 200, p);
    assert.equal(r.headers['content-type'], type, p);
  }
});

test('nothing outside the folder is served: encoded traversal is 403', async () => {
  for (const p of ['/%2e%2e/secret.txt', '/next/..%2f..%2fsecret.txt', '/next/%2e%2e/%2e%2e/secret.txt']) {
    const r = await get(p);
    assert.equal(r.status, 403, p);
    assert.equal(r.body.toString(), 'Forbidden');
  }
});

test('a missing file and a folder are 404 Not Found (no fallback page); a bad escape still works', async () => {
  for (const p of ['/next/nope.html', '/', '/next', '/next/assets/']) {
    const r = await get(p);
    assert.equal(r.status, 404, p);
    assert.equal(r.body.toString(), 'Not Found');
  }
  const bad = await get('/next/%E0%A4%A.html');
  assert.equal(bad.status, 404);
});

test('media without a Range: 200, its length and Accept-Ranges', async () => {
  const r = await get('/next/clip.mp3');
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-type'], 'audio/mpeg');
  assert.equal(r.headers['accept-ranges'], 'bytes');
  assert.equal(Number(r.headers['content-length']), 100);
  assert.equal(r.headers.etag, undefined, 'media gets no validator');
  assert.equal(r.body.length, 100);
});

test('media ranges: a valid one is 206 with the bytes; open-ended; bad or past-the-end ones are 416', async () => {
  const r = await get('/next/clip.mp3', { range: 'bytes=10-19' });
  assert.equal(r.status, 206);
  assert.equal(r.headers['content-range'], 'bytes 10-19/100');
  assert.equal(r.headers['accept-ranges'], 'bytes');
  assert.equal(Number(r.headers['content-length']), 10);
  assert.equal(r.headers['content-type'], 'audio/mpeg');
  assert.equal(r.body.length, 10);

  const open = await get('/next/clip.mp3', { range: 'bytes=95-' });
  assert.equal(open.status, 206);
  assert.equal(open.headers['content-range'], 'bytes 95-99/100');

  for (const bad of ['bytes=abc-', 'bytes=5-2', 'bytes=-50', 'bytes=100-', 'bytes=0-100', 'items=0-1']) {
    const x = await get('/next/clip.mp3', { range: bad });
    assert.equal(x.status, 416, bad);
    assert.equal(x.headers['content-range'], 'bytes */100', bad);
    assert.equal(x.body.length, 0);
  }
});

test('a Range header on a non-media file is ignored (whole file, 200)', async () => {
  const r = await get('/next/big.json', { range: 'bytes=0-4' });
  assert.equal(r.status, 200);
  assert.equal(r.body.length, 50);
  assert.equal(r.headers['content-range'], undefined);
});
