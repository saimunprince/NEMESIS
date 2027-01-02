'use strict';
/**
 * The phone page, served by this PC to phones on the same Wi-Fi.
 *
 * A phone only lets a web page use the microphone over HTTPS, so the page is served with a
 * certificate this PC makes for itself. The phone shows a warning the first time ("not private");
 * after the user accepts it once, the page works like any other. The certificate is kept, so the
 * warning does not come back every day.
 *
 * Only the page's own files are served (phone/ and its config). No data of the user is here:
 * the phone signs in to the account itself and talks to the PC over the account's channel.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { writeAtomic } = require('./atomic-write');
const https = require('https');

// The first free one is used; phones open whatever address the QR code shows.
const PORTS = [47899, 47909, 47919, 47929];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.woff2': 'font/woff2' };
// sw.js: the notification worker ("Hear from Jarvis"); without it the page's push setup fails here.
// vendor/: the account service's client, pinned and kept with the page (remediation D01).
const FILES = new Set(['index.html', 'app.js', 'style.css', 'manifest.json', 'logo.png', 'emblem.png', 'sw.js', 'orbitron-700.woff2', 'vendor/supabase-js-2.120.1.umd.js']);

/** This PC's addresses on the local network (IPv4, not loopback). `interfaces` is for tests. */
function lanAddresses(interfaces = os.networkInterfaces()) {
  const found = [];
  for (const list of Object.values(interfaces || {})) {
    for (const item of list || []) {
      const v4 = item && (item.family === 'IPv4' || item.family === 4);
      if (v4 && !item.internal && typeof item.address === 'string' && !item.address.startsWith('169.254.')) found.push(item.address);
    }
  }
  return found;
}

/** A home / office network address: 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16. */
function isPrivateIPv4(address) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(address || ''));
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number);
  if ([a, b, c, d].some((n) => n > 255)) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/**
 * The one address the page is served on: the first private LAN address, in the same order the
 * QR code has always used (lanAddresses()[0]). A public address, a VPN's 100.x range, or nothing
 * at all gives null, and the page is not served.
 */
function pickBindAddress(interfaces = os.networkInterfaces()) {
  return lanAddresses(interfaces).find(isPrivateIPv4) || null;
}

const NO_LAN_ERROR = 'This PC is not on a home or office Wi-Fi network (no private network address), so the phone page is not served.';

/** True when the certificate can be read and is good for at least one more day. */
function stillValid(pem, now = Date.now()) {
  try { return Date.parse(new (require('crypto').X509Certificate)(pem).validTo) - now > 24 * 60 * 60 * 1000; } catch { return false; }
}

