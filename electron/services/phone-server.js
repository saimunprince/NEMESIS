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
const https = require('https');

// The first free one is used; phones open whatever address the QR code shows.
const PORTS = [47899, 47909, 47919, 47929];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png' };
const FILES = new Set(['index.html', 'app.js', 'style.css', 'manifest.json', 'logo.png', 'emblem.png']);

/** This PC's addresses on the local network (IPv4, not loopback). */
function lanAddresses() {
  const found = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const item of list || []) if (item.family === 'IPv4' && !item.internal && !item.address.startsWith('169.254.')) found.push(item.address);
  }
  return found;
}

function createPhoneServer({ phoneDir, certFile, getConfig, log = console }) {
  let server = null;
  let port = 0;
  let starting = null;

  async function certificate(addresses) {
    try {
      const saved = JSON.parse(fs.readFileSync(certFile, 'utf8'));
      // A saved certificate is reused while it still names every address this PC has now.
      if (saved.cert && saved.key && addresses.every((ip) => (saved.addresses || []).includes(ip))) return saved;
    } catch { /* make one */ }
    const selfsigned = require('selfsigned');
    const made = await selfsigned.generate([{ name: 'commonName', value: 'Jarvis on this PC' }], {
      days: 3650, keySize: 2048, algorithm: 'sha256',
      extensions: [{ name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }, ...addresses.map((ip) => ({ type: 7, ip }))] }],
    });
    const fresh = { cert: made.cert, key: made.private, addresses };
    try { fs.mkdirSync(path.dirname(certFile), { recursive: true }); fs.writeFileSync(certFile, JSON.stringify(fresh), { mode: 0o600 }); } catch (err) { log.warn('[Phone] could not keep the certificate:', err?.message || err); }
    return fresh;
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

  async function start() {
    if (server) return true;
    if (starting) return starting;
    starting = (async () => {
      const addresses = lanAddresses();
      if (!addresses.length) return false;
      const { cert, key } = await certificate(addresses);
      return new Promise((resolve) => {
        const created = https.createServer({ cert, key }, handler);
        const left = [...PORTS];
        created.on('error', (err) => {
          if ((err?.code === 'EADDRINUSE' || err?.code === 'EACCES') && left.length) return created.listen(left.shift(), '0.0.0.0');
          log.warn('[Phone] page server could not start:', err?.message || err);
          resolve(false);
        });
        created.on('listening', () => {
          server = created;
          port = created.address().port;
          log.log(`[Phone] page for phones on this Wi-Fi: ${addresses.map((ip) => `https://${ip}:${port}`).join(', ')}`);
          resolve(true);
        });
        created.listen(left.shift(), '0.0.0.0');
      });
    })().finally(() => { starting = null; });
    return starting;
  }

  return {
    start,
    stop() { try { server?.close(); } catch { /* closed */ } server = null; },
    urls: () => (server ? lanAddresses().map((ip) => `https://${ip}:${port}`) : []),
  };
}

module.exports = { createPhoneServer, lanAddresses };
