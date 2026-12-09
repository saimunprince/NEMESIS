'use strict';
/**
 * "Watch this page for changes" (routines, kind 'watch'): fetch one public page, keep its readable
 * text, and say whether the meaningful text changed since the last look, with a short summary.
 *
 * - The fetch is safe-fetch.js (public addresses only, every redirect checked, body and time
 *   capped, no cookies or sign-in headers). http and https only.
 * - Pages that need a sign-in are refused (401 / 403, or a password field on the page): Jarvis
 *   never signs in for a routine and a sign-in page has nothing worth watching.
 * - The readable text is the page's <main> / <article> (or <body>) without scripts, styles,
 *   navigation, headers, footers, forms and tags. Lines that only say how long ago something
 *   happened, or what time it is, are left out of the comparison, so a clock on the page is not
 *   a "change".
 * - Page text is untrusted: it is only compared and quoted back to the user, never given to a
 *   brain as instructions.
 */
const crypto = require('crypto');
const { safeFetch } = require('./safe-fetch');

const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 20000;
const MAX_KEEP_CHARS = 60000;
const MAX_URL = 2000;
const MAX_SUMMARY_LINES = 4;
const MAX_LINE = 160;

/** A watchable address, or null: http(s) only, no user name or password in it. */
function cleanUrl(raw) {
  const text = String(raw ?? '').trim();
  if (!text || text.length > MAX_URL) return null;
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password) return null;
  url.hash = '';
  return url.href;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', copy: '©', reg: '®', trade: '™', euro: '€', pound: '£', yen: '¥', middot: '·', bull: '•' };

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, code) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
    }
    const named = ENTITIES[code.toLowerCase()];
    return named === undefined ? whole : named;
  });
}

/** The inner HTML of the first <tag ...>…</tag>, or ''. Plain indexOf, no backtracking regex. */
function firstElement(html, tag) {
  const lower = html.toLowerCase();
  const open = lower.search(new RegExp(`<${tag}[\\s>]`));
  if (open < 0) return '';
  const start = lower.indexOf('>', open);
  const end = lower.lastIndexOf(`</${tag}`);
  return start >= 0 && end > start ? html.slice(start + 1, end) : '';
}

/**
 * Remove <tag …>…</tag> blocks, one tag name at a time, with indexOf (linear: a page full of
 * unclosed tags cannot make it backtrack). An unclosed block runs to the end of the page.
 */
function dropBlocks(html, tags) {
  let out = html;
  for (const tag of tags) {
    const lower = out.toLowerCase();
    const openRe = new RegExp(`<${tag}(?=[\\s>/])`, 'g');
    const close = `</${tag}`;
    let result = '';
    let pos = 0;
    let m;
    while ((m = openRe.exec(lower)) !== null) {
      if (m.index < pos) continue;
      result += `${out.slice(pos, m.index)}\n`;
      const end = lower.indexOf(close, m.index + 1);
      if (end < 0) { pos = out.length; break; }
      const gt = lower.indexOf('>', end);
      pos = gt < 0 ? out.length : gt + 1;
      openRe.lastIndex = pos;
    }
    out = result + out.slice(pos);
  }
  return out;
}

const BLOCK_TAGS = /<\/?(p|div|br|li|ul|ol|h[1-6]|tr|td|th|table|section|article|main|header|footer|blockquote|pre|dd|dt|dl|figure|figcaption|hr)\b[^>]*>/gi;

/** HTML → readable text: one line per block, no tags, no scripts. */
function readableText(html) {
  let body = String(html ?? '');
  body = body.replace(/<!--[\s\S]*?-->/g, ' ');
  body = dropBlocks(body, ['script', 'style', 'noscript', 'template', 'svg', 'head', 'iframe']);
  const main = firstElement(body, 'main') || firstElement(body, 'article') || firstElement(body, 'body') || body;
  let text = dropBlocks(main, ['nav', 'header', 'footer', 'form', 'aside', 'button', 'select']);
  text = text.replace(BLOCK_TAGS, '\n').replace(/<[^>]+>/g, ' ');
  text = decodeEntities(text);
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  return lines.join('\n').slice(0, MAX_KEEP_CHARS);
}

// A line that only tells the time, or how long ago something was, is not a change worth a ping.
const NOISE = [
  /^(updated|posted|published|last updated|edited)?\s*:?\s*(about\s+)?(\d+|an?|one)\s+(second|minute|hour|day|week|month|year)s?\s+ago\.?$/i,
  /^(just now|moments ago|today|yesterday)$/i,
  /^\d{1,2}:\d{2}(:\d{2})?\s*(am|pm)?$/i,
];

function meaningfulLines(text) {
  return String(text ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length >= 3 && !NOISE.some((re) => re.test(l)));
}

function hashOf(text) {
  return crypto.createHash('sha256').update(meaningfulLines(text).join('\n')).digest('hex');
}

