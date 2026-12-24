'use strict';
// Written from docs/cleanroom/memory.md (clean-room, 24 Dec 2026).
//
// The gatekeeper in front of the memory file. Memory keeps every turn word for word in a plain
// SQLite file, so passwords, one-time codes, PINs, card numbers, keys and ID numbers are
// replaced by "[redacted <kind>]" before anything is written. The opposite mistake matters
// just as much: phone numbers, prices, dates, years and order numbers are real memories.
// Digits alone never cause masking; there must be a checksum, a known shape or a nearby
// keyword. Text in, text out: no I/O.

const KINDS = Object.freeze(['card', 'cvv', 'otp', 'password', 'api_key', 'private_key', 'cnic', 'iban', 'bank_account']);

// Stronger kinds win when two findings overlap.
const STRENGTH = ['password', 'otp', 'cvv', 'card', 'bank_account', 'cnic', 'iban', 'api_key', 'private_key'];
const rank = (kind) => STRENGTH.indexOf(kind);

const PLACEHOLDER = /\[redacted [a-z_]+\]/g;
const MAX_ROUNDS = 6;

// ── shared text helpers ──────────────────────────────────────────────────────────────────────

const NB = '(?<![\\p{L}\\p{M}\\p{N}])'; // nothing word-like before
const NA = '(?![\\p{L}\\p{M}])';        // no letter after (a digit may be glued on)
const NW = '(?![\\p{L}\\p{M}\\p{N}])';  // nothing word-like after
const LETTER = /[\p{L}\p{M}]/u;
const WORDCH = /[\p{L}\p{M}\p{N}]/u;
const isDigit = (c) => c >= '0' && c <= '9';

