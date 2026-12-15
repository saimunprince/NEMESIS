'use strict';
// Plan R9: the assistant's name as one setting. Factory value "Jarvis"; the customer may change it.
//
// Kept in <userData>/assistant-name.json as { name }. The page gets it before its code runs
// (app-config:sync) and puts it into every interface string (i18n `t`), the brand and the
// character's spoken name; main uses it for its own notices. Not changed by it: folder and file
// names on disk ("Jarvis Data"), the wake word model (it only knows "Hey Jarvis"), the installer.

const fs = require('fs');
const path = require('path');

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

function createAssistantName({ userDataDir }) {
  const file = path.join(userDataDir, FILE_NAME);
  return {
    get() {
      try {
        return cleanName(JSON.parse(fs.readFileSync(file, 'utf8')).name) || DEFAULT_NAME;
      } catch {
        return DEFAULT_NAME;
      }
    },
    /** @returns {{ ok: true, name: string, changed: boolean } | { ok: false, code: 'bad_name' | 'not_saved' }} */
    set(raw) {
      const wanted = String(raw ?? '').trim() === '' ? DEFAULT_NAME : cleanName(raw);
      if (!wanted) return { ok: false, code: 'bad_name' };
      if (wanted === this.get()) return { ok: true, name: wanted, changed: false };
      try {
        if (wanted === DEFAULT_NAME) fs.rmSync(file, { force: true });
        else fs.writeFileSync(file, JSON.stringify({ name: wanted }));
      } catch {
        return { ok: false, code: 'not_saved' };
      }
      return { ok: true, name: wanted, changed: true };
    },
  };
}

module.exports = { createAssistantName, cleanName, DEFAULT_NAME, FILE_NAME };