const clipLine = (l) => (l.length > MAX_LINE ? `${l.slice(0, MAX_LINE - 1)}…` : l);

/** What changed between two readable texts: added and removed lines (in page order). */
function diffSummary(before, after) {
  const a = meaningfulLines(before);
  const b = meaningfulLines(after);
  const had = new Map();
  for (const l of a) had.set(l, (had.get(l) || 0) + 1);
  const added = [];
  for (const l of b) {
    const n = had.get(l) || 0;
    if (n > 0) had.set(l, n - 1);
    else added.push(l);
  }
  const has = new Map();
  for (const l of b) has.set(l, (has.get(l) || 0) + 1);
  const removed = [];
  for (const l of a) {
    const n = has.get(l) || 0;
    if (n > 0) has.set(l, n - 1);
    else removed.push(l);
  }
  const parts = [];
  if (added.length) parts.push(`New or changed: ${added.slice(0, MAX_SUMMARY_LINES).map(clipLine).join(' | ')}${added.length > MAX_SUMMARY_LINES ? ` (+${added.length - MAX_SUMMARY_LINES} more)` : ''}`);
  if (removed.length) parts.push(`Gone: ${removed.slice(0, 2).map(clipLine).join(' | ')}${removed.length > 2 ? ` (+${removed.length - 2} more)` : ''}`);
  return { added: added.length, removed: removed.length, text: parts.join('\n') };
}

function looksLikeSignIn(html) {
  return /<input\b[^>]*type\s*=\s*["']?password\b/i.test(String(html ?? ''));
}

/**
 * Look at a page once. `previous` is { hash, text } from the last look (or null for the first).
 * Never throws. Answers:
 *   { ok: true, first: true, hash, text, title }                     — first look, baseline kept
 *   { ok: true, changed: false, hash, text, title }
 *   { ok: true, changed: true, hash, text, title, summary }
 *   { ok: false, code, message }
 */
async function checkPage(rawUrl, previous = null, { fetchImpl = safeFetch, timeoutMs = TIMEOUT_MS, maxBytes = MAX_BYTES } = {}) {
  const url = cleanUrl(rawUrl);
  if (!url) return { ok: false, code: 'bad_url', message: 'Only a public http or https address can be watched.' };
  let res;
  try {
    res = await fetchImpl({ url, method: 'GET', headers: { accept: 'text/html,text/plain;q=0.9', 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) JarvisPageWatch/1.0' } }, { allowHttp: true, timeoutMs, maxBytes });
  } catch (err) {
    return { ok: false, code: 'fetch_failed', message: String(err?.message || err).slice(0, 200) };
  }
  if (!res || !res.success) {
    const status = Number(res?.status) || 0;
    if (status === 401 || status === 403) return { ok: false, code: 'sign_in', message: 'This page needs a sign-in. Routines only watch public pages.' };
    const code = res?.code ? String(res.code) : status ? `http_${status}` : 'fetch_failed';
    return { ok: false, code, message: String(res?.error || 'The page could not be read.').slice(0, 200) };
  }
  const type = String(res.headers?.['content-type'] || '').toLowerCase();
  if (type && !type.includes('text/html') && !type.includes('text/plain') && !type.includes('xhtml')) {
    return { ok: false, code: 'not_a_page', message: 'This address is not a web page (it is a file or data).' };
  }
  const raw = typeof res.data === 'string' ? res.data : '';
  if (looksLikeSignIn(raw)) return { ok: false, code: 'sign_in', message: 'This looks like a sign-in page. Routines only watch public pages.' };
  const isHtml = !type || type.includes('html');
  const text = isHtml ? readableText(raw) : raw.replace(/\r/g, '').slice(0, MAX_KEEP_CHARS);
  const titleMatch = isHtml ? /<title[^>]*>([\s\S]{0,300}?)<\/title>/i.exec(raw) : null;
  const title = titleMatch ? decodeEntities(titleMatch[1]).replace(/\s+/g, ' ').trim().slice(0, 120) : '';
  if (!meaningfulLines(text).length) return { ok: false, code: 'no_text', message: 'The page has no readable text (it may need a browser to show it).' };
  const hash = hashOf(text);
  if (!previous || typeof previous.hash !== 'string' || !previous.hash) return { ok: true, first: true, changed: false, hash, text, title };
  if (previous.hash === hash) return { ok: true, changed: false, hash, text, title };
  const summary = diffSummary(previous.text || '', text);
  // Only a reordering of the same lines: not worth a ping.
  if (!summary.added && !summary.removed) return { ok: true, changed: false, hash, text, title };
  return { ok: true, changed: true, hash, text, title, summary: summary.text };
}

module.exports = { checkPage, cleanUrl, readableText, diffSummary, hashOf, meaningfulLines, looksLikeSignIn, MAX_BYTES, TIMEOUT_MS };
