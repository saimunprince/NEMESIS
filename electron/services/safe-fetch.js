'use strict';
/**
 * SSRF-safe fetch (E-07). Written for the `http-fetch` IPC channel, which was removed on
 * 14 Dec 2026. Callers today: page-watch.js (watched pages) and mail-calendar/ics-sources.js
 * (calendar links); web-agent.js uses `isPublicAddress`.
 *
 * - https only (http only when a caller passes allowHttp; page-watch.js does).
 * - No credentials in the URL; localhost / .local / .internal names refused.
 * - The host is resolved here and EVERY address must be public (no loopback, private, link-local
 *   incl. 169.254.169.254, CGNAT, multicast, reserved, or IPv6 equivalents / v4-mapped forms).
 *   The connection is pinned to the checked address through `lookup`, so a DNS answer that
 *   changes between check and connect (rebinding) cannot reach a private address.
 * - Redirects are followed by hand (max 5) and each hop goes through the same checks.
 * - Response body capped (default 5 MB, counted after decompression) and a total timeout.
 * - Only a small allowlist of request headers is forwarded: no Cookie, Authorization, Host,
 *   Proxy-*, hop-by-hop or X-Forwarded-* headers. Set-Cookie is dropped from the reply.
 */
const http = require('http');
const https = require('https');
const dns = require('dns');
const net = require('net');
const zlib = require('zlib');

const DEFAULTS = {
  allowHttp: false,
  maxBytes: 5 * 1024 * 1024,
  timeoutMs: 30000,
  maxRedirects: 5,
  methods: ['GET', 'HEAD'],
  raw: false,
};

// Request headers a renderer may set. Nothing that carries identity or changes routing.
const ALLOWED_REQUEST_HEADERS = new Set([
  'accept', 'accept-language', 'user-agent', 'if-none-match', 'if-modified-since', 'cache-control', 'range',
]);

class FetchPolicyError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

function ipv4ToInt(ip) {
  return ip.split('.').reduce((n, o) => (n * 256) + Number(o), 0);
}

const V4_BLOCKED = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
].map(([base, bits]) => [ipv4ToInt(base), bits]);

function isPublicIPv4(ip) {
  const n = ipv4ToInt(ip);
  return !V4_BLOCKED.some(([base, bits]) => {
    const size = 2 ** (32 - bits);
    return n >= base && n < base + size;
  });
}

