'use strict';
/**
 * Pictures in an info panel (open_info_panel), fetched by the app, never by the page.
 *
 * Idea from adewaskar/jarvis (MIT, (c) 2026 Aditya Dewaskar), bridge/net.mjs and bridge/panels.mjs:
 * the bridge fetches every remote image itself and hands the bytes to the display, so a site that
 * refuses hotlinking still shows, the user's address never reaches that site from the panel, and a
 * local address can't be reached through a picture. Written here on top of safe-fetch.js (https
 * only, every address public, DNS pinned against rebinding, redirects checked hop by hop).
 *
 * The panel's Markdown names pictures as lines of their own: `![caption](https://…)`. Each one is
 * fetched once, checked by its first bytes (PNG, JPEG, GIF or WebP; never SVG or HTML whatever the
 * server says), and returned as a data: URI. A picture that fails is '' and the panel shows its
 * caption instead.
 */
const { safeFetch } = require('./safe-fetch');

const MAX_IMAGES = 8;
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const MAX_TOTAL_BYTES = 12 * 1024 * 1024;
const TIMEOUT_MS = 12_000;
const MAX_URL_CHARS = 2000;

/** A picture line: the whole (trimmed) line is one Markdown image with an https address. */
const IMAGE_LINE = /^\s*!\[([^\]]*)\]\((https:\/\/[^)\s]+)\)\s*$/;

/** The picture addresses a panel's Markdown names, in order, each once, at most MAX_IMAGES. */
function imageUrls(content) {
  const out = [];
  for (const line of String(content || '').split(/\r?\n/)) {
    const m = IMAGE_LINE.exec(line);
    if (!m || m[2].length > MAX_URL_CHARS || out.includes(m[2])) continue;
    out.push(m[2]);
    if (out.length >= MAX_IMAGES) break;
  }
  return out;
}

/** The picture type from its first bytes, or '' when it is not one we show. */
function sniffImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return '';
  if (buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG') return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.toString('latin1', 0, 4) === 'GIF8') return 'image/gif';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return '';
}

/**
 * Fetch the pictures of a panel. Returns { [url]: dataUri | '' }. Never throws.
 * `fetch` is safe-fetch's signature, swapped in tests.
 */
async function fetchPanelImages(content, { fetch = safeFetch, maxBytes = MAX_IMAGE_BYTES, maxTotal = MAX_TOTAL_BYTES, timeoutMs = TIMEOUT_MS } = {}) {
  const urls = imageUrls(content);
  const out = {};
  let total = 0;
  const results = await Promise.all(urls.map(async (url) => {
    try {
      const res = await fetch(
        { url, method: 'GET', headers: { accept: 'image/png,image/jpeg,image/gif,image/webp;q=0.9,*/*;q=0.1' } },
        { raw: true, maxBytes, timeoutMs },
      );
      return { url, body: res && res.success && Buffer.isBuffer(res.data) ? res.data : null };
    } catch {
      return { url, body: null };
    }
  }));
  for (const { url, body } of results) {
    const type = body ? sniffImage(body) : '';
    if (!type || total + body.length > maxTotal) {
      out[url] = '';
      continue;
    }
    total += body.length;
    out[url] = `data:${type};base64,${body.toString('base64')}`;
  }
  return out;
}

module.exports = { fetchPanelImages, imageUrls, sniffImage, IMAGE_LINE, MAX_IMAGES };
