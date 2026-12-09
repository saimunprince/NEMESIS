'use strict';
// Ported from the owner's ERIX repo (core/browser/resolve.py, core/browser/risk.py, core/browser/redact.py;
// the consequential-word table from core/guard/policy.py). Rewritten in JS for the web agent.
/**
 * Web agent safety (pure, no Electron): three questions web-agent.js asks before it acts or reads.
 *
 * 1. riskOf(action, target)   Does this click / typing / Enter commit the user (submit, buy, pay, send,
 *                             delete, sign in ...)? Words may only ever ESCALATE: nothing on a page can
 *                             make an action look safer than its baseline (ERIX policy.py rule).
 *                             Reading a page is never consequential, whatever it says.
 * 2. resolve(label, elements) Is the target ambiguous: do other visible elements answer to the same words
 *                             within DECISIVE of each other? (ERIX resolve.py: exact > caseless > prefix >
 *                             contains > text > all words; wrong role and disabled lower the score.)
 * 3. redactPageText(text)     Page text, link targets and labels with card numbers (Luhn-checked, through
 *                             memory/secrets.js), tokens, keys and one-time codes masked before the model
 *                             sees them. The count is returned so a redacted page is never taken as whole.
 *
 * Plus the two settings (web-safety.json in userData): ask before important web actions, hide secrets
 * from page reads. Both on by default.
 */
const fs = require('fs');
const path = require('path');
const { redactSecrets } = require('./memory/secrets');

// ── Risk (ERIX core/guard/policy.py BR-6, core/browser/risk.py) ─────────────

const CONSEQUENTIAL = 'consequential';
const CASUAL = 'casual';

/** Actions that touch the page. Everything else (read, scroll, screenshot, back) only looks. */
const ACTING = new Set(['click', 'type', 'press']);

// How these acts are spelled on a button or link (ERIX list + sign-in/up words, which the owner's brief names).
const CLICK_WORDS = [
  'delete', 'remove', 'unsend', 'discard', 'erase', 'trash',
  'publish', 'post', 'share', 'tweet', 'submit', 'send',
  // Bare "order" / "book" are left out on purpose: "Order history" and "Books" are ordinary links.
  'buy', 'purchase', 'pay', 'place order', 'order now', 'complete order', 'submit order', 'checkout', 'check out', 'subscribe',
  'confirm', 'transfer', 'withdraw', 'deactivate', 'donate', 'book now', 'reserve now',
  'block', 'unfriend', 'unfollow', 'report', 'leave', 'archive',
  'sign in', 'signin', 'log in', 'login', 'sign up', 'signup', 'register',
  'sign out', 'log out', 'logout',
];
// Typing is narrower than clicking: typing into "Leave a comment" posts nothing. Only fields that
// confirm a destructive act ("type DELETE to confirm") or move money count.
const TYPE_WORDS = [
  'delete', 'remove', 'erase', 'confirm', 'deactivate', 'transfer', 'withdraw', 'pay', 'payment', 'amount', 'recipient',
];
// Bangla words on buttons (no \b in Bangla: matched as plain text, same as the engine's browser.py).
const CLICK_WORDS_BN = [
  'কিনুন', 'ক্রয়', 'অর্ডার', 'পেমেন্ট', 'পরিশোধ', 'চেকআউট', 'সাবস্ক্রাইব', 'সাইন আপ', 'সাইন ইন', 'লগইন', 'লগ ইন',
  'নিবন্ধন', 'রেজিস্টার', 'মুছুন', 'মুছে ফেলুন', 'ডিলিট', 'পাঠান', 'পাঠাও', 'জমা দিন', 'সাবমিট', 'নিশ্চিত', 'ট্রান্সফার', 'দান করুন',
];

const wordsRe = (list) => new RegExp(`\\b(${list.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[\\s_-]*')).join('|')})\\b`, 'gi');
const CLICK_RE = wordsRe(CLICK_WORDS);
const TYPE_RE = wordsRe(TYPE_WORDS);
const SIGN_IN_RE = /^(sign[\s_-]*in|signin|log[\s_-]*in|login|sign[\s_-]*up|signup|register)$/i;

const oneLine = (v, n = 200) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);

/** Every way the target is named, joined (label, form submit labels, form name, form address path). */
function targetWords(target) {
  const t = target && typeof target === 'object' ? target : {};
  const parts = [t.label, t.name, t.id, t.placeholder];
  if (Array.isArray(t.formLabels)) parts.push(...t.formLabels);
  parts.push(t.formName);
  if (t.formAction) {
    try { parts.push(new URL(String(t.formAction)).pathname.replace(/[/_-]+/g, ' ')); } catch { parts.push(String(t.formAction).replace(/[/_-]+/g, ' ')); }
  }
  return ` ${parts.filter((p) => p != null && p !== '').map((p) => oneLine(p, 300)).join(' ')} `;
}