// A same-length copy used for matching: foreign digits as ASCII, odd spaces as ' ', dashes as '-'.
function prepare(text) {
  return text
    .replace(/[\u0660-\u0669]/g, (c) => String(c.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (c) => String(c.charCodeAt(0) - 0x06f0))
    .replace(/[\u0966-\u096f]/g, (c) => String(c.charCodeAt(0) - 0x0966))
    .replace(/[\u09e6-\u09ef]/g, (c) => String(c.charCodeAt(0) - 0x09e6))
    .replace(/[\u00a0\u2007\u2009\u202f]/g, ' ')
    .replace(/[\u2010-\u2013\u2212]/g, '-');
}

const alt = (list) => list.join('|');

// ── "this number is an amount or a time" ─────────────────────────────────────────────────────

const MONEY_BEFORE = new RegExp(`(?:${NB}(?:rs\\.?|pkr|inr|usd|rupees|rupay|روپے|रुपये|रुपए)|[$₨₹€£])\\s*$`, 'iu');
const UNIT_AFTER = new RegExp(`^\\s*(?:%|(?:${alt([
  'characters?', 'dollars?', 'minutes?', 'seconds?', 'digits?', 'months?', 'percent', 'rupees?', 'chars?',
  'ghanta', 'ghante', 'hours?', 'items?', 'lines?', 'mahina', 'mahine', 'users?', 'years?', 'days?',
  'mins?', 'secs?', 'times', 'مہینے', 'گھنٹے', 'महीने', 'रुपये', 'ঘণ্টা', 'মিনিট', 'baar', 'baje', 'dafa',
  'hrs?', 'saal', 'yrs?', 'روپے', 'घंटे', 'मिनट', 'টাকা', 'din', 'sal', 'بجے', 'سال', 'منٹ', 'दिन', 'बजे',
  'साल', 'দিন', 'বছর', 'মাস', 'am', 'gb', 'kg', 'km', 'mb', 'pm', 'px', 'rs', 'دن',
])})${NA})`, 'iu');
const YEAR_POSTPOSITION = new RegExp(`^\\s+(?:${alt([
  'main', 'mein', 'saal', 'sale', 'wala', 'wale', 'wali', 'সালে', 'sal', 'tak', 'میں', 'में', 'সাল', 'ka',
  'ke', 'ki', 'ko', 'me', 'se', 'te', 'تک', 'سے', 'کا', 'کو', 'کی', 'کے', 'का', 'की', 'के', 'को', 'तक',
  'से', 'তে', 'e', 'এ',
])})${NA}`, 'iu');
const DATE_WORD_AFTER = new RegExp(`^\\s+(?:${alt([
  'er moddhe', 'porjonto', 'এর মধ্যে', 'between', 'পর্যন্ত', 'season', 'tarikh', 'theke', 'تاریخ', 'तारीख',
  'তারিখ', 'date', 'থেকে', 'to',
])})${NA}`, 'iu');

// s[start, end) holds the digits. Kept when money precedes, a unit follows, it is a year with
// a postposition, or a dashed value is a year range or followed by a date word.
function isQuantity(s, start, end) {
  const before = s.slice(Math.max(0, start - 12), start);
  const after = s.slice(end, end + 24);
  const value = s.slice(start, end);
  if (MONEY_BEFORE.test(before)) return true;
  if (UNIT_AFTER.test(after)) return true;
  if (/^(?:19|20)\d{2}$/.test(value) && YEAR_POSTPOSITION.test(after)) return true;
  if (value.includes('-')) {
    if (/^(?:19|20)\d{2}-\d{2}$/.test(value)) return true;
    if (DATE_WORD_AFTER.test(after)) return true;
  }
  return false;
}

// After a code: no more digits, no ".5" / ":30" / "/7", no letter.
function cleanEnd(s, end) {
  const next = s[end] || '';
  if (isDigit(next) || LETTER.test(next)) return false;
  if (/[.,:/]/.test(next) && isDigit(s[end + 1] || '')) return false;
  return true;
}

// ── private keys ─────────────────────────────────────────────────────────────────────────────

function findPrivateKeys(s, push) {
  const head = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/gi;
  let m;
  while ((m = head.exec(s))) {
    const from = m.index;
    const after = m.index + m[0].length;
    const tail = /-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/i.exec(s.slice(after));
    let to;
    if (tail) {
      to = after + tail.index + tail[0].length;
    } else {
      const body = /^(?:\s*[A-Za-z0-9+/=]{16,})+/.exec(s.slice(after));
      to = after + (body ? body[0].length : 0);
    }
    push(from, to, 'private_key');
    head.lastIndex = to;
  }
}

// ── api keys ─────────────────────────────────────────────────────────────────────────────────

// Every -/_ part is a word, a number, a word with up to 4 digits, or up to 4 digits + 5 letters.
function madeOfWords(token) {
  return token.split(/[-_]+/).filter(Boolean)
    .every((p) => /^[a-z]+$/i.test(p) || /^\d+$/.test(p) || /^[a-z]+\d{1,4}$/i.test(p) || /^\d{1,4}[a-z]{1,5}$/i.test(p));
}

const KNOWN_KEYS = [
  { re: /sk-[A-Za-z0-9_-]{20,}/g, wordy: true },
  { re: /[spr]k_(?:live|test)_[A-Za-z0-9]{16,}/g },
  { re: /whsec_[A-Za-z0-9]{16,}/g },
  { re: /AIza[A-Za-z0-9_-]{30,}/g },
  { re: /gh[pous]_[A-Za-z0-9]{20,}/g },
  { re: /github_pat_[A-Za-z0-9_]{20,}/g },
  { re: /xox[bpa]-[A-Za-z0-9-]{10,}/g },
  { re: /AKIA[A-Z0-9]{16}(?![A-Z0-9])/g },
  { re: /polar_[A-Za-z0-9_-]{20,}/g, wordy: true },
  { re: /hf_[A-Za-z0-9_-]{20,}/g, wordy: true },
  { re: /gsk_[A-Za-z0-9]{20,}/g },
  { re: /sb_secret_[A-Za-z0-9_-]{16,}/g },
  { re: /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{3,}/g },
];

function entropyBits(str) {
  const counts = new Map();
  for (const c of str) counts.set(c, (counts.get(c) || 0) + 1);
  let bits = 0;
  for (const n of counts.values()) {
    const p = n / str.length;
    bits -= p * Math.log2(p);
  }
  return bits;
}

// camelCase / snake_case code names such as handleGen3SubscriptionRenewalWebhookEvent.
function looksLikeIdentifier(token) {
  const digitGroups = (token.match(/\d+/g) || []).length;
  if (digitGroups > 2) return false;
  const chunks = token.match(/[A-Z]?[a-z]+|[A-Z]+(?![a-z])/g) || [];
  let letters = 0;
  let readable = 0;
  for (const c of chunks) {
    letters += c.length;
    const vowels = (c.match(/[aeiouy]/gi) || []).length;
    if (c.length >= 3 && c.length <= 20 && vowels / c.length >= 0.2 && vowels / c.length <= 0.7) readable += c.length;
  }
  return letters > 0 && readable / letters >= 0.8;
}

const HASH_LABEL = /(?:commit|sha(?:-?\d+)?|md5|hash|checksum)\s*[:=#]?\s*$/i;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

function randomToken(token) {
  const rest = token.replace(UUID, '');
  if (rest.length < 32) return false;
  if (!/[A-Za-z]/.test(rest) || !/\d/.test(rest)) return false;
  if (madeOfWords(rest) || looksLikeIdentifier(rest)) return false;
  const hexOnly = /^(?:0x)?[0-9a-f]+$/i.test(rest);
  return entropyBits(rest) >= (hexOnly ? 3.0 : 3.5);
}

function findApiKeys(s, push) {
  for (const { re, wordy } of KNOWN_KEYS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(s))) {
      const prev = s[m.index - 1] || '';
      if (/[A-Za-z0-9_-]/.test(prev)) continue;
      if (wordy && (!/\d/.test(m[0]) || madeOfWords(m[0]))) continue;
      push(m.index, m.index + m[0].length, 'api_key');
    }
  }
  if (!/\d/.test(s)) return;
  const run = /[A-Za-z0-9_-]{32,}/g;
  let m;
  while ((m = run.exec(s))) {
    const from = m.index;
    const to = from + m[0].length;
    if (/^\.[A-Za-z0-9]{1,5}(?![A-Za-z0-9])/.test(s.slice(to, to + 7))) continue;
    if (HASH_LABEL.test(s.slice(Math.max(0, from - 16), from))) continue;
    if (randomToken(m[0])) push(from, to, 'api_key');
  }
}

