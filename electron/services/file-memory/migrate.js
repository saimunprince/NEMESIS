'use strict';
// Written from docs/cleanroom/stores.md (clean-room, 24 Dec 2026).
//
// Moves the old memory (SQLite database, Hermes notes, old profile file, memories.json) into the
// notes folder, once per account. Originals are only copied, never changed: everything goes into
// a hidden backup first and the database is opened from a temp copy of that backup. File names
// are deterministic, so an interrupted run can repeat over its own notes; a finished run is
// marked and never runs again.

const notes = require('./store');
const { writeAtomic } = require('../atomic-write');
const nodePath = require('path');
const fs = require('fs');
const { tmpdir } = require('os');
const { createHash } = require('crypto');

const ORIGIN = 'old-jarvis-memory';
const MIGRATION_VERSION = 1;
const MARKER_FILE = '.migration.json';
const BACKUP_DIR = '.old-memory-backup';

const SLUG_MAX = 48;
const SLUG_WORDS = 6;
const LINE_MAX = 240;
const WEEK_PART_MAX = 18000;
const TRIES_FOR_A_BROKEN_DB = 3;
const DEVICE_WORD = /^(?:con|prn|aux|nul|com\d|lpt\d)$/;
const SKIPPED_WORDS = new Set(`
  a also an and are as at aur be been bhi but by did do does for from had has have he her
  him his hai hain in into is it its ka ke ki ko likes ne of on or said says se she should tells
  that the their them these they this those to told user users very want wants was were when which
  who will with wo woh would ye
`.split(/\s+/).filter(Boolean));

// --- text helpers ------------------------------------------------------------------------------

const squash = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const COMBINING = /[\u0300-\u036f]/g;
const foldAccents = (s) => s.normalize('NFKD').replace(COMBINING, '');

function line240(value) {
  const s = squash(value);
  return s.length <= LINE_MAX ? s : `${s.slice(0, LINE_MAX - 1).trimEnd()}…`;
}

const two = (n) => (n < 10 ? `0${n}` : String(n));
const realTime = (ms) => Number.isFinite(ms) && ms > 0;
const monthName = (d) => d.toLocaleString('en-US', { month: 'short' });

function day(ms) {
  if (!realTime(ms)) return '';
  const d = new Date(ms);
  return [d.getFullYear(), two(d.getMonth() + 1), two(d.getDate())].join('-');
}