function createPhoneServer({ phoneDir, certFile, keyVault = null, getConfig, log = console, getInterfaces = () => os.networkInterfaces() }) {
  let server = null;
  let port = 0;
  let host = '';
  let starting = null;
  let startingGeneration = -1; // the generation `starting` belongs to
  let lastError = '';
  const sockets = new Set();
  let generation = 0; // bumped by stop(), so a start still in flight does not come back to life

  /** True when the key is the certificate's own (a key from another certificate would only fail later, at listen). */
  function pairs(cert, key) {
    try { const c = require('crypto'); return new c.X509Certificate(cert).checkPrivateKey(c.createPrivateKey(key)); } catch { return false; }
  }

  // Round 4 (R4-DATA-1): the private key is kept by `keyVault` (the OS secure store, in a file of
  // its own) and the certificate file holds only what is public. A file from before, with the key
  // in the clear, keeps working: the same key is moved to the vault and then taken out of the
  // file, so the phone does not have to trust a new certificate. Where the vault cannot keep it
  // (no secure store on this system) the file stays as it was, owner-only.
  async function certificate(addresses) {
    let saved = null;
    try { saved = JSON.parse(fs.readFileSync(certFile, 'utf8')); } catch { /* make one */ }
    const plainKey = typeof saved?.key === 'string' && saved.key ? saved.key : '';
    let key = plainKey;
    if (!key && keyVault) { try { key = keyVault.read() || ''; } catch { key = ''; } }
    // A saved certificate is reused while it still names every address this PC has now,
    // can be read, has at least a day left (the self-check reports it otherwise) and has its key.
    if (saved?.cert && key && addresses.every((ip) => (saved.addresses || []).includes(ip)) && stillValid(saved.cert) && pairs(saved.cert, key)) {
      if (plainKey && keyVault && await sealed(plainKey)) {
        try { writeAtomic(certFile, JSON.stringify({ cert: saved.cert, addresses: saved.addresses }), { mode: 0o600 }); } catch (err) { log.warn('[Phone] could not take the key out of the certificate file:', err?.message || err); }
      }
      return { cert: saved.cert, key, addresses: saved.addresses };
    }
    const selfsigned = require('selfsigned');
    const made = await selfsigned.generate([{ name: 'commonName', value: 'Jarvis on this PC' }], {
      days: 3650, keySize: 2048, algorithm: 'sha256',
      extensions: [{ name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }, ...addresses.map((ip) => ({ type: 7, ip }))] }],
    });
    const fresh = { cert: made.cert, key: made.private, addresses };
    const kept = keyVault ? await sealed(made.private) : false;
    try { fs.mkdirSync(path.dirname(certFile), { recursive: true }); writeAtomic(certFile, JSON.stringify(kept ? { cert: fresh.cert, addresses } : fresh), { mode: 0o600 }); } catch (err) { log.warn('[Phone] could not keep the certificate:', err?.message || err); }
    return fresh;
  }

  /** The vault's answer as a plain yes or no; a vault that throws has not kept the key. */
  async function sealed(key) {
    try { return (await keyVault.write(key)) === true; } catch { return false; }
  }

  function handler(req, res) {
    let name = '';
    try { name = decodeURIComponent(new URL(req.url, 'https://x').pathname).replace(/^\/+/, '') || 'index.html'; } catch { /* bad url */ }
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, headers); return res.end(); }
    if (name === 'config.json') {
      const body = JSON.stringify(getConfig() || {});
      res.writeHead(200, { ...headers, 'Content-Type': TYPES['.json'] });
      return res.end(body);
    }
    if (!FILES.has(name)) { res.writeHead(404, headers); return res.end('Not found'); }
    fs.readFile(path.join(phoneDir, name), (err, data) => {
      if (err) { res.writeHead(404, headers); return res.end('Not found'); }
      res.writeHead(200, { ...headers, 'Content-Type': TYPES[path.extname(name)] || 'application/octet-stream' });
      res.end(data);
    });
  }

  /** Closes the server and every open connection (a phone keeps one alive otherwise). */
  function stop() {
    generation += 1;
    const closing = server;
    server = null;
    port = 0;
    host = '';
    try { closing?.close(); } catch { /* closed */ }
    try { closing?.closeAllConnections?.(); } catch { /* none */ }
    for (const socket of sockets) { try { socket.destroy(); } catch { /* gone */ } }
    sockets.clear();
  }

  /**
   * Serves the page on this PC's private LAN address only (never every network the PC is on).
   * @returns {Promise<{ok: true, url: string} | {ok: false, error: string}>}
   */
  async function start() {
    const address = pickBindAddress(getInterfaces());
    if (server && address === host) return { ok: true, url: `https://${host}:${port}` };
    // The network changed (another Wi-Fi, or none): the old address is not this PC's any more.
    if (server) stop();
    if (starting) {
      // A start of this generation is already on its way: share it. One from before a stop()
      // (sign-out, then a quick sign-in) will resolve "stopped": let it finish, then start afresh.
      if (startingGeneration === generation) return starting;
      await starting.catch(() => {});
      return start();
    }
    if (!address) {
      lastError = NO_LAN_ERROR;
      log.warn(`[Phone] ${NO_LAN_ERROR}`);
      return { ok: false, error: NO_LAN_ERROR };
    }
    const mine = generation;
    startingGeneration = mine;
    starting = (async () => {
      const { cert, key } = await certificate([address]);
      return new Promise((resolve) => {
        const created = https.createServer({ cert, key }, handler);
        created.on('connection', (socket) => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
        const left = [...PORTS];
        created.on('error', (err) => {
          if ((err?.code === 'EADDRINUSE' || err?.code === 'EACCES') && left.length) return created.listen(left.shift(), address);
          lastError = `The phone page could not start: ${err?.message || err}`;
          log.warn('[Phone] page server could not start:', err?.message || err);
          resolve({ ok: false, error: lastError });
        });
        created.on('listening', () => {
          if (mine !== generation) { created.close(); return resolve({ ok: false, error: 'The phone page was stopped.' }); }
          server = created;
          port = created.address().port;
          host = address;
          lastError = '';
          log.log(`[Phone] page for phones on this Wi-Fi: https://${host}:${port}`);
          resolve({ ok: true, url: `https://${host}:${port}` });
        });
        created.listen(left.shift(), address);
      });
    })().finally(() => { starting = null; });
    return starting;
  }

  return {
    start,
    stop,
    _certificate: certificate, // tests

    urls: () => (server ? [`https://${host}:${port}`] : []),
    error: () => lastError,
  };
}

module.exports = { createPhoneServer, stillValid, lanAddresses, isPrivateIPv4, pickBindAddress, NO_LAN_ERROR };
