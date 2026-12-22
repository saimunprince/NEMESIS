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

// PS-01: this list is part of the deny list, so it must not vanish when a save is cut short or the
// file is damaged.
//   - A save writes a temp file and renames it over the list (as local-only.js does), then keeps a
//     second copy, `<file>.bak`. A failed save leaves the old list in place.
//   - The last list read or saved is kept in memory for this process (every store of the same file
//     shares it: main's and the engine config's).
//   - A file that exists but cannot be used is never read as "no phrases": the list in memory, else
//     the .bak copy, is used. A damaged file (not JSON, no `phrases` list) is set aside as
//     `<file>.damaged-<time>` and the good list written back. Each case logs a WARN line, which
//     Status > Problems shows. Phrases themselves are never logged.
const lastGood = new Map();

function writeAtomic(target, text) {
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, target);
}

function warn(text) {
  try { console.warn(`[UserBlocked] ${text}`); } catch { /* no console */ }
}

/** The phrases in a saved file's text, or null when it is not a usable list. */
function parseSaved(text) {
  try {
    const raw = JSON.parse(text);
    return raw && Array.isArray(raw.phrases) ? cleanPhrases(raw.phrases) : null;
  } catch {
    return null;
  }
}

function createUserBlocked({ userDataDir }) {
  const file = path.join(userDataDir, FILE_NAME);
  const backup = `${file}.bak`;

  function fromBackup() {
    try { return parseSaved(fs.readFileSync(backup, 'utf8')); } catch { return null; }
  }

  /** The list to use when the file itself cannot be: memory, then the .bak copy, then none. */
  function fallback() {
    if (lastGood.get(file)?.length) return { phrases: lastGood.get(file), from: 'memory' };
    const saved = fromBackup();
    if (saved?.length) return { phrases: saved, from: 'backup' };
    return { phrases: [], from: 'none' };
  }

  return {
    get() {
      let text;
      try {
        text = fs.readFileSync(file, 'utf8');
      } catch (err) {
        if (err && err.code === 'ENOENT') {
          lastGood.set(file, []);
          return [];
        }
        // Present but not readable now (locked, no permission): keep using the last good list.
        const { phrases, from } = fallback();
        warn(`the "never run" list could not be read (${String(err?.code || 'error')}); using the ${from === 'none' ? 'empty list: no earlier copy' : `copy from ${from}`}`);
        return phrases;
      }
      const phrases = parseSaved(text);
      if (phrases) {
        lastGood.set(file, phrases);
        return phrases;
      }
      // Damaged: set it aside, put the good list back.
      const good = fallback();
      let aside = '';
      try {
        aside = `${file}.damaged-${Date.now()}`;
        fs.renameSync(file, aside);
      } catch { aside = ''; }
      try {
        if (good.phrases.length) writeAtomic(file, JSON.stringify({ phrases: good.phrases }));
      } catch { /* kept in memory; the next save writes it */ }
      lastGood.set(file, good.phrases);
      warn(`the "never run" list file was damaged${aside ? ` and set aside as ${path.basename(aside)}` : ''}; ${good.from === 'none' ? 'no earlier copy was found: check Settings > Safety' : `the list was restored from the ${good.from} copy (${good.phrases.length} phrases)`}`);
      return good.phrases;
    },
    /** @returns {{ ok: true, phrases: string[] } | { ok: false, code: 'not_saved' }} */
    set(raw) {
      const phrases = cleanPhrases(raw);
      try {
        if (phrases.length === 0) {
          fs.rmSync(file, { force: true });
          try { fs.rmSync(backup, { force: true }); } catch { /* the list itself is empty now */ }
        } else {
          const text = JSON.stringify({ phrases });
          writeAtomic(file, text);
          try { writeAtomic(backup, text); } catch { /* the list itself is saved */ }
        }
      } catch {
        return { ok: false, code: 'not_saved' };
      }
      lastGood.set(file, phrases);
      return { ok: true, phrases };
    },
  };
}

module.exports = { createUserBlocked, cleanPhrases, blockedBy, FILE_NAME, MAX_PHRASES };