function dayAndTime(ms) {
  if (!realTime(ms)) return '';
  const d = new Date(ms);
  return `${day(ms)} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

function compareKey(text) {
  const folded = String(text ?? '').normalize('NFKC').toLowerCase();
  return folded.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function hash6(value) {
  return createHash('sha1').update(String(value)).digest('hex').substring(0, 6);
}

function freeName(stem, used) {
  const base = stem || 'note';
  let n = 1;
  let file = `${base}.md`;
  while (used.has(file.toLowerCase())) {
    n += 1;
    file = `${base}-${n}.md`;
  }
  used.add(file.toLowerCase());
  return file;
}

function personaName(id) {
  const words = String(id ?? '').replace(/^(?:female|male)_/, '').split('_').join(' ').trim();
  if (words === 'custom') return 'a custom character';
  return words.split(' ').map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join(' ');
}

function frontmatter(stem, summary, kind) {
  return `---\nname: ${stem}\ndescription: ${JSON.stringify(line240(summary))}\nmetadata:\n  type: ${kind}\n  origin: ${ORIGIN}\n---\n`;
}

// --- public helpers ----------------------------------------------------------------------------

function slugFrom(text) {
  const plain = foldAccents(`${text ?? ''}`).toLowerCase();
  const kept = [];
  for (const w of plain.match(/[a-z0-9]+/g) || []) {
    if (w.length === 1 || SKIPPED_WORDS.has(w)) continue;
    if ([...kept, w].join('-').length > SLUG_MAX) break;
    kept.push(w);
    if (kept.length >= SLUG_WORDS) break;
  }
  const slug = kept.join('-');
  if (slug.length < 4) return '';
  return DEVICE_WORD.test(slug) ? `${slug}-note` : slug;
}

const DATED = /^\[([0-9]{1,4}[-./][0-9]{1,2}[-./][0-9]{1,4})\][ \t]*/;
const LABELLED = /^\[[a-z][a-z/ _-]{1,30}\][ \t]*/i;
const STARTUP_LINE = /^jarvis memory system initiali[sz]ed\.?$/i;

function parseEntries(text) {
  const found = [];
  for (const chunk of String(text ?? '').split(/\n?§\n?/)) {
    let rest = chunk.trim().replace(/^[-*] /, '');
    const dated = DATED.exec(rest);
    const noted = dated ? dated[1] : '';
    if (dated) rest = rest.slice(dated[0].length);
    rest = squash(rest.replace(LABELLED, ''));
    if (rest && !STARTUP_LINE.test(rest)) found.push({ text: rest, noted });
  }
  return found;
}

function textOf(file) {
  if (!file) return '';
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

function readExtras(sources = {}) {
  const gathered = [];
  const fromFile = (file, source) => {
    for (const { text, noted } of parseEntries(textOf(file))) gathered.push({ text, noted, source });
  };
  const hermes = sources.legacyHermesDir;
  if (hermes) {
    fromFile(nodePath.join(hermes, 'USER.md'), 'Hermes notes about you');
    fromFile(nodePath.join(hermes, 'MEMORY.md'), 'Hermes notes');
  }
  fromFile(sources.bootstrapMemory, 'Jarvis profile notes');
  let saved = null;
  try { saved = JSON.parse(textOf(sources.memoriesJson)); } catch { saved = null; }
  for (const item of Array.isArray(saved) ? saved : []) {
    if (!item || typeof item !== 'object') continue;
    const text = squash(item.content || item.text);
    if (text) gathered.push({ text, noted: item.timestamp ? day(Number(item.timestamp)) : '', source: 'Jarvis saved memories' });
  }
  return gathered;
}

const QUERIES = {
  memories: "SELECT text_en, text_original, type, uid, scope, pinned, recorded_at, mentioned_at, updated_at FROM memories WHERE status = 'active' AND deleted = 0 ORDER BY id",
  intentions: "SELECT what_en, what, uid, created_at, due_ts, character_id FROM intentions WHERE status = 'open' ORDER BY id",
  episodes: 'SELECT summary_en, title, uid, character_id, start_ts FROM episodes ORDER BY start_ts, id',
};

function readLegacyDb(openSqlite, file) {
  const db = openSqlite(file);
  try {
    const result = {};
    for (const table of Object.keys(QUERIES)) {
      const present = db.prepare("SELECT name FROM sqlite_master WHERE name = ? AND type = 'table'").get(table);
      result[table] = present ? db.prepare(QUERIES[table]).all() : [];
    }
    return result;
  } finally {
    db.close();
  }
}

// --- the plan ------------------------------------------------------------------------------------

const KIND = {
  instruction: { prefix: 'how-to-talk', type: 'feedback' },
  project: { prefix: 'project', type: 'project' },
  relationship: { prefix: 'people', type: 'user' },
  opinion: { prefix: 'opinion', type: 'user' },
  preference: { prefix: 'likes', type: 'user' },
  identity: { prefix: 'about-you', type: 'user' },
};

// Two wordings of one thing: the note shows the original, and the English when it differs.
function bothWordings(asSaid, english) {
  const lines = [asSaid || english];
  if (asSaid && english && asSaid !== english) lines.push('', `In English: ${english}`);
  return lines;
}

function memoryFooter(row) {
  const bits = [`Kind: ${row.type || 'note'}`];
  if (row.pinned) bits.push('marked important');
  const scope = typeof row.scope === 'string' ? row.scope : '';
  if (scope.startsWith('character:')) bits.push(`told to ${personaName(scope.slice('character:'.length)) || 'one character'}`);
  const firstSeen = day(Number(row.mentioned_at) || Number(row.recorded_at));
  const since = firstSeen ? ` — first noted ${firstSeen}` : '';
  return `From Jarvis's earlier memory${since}. ${bits.join(' · ')}.`;
}