// ── passwords ────────────────────────────────────────────────────────────────────────────────

const ORDINARY = new Set((
  'a hoga tha kia mila apna karna mera bata gaya diya kya yaad need changed undefined expired required ' +
  'updated protected saved valid invalid field old could should would and hard be de hide safe unsafe ' +
  'change the visible simple same none type here there mere expire please update value save chahiye of ' +
  'changing string setting long strong wrong length with hai nahi sahi bhi nhi thi apni meri gayi bhej ' +
  'weak click blank ok mil nil still will null bhool bhul from an can boolean hidden forgotten in ' +
  'again hain nahin on batao do rakho likho bhejo no karo also to kar number manager her enter their ' +
  'or for our your was needs yes settings is his this its at that galat format correct incorrect ' +
  'secret set reset right it submit forgot not short must but input text new show okay by only my easy ' +
  'empty '
).split(/\s+/));

function isOrdinary(value) {
  const parts = value.toLowerCase().split(/\s+/).filter(Boolean);
  if (!parts.length) return true;
  return parts.every((p) => ORDINARY.has(p) || /^(?:pass(?:word|code|wd)?s?|pwd)$/.test(p));
}

const PW_KEYWORD = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_])(?:${[
  '(?<glued>[a-z0-9_]*?(?:password|passwd))',
  '(?<full>pass ?word|passwrd|pasword|pass ?code|passphrase|پاس ?ورڈ|पासवर्ड)',
  '(?<short>(?:[a-z0-9_]*_)?(?:pwd|pass|pw))',
].join('|')})${NA}`, 'giu');

const COPULA = 'is|was|hai|hay|hy|he|ہے|है';
const PW_FILLER = new RegExp(`^\\s+(?:to|toh|ye|yeh|yah|یہ|تو|ये|तो)${NA}`, 'iu');
const PW_FOR_OF = new RegExp(`^\\s+(?:for|of)(?:\\s+[^\\s:=]+){1,4}?(?=\\s*(?:[:=]|->|=>)|\\s+(?:${COPULA})\\s)`, 'iu');
const PW_ASSIGN = /^\s*(==|:=|=>|-{1,3}>|[:=])\s*/;
const PW_COPULA = new RegExp(`^\\s+(?:${COPULA})(\\s*:)?\\s+`, 'iu');
const OWNER_BEFORE = new RegExp(`${NB}(?:mera|meri|mere|my|our|apna|apni|apne|hamara|hamari|tumhara|tumhari|tera|teri|ka|ki|ke|میرا|میری|ہمارا|کا|کی|के|का|की|मेरा|मेरी|हमारा)\\s+$`, 'iu');
const CLOSER_AFTER = new RegExp(`^\\s+(?:hai|hay|tha|thi|he|ہے|تھا|تھی|है|था|थी)${NA}`, 'iu');
const CLAUSE_END = new RegExp(`^\\s*(?:$|[.,;:!?)\\]}]|(?:and|aur|or|ya|but|lekin|magar|so|then|phir|hai)${NA})`, 'iu');
const QUOTE_PAIRS = { '"': '"', "'": "'", '“': '”', '`': '`', '‘': '’' };
const SCRIPT_WORD = /^[\u0600-\u06ff\u0750-\u077f\u0900-\u097f]+$/;
const SYMBOL = /[\d!@#$%^&*+=?~|\\_]/;

function readValue(s, at, assignEq) {
  const q = s[at];
  if (QUOTE_PAIRS[q]) {
    const close = s.indexOf(QUOTE_PAIRS[q], at + 1);
    if (close > at + 1 && close - at - 1 <= 80) {
      return { from: at + 1, to: close, text: s.slice(at + 1, close), quoted: true };
    }
    return null;
  }
  const run = /^\S+/.exec(s.slice(at, at + 400));
  if (!run) return null;
  let from = at;
  let text = run[0];
  const lead = /^[[({<"'“”‘’]+/.exec(text);
  if (lead) { from += lead[0].length; text = text.slice(lead[0].length); }
  if (assignEq) {
    const amp = /&[A-Za-z_][A-Za-z0-9_]*=/.exec(text);
    if (amp) text = text.slice(0, amp.index);
  }
  for (;;) {
    const before = text;
    text = text.replace(/[.,;:)\]}>"'”’]+$/, '');
    if (/[!?]+$/.test(text)) {
      const core = text.replace(/[!?]+$/, '');
      if (!SYMBOL.test(core)) text = core;
    }
    if (text === before) break;
  }
  if (!text) return null;
  return { from, to: from + text.length, text, quoted: false };
}

function neverPassword(v) {
  const t = v.text;
  if (t.length > 128) return true;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t) || /^www\./i.test(t)) return true;
  if (/^(?:[a-z]:\\|\/|\.\/|~\/)/i.test(t)) return true;
  if (/^[*•●·]+$/.test(t)) return true;
  if (/^\d+(?:\.\d+)?%$/.test(t)) return true;
  if (/^\d+(?:[/:.]\d+)+$/.test(t)) return true;
  return false;
}

function digitsOnlyOk(s, v) {
  if (!/^\d+$/.test(v.text)) return true;
  return v.text.length >= 4 && !isQuantity(s, v.from, v.to);
}

function judgePassword(s, kwStart, v, strength, assignOp) {
  if (neverPassword(v) || !digitsOnlyOk(s, v)) return false;
  const t = v.text;
  const after = s.slice(v.to + (v.quoted ? 1 : 0), v.to + 60);
  if (strength === 'assign') {
    if (t.length < 3 || isOrdinary(t) || SCRIPT_WORD.test(t)) return false;
    if (assignOp === '=' && !v.quoted && (/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(t) || t.includes('('))) return false;
    return true;
  }
  if (strength === 'copula') {
    if (v.quoted) return !isOrdinary(t);
    if (SYMBOL.test(t)) return t.length >= 3;
    if (/^[\p{L}\p{M}]+$/u.test(t) && t.length >= 3 && !isOrdinary(t) && !SCRIPT_WORD.test(t)) return CLAUSE_END.test(after);
    return false;
  }
  // directly after the keyword
  const closing = CLOSER_AFTER.test(after);
  const owner = OWNER_BEFORE.test(s.slice(Math.max(0, kwStart - 20), kwStart));
  if (v.quoted) return !isOrdinary(t) && (closing || owner);
  if (SYMBOL.test(t)) {
    if (/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(t)) return false;
    if (/^\d+$/.test(t)) {
      if (/^\s\d/.test(after)) return false;
      if (/^(?:03\d{9}|\+?92\d{10})$/.test(t)) return false;
      if (/^\s+(?:par|pe|ko)(?![\p{L}])/iu.test(after) && !closing) return false;
      return t.length >= 4;
    }
    return t.length >= 6 || (t.length >= 3 && closing);
  }
  return owner && closing && /^[A-Za-z]{4,}$/.test(t) && !isOrdinary(t);
}

function findPasswords(s, push) {
  PW_KEYWORD.lastIndex = 0;
  let m;
  while ((m = PW_KEYWORD.exec(s))) {
    const kwStart = m.index;
    let pos = m.index + m[0].length;
    const g = m.groups;
    const needsAssign = Boolean(g.short) || (g.glued && /^passwd$/i.test(g.glued));
    if (/^["'”’]/.test(s[pos] || '')) pos += 1;
    for (let k = 0; k < 2; k++) {
      const f = PW_FILLER.exec(s.slice(pos, pos + 20));
      if (!f) break;
      pos += f[0].length;
    }
    const forOf = PW_FOR_OF.exec(s.slice(pos, pos + 120));
    if (forOf) pos += forOf[0].length;
    const rest = s.slice(pos, pos + 40);
    let strength;
    let op = '';
    let a = PW_ASSIGN.exec(rest);
    if (a) {
      if (a[1] === '==') continue;
      strength = 'assign';
      op = a[1];
      pos += a[0].length;
    } else if ((a = PW_COPULA.exec(rest))) {
      strength = a[1] ? 'assign' : 'copula';
      pos += a[0].length;
    } else if ((a = /^\s+/.exec(rest))) {
      strength = 'direct';
      pos += a[0].length;
    } else continue;
    if (needsAssign && strength !== 'assign') continue;
    if (s[pos] === '=') continue; // "= =" style comparison
    const v = readValue(s, pos, op === '=');
    if (v && judgePassword(s, kwStart, v, strength, op)) push(v.from, v.to, 'password');
  }
  // scheme://user:SECRET@host — the secret is up to the last @ before the path.
  // The scheme must start a word, so a long run of letters is not rescanned from every position.
  const url = /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:([^\s/]+)@/gi;
  while (s.includes('://') && (m = url.exec(s))) {
    const secret = m[1];
    if (secret.length < 3 || secret.length > 128) continue;
    const from = m.index + m[0].length - 1 - secret.length;
    push(from, from + secret.length, 'password');
  }
}

// ── cards ────────────────────────────────────────────────────────────────────────────────────

function luhn(digits) {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

const CARD_GROUPINGS = new Set(['4,4,4,4', '4,4,4,4,3', '4,6,5', '4,6,4']);

function cardGrouping(lengths, wholeRun) {
  if (lengths.length === 1) return true;
  if (CARD_GROUPINGS.has(lengths.join(','))) return true;
  if (!wholeRun) return false;
  const first = lengths[0];
  if (first > 4) return false;
  const last = lengths[lengths.length - 1];
  return lengths.slice(0, -1).every((n) => n === first) && last <= first;
}

function findCards(s, push) {
  const run = /\d(?:[ -]?\d)*/g;
  let m;
  while ((m = run.exec(s))) {
    const from = m.index;
    const to = from + m[0].length;
    const prev = s[from - 1] || '';
    if (/[\p{L}\p{M}_+]/u.test(prev)) continue;
    if (/[.,]/.test(prev) && isDigit(s[from - 2] || '')) continue;
    if (/[\p{L}\p{M}_]/u.test(s[to] || '')) continue;
    if (/imei/i.test(s.slice(Math.max(0, from - 24), from))) continue;
    const groups = [];
    const g = /\d+/g;
    let gm;
    while ((gm = g.exec(m[0]))) groups.push({ at: from + gm.index, digits: gm[0] });
    const total = groups.reduce((n, x) => n + x.digits.length, 0);
    if (total < 13) continue;
    let best = null;
    for (let i = 0; i < groups.length; i++) {
      let digits = '';
      for (let j = i; j < groups.length; j++) {
        digits += groups[j].digits;
        if (digits.length > 19) break;
        if (digits.length < 13) continue;
        if (!/^(?:2[2-7]|[3-6])/.test(digits)) continue;
        const lengths = groups.slice(i, j + 1).map((x) => x.digits.length);
        if (!cardGrouping(lengths, i === 0 && j === groups.length - 1)) continue;
        if (!luhn(digits)) continue;
        if (!best || digits.length > best.len) {
          best = { len: digits.length, from: groups[i].at, to: groups[j].at + groups[j].digits.length };
        }
      }
    }
    if (best) push(best.from, best.to, 'card');
  }
}

// ── cvv ──────────────────────────────────────────────────────────────────────────────────────

const CVV_WORD = new RegExp(`${NB}(?:cvv2?|cvc2?|cv2|security code|card verification (?:code|value|number)|سی وی وی|सीवीवी)(?![\\p{L}\\p{M}])`, 'giu');

function findCvv(s, push) {
  CVV_WORD.lastIndex = 0;
  let m;
  while ((m = CVV_WORD.exec(s))) {
    const start = m.index + m[0].length;
    const gap = /^[^\d.!?۔\n]{0,16}/.exec(s.slice(start, start + 20))[0];
    const at = start + gap.length;
    const num = /^\d{3,4}/.exec(s.slice(at, at + 5));
    if (!num) continue;
    const end = at + num[0].length;
    if (!cleanEnd(s, end) || isQuantity(s, at, end)) continue;
    push(at, end, 'cvv');
  }
}

// ── one-time codes and PINs ──────────────────────────────────────────────────────────────────

const OTP_STRONG = [
  'o\\.?\\s?t\\.?\\s?p\\.?', 'one[ -]?time (?:password|passcode|pin|code)', 'pass ?code', 'm-?pin', 't-?pin',
  'او ?ٹی ?پی', 'ون ٹائم پاس ورڈ', 'ओटीपी', 'ওটিপি', 'پاس ?کوڈ', 'पासकोड', 'পাসকোড',
];
const OTP_PREFIX = [
  'authentication', 'confirmation', 'verification', 'transaction', 'activation', 'वेरिफिकेशन',
  'ভেরিফিকেশন', 'اے ٹی ایم', 'ویریفکیشن', 'security', 'কার্ডের', 'credit', 'تصدیقی', 'لاگ ان', 'debit',
  'login', 'एटीएम', 'कार्ड', 'लॉगिन', 'এটিএম', 'কার্ড', 'auth', 'card', 'کارڈ', 'লগইন', '2fa', 'atm',
  'otp', 'sim', 'sms', 'upi',
];
const OTP_POSTAL = ['pin ?code', 'پن ?کوڈ', 'पिन ?कोड', 'পিন ?কোড'];
const OTP_WEAK = ['code', 'pin', 'کوڈ', 'پن', 'कोड', 'पिन', 'পিন', 'কোড'];
const BN_SUFFIX = '(?: ?(?:টা|টি))?';

const OTP_KEYWORD = new RegExp(`${NB}(?:${[
  `(?<strong>${alt(OTP_STRONG)})`,
  `(?<prefixed>(?:${alt(OTP_PREFIX)})\\s+(?:(?:ka|ki|ke|er|এর)\\s+)?(?:${alt(OTP_WEAK)}))`,
  `(?<postal>${alt(OTP_POSTAL)})`,
  `(?<weak>${alt(OTP_WEAK)})`,
].join('|')})${BN_SUFFIX}${NA}`, 'giu');

const NOT_SECRET_LABELS = new Set([
  'javascript', 'dialling', 'discount', 'employee', 'referral', 'response', 'tracking', 'پروموکوڈ',
  'booking', 'country', 'dialing', 'machine', 'product', 'student', 'subject', 'voucher', 'ڈسکاؤنٹ',
  'পোস্টাল', 'binary', 'branch', 'colour', 'coupon', 'course', 'invite', 'postal', 'python', 'source',
  'status', 'studio', 'visual', 'पोस्टल', 'प्रोमो', 'এরিয়া', 'প্রোমো', 'cheat', 'color', 'dress', 'error',
  'model', 'morse', 'promo', 'swift', 'ایریا', 'پرومو', 'پوسٹل', 'एरिया', 'পোস্ট', 'area', 'city', 'dial',
  'exit', 'html', 'http', 'ifsc', 'item', 'java', 'part', 'post', 'sort', 'ایرر', 'কুপন', 'bar', 'css',
  'hex', 'sku', 'std', 'zip', 'شہر', 'एरर', 'शहर', 'এরর', 'জিপ', 'hs', 'js', 'qr', 'vs',
]);

const CONNECTOR_WORDS = new Set([
  'received', 'hocche', 'number', 'নম্বর', 'হচ্ছে', 'aaya', 'hain', 'holo', 'mila', 'نمبر', 'नंबर', 'मिला',
  'aya', 'hai', 'hay', 'num', 'tha', 'thi', 'toh', 'was', 'yeh', 'آیا', 'تھا', 'تھی', 'ملا', 'ہیں', 'आया',
  'हैं', 'হলো', 'he', 'hy', 'is', 'no', 'ta', 'ti', 'to', 'ye', 'ہے', 'یہ', 'था', 'थी', 'ये', 'है', 'টা',
  'টি', 'হল',
]);
const RIGHT_AFTER_WORDS = new Set(['is', 'was', 'ta', 'ti', 'holo', 'hocche', 'number', 'no', 'হলো', 'হচ্ছে', 'টা', 'টি', 'নম্বর']);

// A code-shaped digit cluster starting exactly at `at`, or null.
function clusterAt(s, at) {
  if (!isDigit(s[at] || '') || isDigit(s[at - 1] || '')) return null;
  const m = /^\d{1,8}(?:[ -]\d{1,8})*/.exec(s.slice(at, at + 40));
  if (!m) return null;
  const text = m[0];
  const end = at + text.length;
  if (text.includes('-')) {
    if (!/^\d{2,4}-\d{2,4}$/.test(text)) return null;
    return { from: at, to: end, text, dashed: true, sms: /^\d{3}-\d{3}$/.test(text) };
  }
  const n = text.replace(/ /g, '').length;
  if (n < 4 || n > 8) return null;
  return { from: at, to: end, text, dashed: false, sms: false };
}

function sentenceWindow(s, from, limit) {
  const piece = s.slice(from, from + limit);
  const stop = /[!?۔\n]|\.(?=\s|$)/g;
  let m;
  while ((m = stop.exec(piece))) {
    if (m[0] === '.') {
      const head = piece.slice(0, m.index).toLowerCase();
      if (/(?:^|[^\p{L}])(?:rs|no)$/u.test(head)) continue;
    }
    return piece.slice(0, m.index);
  }
  return piece;
}

function afterStrong(s, kwEnd) {
  const win = sentenceWindow(s, kwEnd, 48);
  const found = [];
  const d = /\d/g;
  let m;
  while ((m = d.exec(win))) {
    const at = kwEnd + m.index;
    if (isDigit(s[at - 1] || '')) continue;
    const c = clusterAt(s, at);
    if (!c) {
      const skip = /^\d+(?:[ -]\d+)*/.exec(win.slice(m.index));
      d.lastIndex = m.index + skip[0].length;
      continue;
    }
    d.lastIndex = m.index + c.text.length;
    if (m.index > 0 && LETTER.test(s[at - 1] || '')) continue;
    if (!cleanEnd(s, c.to) || isQuantity(s, c.from, c.to)) continue;
    const lead = s.slice(kwEnd, at);
    if (c.dashed && !c.sms) {
      const words = lead.trim().replace(/^[:=#-]\s*/, '').split(/\s+/).filter(Boolean)
        .map((w) => w.replace(/[:=]$/, '').toLowerCase());
      if (!words.every((w) => RIGHT_AFTER_WORDS.has(w))) continue;
    }
    const preferred = new RegExp(`(?:[:=]|${NB}(?:${COPULA}|holo|হলো|হচ্ছে))\\s*$`, 'iu').test(lead);
    found.push({ c, preferred });
  }
  const pick = found.find((f) => f.preferred) || found[0];
  return pick ? pick.c : null;
}

function afterWeak(s, kwEnd) {
  let pos = kwEnd;
  const forOf = new RegExp(`^\\s+(?:for|of)(?:\\s+[^\\s\\d]+){1,4}?\\s+(?:${COPULA})\\s*[:=]?\\s*`, 'iu')
    .exec(s.slice(pos, pos + 80));
  if (forOf) return clusterAt(s, pos + forOf[0].length);
  let words = 0;
  for (let k = 0; k < 8; k++) {
    const ws = /^\s*/.exec(s.slice(pos))[0];
    const at = pos + ws.length;
    if (isDigit(s[at] || '')) return clusterAt(s, at);
    if (/[:=#-]/.test(s[at] || '')) { pos = at + 1; continue; }
    const w = /^[\p{L}\p{M}]+/u.exec(s.slice(at, at + 20));
    if (!w || words >= 3 || !CONNECTOR_WORDS.has(w[0].toLowerCase())) return null;
    words += 1;
    pos = at + w[0].length;
  }
  return null;
}

const POSSESSIVE = 'your|my|the|mera|meri|mere|apka|aapka|apki|aapki|tumhara|tumhari|hamara|hamari|آپ کا|میرا|میری|تمہارا|ہمارا|आपका|मेरा|मेरी|तुम्हारा|हमारा|আমার|তোমার|আপনার';
const BEFORE_CODE = new RegExp(`(?<![\\d\\p{L}])(\\d{4,8})(\\s+(?:${COPULA}|holo|হলো)${NA})?(\\s+(?:${POSSESSIVE})${NA})?(\\s+[\\p{L}\\p{M}]+)?\\s+$`, 'iu');
const YEAR_WORD = new RegExp(`${NB}(?:in|since|from|until|till|by|during|year|saal|san)\\s+$`, 'iu');
const NUMBER_LABEL = new RegExp(`(?:${NB}(?:order|number|no|room|ticket|invoice|ref|tracking|flat|house|street|plot|model|version|ext|total|roll|bill|page|line|port|نمبر|آرڈر|कमरा|नंबर|ऑर्डर)\\.?|#)\\s*$`, 'iu');
const CLAUSE_ENDS_AFTER = new RegExp(`^\\s*(?:$|[.!?,;۔\\n]|(?:hai|tha|thi|he|hy|ہے|تھا|है|था|holo|হলো)${NA})`, 'iu');

function beforeKeyword(s, kwStart, kwEnd, strong) {
  const head = s.slice(Math.max(0, kwStart - 60), kwStart);
  const m = BEFORE_CODE.exec(head);
  if (!m) return null;
  const hasCop = Boolean(m[2]);
  const hasPoss = Boolean(m[3]);
  if (!strong && !hasCop && !hasPoss) return null;
  const from = kwStart - head.length + m.index;
  const to = from + m[1].length;
  if (/[.,]/.test(s[from - 1] || '') && isDigit(s[from - 2] || '')) return null;
  const lead = s.slice(Math.max(0, from - 20), from);
  if (MONEY_BEFORE.test(lead) || YEAR_WORD.test(lead)) return null;
  const bare = !hasCop && !hasPoss && !m[4];
  if (bare && NUMBER_LABEL.test(lead)) return null;
  if (UNIT_AFTER.test(s.slice(to, to + 24))) return null;
  if (!strong && /^(?:19|20)\d{2}$/.test(m[1]) && !CLAUSE_ENDS_AFTER.test(s.slice(kwEnd, kwEnd + 20))) return null;
  return { from, to };
}

function findOtp(s, push) {
  OTP_KEYWORD.lastIndex = 0;
  let m;
  while ((m = OTP_KEYWORD.exec(s))) {
    const g = m.groups;
    const kwStart = m.index;
    const kwEnd = m.index + m[0].length;
    const strong = Boolean(g.strong || g.prefixed);
    if (!strong) {
      const prevWord = /([\p{L}\p{M}]+)\s+(?:(?:ka|ki|ke)\s+)?$/u.exec(s.slice(Math.max(0, kwStart - 30), kwStart));
      if (prevWord && NOT_SECRET_LABELS.has(prevWord[1].toLowerCase())) continue;
    }
    const code = strong ? afterStrong(s, kwEnd) : afterWeak(s, kwEnd);
    if (code && cleanEnd(s, code.to) && !isQuantity(s, code.from, code.to)) {
      const postalCode = g.postal && /^\d{5,6}$/.test(code.text);
      if (!postalCode) push(code.from, code.to, 'otp');
    }
    if (!g.postal) {
      const before = beforeKeyword(s, kwStart, kwEnd, strong);
      if (before) push(before.from, before.to, 'otp');
    }
  }
}

// ── national ID, IBAN, bank account ──────────────────────────────────────────────────────────

const ID_WORD = new RegExp(`${NB}(?:cnic|nic|shanakhti|shanakhati|shinakhti|id card|identity card|national id|شناختی|शिनाख्ती|पहचान पत्र)${NA}`, 'iu');

function findCnic(s, push) {
  let m;
  const dashed = /(?<!\d)\d{5}-\d{7}-\d(?!\d)/g;
  while ((m = dashed.exec(s))) push(m.index, m.index + m[0].length, 'cnic');
  const plain = /(?<!\d)(?:\d{13}|\d{5} \d{7} \d)(?!\d)/g;
  while ((m = plain.exec(s))) {
    const from = m.index;
    const to = from + m[0].length;
    if (ID_WORD.test(s.slice(Math.max(0, from - 48), from)) || ID_WORD.test(s.slice(to, to + 32))) push(from, to, 'cnic');
  }
}

function mod97(iban) {
  const moved = iban.slice(4) + iban.slice(0, 4);
  let rem = 0;
  for (const ch of moved) {
    const v = isDigit(ch) ? ch : String(ch.charCodeAt(0) - 55);
    for (const d of v) rem = (rem * 10 + (d.charCodeAt(0) - 48)) % 97;
  }
  return rem === 1;
}

function findIban(s, push) {
  let m;
  const pk = /(?<![A-Za-z0-9])PK\d{2}[ -]?[A-Z]{4}(?:[ -]?\d{4}){4}(?![A-Za-z0-9])/g;
  while ((m = pk.exec(s))) push(m.index, m.index + m[0].length, 'iban');
  const solid = /(?<![A-Za-z0-9])[A-Z]{2}\d{2}[A-Z0-9]{11,30}(?![A-Za-z0-9])/g;
  while ((m = solid.exec(s))) {
    if (/\d/.test(m[0].slice(4)) && mod97(m[0])) push(m.index, m.index + m[0].length, 'iban');
  }
  const grouped = /(?<![A-Za-z0-9])[A-Z]{2}\d{2}(?: [A-Z0-9]{4}){2,7}(?: [A-Z0-9]{1,4})?(?![A-Za-z0-9])/g;
  while ((m = grouped.exec(s))) {
    const parts = m[0].split(' ');
    for (let n = parts.length; n >= 3; n--) {
      const compact = parts.slice(0, n).join('');
      if (compact.length < 15 || compact.length > 34) continue;
      if (!/\d/.test(compact.slice(4)) || !mod97(compact)) continue;
      push(m.index, m.index + parts.slice(0, n).join(' ').length, 'iban');
      break;
    }
  }
}

const ACCOUNT_WORD = new RegExp(`${NB}(?:account\\s+(?:number|no\\.?)|acct\\.?\\s*(?:#|no\\.?|number)?|acc\\.?\\s*(?:no\\.?|number|#)|a\\/c(?:\\s*(?:no\\.?|number|#))?|اکاؤنٹ نمبر|اکاؤنٹ|खाता संख्या|खाता नंबर|अकाउंट नंबर|অ্যাকাউন্ট নম্বর)`, 'giu');

function findBankAccounts(s, push) {
  ACCOUNT_WORD.lastIndex = 0;
  let m;
  while ((m = ACCOUNT_WORD.exec(s))) {
    const start = m.index + m[0].length;
    const gap = /^[^\d.!?۔\n]{0,24}/.exec(s.slice(start, start + 30))[0];
    const at = start + gap.length;
    if (!isDigit(s[at] || '')) continue;
    if (LETTER.test(s[at - 1] || '')) continue;
    const run = /^\d+(?:[ -]\d+)*/.exec(s.slice(at, at + 80))[0];
    if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(run) || /^\d{1,2}-\d{1,2}-\d{4}$/.test(run)) continue;
    const digits = run.replace(/[ -]/g, '').length;
    if (digits >= 8 && digits <= 20) { push(at, at + run.length, 'bank_account'); continue; }
    const first = /^\d+/.exec(run)[0];
    if (first.length >= 8 && first.length <= 20) push(at, at + first.length, 'bank_account');
  }
}

