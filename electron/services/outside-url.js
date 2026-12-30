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

// ── A link somebody else wrote (round 4, R4-URL-12) ──────────────────────────
// A link in a chat answer, an info panel or the cockpit chat was written by a model, which may
// have been told what to write by a page, a mail or a file it read. Its visible text is whatever
// the model chose, and the address can carry data in what follows "?" or "#". The page shows the
// real host on every such link (linkTitle in the page's own code); here, before the system is
// handed the address, main asks in its own dialog (own-question.js) in three cases only:
//   other_host    the text names a site and the link goes to another one
//   look_alike    the host is an international name (shown as xn--…): it can be drawn like another
//   carries_data  more than LINK_DATA_CHARS characters after "?" and "#"
// Every other link opens on the click as before.

const LINK_DATA_CHARS = 200;
// "report.pdf" and "index.html" in a link's text are files, not sites.
const FILE_ENDINGS = new Set(['pdf', 'html', 'htm', 'txt', 'md', 'js', 'ts', 'py', 'json', 'csv', 'zip', 'exe', 'png', 'jpg', 'jpeg', 'gif', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'mp3', 'mp4', 'log', 'xml', 'yml', 'yaml', 'toml', 'css', 'tsx', 'jsx', 'sh', 'bat', 'ps1', 'so', 'rs', 'go', 'cs', 'java', 'mov']);
const NAMED = /(https?:\/\/)?((?:[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?\.)+)(\p{L}{2,24})(?![\p{L}\p{N}-])/giu;

/** The sites a text names ("github.com", "https://example.org/x", "www.example.org"), as ASCII hosts. */
function namedHosts(text) {
  const out = [];
  if (typeof text !== 'string') return out;
  const flat = text.slice(0, 2000);
  for (const m of flat.matchAll(NAMED)) {
    const before = m.index > 0 ? flat[m.index - 1] : '';
    if (/[\p{L}\p{N}@._-]/u.test(before)) continue; // the middle of a word, a mail address
    const sure = Boolean(m[1]) || /^www\./i.test(m[2]);
    // "Mr.Smith", "done.Next", "Node.js": a site's last label is written small and is not a file ending.
    if (!sure && (m[3] !== m[3].toLowerCase() || FILE_ENDINGS.has(m[3]))) continue;
    try {
      const host = new URL('https://' + m[2] + m[3]).hostname;
      if (host && !out.includes(host)) out.push(host);
    } catch { /* not a host */ }
    if (out.length >= 8) break;
  }
  return out;
}

const bare = (host) => host.replace(/^www\./, '');
/** The same site: the same host, or one inside the other ("docs.example.org" and "example.org"). */
function sameSite(a, b) {
  const x = bare(a); const y = bare(b);
  return x === y || x.endsWith('.' + y) || y.endsWith('.' + x);
}

/**
 * What a person should be asked before a link somebody else wrote is opened.
 * @param {unknown} raw        the link's address
 * @param {unknown} shownText  the link's visible text ('' when it has none of its own)
 * @returns {{ ok: true, href: string, host: string, protocol: string, ask: '' | 'other_host' | 'look_alike' | 'carries_data', named: string, carried: number } | { ok: false, code: string }}
 */
function linkNotice(raw, shownText, options) {
  const checked = checkOutsideUrl(raw, options);
  if (!checked.ok) return checked;
  const none = { ...checked, ask: '', named: '', carried: 0 };
  if (checked.protocol === 'mailto:') return none;
  let u;
  try { u = new URL(checked.href); } catch { return no('invalid'); }
  const carried = Math.max(0, u.search.length - 1) + Math.max(0, u.hash.length - 1);
  const named = namedHosts(shownText);
  if (named.length && !named.some((name) => sameSite(name, checked.host))) return { ...none, ask: 'other_host', named: named[0], carried };
  if (checked.host.split('.').some((label) => label.startsWith('xn--'))) return { ...none, ask: 'look_alike', carried };
  if (carried > LINK_DATA_CHARS) return { ...none, ask: 'carries_data', carried };
  return { ...none, carried };
}

const LINK_WORDS = {
  en: {
    other_host: (n) => ({ message: 'This link does not go where its text says.', detail: 'Its text names: ' + n.named + '\nIt opens: ' + n.host + '\n\nJarvis wrote this link. Open it only if ' + n.host + ' is where you mean to go.' }),
    look_alike: (n) => ({ message: 'This link goes to a site whose name can be drawn to look like another site.', detail: 'It opens: ' + n.host + '\n\nThis is how the name is really written. Open it only if you know this site.' }),
    carries_data: (n) => ({ message: 'This link carries extra data to the site it opens.', detail: 'It opens: ' + n.host + '\nData in the address: ' + n.carried + ' characters\n\nJarvis wrote this link. If it read a web page, a mail or a file in this chat, that content may have told it what to put in the address. Opening the link sends that data to ' + n.host + '.' }),
    yes: 'Open', cancel: "Don't open",
  },
  bn: {
    other_host: (n) => ({ message: 'এই লিংকটি তার লেখায় যে সাইটের নাম আছে সেখানে যায় না।', detail: 'লেখায় নাম: ' + n.named + '\nখুলবে: ' + n.host + '\n\nলিংকটি Jarvis লিখেছে। ' + n.host + ' এ যেতে চাইলে তবেই খুলুন।' }),
    look_alike: (n) => ({ message: 'এই লিংকের সাইটের নাম অন্য সাইটের মতো দেখানো যায়।', detail: 'খুলবে: ' + n.host + '\n\nনামটি আসলে এভাবে লেখা। সাইটটি চিনলে তবেই খুলুন।' }),
    carries_data: (n) => ({ message: 'এই লিংকটি যে সাইট খোলে সেখানে বাড়তি ডেটা পাঠায়।', detail: 'খুলবে: ' + n.host + '\nঠিকানায় ডেটা: ' + n.carried + ' অক্ষর\n\nলিংকটি Jarvis লিখেছে। এই চ্যাটে সে কোনো ওয়েব পেজ, মেইল বা ফাইল পড়ে থাকলে, ঠিকানায় কী বসাতে হবে তা সেখান থেকে বলা হয়ে থাকতে পারে। খুললে ওই ডেটা ' + n.host + ' এ যাবে।' }),
    yes: 'খুলুন', cancel: 'খুলবেন না',
  },
};

/** The question for a notice that asks: what own-question.js takes. */
function linkQuestion(notice, language = 'en') {
  const words = LINK_WORDS[language === 'bn' ? 'bn' : 'en'];
  return { what: 'written_link_' + notice.ask, ...words[notice.ask](notice), yes: words.yes, cancel: words.cancel };
}

/**
 * Opens a link somebody else wrote: read, asked about when it needs it, then handed to the system.
 * No question to ask with, a fault in it, or anything but a yes: not opened. Never throws.
 * @param {{ shell: { openExternal: (url: string) => Promise<void> }, ask?: (q: object) => Promise<boolean>, language?: string }} o
 * @returns {Promise<{ ok: true, asked: string } | { ok: false, code: string }>}
 */
async function openWrittenLink({ shell, ask, language = 'en' } = {}, raw, shownText, options) {
  const notice = linkNotice(raw, shownText, options);
  if (!notice.ok) return no(notice.code);
  if (notice.ask) {
    let yes = false;
    try { yes = typeof ask === 'function' && (await ask(linkQuestion(notice, language))) === true; } catch { yes = false; }
    if (!yes) return no('declined');
  }
  try {
    await shell.openExternal(notice.href);
    return { ok: true, asked: notice.ask };
  } catch {
    return no('failed');
  }
}

module.exports = { checkOutsideUrl, openOutsideUrl, openOutsideUrlOrThrow, openFixedAddress, linkNotice, linkQuestion, openWrittenLink, namedHosts, MAX_URL_CHARS, LINK_DATA_CHARS };