function memoryNotes(rows, ctx) {
  rows.forEach((row) => {
    const english = squash(row.text_en);
    const asSaid = squash(row.text_original);
    const lead = english || asSaid;
    if (!lead) return;
    const leadKey = compareKey(lead);
    if (ctx.seen.has(leadKey)) {
      ctx.counts.duplicatesSkipped += 1;
      return;
    }
    ctx.seen.add(leadKey);
    if (asSaid) ctx.seen.add(compareKey(asSaid));

    const kind = KIND[row.type] || { type: 'user', prefix: 'note' };
    const fallback = `${kind.prefix}-${hash6(row.uid || lead)}`;
    const rel = freeName(slugFrom(english) || slugFrom(asSaid) || fallback, ctx.taken);
    const body = [frontmatter(rel.slice(0, -3), lead, kind.type), ...bothWordings(asSaid, english), '', memoryFooter(row)];
    const pinnedUp = row.type === 'instruction' || row.type === 'identity' || Boolean(row.pinned);
    const changed = Number(row.updated_at) || Number(row.recorded_at) || ctx.now;
    ctx.out.push({ rel, mtimeMs: pinnedUp ? ctx.now : Math.min(changed, ctx.now), text: body.join('\n') });
    ctx.counts.memories += 1;
  });
}

function followUpStatus(row, due) {
  const parts = ['Status: open.', due ? `Due: ${due}.` : 'No time was set.'];
  const by = personaName(row.character_id);
  if (by) parts.push(`Promised by ${by}.`);
  parts.push(`Noted ${day(Number(row.created_at)) || 'earlier'}.`);
  return parts.join(' ');
}

function followUpNotes(rows, ctx) {
  rows.forEach((row) => {
    const english = squash(row.what_en);
    const asSaid = squash(row.what);
    const task = english || asSaid;
    if (!task) return;
    const dueAt = Number(row.due_ts);
    const due = dueAt > 0 ? dayAndTime(dueAt) : '';
    const slug = slugFrom(row.what_en) || slugFrom(row.what) || hash6(row.uid || task);
    const rel = freeName(`follow-up-${slug}`.slice(0, 60).replace(/-+$/, ''), ctx.taken);
    const headline = due ? `Follow-up: ${task} — due ${due}` : `Follow-up: ${task}`;
    const body = [frontmatter(rel.slice(0, -3), headline, 'project'), ...bothWordings(asSaid, english)];
    body.push('', followUpStatus(row, due));
    ctx.out.push({ rel, mtimeMs: ctx.now, text: body.join('\n') });
    ctx.counts.followUps += 1;
  });
}

function mondayOf(ms) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));
}

function weekLabel(monday) {
  const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
  const year = sunday.getFullYear();
  return monday.getMonth() === sunday.getMonth()
    ? `${monday.getDate()}–${sunday.getDate()} ${monthName(sunday)} ${year}`
    : `${monday.getDate()} ${monthName(monday)} – ${sunday.getDate()} ${monthName(sunday)} ${year}`;
}

// One "## <when> — <title> (with <character>)" heading plus its summary.
function conversationBlock(row) {
  const title = squash(row.title) || 'Conversation';
  const partner = personaName(row.character_id);
  const withWhom = partner ? ` (with ${partner})` : '';
  const summary = squash(row.summary_en) || '(no summary)';
  return `## ${dayAndTime(Number(row.start_ts))} — ${title}${withWhom}\n${summary}\n`;
}