// ── driver ───────────────────────────────────────────────────────────────────────────────────

const DETECTORS = [findPrivateKeys, findApiKeys, findIban, findCnic, findBankAccounts, findCards, findCvv, findOtp, findPasswords];

// Findings of one segment (text between existing placeholders), offset into the whole text.
function scanSegment(seg, offset, out) {
  const push = (from, to, kind) => {
    if (to > from) out.push({ from: from + offset, to: to + offset, kind });
  };
  for (const detect of DETECTORS) detect(seg, push);
}

function mergeSpans(spans) {
  spans.sort((a, b) => a.from - b.from || b.to - a.to);
  const merged = [];
  for (const sp of spans) {
    const last = merged[merged.length - 1];
    if (last && sp.from < last.to) {
      last.to = Math.max(last.to, sp.to);
      if (rank(sp.kind) > rank(last.kind)) last.kind = sp.kind;
    } else merged.push({ ...sp });
  }
  return merged;
}

function detect(text) {
  const view = prepare(text);
  const spans = [];
  let cursor = 0;
  PLACEHOLDER.lastIndex = 0;
  let m;
  while ((m = PLACEHOLDER.exec(view))) {
    if (m.index > cursor) scanSegment(view.slice(cursor, m.index), cursor, spans);
    cursor = m.index + m[0].length;
  }
  if (cursor < view.length) scanSegment(view.slice(cursor), cursor, spans);
  return mergeSpans(spans);
}

