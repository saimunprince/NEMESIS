'use strict';
/**
 * jarvis-tiles:// (the decisions record 0010, audit M4): MapLibre's workers fetch styles, tiles,
 * sprites and glyphs from the page, so the provider key would sit in the page's URLs. Instead the
 * page asks jarvis-tiles://<provider>/<path> and main answers from the geo service, which adds the
 * key, fetches (cache, rate limit, safe-fetch) and rewrites provider URLs in JSON answers.
 *
 * The scheme must be registered as privileged before app.ready (main.js), and served once the app
 * is ready (registerTileProtocol). Local-only mode counts it as on the PC (it is a custom scheme);
 * the geo service itself refuses to go out while Local-only mode is on.
 */

const TILE_SCHEME = 'jarvis-tiles';

/** The entry for protocol.registerSchemesAsPrivileged (main.js, before app.ready). */
const TILE_SCHEME_PRIVILEGES = Object.freeze({
  scheme: TILE_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
});

/**
 * Serves jarvis-tiles:// from `getService()` (the geo service, or null while it is not built).
 * @param {object} protocol   Electron's protocol module (or a stand-in in tests)
 * @param {() => any} getService
 */
function registerTileProtocol(protocol, getService, { log = console } = {}) {
  const handler = async (request) => {
    try {
      const service = getService();
      if (!service) return new Response('not ready', { status: 503 });
      if (request.method && request.method !== 'GET' && request.method !== 'HEAD') return new Response('method', { status: 405 });
      const out = await service.tile(request.url);
      return new Response(request.method === 'HEAD' ? null : out.body, { status: out.status, headers: out.headers });
    } catch (err) {
      try { log.warn?.(`[Geo] tile request failed: ${err && err.message ? err.message : err}`); } catch { /* no log */ }
      return new Response('failed', { status: 500 });
    }
  };
  protocol.handle(TILE_SCHEME, handler);
  return handler;
}

module.exports = { TILE_SCHEME, TILE_SCHEME_PRIVILEGES, registerTileProtocol };
