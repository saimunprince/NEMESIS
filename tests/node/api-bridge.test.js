'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { createApiBridge, checkCaller } = require('../../electron/services/api-bridge');

const P = 47821;
const req = (headers) => ({ headers, socket: { localPort: P } });

test('checkCaller: own Host, with own Origin; with no Origin only with the bridge token (QA-SEC-11)', () => {
  const tok = 'c'.repeat(48);
  assert.equal(checkCaller(req({ host: `127.0.0.1:${P}` })).ok, false);
  assert.equal(checkCaller(req({ host: `localhost:${P}` })).ok, false);
  assert.equal(checkCaller(req({ host: `127.0.0.1:${P}`, 'x-jarvis-bridge': tok }), P, tok).ok, true);
  assert.equal(checkCaller(req({ host: `localhost:${P}`, 'x-jarvis-bridge': tok }), P, tok).ok, true);
  assert.equal(checkCaller(req({ host: `127.0.0.1:${P}`, 'x-jarvis-bridge': 'd'.repeat(48) }), P, tok).ok, false);
  assert.equal(checkCaller(req({ host: `127.0.0.1:${P}`, 'x-jarvis-bridge': '' }), P, '').ok, false);
  const r = checkCaller(req({ host: `127.0.0.1:${P}`, origin: `http://127.0.0.1:${P}` }));
  assert.deepEqual(r, { ok: true, allowOrigin: `http://127.0.0.1:${P}` });
});

test('checkCaller: DNS rebinding / foreign Host refused', () => {
  for (const host of ['evil.com', `evil.com:${P}`, `127.0.0.1:${P + 1}`, `127.0.0.1`, `127.0.0.1:${P}.evil.com`, '']) {
    assert.equal(checkCaller(req({ host })).ok, false, host);
  }
});

test('checkCaller: foreign Origin refused', () => {
  for (const origin of ['https://evil.com', `http://127.0.0.1:${P + 1}`, `https://127.0.0.1:${P}`, 'http://localhost']) {
    assert.equal(checkCaller(req({ host: `127.0.0.1:${P}`, origin })).ok, false, origin);
  }
});

test('checkCaller: "null" Origin only with our own Referer (the jarvis.local redirect)', () => {
  assert.equal(checkCaller(req({ host: `127.0.0.1:${P}`, origin: 'null', referer: `http://127.0.0.1:${P}/` })).ok, true);
  assert.equal(checkCaller(req({ host: `127.0.0.1:${P}`, origin: 'null' })).ok, false);
  assert.equal(checkCaller(req({ host: `127.0.0.1:${P}`, origin: 'null', referer: 'https://evil.com/' })).ok, false);
});

function serve() {
  const inserted = [];
  const account = { publicConfig: () => null, token: async () => 'jwt' };
  const bridge = createApiBridge({ account, appVersion: '1.0.0', billing: null, log: { warn() {} } });
  const server = http.createServer((q, s) => { if (!bridge(q, s)) { s.writeHead(404); s.end(); } });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, inserted })));
}
function call(port, { method = 'POST', path = '/__api/submit-feedback', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}

test('HTTP: no ACAO *, foreign origin 403, own origin answered', async () => {
  const { server, port } = await serve();
  try {
    const evil = await call(port, { headers: { origin: 'https://evil.com', 'content-type': 'application/json' }, body: '{"rating":5}' });
    assert.equal(evil.status, 403);
    assert.equal(evil.headers['access-control-allow-origin'], undefined);
    const rebind = await call(port, { headers: { host: `attacker.example:${port}` }, body: '{"rating":5}' });
    assert.equal(rebind.status, 403);
    const pre = await call(port, { method: 'OPTIONS', headers: { origin: 'https://evil.com' } });
    assert.equal(pre.status, 403);
    const own = await call(port, { headers: { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' }, body: '{"rating":5}' });
    assert.notEqual(own.status, 403); // reaches the route (502 here: no server configured)
    assert.equal(own.headers['access-control-allow-origin'], `http://127.0.0.1:${port}`);
    const ownPre = await call(port, { method: 'OPTIONS', headers: { origin: `http://127.0.0.1:${port}` } });
    assert.equal(ownPre.status, 204);
    const other = await call(port, { method: 'GET', path: '/index.html' });
    assert.equal(other.status, 404); // not ours: falls through to the page server
  } finally { server.close(); }
});

test('Origin null with the bridge token set by main is accepted; a wrong token is not', () => {
  const { checkCaller } = require('../../electron/services/api-bridge');
  const req = (h) => ({ socket: { localPort: 5000 }, headers: { host: '127.0.0.1:5000', origin: 'null', ...h } });
  const tok = 'a'.repeat(48);
  assert.equal(checkCaller(req({ 'x-jarvis-bridge': tok }), 5000, tok).ok, true);
  assert.equal(checkCaller(req({ 'x-jarvis-bridge': 'b'.repeat(48) }), 5000, tok).ok, false);
  assert.equal(checkCaller(req({}), 5000, tok).ok, false);
  assert.equal(checkCaller(req({ 'x-jarvis-bridge': '' }), 5000, '').ok, false);
});