function expandIPv6(ip) {
  let s = ip.toLowerCase();
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  // Trailing dotted IPv4 (::ffff:1.2.3.4)
  const m = s.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (m) {
    const n = ipv4ToInt(m[2]);
    s = `${m[1]}${((n >>> 16) & 0xffff).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const [head, tail] = s.includes('::') ? s.split('::') : [s, null];
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const fill = tail === null ? [] : new Array(8 - h.length - t.length).fill('0');
  return [...h, ...fill, ...t].map((x) => parseInt(x || '0', 16));
}

function isPublicIPv6(ip) {
  const w = expandIPv6(ip);
  if (w.length !== 8 || w.some((x) => Number.isNaN(x))) return false;
  const v4 = (a, b) => `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
  if (w.every((x) => x === 0)) return false; // ::
  if (w.slice(0, 7).every((x) => x === 0) && w[7] === 1) return false; // ::1
  if (w.slice(0, 5).every((x) => x === 0) && w[5] === 0xffff) return isPublicIPv4(v4(w[6], w[7])); // ::ffff:a.b.c.d
  if (w.slice(0, 6).every((x) => x === 0)) return false; // ::a.b.c.d (deprecated compat)
  if (w[0] === 0x64 && w[1] === 0xff9b) return isPublicIPv4(v4(w[6], w[7])); // NAT64
  if (w[0] === 0x2002) return isPublicIPv4(v4(w[1], w[2])); // 6to4
  if ((w[0] & 0xfe00) === 0xfc00) return false; // fc00::/7 unique local
  if ((w[0] & 0xffc0) === 0xfe80) return false; // fe80::/10 link local
  if ((w[0] & 0xffc0) === 0xfec0) return false; // fec0::/10 site local
  if ((w[0] & 0xff00) === 0xff00) return false; // multicast
  if (w[0] === 0x2001 && w[1] === 0x0db8) return false; // documentation
  if (w[0] === 0x2001 && w[1] < 0x200) return false; // 2001::/23 IETF special (Teredo, ORCHID ...)
  if (w[0] === 0x0100 && w[1] === 0 && w[2] === 0 && w[3] === 0) return false; // discard
  return true;
}

function isPublicAddress(ip) {
  const fam = net.isIP(String(ip || ''));
  if (fam === 4) return isPublicIPv4(ip);
  if (fam === 6) return isPublicIPv6(ip);
  return false;
}

function isBlockedHostname(host) {
  const h = host.toLowerCase().replace(/\.$/, '');
  return h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')
    || h.endsWith('.home.arpa') || h === 'metadata' || h === 'wpad' || !h.includes('.');
}

function filterHeaders(headers) {
  const out = {};
  if (!headers || typeof headers !== 'object') return out;
  let count = 0;
  for (const [k, v] of Object.entries(headers)) {
    const key = String(k).toLowerCase();
    if (!ALLOWED_REQUEST_HEADERS.has(key)) continue;
    const val = String(v ?? '');
    if (/[\r\n\0]/.test(val) || val.length > 1024) continue;
    out[key] = val;
    if (++count >= 20) break;
  }
  return out;
}

function lookupAll(lookup, host) {
  return new Promise((resolve, reject) => {
    lookup(host, { all: true, verbatim: true }, (err, addrs) => {
      if (err) return reject(new FetchPolicyError('dns_failed', `Could not resolve ${host}: ${err.code || err.message}`));
      const list = Array.isArray(addrs) ? addrs : [{ address: addrs, family: net.isIP(addrs) }];
      return resolve(list);
    });
  });
}

async function checkUrl(rawUrl, cfg) {
  let u;
  try { u = new URL(String(rawUrl || '')); } catch { throw new FetchPolicyError('invalid_url', 'Invalid URL.'); }
  const okProto = u.protocol === 'https:' || (cfg.allowHttp && u.protocol === 'http:');
  if (!okProto) throw new FetchPolicyError('protocol_refused', 'Only https URLs can be fetched.');
  if (u.username || u.password) throw new FetchPolicyError('credentials_refused', 'URLs with credentials are not allowed.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host) throw new FetchPolicyError('invalid_url', 'Invalid URL.');
  if (net.isIP(host)) {
    if (!cfg.isAllowedAddress(host, host)) throw new FetchPolicyError('address_refused', 'Private, loopback and link-local addresses are not allowed.');
    return { url: u, address: host, family: net.isIP(host) };
  }
  if (isBlockedHostname(host)) {
    throw new FetchPolicyError('address_refused', 'Local network names are not allowed.');
  }
  const addrs = await lookupAll(cfg.lookup, host);
  if (!addrs.length) throw new FetchPolicyError('dns_failed', `No address for ${host}.`);
  for (const a of addrs) {
    if (!cfg.isAllowedAddress(a.address, host)) {
      throw new FetchPolicyError('address_refused', 'That host resolves to a private, loopback or link-local address.');
    }
  }
  return { url: u, address: addrs[0].address, family: addrs[0].family || net.isIP(addrs[0].address) };
}

function requestOnce(target, method, headers, cfg, deadline) {
  return new Promise((resolve, reject) => {
    const { url, address, family } = target;
    const mod = url.protocol === 'https:' ? https : http;
    // Pin the socket to the address that was checked.
    const pinned = (_h, opts, cb) => {
      if (opts && opts.all) cb(null, [{ address, family }]);
      else cb(null, address, family);
    };
    const remaining = deadline - Date.now();
    if (remaining <= 0) return reject(new FetchPolicyError('timeout', 'The request timed out.'));
    const req = mod.request(url, {
      method,
      headers: { 'accept-encoding': 'gzip, deflate, br', ...headers },
      lookup: pinned,
      agent: false,
    });
    const timer = setTimeout(() => req.destroy(new FetchPolicyError('timeout', 'The request timed out.')), remaining);
    req.on('error', (err) => { clearTimeout(timer); reject(err); });
    req.on('response', (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        clearTimeout(timer);
        res.resume();
        return resolve({ redirect: res.headers.location, status });
      }
      const declared = Number(res.headers['content-length']);
      if (Number.isFinite(declared) && declared > cfg.maxBytes) {
        clearTimeout(timer);
        req.destroy();
        return reject(new FetchPolicyError('too_large', `The response is larger than ${cfg.maxBytes} bytes.`));
      }
      const enc = String(res.headers['content-encoding'] || '').toLowerCase();
      let stream = res;
      if (enc === 'gzip' || enc === 'x-gzip') stream = res.pipe(zlib.createGunzip());
      else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());
      else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress());
      const chunks = [];
      let size = 0;
      const fail = (err) => { clearTimeout(timer); req.destroy(); reject(err); };
      stream.on('data', (c) => {
        size += c.length;
        if (size > cfg.maxBytes) {
          stream.destroy();
          fail(new FetchPolicyError('too_large', `The response is larger than ${cfg.maxBytes} bytes.`));
          return;
        }
        chunks.push(c);
      });
      stream.on('error', fail);
      stream.on('end', () => {
        clearTimeout(timer);
        if (size > cfg.maxBytes) return;
        resolve({ status, headers: res.headers, body: Buffer.concat(chunks) });
      });
      return undefined;
    });
    req.end();
    return undefined;
  });
}

