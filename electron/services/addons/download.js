'use strict';
/**
 * Downloads for the add-ons (electron/services/addons): one https GET into a file, with a hash of
 * the bytes and progress. Used only after the user said yes to an add-on (addons:install).
 *
 * - https only; the first host and every redirect host must be on the add-on's own list
 *   (registry.npmjs.org, github.com and its release-asset hosts). Anything else is refused.
 * - The body is hashed as it arrives (sha256 or sha512); the caller compares it with a pinned value.
 * - A size cap, an idle timeout and an AbortSignal (Cancel in the page).
 * - Local-only mode refuses the request itself (services/local-only.js patches https); the
 *   add-on service also checks the switch first, so the user gets a clear reason.
 *
 * Pure Node: no Electron, so the tests run it against a local https-free stand-in (`request`).
 */
const fs = require('fs');
const https = require('https');
const crypto = require('crypto');

class DownloadError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

function hostAllowed(url, allowHosts) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password) return false;
  return allowHosts.includes(u.hostname.toLowerCase());
}

/**
 * GET `url` into `dest`.
 * @param {object} o
 * @param {string[]} o.allowHosts   hosts the first request and every redirect may go to
 * @param {'sha256'|'sha512'} [o.hash]
 * @param {number} [o.maxBytes]     refuse a body larger than this
 * @param {(got: number, total: number) => void} [o.onProgress]
 * @param {AbortSignal} [o.signal]
 * @param {Function} [o.request]    https.get stand-in (tests)
 * @returns {Promise<{ bytes: number, digestHex: string, digestBase64: string }>}
 */
function downloadTo(url, dest, o = {}) {
  const allowHosts = (o.allowHosts || []).map((h) => String(h).toLowerCase());
  const algo = o.hash || 'sha256';
  const maxBytes = o.maxBytes || 2 * 1024 * 1024 * 1024;
  const get = o.request || https.get;
  const idleMs = o.idleMs || 60_000;
  const hops = o.maxRedirects ?? 5;

  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (err, value) => {
      if (settled) return;
      settled = true;
      if (o.signal) o.signal.removeEventListener?.('abort', onAbort);
      if (err) reject(err); else resolve(value);
    };
    let current = null;
    const onAbort = () => {
      try { current?.destroy(new DownloadError('cancelled', 'Download cancelled')); } catch { /* gone */ }
      done(new DownloadError('cancelled', 'Download cancelled'));
    };
    if (o.signal) {
      if (o.signal.aborted) { done(new DownloadError('cancelled', 'Download cancelled')); return; }
      o.signal.addEventListener?.('abort', onAbort, { once: true });
    }

    const fetchUrl = (target, left) => {
      if (!hostAllowed(target, allowHosts)) {
        done(new DownloadError('host_refused', `Refused to download from ${(() => { try { return new URL(target).hostname; } catch { return 'an invalid address'; } })()}`));
        return;
      }
      const req = get(target, { headers: { 'User-Agent': 'desktop-assistant-addons', Accept: '*/*' } }, (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (left <= 0) { done(new DownloadError('too_many_redirects', 'Too many redirects')); return; }
          let next;
          try { next = new URL(res.headers.location, target).toString(); } catch { done(new DownloadError('bad_redirect', 'Bad redirect')); return; }
          fetchUrl(next, left - 1);
          return;
        }
        if (status !== 200) {
          res.resume();
          done(new DownloadError('http_error', `The server answered ${status}`));
          return;
        }
        const total = Number(res.headers['content-length']) || 0;
        if (total > maxBytes) { res.resume(); done(new DownloadError('too_large', 'The download is larger than expected')); return; }
        const hash = crypto.createHash(algo);
        const out = fs.createWriteStream(dest);
        let got = 0;
        let lastTick = 0;
        res.setTimeout?.(idleMs, () => res.destroy(new DownloadError('timeout', 'The download stalled')));
        res.on('data', (chunk) => {
          got += chunk.length;
          if (got > maxBytes) { res.destroy(new DownloadError('too_large', 'The download is larger than expected')); return; }
          hash.update(chunk);
          const now = Date.now();
          if (o.onProgress && (now - lastTick > 250 || got === total)) { lastTick = now; try { o.onProgress(got, total); } catch { /* the page is gone */ } }
        });
        res.on('error', (err) => { out.destroy(); done(err instanceof DownloadError ? err : new DownloadError('network', err.message)); });
        out.on('error', (err) => { res.destroy(); done(new DownloadError('disk', err.message)); });
        out.on('finish', () => {
          if (settled) return;
          if (total && got !== total) { done(new DownloadError('truncated', 'The download ended early')); return; }
          const digest = hash.digest();
          try { o.onProgress?.(got, total || got); } catch { /* the page is gone */ }
          done(null, { bytes: got, digestHex: digest.toString('hex'), digestBase64: digest.toString('base64') });
        });
        res.pipe(out);
      });
      current = req;
      req.on('error', (err) => done(err instanceof DownloadError ? err : new DownloadError(err.code === 'local_only_refused' ? 'local_only' : 'network', err.message)));
      req.setTimeout?.(idleMs, () => req.destroy(new DownloadError('timeout', 'The server did not answer')));
    };
    fetchUrl(url, hops);
  });
}

/** sha256 (hex) of a file on disk. */
function fileSha256(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('error', reject).on('data', (c) => h.update(c)).on('end', () => resolve(h.digest('hex')));
  });
}

module.exports = { downloadTo, fileSha256, hostAllowed, DownloadError };