function redactSecrets(input) {
  if (typeof input !== 'string' || !input) return { text: '', found: [] };
  let text = input;
  let added = []; // placeholders this call wrote: { at, kind }
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const spans = detect(text);
    if (!spans.length) break;
    let out = '';
    let last = 0;
    let shift = 0;
    const fresh = [];
    let k = 0;
    added.sort((a, b) => a.at - b.at);
    const moved = [];
    for (const sp of spans) {
      while (k < added.length && added[k].at < sp.from) { moved.push({ at: added[k].at + shift, kind: added[k].kind }); k++; }
      const mark = `[redacted ${sp.kind}]`;
      out += text.slice(last, sp.from);
      fresh.push({ at: out.length, kind: sp.kind });
      out += mark;
      shift += mark.length - (sp.to - sp.from);
      last = sp.to;
    }
    while (k < added.length) { moved.push({ at: added[k].at + shift, kind: added[k].kind }); k++; }
    out += text.slice(last);
    text = out;
    added = moved.concat(fresh);
  }
  added.sort((a, b) => a.at - b.at);
  return { text, found: added.map((a) => ({ kind: a.kind })) };
}

function hasSecret(text) {
  if (typeof text !== 'string' || !text) return false;
  return redactSecrets(text).found.length > 0;
}

module.exports = { redactSecrets, hasSecret, KINDS };
