'use strict';
/**
 * The page still posts a few forms to "https://jarvis.local/api/<name>" (the address its makers'
 * site used to have). The main process sends those requests here instead, and each one is
 * answered from the project's own Supabase:
 *
 *   submit-feedback   → table `feedback`
 *   interview         → table `feedback` (category "interview")
 *
 * Signed in, the row carries the account; signed out, it goes in without one (the tables accept
 * inserts from anyone and can be read only from the dashboard).
 */
const MAX_BODY = 6 * 1024 * 1024;
const text = (value, limit) => String(value ?? '').trim().slice(0, limit);

function createApiBridge({ account, appVersion, billing, log = console }) {
  const headers = (extra = {}) => ({
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, content-type',
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    'Cache-Control': 'no-store',
    ...extra,
  });
  const reply = (res, status, body) => { res.writeHead(status, headers()); res.end(JSON.stringify(body)); };

  async function insert(table, row) {
    const project = account.publicConfig();
    if (!project) return { ok: false, error: 'This build has no server set up.' };
    const token = await account.token();
    try {
      const res = await fetch(`${project.url}/rest/v1/${table}`, {
        method: 'POST',
        headers: { apikey: project.key, 'Content-Type': 'application/json', Prefer: 'return=minimal', ...(token ? { Authorization: `Bearer ${token}` } : null) },
        body: JSON.stringify(row),
      });
      if (res.ok) return { ok: true };
      log.warn(`[Bridge] ${table}: HTTP ${res.status}`);
      return { ok: false, error: 'The server did not accept it. Please try again later.' };
    } catch (err) {
      log.warn(`[Bridge] ${table}:`, err?.message || err);
      return { ok: false, error: 'Could not reach the server. Check your internet connection and try again.' };
    }
  }

  const routes = {
    // The payment screen's methods and price (app_config "payment", see services/billing.js).
    async 'get-payment-config'() {
      const config = billing?.pageConfig();
      return config ? { ok: true, body: { success: true, version: 1, config } } : { ok: false, error: 'Payment is not set up yet.' };
    },
    async 'submit-feedback'(body) {
      const rating = Math.max(0, Math.min(5, Math.round(Number(body.rating) || 0)));
      const message = text(body.message, 6000) || text(body.transcript, 6000);
      if (!rating && !message) return { ok: false, error: 'Write a few words or pick a rating first.' };
      return insert('feedback', {
        rating: rating || null,
        category: text(body.category, 40) || 'general',
        message,
        email: text(body.email, 200) || null,
        name: text(body.name, 120) || null,
        source: text(body.source, 60) || null,
        app_version: text(body.app_version, 30) || appVersion,
        platform: text(body.platform, 20) || process.platform,
      });
    },
    async interview(body) {
      const message = text(typeof body.answers === 'object' ? JSON.stringify(body.answers) : body.message || body.transcript, 12000);
      if (!message) return { ok: true };
      return insert('feedback', { category: 'interview', message, email: text(body.email, 200) || null, name: text(body.name, 120) || null, app_version: appVersion, platform: process.platform });
    },
  };

  /** Handles "/__api/<name>". Returns false when the address is not one of ours. */
  return function handle(req, res) {
    let name = '';
    try { name = new URL(req.url, 'http://127.0.0.1').pathname.replace(/^\/__api\//, ''); } catch { /* bad url */ }
    if (!req.url.startsWith('/__api/')) return false;
    if (req.method === 'OPTIONS') { res.writeHead(204, headers()); res.end(); return true; }
    if (req.method === 'GET' && name === 'get-payment-config') {
      routes[name]().then((result) => reply(res, result.ok ? 200 : 404, result.ok ? result.body : { success: false, error: result.error }));
      return true;
    }
    const route = routes[name];
    if (!route) { reply(res, 404, { success: false, error: 'not_available' }); return true; }
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => { size += chunk.length; if (size > MAX_BODY) req.destroy(); else chunks.push(chunk); });
    req.on('end', async () => {
      let body = {};
      try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}; } catch { return reply(res, 400, { success: false, error: 'bad_request' }); }
      try {
        const result = await route(body && typeof body === 'object' ? body : {});
        reply(res, result.ok ? 200 : 502, result.ok ? (result.body || { success: true }) : { success: false, error: result.error });
      } catch (err) {
        log.warn(`[Bridge] ${name} failed:`, err?.message || err);
        reply(res, 500, { success: false, error: 'Something went wrong. Please try again.' });
      }
    });
    return true;
  };
}

module.exports = { createApiBridge };