function summaryNotes(rows, ctx) {
  const byWeek = new Map();
  for (const row of rows) {
    const start = Number(row.start_ts);
    if (!realTime(start)) continue;
    const monday = mondayOf(start);
    const key = day(monday.getTime());
    if (!byWeek.has(key)) byWeek.set(key, { monday, rows: [] });
    byWeek.get(key).rows.push(row);
  }
  for (const key of [...byWeek.keys()].sort()) {
    const week = byWeek.get(key);
    const parts = [];
    for (const row of week.rows) {
      const block = conversationBlock(row);
      let part = parts[parts.length - 1];
      if (!part || (part.blocks.length > 0 && part.chars + block.length > WEEK_PART_MAX)) {
        part = { blocks: [], titles: [], chars: 0, newest: 0 };
        parts.push(part);
      }
      part.blocks.push(block);
      part.chars += block.length;
      part.newest = Math.max(part.newest, Number(row.start_ts));
      if (squash(row.title)) part.titles.push(squash(row.title));
    }
    const label = weekLabel(week.monday);
    const split = parts.length > 1;
    parts.forEach((part, i) => {
      const which = split ? ` (part ${i + 1} of ${parts.length})` : '';
      const rel = freeName(`past-conversations-${key}${split ? `-part-${i + 1}` : ''}`, ctx.taken);
      const summary = `Summaries of past conversations, ${label}${which}: ${part.titles.join('; ')}`;
      ctx.out.push({
        rel,
        text: frontmatter(rel.slice(0, -3), summary, 'project') + part.blocks.join('\n'),
        mtimeMs: Math.min(part.newest || ctx.now, ctx.now),
      });
      ctx.counts.conversationNotes += 1;
    });
  }
}

function extraNotes(items, ctx) {
  for (const item of items) {
    const key = compareKey(item.text);
    if (!key || ctx.seen.has(key)) {
      ctx.counts.duplicatesSkipped += 1;
      continue;
    }
    ctx.seen.add(key);
    const rel = freeName(slugFrom(item.text) || `note-${hash6(item.text)}`, ctx.taken);
    const from = `From ${item.source}${item.noted ? ` (noted ${item.noted})` : ''}.`;
    ctx.out.push({ rel, text: [frontmatter(rel.slice(0, -3), item.text, 'user'), item.text, '', from].join('\n'), mtimeMs: ctx.now - 1000 });
    ctx.counts.extras += 1;
  }
}

function planMigration({ legacy = {}, extras = [], taken = new Set(), now = Date.now() } = {}) {
  const ctx = {
    now,
    taken,
    seen: new Set(),
    out: [],
    counts: { duplicatesSkipped: 0, extras: 0, conversationNotes: 0, followUps: 0, memories: 0 },
  };
  memoryNotes(legacy.memories || [], ctx);
  followUpNotes(legacy.intentions || [], ctx);
  summaryNotes(legacy.episodes || [], ctx);
  extraNotes(extras || [], ctx);
  return { counts: ctx.counts, notes: ctx.out };
}

// --- the backup ----------------------------------------------------------------------------------

