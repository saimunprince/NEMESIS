'use strict';
// The local page server: the interface is /next/index.html and its files; nothing else is a page.
// Run: node --test tests/node/static-server-pages.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const { createStaticHandler } = require('../../electron/services/static-server');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-pages-'));
const dist = path.join(dir, 'dist');
fs.mkdirSync(path.join(dist, 'next', 'assets'), { recursive: true });
fs.writeFileSync(path.join(dist, 'next', 'index.html'), '<html>next</html>');
fs.writeFileSync(path.join(dist, 'next', 'assets', 'app.js'), 'console.log(1)');
fs.writeFileSync(path.join(dist, 'next', 'assets', 'maplibre-gl-worker-x.mjs'), 'export {}');

let server;
let base;
test.before(async () => {
  server = http.createServer(createStaticHandler({ distPath: dist }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => {
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function get(url) {
  return new Promise((resolve, reject) => {
    http.get(`${base}${url}`, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });
}

test('the interface and its files are served; the page itself is never cached for good', async () => {
  for (const url of ['/next/index.html', '/next/index.html?mode=gesture', '/next/index.html?mode=info&panelId=a']) {
    const page = await get(url);
    assert.equal(page.status, 200, url);
    assert.equal(page.body, '<html>next</html>');
    assert.match(page.headers['content-type'], /text\/html/);
    assert.doesNotMatch(String(page.headers['cache-control'] || ''), /immutable/);
  }
  const script = await get('/next/assets/app.js');
  assert.equal(script.status, 200);
  assert.equal(script.body, 'console.log(1)');
});

test('an address that names no file is 404, not some other page', async () => {
  for (const url of ['/', '/index.html', '/next/', '/next', '/settings', '/next/assets/missing.js', '/assets/index-old.js']) {
    const res = await get(url);
    assert.equal(res.status, 404, url);
    assert.doesNotMatch(res.body, /<html/i, url);
  }
});

test('the server stays up after the misses', async () => {
  assert.equal((await get('/next/index.html')).status, 200);
});

test('a module script (.mjs, the map worker) is served as JavaScript, so the browser runs it', async () => {
  const worker = await get('/next/assets/maplibre-gl-worker-x.mjs');
  assert.equal(worker.status, 200);
  assert.match(worker.headers['content-type'], /javascript/);
});
