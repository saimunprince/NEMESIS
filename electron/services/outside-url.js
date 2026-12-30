'use strict';
/**
 * The app's one reading of an address before it is handed to the system to open in the user's own
 * browser or mail program (shell.openExternal). Production readiness round 4, R4-URL.
 *
 * An address reaches here from a link in a chat answer or an info panel, a pop-up or navigation a
 * page tried, the cockpit, the world feed, a video the brain picked, and the app's own sign-in
 * pages. Most of those texts were written by a model or by a website, so the text is read once,
 * here, and what is handed on is the address as the app read it, never the text it was given.
 *
 * Allowed: https; mailto and http only where the caller says so.
 * Refused: every other scheme (javascript, data, file, vbscript, blob, about, chrome, ms-*,
 * search-ms and any other protocol handler), a network share (\\host\share, //host/share), a
 * backslash anywhere (browsers read it as a slash, so `https://good.example\@evil.example` is not
 * where it looks), `user:password@`, white space, control, invisible and text-direction
 * characters, a percent-encoded host, a numeric host in any form but four plain decimal parts
 * (2130706433, 0x7f.1, 0177.0.0.1, 127.1), a bad port, and an address that starts with a dash.
 *
 * The host comes back in ASCII (an international name as xn--…), so a look-alike letter cannot
 * pass for a known site wherever it is shown.
 *
 * The engine has the same rules in jarvis_voice/url_gate.py. The built-in browser, the web agent
 * and the app's own fetches have theirs in browser/guards.js and safe-fetch.js (public addresses
 * only, checked again at every hop); this file is for what leaves to the system.
 */

const MAX_URL_CHARS = 4000;
const SCHEME = /^([A-Za-z][A-Za-z0-9+.-]*):/;
// White space, control, format (invisible and direction marks), private-use, unassigned, surrogates.
const HIDDEN = /[\s\p{Z}\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}]/u;
// Joiners that Bangla and other scripts need inside a word: allowed after the host, never in it.
const HIDDEN_BUT_JOINERS = /[\s\p{Z}\p{Cc}\p{Co}\p{Cn}\p{Cs}]|(?![\u200c\u200d])\p{Cf}/u;
const NUMBER_LABEL = /^(?:\d+|0x[0-9a-f]*)$/i;
const PLAIN_PART = /^(?:0|[1-9]\d{0,2})$/;

const no = (code) => ({ ok: false, code });

function plainIpv4(host) {
  const parts = host.split('.');
  return parts.length === 4 && parts.every((p) => PLAIN_PART.test(p) && Number(p) <= 255);
}

/**
 * @param {unknown} raw
 * @param {{ mailto?: boolean, http?: boolean }} [o]
 * @returns {{ ok: true, href: string, host: string, protocol: string } | { ok: false, code: string }}
 */
function checkOutsideUrl(raw, { mailto = false, http = false } = {}) {
  if (typeof raw !== 'string') return no('invalid');
  const text = raw.replace(/^ +| +$/g, '');
  if (!text) return no('invalid');
  if (text.length > MAX_URL_CHARS) return no('too_long');
  if (HIDDEN_BUT_JOINERS.test(text)) return no('hidden_chars');
  if (text.includes('\\')) return no('backslash');
  if (text.startsWith('-')) return no('option');
  const found = SCHEME.exec(text);
  if (!found) return no('no_scheme');
  const scheme = found[1].toLowerCase();
  if (scheme === 'mailto') {
    if (!mailto) return no('scheme');
    let m;
    try { m = new URL(text); } catch { return no('invalid'); }
    return { ok: true, href: m.href, host: '', protocol: 'mailto:' };
  }
  if (scheme !== 'https' && !(scheme === 'http' && http)) return no('scheme');
  let rest = text.slice(found[0].length);
  if (!rest.startsWith('//') || rest.startsWith('///')) return no('malformed');
  rest = rest.slice(2);
  const cut = rest.search(/[/?#]/);
  const authority = cut < 0 ? rest : rest.slice(0, cut);
  if (authority.includes('@')) return no('credentials');
  if (HIDDEN.test(authority)) return no('hidden_chars');
  if (authority.includes('%')) return no('host');
  let hostText = authority;
  let portText = null;
  if (authority.startsWith('[')) {
    const end = authority.indexOf(']');
    if (end < 0) return no('host');
    hostText = authority.slice(0, end + 1);
    const after = authority.slice(end + 1);
    if (after && !after.startsWith(':')) return no('host');
    if (after) portText = after.slice(1);
  } else {
    const colon = authority.indexOf(':');
    if (colon >= 0) { hostText = authority.slice(0, colon); portText = authority.slice(colon + 1); }
    const name = hostText.toLowerCase().replace(/\.$/, '');
    if (!name) return no('host');
    const labels = name.split('.');
    if (labels.some((l) => !l || l.startsWith('-') || l.endsWith('-'))) return no('host');
    // A browser reads a host whose last label is a number as an IPv4 address, in decimal, octal or
    // hex and with one to four parts. Only four plain decimal parts are taken.
    if (NUMBER_LABEL.test(labels[labels.length - 1]) && !plainIpv4(name)) return no('numeric_host');
  }
  if (portText !== null && (!/^\d{1,5}$/.test(portText) || Number(portText) < 1 || Number(portText) > 65535)) return no('port');
  let u;
  try { u = new URL(text); } catch { return no('host'); }
  // The standard parser is the last word on what the system will be given: it must agree.
  if (u.protocol !== `${scheme}:` || u.username || u.password || !u.hostname) return no('host');
  return { ok: true, href: u.href, host: u.hostname.replace(/^\[|\]$/g, ''), protocol: u.protocol };
}

/**
 * Check, then hand the address as read to the system. Never throws.
 * @param {{ openExternal: (url: string) => Promise<void> }} shell
 * @returns {Promise<{ ok: true } | { ok: false, code: string }>}
 */
async function openOutsideUrl(shell, raw, options) {
  const checked = checkOutsideUrl(raw, options);
  if (!checked.ok) return no(checked.code);
  try {
    await shell.openExternal(checked.href);
    return { ok: true };
  } catch {
    return no('failed');
  }
}

/**
 * For the app's own fixed addresses (a settings page such as `ms-settings:`): opened only when the
 * text is, letter for letter, one of the addresses the caller wrote in its own file.
 * @param {{ openExternal: (url: string) => Promise<void> }} shell
 * @param {unknown} address
 * @param {readonly string[]} fixed
 */
function openFixedAddress(shell, address, fixed) {
  if (typeof address !== 'string' || !Array.isArray(fixed) || !fixed.includes(address)) return Promise.reject(new Error('not_a_fixed_address'));
  return shell.openExternal(address);
}

/**
 * Like openOutsideUrl, for callers that take a failure as a thrown error (sign-in pages, a video,
 * a news story): a refused address throws its reason, and the system's own error passes through.
 */
async function openOutsideUrlOrThrow(shell, raw, options) {
  const checked = checkOutsideUrl(raw, options);
  if (!checked.ok) throw new Error(`address refused (${checked.code})`);
  await shell.openExternal(checked.href);
}

module.exports = { checkOutsideUrl, openOutsideUrl, openOutsideUrlOrThrow, openFixedAddress, MAX_URL_CHARS };