function plainFile(p) {
  if (!p) return false;
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function copyOver(from, to) {
  if (!plainFile(from)) return false;
  try {
    fs.copyFileSync(from, to);
    return true;
  } catch {
    return false;
  }
}

function makeBackup({ accountDir, sources = {}, now = Date.now() } = {}) {
  const t = new Date(now);
  const datePart = [t.getFullYear(), two(t.getMonth() + 1), two(t.getDate())].join('');
  const timePart = [t.getHours(), t.getMinutes(), t.getSeconds()].map(two).join('');
  const dir = nodePath.join(accountDir, BACKUP_DIR, `${datePart}-${timePart}`);
  fs.mkdirSync(dir, { recursive: true });
  const copied = [];
  const hermes = sources.legacyHermesDir;
  const wanted = [
    [sources.legacyDb, 'memory.db'],
    [hermes ? nodePath.join(hermes, 'MEMORY.md') : null, 'hermes-MEMORY.md'],
    [hermes ? nodePath.join(hermes, 'USER.md') : null, 'hermes-USER.md'],
    [sources.bootstrapMemory, 'jarvis-data-MEMORY.md'],
    [sources.memoriesJson, 'memories.json'],
  ];
  wanted.forEach(([from, name]) => {
    if (!copyOver(from, nodePath.join(dir, name))) return;
    copied.push(name);
    // A database comes with its journal files, when they exist.
    if (name !== 'memory.db') return;
    for (const tail of ['-wal', '-shm']) copyOver(from + tail, nodePath.join(dir, name + tail));
  });
  const list = copied.length ? copied.join(', ') : 'nothing — there was no earlier memory';
  const readme = [
    `Copy of Jarvis's earlier memory, made on ${dayAndTime(now)} when memory moved to this folder.`,
    'Nothing here is used anymore; it is kept only as a safety copy.',
    '',
    'memory.db holds every earlier conversation word for word (table "turns").',
    `Copied: ${list}.`,
    '',
  ];
  fs.writeFileSync(nodePath.join(dir, 'README.txt'), readme.join('\r\n'));
  return { dir, copied };
}

// --- one run -------------------------------------------------------------------------------------

const DRIVER_FAULT = /\.node\b|\bdlopen\b|NODE_MODULE_VERSION|compiled against|cannot find module|sqlite_unavailable/i;

function loadMarker(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function saveMarker(file, marker) {
  try { writeAtomic(file, `${JSON.stringify(marker, null, 2)}\n`); } catch { /* next run will try again */ }
}

// The throw-away copy of the old database lives in a temp folder named for the process that made
// it. A run that was killed leaves its folder behind (it holds every old conversation): the next
// run removes the folders whose process is gone, and old-style ones nobody touched for a while.
const SCRATCH_PREFIX = 'jarvis-memory-move-';
const SCRATCH_NAME = /^jarvis-memory-move-(?:(\d{1,10})-)?[\w-]{1,40}$/;
const OLD_SCRATCH_MS = 10 * 60 * 1000;
const scratchInUse = new Set();

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (fault) { return Boolean(fault && fault.code === 'EPERM'); }
}

function clearStaleScratch({ tmp = tmpdir(), now = Date.now() } = {}) {
  let names = [];
  try { names = fs.readdirSync(tmp); } catch { return 0; }
  let removed = 0;
  for (const name of names) {
    const match = SCRATCH_NAME.exec(name);
    if (!match) continue;
    const full = nodePath.join(tmp, name);
    if (scratchInUse.has(full)) continue;
    let stale = false;
    if (match[1]) {
      const pid = Number(match[1]);
      stale = pid === process.pid || !alive(pid);
    } else {
      try { stale = now - fs.statSync(full).mtimeMs > OLD_SCRATCH_MS; } catch { stale = false; }
    }
    if (!stale) continue;
    try { fs.rmSync(full, { recursive: true, force: true }); removed += 1; } catch { /* next start */ }
  }
  return removed;
}

// Reads the backed-up database through a throw-away copy, so even the backup is never opened.
function databaseFromBackup(backup, openSqlite) {
  const copy = nodePath.join(backup, 'memory.db');
  if (!plainFile(copy)) return { memories: [], intentions: [], episodes: [] };
  if (typeof openSqlite !== 'function') throw new Error('sqlite_unavailable');
  const scratch = fs.mkdtempSync(nodePath.join(tmpdir(), `${SCRATCH_PREFIX}${process.pid}-`));
  scratchInUse.add(scratch);
  try {
    const target = nodePath.join(scratch, 'memory.db');
    fs.copyFileSync(copy, target);
    for (const tail of ['-wal', '-shm']) copyOver(copy + tail, target + tail);
    return readLegacyDb(openSqlite, target);
  } finally {
    scratchInUse.delete(scratch);
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function takenNames(store) {
  const taken = new Set();
  for (const entry of store.scan()) {
    let ours = false;
    try {
      const parsed = notes.parseNote(fs.readFileSync(nodePath.join(store.dir, ...entry.rel.split('/')), 'utf8'));
      ours = (parsed.metadata.origin || parsed.fields.origin) === ORIGIN;
    } catch { ours = false; }
    if (!ours) taken.add(entry.rel.toLowerCase());
  }
  return taken;
}

async function runMigration({ store, accountDir, sources = {}, openSqlite, now = Date.now(), log } = {}) {
  const note = typeof log === 'function' ? log : () => {};
  const markerFile = nodePath.join(accountDir, MARKER_FILE);
  const before = loadMarker(markerFile);
  try { clearStaleScratch({ now }); } catch { /* the move itself matters more */ }
  // An earlier run that found nothing at all is looked at once more: until 27 Dec 2026 the app
  // handed this migration no sources, so it wrote "done" with nothing copied. `recheck` keeps an
  // account that truly has no earlier memory from being looked at on every start.
  const emptyRun = Boolean(before && before.done === true && !before.recheck && Array.isArray(before.copied) && before.copied.length === 0);
  if (before && before.done === true && !emptyRun) return { ok: true, skipped: true, marker: before };

  const attempts = 1 + (before && typeof before.attempts === 'number' ? before.attempts : 0);
  const reuse = !emptyRun && before && before.backup && fs.existsSync(before.backup);
  const { dir: backup, copied } = reuse
    ? { dir: before.backup, copied: Array.isArray(before.copied) ? before.copied : [] }
    : makeBackup({ accountDir, sources, now });

  let legacy = { memories: [], intentions: [], episodes: [] };
  let legacyError = '';
  try {
    legacy = databaseFromBackup(backup, openSqlite);
  } catch (fault) {
    const error = String((fault && fault.message) || fault).slice(0, 200);
    // A missing or mismatched driver is always retried; a broken file only a few times.
    let warning = '';
    if (DRIVER_FAULT.test(error)) {
      warning = `[FileMemory] the old database driver did not run (${error}) — will retry next time`;
    } else if (attempts < TRIES_FOR_A_BROKEN_DB) {
      warning = `[FileMemory] the old database did not open (${error}) — will retry next time (${attempts}/${TRIES_FOR_A_BROKEN_DB})`;
    }
    if (warning) {
      note('warn', warning);
      saveMarker(markerFile, { error, copied, backup, attempts, done: false, version: MIGRATION_VERSION, ...(emptyRun || (before && before.recheck) ? { recheck: true } : {}) });
      return { retry: true, ok: false, error };
    }
    note('error', `[FileMemory] the old database did not open in ${TRIES_FOR_A_BROKEN_DB} tries — the other sources were moved, the database is kept in the backup`);
    legacyError = error;
  }

  const plan = planMigration({ legacy, extras: readExtras(sources), taken: takenNames(store), now });
  // A run after one that left notes behind writes only the notes that are not there yet: what was
  // moved (and may have been changed since) is not written again, and nothing is doubled.
  const resumed = Boolean(before && before.done === false && before.counts);
  const there = (rel) => fs.existsSync(nodePath.join(store.dir, ...String(rel).split('/')));
  const todo = resumed ? plan.notes.filter((item) => !there(item.rel)) : plan.notes;
  const outcome = todo.length ? await store.bulkWrite(todo) : { written: 0, failed: [] };
  const counts = Object.assign({}, plan.counts, { notesWritten: outcome.written + (plan.notes.length - todo.length), notesFailed: outcome.failed.length });
  const finishedAt = new Date(now).toISOString();
  // Done only when every note moved. Notes that keep failing are tried on a few starts, then the
  // run is closed with the failures named (the earlier memory stays whole in the backup).
  const done = outcome.failed.length === 0 || attempts >= TRIES_FOR_A_BROKEN_DB;
  const marker = { counts, copied, backup, attempts, at: finishedAt, done, version: MIGRATION_VERSION };
  if (emptyRun || (before && before.recheck)) marker.recheck = true;
  if (legacyError) marker.legacyError = legacyError;
  if (outcome.failed.length) marker.failed = outcome.failed.slice(0, 20);
  saveMarker(markerFile, marker);

  const tally = plan.counts;
  const bad = outcome.failed.length ? `, ${outcome.failed.length} failed` : '';
  const kinds = `${tally.memories} memories, ${tally.followUps} follow-ups, ${tally.conversationNotes} summaries, ${tally.extras} other files`;
  if (!done) note('warn', `[FileMemory] ${outcome.failed.length} notes were not moved — will retry next time (${attempts}/${TRIES_FOR_A_BROKEN_DB})`);
  note('info', `[FileMemory] migration complete: ${outcome.written} notes (${kinds})${bad}`);
  return { ok: true, marker };
}

module.exports = {
  runMigration,
  clearStaleScratch,
  planMigration,
  makeBackup,
  readLegacyDb,
  readExtras,
  parseEntries,
  slugFrom,
  ORIGIN,
  MARKER_FILE,
  BACKUP_DIR,
  MIGRATION_VERSION,
};
