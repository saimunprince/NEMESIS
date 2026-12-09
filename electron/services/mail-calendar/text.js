'use strict';
/**
 * Text helpers for mail and calendar: everything that comes from a mailbox is someone else's text,
 * so it is cut to size, stripped of control characters and turned into plain text here, before it
 * reaches the window or the brain. Outgoing mail is built here too (headers cannot be injected:
 * addresses are checked and line breaks never reach a header).
 */

const ADDRESS_RE = /^[^\s@<>,;:"()[\]\\]+@[^\s@<>,;:"()[\]\\]+\.[^\s@<>,;:"()[\]\\]+$/;

/** One line: no control characters, spaces collapsed, at most `max` characters. */
function line(value, max = 200) {
  const s = String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

/** Many lines: control characters gone (new lines and tabs kept), blank runs shortened, at most `max`. */
function block(value, max = 8000) {
  let s = String(value ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]+/g, '');
  s = s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return s.length > max ? { text: `${s.slice(0, max).trimEnd()}…`, cut: true } : { text: s, cut: false };
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

/** HTML mail → plain text (no scripts, no styles, no tags, entities decoded). */
function htmlToText(html) {
  return String(html ?? '')
    .replace(/<(script|style|head|title)[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote|table)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z0-9]+);/gi, (whole, name) => {
      const key = name.toLowerCase();
      if (key.startsWith('#x')) { const n = parseInt(key.slice(2), 16); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ' '; }
      if (key.startsWith('#')) { const n = parseInt(key.slice(1), 10); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ' '; }
      return ENTITIES[key] ?? whole;
    })
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n');
}

function fromBase64Url(data) {
  try { return Buffer.from(String(data || ''), 'base64url').toString('utf8'); } catch { return ''; }
}

const isAddress = (value) => typeof value === 'string' && value.length <= 254 && ADDRESS_RE.test(value);

/** A list of addresses from the caller → clean list, or { error }. */
function addressList(raw, { field, min = 0, max = 20 } = {}) {
  const list = Array.isArray(raw) ? raw : raw === undefined || raw === null || raw === '' ? [] : String(raw).split(/[,;]/);
  const out = [];
  for (const item of list) {
    const a = String(item ?? '').trim();
    if (!a) continue;
    if (!isAddress(a)) return { error: `${field}_invalid`, value: line(a, 80) };
    if (!out.some((x) => x.toLowerCase() === a.toLowerCase())) out.push(a);
  }
  if (out.length < min) return { error: `${field}_missing` };
  if (out.length > max) return { error: `${field}_too_many` };
  return { value: out };
}

function encodeHeader(text) {
  // eslint-disable-next-line no-control-regex
  return /^[\x20-\x7e]*$/.test(text) ? text : `=?UTF-8?B?${Buffer.from(text, 'utf8').toString('base64')}?=`;
}

/** An RFC 5322 plain-text message (UTF-8, base64 body). Inputs are already checked. */
function buildMime({ from, to, cc = [], subject, body }) {
  const wrapped = Buffer.from(String(body ?? ''), 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');
  const head = [
    ...(from ? [`From: ${from}`] : []),
    `To: ${to.join(', ')}`,
    ...(cc.length ? [`Cc: ${cc.join(', ')}`] : []),
    `Subject: ${encodeHeader(line(subject, 250))}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
  ];
  return `${head.join('\r\n')}\r\n\r\n${wrapped}`;
}

/** A local calendar date "YYYY-MM-DD" → local midnight (epoch ms), or NaN. */
function localDateMs(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(date || ''));
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : NaN;
}

module.exports = { line, block, htmlToText, fromBase64Url, isAddress, addressList, buildMime, encodeHeader, localDateMs };
