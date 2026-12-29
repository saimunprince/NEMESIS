'use strict';
// Plan R9: the assistant's name as one setting. Factory value "Jarvis"; the customer may change it.
//
// Kept in <userData>/assistant-name.json as { name }. The page gets it before its code runs
// (app-config:sync) and puts it into every interface string (i18n `t`), the brand and the
// character's spoken name; main and its services put it into their own notices, dialogs and tray
// with `named()`, and the engine gets it for its prompts. The wake listener hears the character's
// name, which follows it, as well as "Jarvis". Not changed by it: folder and file names on disk
// ("Jarvis Data", Jarvis.exe) and the installer, which runs before any name is chosen.

const fs = require('fs');
const path = require('path');
const { writeAtomic } = require('./atomic-write');

const FILE_NAME = 'assistant-name.json';
const DEFAULT_NAME = 'Jarvis';
const MIN = 2;
const MAX = 24;
// Letters of any script, digits, spaces, hyphen and apostrophe; must start with a letter.
const SHAPE = /^\p{L}[\p{L}\p{M}\p{N} '-]*$/u;

/** A cleaned name, or '' when it is not a usable name. */
function cleanName(raw) {
  const name = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (name.length < MIN || name.length > MAX || !SHAPE.test(name)) return '';
  return name;
}

// The name in use in this process, for `named()`; set whenever a store reads or saves one.
let current = DEFAULT_NAME;
// "Jarvis" as a word, but not in the names of real folders and files: the page's withName rule.
const WORD = /\bJarvis\b(?![ _-]?(?:Data|\.exe|\.json|\\|\/))/g;

/** The text with the chosen name in place of "Jarvis" (unchanged for the factory name). */
function named(text) {
  if (typeof text !== 'string' || !text || current === DEFAULT_NAME) return text;
  return text.replace(WORD, current);
}

function createAssistantName({ userDataDir }) {
  const file = path.join(userDataDir, FILE_NAME);
  return {
    get() {
      try {
        current = cleanName(JSON.parse(fs.readFileSync(file, 'utf8')).name) || DEFAULT_NAME;
      } catch {
        current = DEFAULT_NAME;
      }
      return current;
    },
    /** @returns {{ ok: true, name: string, changed: boolean } | { ok: false, code: 'bad_name' | 'not_saved' }} */
    set(raw) {
      const wanted = String(raw ?? '').trim() === '' ? DEFAULT_NAME : cleanName(raw);
      if (!wanted) return { ok: false, code: 'bad_name' };
      if (wanted === this.get()) return { ok: true, name: wanted, changed: false };
      try {
        if (wanted === DEFAULT_NAME) fs.rmSync(file, { force: true });
        else writeAtomic(file, JSON.stringify({ name: wanted }));
      } catch {
        return { ok: false, code: 'not_saved' };
      }
      current = wanted;
      return { ok: true, name: wanted, changed: true };
    },
  };
}

module.exports = { createAssistantName, cleanName, named, DEFAULT_NAME, FILE_NAME };
