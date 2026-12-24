'use strict';
// Written from docs/cleanroom/services-a.md (clean-room, 24 Dec 2026).
//
// Lists what the voice engine's brain has scheduled (reminders, recurring tasks), for Settings and
// a few other readers. The brain is a Claude Code harness whose working folder is the user's home;
// its Cron tools keep the list in ~/.claude/scheduled_tasks.json. That file is the harness's: we
// only ever read it.

const fs = require('fs');
const os = require('os');
const path = require('path');

const CAP = { items: 100, idChars: 64, cronChars: 80, promptChars: 600, fileBytes: 1 << 20 };

function remindersFile(home = os.homedir()) {
  return path.join(home, '.claude', 'scheduled_tasks.json');
}

const oneLine = (text) => text.split(/\s+/).filter(Boolean).join(' ');

function shorten(text) {
  const flat = oneLine(text);
  return flat.length > CAP.promptChars ? `${flat.slice(0, CAP.promptChars - 1).trimEnd()}…` : flat;
}

const isText = (v) => typeof v === 'string';

function itemFrom(entry) {
  if (entry === null || typeof entry !== 'object') return null;
  const { id, cron, prompt, recurring, createdAt } = entry;
  if (![id, cron, prompt].every(isText)) return null;
  if (id.length === 0 || id.length > CAP.idChars) return null;
  if (cron.length > CAP.cronChars || cron.trim() === '') return null;
  const when = typeof createdAt === 'number' && Number.isFinite(createdAt) && createdAt > 0 ? createdAt : 0;
  return { id, cron: oneLine(cron), prompt: shorten(prompt), recurring: recurring === true, createdAt: when };
}

function parseReminders(raw) {
  let doc = null;
  try {
    doc = JSON.parse(raw);
  } catch {
    doc = null;
  }
  const list = doc && typeof doc === 'object' ? doc.tasks : null;
  if (!Array.isArray(list)) return [];
  const found = [];
  for (let i = 0; i < list.length && found.length < CAP.items; i += 1) {
    const item = itemFrom(list[i]);
    if (item) found.push(item);
  }
  return found;
}

async function readReminders(home) {
  const nothing = { ok: true, items: [] };
  try {
    const where = remindersFile(home);
    const info = await fs.promises.stat(where);
    // The harness does not read a larger file either.
    if (!info.isFile() || info.size > CAP.fileBytes) return nothing;
    const text = await fs.promises.readFile(where, 'utf8');
    return { ok: true, items: parseReminders(text) };
  } catch {
    return nothing;
  }
}

module.exports = { readReminders, parseReminders, remindersFile };