/**
 * How consequential one browser action is.
 * @param {string} action  click | type | press | read | ...
 * @param {object} target  { label, name, id, placeholder, formLabels[], formName, formAction, key, kind }
 * @returns {{ level: 'safe'|'elevated'|'dangerous', reason: string, word: string }}
 */
function riskOf(action, target = {}) {
  const act = String(action || '').toLowerCase();
  if (!ACTING.has(act)) return { level: 'safe', reason: `${act || 'that'} only looks at the page`, word: '' };
  if (act === 'press' && String(target?.key || '').toLowerCase() !== 'enter') return { level: 'elevated', reason: 'a key that does not submit', word: '' };
  const words = targetWords(target);
  const re = act === 'type' ? TYPE_RE : CLICK_RE;
  // A "Sign in" / "Register" LINK only opens the form (Jarvis never types passwords); the button that sends it counts.
  const hit = [...words.matchAll(re)].find((m) => !(target?.kind === 'link' && SIGN_IN_RE.test(m[1])));
  if (hit) return { level: 'dangerous', reason: `browser ${act} on "${hit[1].toLowerCase()}"`, word: hit[1].toLowerCase() };
  if (act !== 'type') {
    const bn = CLICK_WORDS_BN.find((w) => words.includes(w));
    if (bn) return { level: 'dangerous', reason: `browser ${act} on "${bn}"`, word: bn };
  }
  return { level: 'elevated', reason: `browser ${act}`, word: '' };
}

/** CONSEQUENTIAL or CASUAL, for resolve(). */
function consequenceOf(action, target) {
  return riskOf(action, target).level === 'dangerous' ? CONSEQUENTIAL : CASUAL;
}

// ── Resolve (ERIX core/browser/resolve.py) ──────────────────────────────────

const WANT_CLICK = 'click';
const WANT_TYPE = 'type';
// web-agent.js kinds: link, button, field, select, checkbox, radio.
const ROLES_FOR = { click: new Set(['button', 'link', 'checkbox', 'radio', 'select']), type: new Set(['field', 'select']) };
const DECISIVE = 0.15;
const EXACT = 1.0;
const EXACT_CASELESS = 0.92;
const PREFIX = 0.75;
const CONTAINS = 0.6;
const TEXT_CONTAINS = 0.45;
const WORDS = 0.5;
const DISABLED_PENALTY = 0.6;
const WRONG_ROLE = 0.55;

const squash = (s) => String(s == null ? '' : s).split(/\s+/).filter(Boolean).join(' ');

/** How well one element answers to a description, and why. el = { label, text, kind, enabled, visible }. */
function score(description, el, want = WANT_CLICK) {
  const said = squash(description);
  const name = squash(el?.label);
  const text = squash(el?.text);
  const lower = said.toLowerCase();
  const lowName = name.toLowerCase();
  const lowText = text.toLowerCase();
  if (!said) return { el, score: 0, why: 'nothing was asked for' };
  let base;
  let why;
  if (name === said) { base = EXACT; why = 'the name is exactly that'; }
  else if (lowName === lower) { base = EXACT_CASELESS; why = 'the name matches but for capitals'; }
  else if (lowName.startsWith(lower)) { base = PREFIX; why = 'the name starts with it'; }
  else if (lowName.includes(lower)) { base = CONTAINS; why = 'the name contains it'; }
  else if (lowText && lowText.includes(lower)) { base = TEXT_CONTAINS; why = 'its text contains it'; }
  else if (allWordsIn(lower, `${lowName} ${lowText}`)) { base = WORDS; why = 'every word appears in it'; }
  else return { el, score: 0, why: 'nothing in it matches' };
  if (!ROLES_FOR[want]?.has(String(el?.kind || ''))) { base *= WRONG_ROLE; why = `${why}, but it is a ${el?.kind || 'thing'}`; }
  if (el?.enabled === false) { base *= DISABLED_PENALTY; why = `${why}, and it is disabled`; }
  return { el, score: Math.round(base * 10000) / 10000, why };
}

function allWordsIn(said, haystack) {
  const words = said.split(' ').filter(Boolean);
  return words.length > 0 && words.every((w) => haystack.includes(w));
}

/**
 * Which element the description means, or why that cannot be settled.
 * @returns {{ found: object|null, candidates: object[], needsUser: boolean, reason: string, question: string, tied: number }}
 */