function parseBody(buf, headers) {
  const text = buf.toString('utf8');
  const type = String(headers['content-type'] || '').toLowerCase();
  if (type.includes('json')) {
    try { return JSON.parse(text); } catch { return text; }
  }
  return text;
}

function cleanResponseHeaders(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    if (k === 'set-cookie' || k === 'set-cookie2') continue;
    out[k] = v;
  }
  return out;
}

/**
 * Returns { success:true, status, data, headers, url } for 2xx, or { error, code?, status?, data? }.
 * Never throws.
 */
async function safeFetch({ url, method, headers } = {}, options = {}) {
  const cfg = {
    ...DEFAULTS,
    lookup: dns.lookup,
    isAllowedAddress: (ip) => isPublicAddress(ip),
    ...options,
  };
  try {
    let verb = String(method || 'GET').toUpperCase();
    if (!cfg.methods.includes(verb)) throw new FetchPolicyError('method_refused', `Only ${cfg.methods.join('/')} requests are allowed.`);
    const sendHeaders = filterHeaders(headers);
    const deadline = Date.now() + cfg.timeoutMs;
    let current = url;
    for (let hop = 0; ; hop += 1) {
      const target = await checkUrl(current, cfg);
      const res = await requestOnce(target, verb, sendHeaders, cfg, deadline);
      if (res.redirect) {
        if (hop >= cfg.maxRedirects) throw new FetchPolicyError('too_many_redirects', 'Too many redirects.');
        current = new URL(res.redirect, target.url).href;
        if (res.status === 303 || ((res.status === 301 || res.status === 302) && verb !== 'HEAD')) verb = 'GET';
        continue;
      }
      // raw: the bytes as they came (pictures, panel-media.js); otherwise text / JSON.
      const data = cfg.raw ? res.body : parseBody(res.body, res.headers);
      if (res.status < 200 || res.status >= 300) {
        return { error: `Request failed with status code ${res.status}`, status: res.status, data };
      }
      return { success: true, status: res.status, data, headers: cleanResponseHeaders(res.headers), url: target.url.href };
    }
  } catch (err) {
    return { error: err.message, code: err.code };
  }
}

module.exports = { safeFetch, isPublicAddress, isBlockedHostname, filterHeaders, FetchPolicyError, ALLOWED_REQUEST_HEADERS };
