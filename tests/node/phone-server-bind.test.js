'use strict';
// E-25: the phone page is served on this PC's private LAN address only, and can be stopped.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');

const {
  createPhoneServer, lanAddresses, isPrivateIPv4, pickBindAddress, NO_LAN_ERROR,
} = require('../../electron/services/phone-server');

const v4 = (address, extra = {}) => ({ address, family: 'IPv4', internal: false, netmask: '255.255.255.0', ...extra });
const v6 = (address) => ({ address, family: 'IPv6', internal: false });
const quietLog = { log() {}, warn() {} };

test('isPrivateIPv4: only 10/8, 172.16/12 and 192.168/16', () => {
  for (const ip of ['10.0.0.1', '10.255.255.254', '172.16.0.1', '172.31.255.1', '192.168.1.20']) assert.strictEqual(isPrivateIPv4(ip), true, ip);
  for (const ip of ['172.15.0.1', '172.32.0.1', '192.169.0.1', '100.64.0.1', '8.8.8.8', '127.0.0.1', '169.254.3.4', '0.0.0.0', '10.0.0.256', 'fe80::1', '', null, 'abc']) {
    assert.strictEqual(isPrivateIPv4(ip), false, String(ip));
  }
});

test('lanAddresses: IPv4, not internal, not link-local; numeric family accepted', () => {
  const map = {
    lo: [v4('127.0.0.1', { internal: true })],
    eth: [v6('fe80::1'), v4('169.254.1.1'), v4('192.168.1.5')],
    old: [{ address: '10.1.2.3', family: 4, internal: false }],
  };
  assert.deepStrictEqual(lanAddresses(map), ['192.168.1.5', '10.1.2.3']);
  assert.deepStrictEqual(lanAddresses({}), []);
  assert.deepStrictEqual(lanAddresses({ x: null }), []);
});

test('pickBindAddress: first private address in the order the QR code uses', () => {
  const map = {
    'Ethernet 2': [v4('203.0.113.9')], // public: never
    Tailscale: [v4('100.101.1.2')], // CGNAT/VPN: never
    'Wi-Fi': [v6('fe80::2'), v4('192.168.0.17')],
    vEthernet: [v4('172.20.5.1')],
  };
  assert.strictEqual(pickBindAddress(map), '192.168.0.17');
  assert.strictEqual(lanAddresses(map).find(isPrivateIPv4), pickBindAddress(map));
});

test('pickBindAddress: null when only public / loopback / VPN addresses exist', () => {
  assert.strictEqual(pickBindAddress({ lo: [v4('127.0.0.1', { internal: true })], wan: [v4('198.51.100.4')], vpn: [v4('100.64.0.9')] }), null);
  assert.strictEqual(pickBindAddress({}), null);
});

test('start: no private address → does not start, returns a clear error', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-phone-'));
  const phone = createPhoneServer({
    phoneDir: tmp, certFile: path.join(tmp, 'cert.json'), getConfig: () => ({}), log: quietLog,
    getInterfaces: () => ({ wan: [v4('203.0.113.9')] }),
  });
  const result = await phone.start();
  assert.deepStrictEqual(result, { ok: false, error: NO_LAN_ERROR });
  assert.deepStrictEqual(phone.urls(), []);
  assert.strictEqual(phone.error(), NO_LAN_ERROR);
  assert.strictEqual(fs.existsSync(path.join(tmp, 'cert.json')), false, 'no certificate is made');
  phone.stop(); // stop before start is harmless
});

// Real listen on this PC's private address (skipped when there is none or selfsigned is missing).
const realAddress = pickBindAddress();
let hasSelfsigned = true;
try { require.resolve('selfsigned'); } catch { hasSelfsigned = false; }

test('start binds only the private address; stop closes it and open sockets', { skip: (!realAddress && 'no private LAN address on this PC') || (!hasSelfsigned && 'selfsigned not installed') }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-phone-'));
  fs.writeFileSync(path.join(tmp, 'index.html'), '<p>hi</p>');
  const phone = createPhoneServer({ phoneDir: tmp, certFile: path.join(tmp, 'cert.json'), getConfig: () => ({}), log: quietLog });
  const result = await phone.start();
  assert.strictEqual(result.ok, true, result.error);
  const url = new URL(result.url);
  assert.strictEqual(url.hostname, realAddress);
  assert.deepStrictEqual(phone.urls(), [result.url]);
  // Same address again: the running server is reused.
  assert.deepStrictEqual(await phone.start(), result);

  // Served on the LAN address...
  const agent = new https.Agent({ rejectUnauthorized: false, keepAlive: true });
  const status = await new Promise((resolve, reject) => {
    https.get({ host: realAddress, port: url.port, path: '/index.html', agent }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }).on('error', reject);
  });
  assert.strictEqual(status, 200);
  // ...but not on loopback (it is not bound to every interface).
  const loopback = await new Promise((resolve) => {
    const req = https.get({ host: '127.0.0.1', port: url.port, path: '/', rejectUnauthorized: false, timeout: 1500 }, (res) => { res.resume(); resolve('open'); });
    req.on('error', (err) => resolve(err.code));
    req.on('timeout', () => { req.destroy(); resolve('timeout'); });
  });
  assert.notStrictEqual(loopback, 'open');

  phone.stop();
  assert.deepStrictEqual(phone.urls(), []);
  agent.destroy();
  const after = await new Promise((resolve) => {
    const req = https.get({ host: realAddress, port: url.port, path: '/', rejectUnauthorized: false, timeout: 1500 }, (res) => { res.resume(); resolve('open'); });
    req.on('error', (err) => resolve(err.code));
    req.on('timeout', () => { req.destroy(); resolve('timeout'); });
  });
  assert.notStrictEqual(after, 'open');
});

test('a start right after a stop (sign-out, quick sign-in) serves the page, not the stopped start\'s result', { skip: (!realAddress && 'no private LAN address on this PC') || (!hasSelfsigned && 'selfsigned not installed') }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-phone-'));
  fs.writeFileSync(path.join(tmp, 'index.html'), '<p>hi</p>');
  const phone = createPhoneServer({ phoneDir: tmp, certFile: path.join(tmp, 'cert.json'), getConfig: () => ({}), log: quietLog });
  const first = phone.start(); // still making its certificate / listening
  phone.stop();
  const second = phone.start();
  const [a, b] = await Promise.all([first, second]);
  assert.strictEqual(a.ok, false);
  assert.match(a.error, /stopped/);
  assert.strictEqual(b.ok, true, b.error);
  assert.deepStrictEqual(phone.urls(), [b.url]);
  // Two starts of the same generation still share one server.
  phone.stop();
  const [c, d] = await Promise.all([phone.start(), phone.start()]);
  assert.strictEqual(c.ok, true, c.error);
  assert.deepStrictEqual(d, c);
  phone.stop();
});
