'use strict';
/**
 * OAuth 2.0 sign-in for an installed app (RFC 8252): the system browser opens the provider's own
 * sign-in page, and the answer comes back to a one-time page on this PC (http://127.0.0.1:<random
 * port>/callback). The code is exchanged with a secret that never left this PC (PKCE, S256), and
 * the `state` value proves the answer belongs to this sign-in. Requests to the page with a wrong
 * or missing state are refused and the sign-in keeps waiting; it gives up after `waitMs`.
 *
 * The same shape as the account's Google sign-in (cloud-account.js), with a state check added.
 */
const http = require('http');
const crypto = require('crypto');

const CALLBACK_PATH = '/callback';
const DEFAULT_WAIT_MS = 5 * 60 * 1000;

function pkcePair() {
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

function fallbackPage(kind, extra) {
  const text = kind === 'ok' ? 'Connected. You can close this tab and go back to Jarvis.' : `It did not work${extra?.message ? `: ${String(extra.message).replace(/[<>&"]/g, '')}` : ''}. You can close this tab.`;
  return `<!doctype html><meta charset="utf-8"><title>Jarvis</title><p style="font:16px system-ui;padding:40px">${text}</p>`;
}

/**
 * Runs one sign-in.
 * @param {object} o
 * @param {(p:{redirectUri:string,state:string,challenge:string}) => string} o.authorizeUrl
 * @param {(url:string) => any} o.openBrowser            shell.openExternal
 * @param {(p:{code:string,verifier:string,redirectUri:string}) => Promise<{ok:boolean,message?:string,email?:string}>} o.exchange
 * @param {(o:object) => string} [o.resultPage]          the browser's "you can close this tab" page
 * @param {number} [o.waitMs]
 * @param {AbortSignal} [o.signal]                       cancel (Disconnect while waiting)
 * @returns {{ promise: Promise<object>, redirectUri: Promise<string> }}
 */
function loopbackSignIn({ authorizeUrl, openBrowser, exchange, resultPage, waitMs = DEFAULT_WAIT_MS, signal } = {}) {
  const { verifier, challenge } = pkcePair();
  const state = crypto.randomBytes(24).toString('base64url');
  const page = (kind, extra = {}) => {
    try { return resultPage ? resultPage({ kind, ...extra }) : fallbackPage(kind, extra); } catch { return fallbackPage(kind, extra); }
  };
  let resolveRedirect;
  const redirectUri = new Promise((r) => { resolveRedirect = r; });

  const promise = new Promise((resolve) => {
    let finished = false;
    let handling = false;
    let redirect = '';
    const server = http.createServer(async (req, res) => {
      let url;
      try { url = new URL(req.url, 'http://127.0.0.1'); } catch { res.writeHead(400); return res.end(); }
      if (req.method !== 'GET' || url.pathname !== CALLBACK_PATH) { res.writeHead(404); return res.end(); }
      // Only the answer to this sign-in counts: anything else on this port is turned away.
      if (url.searchParams.get('state') !== state || finished || handling) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end('This sign-in link is not valid.');
      }
      handling = true;
      const code = url.searchParams.get('code');
      const problem = url.searchParams.get('error_description') || url.searchParams.get('error');
      let result;
      if (!code) result = { ok: false, code: problem === 'access_denied' ? 'denied' : 'no_code', message: problem ? String(problem).slice(0, 200) : 'The sign-in page did not send a code.' };
      else {
        try { result = await exchange({ code, verifier, redirectUri: redirect }); } catch (err) { result = { ok: false, code: 'exchange_failed', message: String(err?.message || err).slice(0, 200) }; }
        if (!result || typeof result !== 'object') result = { ok: false, code: 'exchange_failed', message: 'The sign-in could not be finished.' };
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(page(result.ok ? 'ok' : 'fail', result.ok ? { email: result.email || '' } : { message: result.message || 'The sign-in could not be finished.' }));
      done(result);
      return undefined;
    });
    const timer = setTimeout(() => done({ ok: false, code: 'timeout', message: 'The sign-in page was left open too long. Try again.' }), waitMs);
    const onAbort = () => done({ ok: false, code: 'cancelled', message: 'The sign-in was cancelled.' });
    if (signal) {
      if (signal.aborted) { setImmediate(onAbort); } else signal.addEventListener('abort', onAbort, { once: true });
    }
    function done(result) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolveRedirect(redirect);
      setTimeout(() => { try { server.close(); } catch { /* closed */ } }, 1500).unref?.();
      resolve(result);
    }
    server.on('error', () => done({ ok: false, code: 'listen_failed', message: 'Could not start the sign-in page on this PC.' }));
    server.listen(0, '127.0.0.1', () => {
      if (finished) { try { server.close(); } catch { /* closed */ } return; }
      redirect = `http://127.0.0.1:${server.address().port}${CALLBACK_PATH}`;
      resolveRedirect(redirect);
      let target;
      try { target = authorizeUrl({ redirectUri: redirect, state, challenge }); } catch { return done({ ok: false, code: 'bad_client', message: 'The sign-in address could not be made.' }); }
      Promise.resolve()
        .then(() => openBrowser(target))
        .catch(() => done({ ok: false, code: 'browser', message: 'Could not open the browser.' }));
      return undefined;
    });
  });
  return { promise, redirectUri };
}

module.exports = { loopbackSignIn, pkcePair, CALLBACK_PATH };