function resolve(description, elements, { want = WANT_CLICK, consequence = CONSEQUENTIAL } = {}) {
  const none = { found: null, candidates: [], needsUser: false, reason: '', question: '', tied: 0 };
  if (!squash(description)) return { ...none, reason: 'no description to resolve' };
  const list = Array.isArray(elements) ? elements : [];
  // Invisible elements are excluded: a person cannot mean what they cannot see.
  const ranked = list.filter((e) => e && e.visible !== false).map((e) => score(description, e, want)).sort((a, b) => b.score - a.score);
  const matches = ranked.filter((c) => c.score > 0);
  if (!matches.length) return { ...none, reason: `nothing on this page answers to "${oneLine(description, 80)}"` };
  const best = matches[0];
  const runnerUp = matches.length > 1 ? matches[1].score : 0;
  const clear = best.score - runnerUp >= DECISIVE;
  if (best.el?.enabled === false) {
    return { ...none, candidates: matches.slice(0, 5), reason: `"${oneLine(best.el.label || description, 80)}" is there but not usable (${best.why})` };
  }
  if (clear || consequence === CASUAL) {
    return { ...none, found: best.el, candidates: matches.slice(0, 5), reason: `${best.why} (score ${best.score}, next ${runnerUp})` };
  }
  const tied = matches.filter((c) => best.score - c.score < DECISIVE);
  return {
    ...none,
    candidates: tied.slice(0, 5),
    needsUser: true,
    tied: tied.length,
    reason: `${tied.length} things answer to "${oneLine(description, 80)}" and this cannot be undone`,
    question: ask(description, tied),
  };
}

function ask(description, tied) {
  const options = tied.slice(0, 4).map((c) => `the ${c.el?.kind || 'item'} "${oneLine(c.el?.label || c.el?.text || 'unnamed', 60)}"`).join('; ');
  return `There are ${tied.length} things called "${oneLine(description, 80)}" here: ${options}. Which one?`;
}

// ── Redact (ERIX core/browser/redact.py, on top of memory/secrets.js) ───────

// memory/secrets.js does cards (Luhn + real card shapes), CVV, OTP next to its word, passwords after
// "password:", API keys, private keys, IBAN, bank accounts. These are ERIX's extra token shapes.
const JWT = /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{4,}/g;
const BEARER = /\b[Bb]earer\s+[A-Za-z0-9._~+/-]{12,}={0,2}/g;
const KEYISH = /\b(?:(?:sk|pk|rk|ghp|gho|ghu|ghs|ghr|xox[abprs])[-_][A-Za-z0-9_-]{10,}|AIza[-_]?[0-9A-Za-z_-]{20,}|ya29\.[A-Za-z0-9._-]{10,}|AKIA[0-9A-Z]{12,})\b/g;
const LONG_HEX = /\b[A-Fa-f0-9]{32,}\b/g;
// A short numeric code, only when the words right before it call it one. The gap may not cross a
// sentence end or an earlier mask (ERIX used \D{0,20}, which reached "code is [mask]. Order 123456").
const CODE_CONTEXT = /((?:verification|security|one[- ]time|login|auth\w*|otp|2fa|sms)\s*(?:code|pin|password|passcode)?[^\d.!?\n[\]]{0,20}?)(\b\d{4,8}\b)/gi;
const TOKEN_MARK = '[redacted token]';
const CODE_MARK = '[redacted otp]';
const MAX_REDACT_CHARS = 60000;

/**
 * Text with secrets masked, and how many were found. Never throws.
 * @returns {{ text: string, count: number }}
 */
function redactPageText(input) {
  if (typeof input !== 'string' || !input) return { text: typeof input === 'string' ? input : '', count: 0 };
  let text = input.length > MAX_REDACT_CHARS ? input.slice(0, MAX_REDACT_CHARS) : input;
  let count = 0;
  for (const re of [JWT, BEARER, KEYISH, LONG_HEX]) {
    text = text.replace(re, () => { count += 1; return TOKEN_MARK; });
  }
  try {
    const out = redactSecrets(text);
    if (out && typeof out.text === 'string') { text = out.text; count += Array.isArray(out.found) ? out.found.length : 0; }
  } catch { /* secrets.js must never break a read: ERIX patterns above still applied */ }
  text = text.replace(CODE_CONTEXT, (_m, before) => { count += 1; return `${before}${CODE_MARK}`; });
  return { text, count };
}

