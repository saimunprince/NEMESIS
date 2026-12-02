'use strict';
/**
 * Is `url` one of the app's own pages? Only the exact origin of the local page server counts (plus
 * about:blank and blob: URLs made by that origin). A prefix test is not enough:
 * "http://127.0.0.1:47821@evil.com/" starts with "http://127.0.0.1:47821" but is evil.com.
 *
 * Before the page server is up (`serverUrl` empty) only loopback http pages count.
 */
function isAppUrl(url, serverUrl) {
  let u;
  try { u = new URL(String(url || '')); } catch { return false; }
  if (u.protocol === 'about:') return u.href === 'about:blank';
  if (u.username || u.password) return false;
  if (u.protocol === 'blob:') {
    let inner;
    try { inner = new URL(u.pathname); } catch { return false; }
    return isAppUrl(inner.origin + '/', serverUrl);
  }
  if (u.protocol !== 'http:') return false;
  if (!serverUrl) return u.hostname === '127.0.0.1' || u.hostname === 'localhost';
  let server;
  try { server = new URL(serverUrl); } catch { return false; }
  return u.origin === server.origin;
}

module.exports = { isAppUrl };
