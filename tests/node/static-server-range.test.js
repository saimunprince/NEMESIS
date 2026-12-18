'use strict';
// Range requests of the packaged app's page server (electron/services/static-server.js): a
// malformed or unsatisfiable Range is a 416, never an exception out of the request handler.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createStaticHandler } = require('../../electron/services/static-server');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-static-'));
const dist = path.join(dir, 'dist');
const media = path.join(dir, 'videos');
fs.mkdirSync(dist);
fs.mkdirSync(media);
fs.writeFileSync(path.join(dist, 'index.html'), '<html></html>');
fs.writeFileSync(path.join(media, 'clip.mp4'), '0123456789');

let server;
let base;
test.before(async () => {
  server = http.createServer(createStaticHandler({ distPath: dist, getMediaDir: () => media }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => {
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function get(range) {
  return new Promise((resolve, reject) => {
    http.get(`${base}/videos/clip.mp4`, { headers: range === undefined ? {} : { Range: range } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });
}

test('a valid range is served as 206 with the asked bytes', async () => {
  const part = await get('bytes=2-5');
  assert.equal(part.status, 206);
  assert.equal(part.headers['content-range'], 'bytes 2-5/10');
  assert.equal(part.body, '2345');
  const open = await get('bytes=7-');
  assert.equal(open.status, 206);
  assert.equal(open.headers['content-range'], 'bytes 7-9/10');
  assert.equal(open.body, '789');
  const whole = await get(undefined);
  assert.equal(whole.status, 200);
  assert.equal(whole.body, '0123456789');
});

test('a malformed or unsatisfiable range is 416 with the size, and the server stays up', async () => {
  for (const range of ['bytes=abc-', 'bytes=5-2', 'bytes=10-', 'bytes=50-60', 'bytes=0-10', 'bytes=-3', 'bytes=1-x', 'bytes=', 'items=0-1', 'bytes=0-1,3-4', 'bytes=99999999999999999999-']) {
    const res = await get(range);
    assert.equal(res.status, 416, range);
    assert.equal(res.headers['content-range'], 'bytes */10', range);
  }
  assert.equal((await get('bytes=0-0')).body, '0');
});

test('a media file that cannot be read after the stat ends that response, and the server stays up', { timeout: 5000, skip: (process.platform === 'win32' && 'chmod 000 does not lock a file on Windows') || (process.getuid?.() === 0 && 'root reads any file') }, async () => {
  const locked = path.join(media, 'locked.mp4');
  fs.writeFileSync(locked, '0123456789');
  fs.chmodSync(locked, 0o000);
  const fetchLocked = (range) => new Promise((resolve) => {
    const req = http.get(`${base}/videos/locked.mp4`, { headers: range ? { Range: range } : {} }, (res) => {
      res.resume();
      res.on('end', () => resolve('ended'));
      res.on('error', () => resolve('destroyed'));
      res.on('aborted', () => resolve('destroyed'));
    });
    req.on('error', () => resolve('destroyed'));
  });
  const origError = console.error;
  console.error = () => {};
  try {
    for (const range of [undefined, 'bytes=0-3']) assert.equal(await fetchLocked(range), 'destroyed', String(range));
  } finally {
    console.error = origError;
    fs.chmodSync(locked, 0o600);
  }
  assert.equal((await get('bytes=0-0')).body, '0');
});