/** A read() snapshot with every page string redacted, plus `redacted: n` when anything was hidden. */
function redactSnapshot(snap) {
  if (!snap || typeof snap !== 'object') return snap;
  let total = 0;
  const r = (v) => {
    if (typeof v !== 'string' || !v) return v;
    const out = redactPageText(v);
    total += out.count;
    return out.text;
  };
  const out = { ...snap, title: r(snap.title), text: r(snap.text), url: r(snap.url) };
  if (Array.isArray(snap.links)) out.links = snap.links.map((l) => (l && typeof l === 'object' ? { ...l, text: r(l.text), href: r(l.href) } : l));
  if (Array.isArray(snap.controls)) {
    out.controls = snap.controls.map((c) => {
      if (!c || typeof c !== 'object') return c;
      const next = { ...c, label: r(c.label) };
      if (Array.isArray(c.options)) next.options = c.options.map(r);
      return next;
    });
  }
  if (total) out.redacted = total;
  return out;
}

// ── The question for the user ───────────────────────────────────────────────

/**
 * The approval banner text before a consequential web action. Everything page-derived is redacted and capped.
 * @param {object} o { action, target:{label,kind,context}, host, risk, ambiguity }
 */
function approvalText({ action, target = {}, host = '', risk = {}, ambiguity = null } = {}) {
  const label = redactPageText(oneLine(target.label, 80)).text || '(no label)';
  const where = oneLine(host, 120) || 'a website';
  const verb = action === 'type' ? 'type into' : action === 'press' ? 'press Enter on' : 'click';
  const summary = `Jarvis wants to ${verb} "${label}" on ${where}.`;
  const lines = [`This may ${risk.word ? `${risk.word} something` : 'commit you to something'} and cannot be taken back.`];
  if (ambiguity && ambiguity.tied > 1) {
    lines.push('', `There are ${ambiguity.tied} things on this page that look the same: ${ambiguity.options.map((o) => `"${redactPageText(oneLine(o, 60)).text}"`).join(', ')}.`);
    lines.push('Jarvis picked the one below. Approve only if it is the right one.');
  }
  const context = redactPageText(oneLine(target.context, 240)).text;
  if (context) lines.push('', `Near it on the page: ${context}`);
  if (action === 'type' && target.typed) lines.push('', `Text to type: ${redactPageText(oneLine(target.typed, 200)).text}`);
  return { summary, detail: lines.join('\n') };
}

// ── Settings (userData/web-safety.json) ─────────────────────────────────────

const SETTINGS_FILE = 'web-safety.json';
const DEFAULTS = Object.freeze({ askBeforeImportant: true, redactPageText: true });

function createWebSafetySettings({ userDataDir, fsImpl = fs } = {}) {
  const file = userDataDir ? path.join(String(userDataDir), SETTINGS_FILE) : null;
  let cache = null;
  const read = () => {
    if (cache) return cache;
    let saved = {};
    if (file) {
      try { saved = JSON.parse(fsImpl.readFileSync(file, 'utf8')) || {}; } catch { saved = {}; }
    }
    cache = {
      askBeforeImportant: typeof saved.askBeforeImportant === 'boolean' ? saved.askBeforeImportant : DEFAULTS.askBeforeImportant,
      redactPageText: typeof saved.redactPageText === 'boolean' ? saved.redactPageText : DEFAULTS.redactPageText,
    };
    return cache;
  };
  return {
    get() { return { ...read() }; },
    /** patch = { askBeforeImportant?, redactPageText? } (booleans only). */
    set(patch) {
      const p = patch && typeof patch === 'object' ? patch : {};
      const next = { ...read() };
      let touched = false;
      for (const key of Object.keys(DEFAULTS)) {
        if (key in p) {
          if (typeof p[key] !== 'boolean') return { ok: false, code: 'bad_request', message: `${key} must be true or false.` };
          next[key] = p[key];
          touched = true;
        }
      }
      if (!touched) return { ok: false, code: 'bad_request', message: 'Nothing to change.' };
      if (file) {
        try {
          fsImpl.mkdirSync(path.dirname(file), { recursive: true });
          fsImpl.writeFileSync(file, JSON.stringify(next));
        } catch (err) {
          return { ok: false, code: 'not_saved', message: String(err?.message || 'not saved').slice(0, 200) };
        }
      }
      cache = next;
      return { ok: true, settings: { ...next } };
    },
  };
}

module.exports = {
  CONSEQUENTIAL,
  CASUAL,
  WANT_CLICK,
  WANT_TYPE,
  DECISIVE,
  DEFAULTS,
  riskOf,
  consequenceOf,
  score,
  resolve,
  redactPageText,
  redactSnapshot,
  approvalText,
  createWebSafetySettings,
};
