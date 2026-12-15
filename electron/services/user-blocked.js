'use strict';
// Plan A4: the user's own "never run" list. Plain phrases, one per line in Settings > Safety: a
// command that contains one of them (any case, any spacing) is refused before any approval prompt,
// by the engine (safety.py, from the session config) and by the app's own checks
// (command-policy.js). Added to the built-in rules, never in their place.
//
// Kept in <userData>/blocked-commands.json as { phrases: [...] }.

const fs = require('fs');
const path = require('path');

const FILE_NAME = 'blocked-commands.json';
const MAX_PHRASES = 50;
const MIN_CHARS = 2;
const MAX_CHARS = 120;

/** Lower case, spaces made single: the form a phrase and a command are compared in. */
function fold(text) {
  return String(text ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** The cleaned list: no blank, short, long or repeated phrases, no control characters. */
function cleanPhrases(raw) {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/\r?\n/) : [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (typeof item !== 'string' || /[\u0000-\u001f\u007f]/.test(item.replace(/\s/g, ' '))) continue;
    const phrase = item.replace(/\s+/g, ' ').trim();
    const key = fold(phrase);
    if (phrase.length < MIN_CHARS || phrase.length > MAX_CHARS || seen.has(key)) continue;
    seen.add(key);
    out.push(phrase);
    if (out.length >= MAX_PHRASES) break;
  }
  return out;
}

/** The phrase from `phrases` that `command` contains, or ''. */
function blockedBy(command, phrases) {
  const text = fold(command);
  if (!text) return '';
  for (const phrase of phrases || []) {
    if (fold(phrase) && text.includes(fold(phrase))) return phrase;
  }
  return '';
}

function createUserBlocked({ userDataDir }) {
  const file = path.join(userDataDir, FILE_NAME);
  return {
    get() {
      try {
        return cleanPhrases(JSON.parse(fs.readFileSync(file, 'utf8')).phrases);
      } catch {
        return [];
      }
    },
    /** @returns {{ ok: true, phrases: string[] } | { ok: false, code: 'not_saved' }} */
    set(raw) {
      const phrases = cleanPhrases(raw);
      try {
        if (phrases.length === 0) fs.rmSync(file, { force: true });
        else fs.writeFileSync(file, JSON.stringify({ phrases }));
      } catch {
        return { ok: false, code: 'not_saved' };
      }
      return { ok: true, phrases };
    },
  };
}

module.exports = { createUserBlocked, cleanPhrases, blockedBy, FILE_NAME, MAX_PHRASES };
