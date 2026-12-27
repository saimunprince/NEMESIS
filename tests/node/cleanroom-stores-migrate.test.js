'use strict';
// Clean-room stage 1 (docs/cleanroom/stores.md, section "file-memory/migrate"): the one-time move
// of the old memory into the notes folder. Black-box: temp folders and a fake sqlite opener.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  runMigration, planMigration, readLegacyDb, readExtras, parseEntries, slugFrom, makeBackup,
  MARKER_FILE, BACKUP_DIR, ORIGIN, MIGRATION_VERSION,
} = require('../../electron/services/file-memory/migrate');
const { FileMemory } = require('../../electron/services/file-memory/store');

const at = (y, mo, d, h = 0, mi = 0, s = 0) => new Date(y, mo - 1, d, h, mi, s).getTime();
const NOW = at(2026, 12, 23, 12, 0);
const sha6 = (v) => crypto.createHash('sha1').update(String(v)).digest('hex').slice(0, 6);

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-cr-migrate-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A stand-in for better-sqlite3: answers the three reads by table name. */
function fakeSqlite(tables, seen = []) {
  return (file) => {
    seen.push(file);
    return {
      prepare(sql) {
        const text = String(sql).toLowerCase();
        return {
          get: (name) => (text.includes('sqlite_master') && tables[name] ? { name } : undefined),
          all: () => {
            for (const name of ['memories', 'intentions', 'episodes']) if (text.includes(`from ${name}`)) return tables[name] || [];
            return [];
          },
        };
      },
      close() { seen.push('closed'); },
    };
  };
}

test('constants', () => {
  assert.equal(MARKER_FILE, '.migration.json');
  assert.equal(BACKUP_DIR, '.old-memory-backup');
  assert.equal(ORIGIN, 'old-jarvis-memory');
  assert.equal(MIGRATION_VERSION, 1);
});

test('slugFrom: short kebab names from English or Roman text, empty for other scripts', () => {
  assert.equal(slugFrom('User name is Ali Khan'), 'name-ali-khan');
  assert.equal(slugFrom('Ali bought a new motorcycle yesterday for the trip to Lahore'), 'ali-bought-new-motorcycle-yesterday-trip');
  assert.equal(slugFrom('Café résumé'), 'cafe-resume');
  assert.equal(slugFrom('چائے پسند ہے'), '');
  assert.equal(slugFrom('a b c'), '', 'shorter than 4 characters');
  assert.equal(slugFrom('the com1'), 'com1-note', 'a Windows device name gets "-note"');
  assert.equal(slugFrom('x'.repeat(60)), '', 'a single word over 48 characters is never taken');
  assert.ok(slugFrom('alpha bravo charlie delta echo foxtrot golf hotel').length <= 48);
  assert.equal(slugFrom('alpha bravo charlie delta echo foxtrot golf'), 'alpha-bravo-charlie-delta-echo-foxtrot', 'at most six words');
  assert.equal(slugFrom(null), '');
});

test('parseEntries: "§"-separated entries, dates kept, categories and the init line dropped', () => {
  const text = '- [2025-01-02] [Preference] Likes tea\n§\n* Works at a bank\n§\nJarvis memory system initialized.\n§\n[12/03/2024]   Has a cat  named  Billu \n§\n\n';
  assert.deepEqual(parseEntries(text), [
    { text: 'Likes tea', noted: '2025-01-02' },
    { text: 'Works at a bank', noted: '' },
    { text: 'Has a cat named Billu', noted: '12/03/2024' },
  ]);
  assert.deepEqual(parseEntries(''), []);
  assert.deepEqual(parseEntries(null), []);
});

test('readExtras: Hermes USER.md then MEMORY.md, the old profile, then memories.json, each labelled', (t) => {
  const dir = tmp(t);
  const hermes = path.join(dir, 'hermes');
  fs.mkdirSync(hermes);
  fs.writeFileSync(path.join(hermes, 'USER.md'), 'Name is Ali');
  fs.writeFileSync(path.join(hermes, 'MEMORY.md'), 'Likes tea\n§\nHas a cat');
  fs.writeFileSync(path.join(dir, 'profile.md'), 'Lives in Lahore');
  fs.writeFileSync(path.join(dir, 'memories.json'), JSON.stringify([{ content: 'Plays cricket', timestamp: at(2024, 2, 3, 10) }, { text: 'Drinks chai' }, { content: '  ' }, null]));
  const out = readExtras({ legacyHermesDir: hermes, bootstrapMemory: path.join(dir, 'profile.md'), memoriesJson: path.join(dir, 'memories.json') });
  assert.deepEqual(out, [
    { text: 'Name is Ali', noted: '', source: 'Hermes notes about you' },
    { text: 'Likes tea', noted: '', source: 'Hermes notes' },
    { text: 'Has a cat', noted: '', source: 'Hermes notes' },
    { text: 'Lives in Lahore', noted: '', source: 'Jarvis profile notes' },
    { text: 'Plays cricket', noted: '2024-02-03', source: 'Jarvis saved memories' },
    { text: 'Drinks chai', noted: '', source: 'Jarvis saved memories' },
  ]);
  fs.writeFileSync(path.join(dir, 'memories.json'), '{broken');
  assert.deepEqual(readExtras({ memoriesJson: path.join(dir, 'memories.json') }), [], 'a broken file is skipped');
  assert.deepEqual(readExtras({ legacyHermesDir: path.join(dir, 'none'), bootstrapMemory: path.join(dir, 'none.md') }), []);
  assert.deepEqual(readExtras({}), []);
});

test('readLegacyDb: active memories, open follow-ups and episodes; missing tables are empty; always closed', () => {
  const seen = [];
  const open = fakeSqlite({ memories: [{ uid: 'm' }], episodes: [{ uid: 'e' }] }, seen);
  assert.deepEqual(readLegacyDb(open, 'X:/db'), { memories: [{ uid: 'm' }], intentions: [], episodes: [{ uid: 'e' }] });
  assert.deepEqual(seen, ['X:/db', 'closed']);
});

test('planMigration: one note per memory, follow-up and week; extras only when new; exact texts', () => {
  const plan = planMigration({
    now: NOW,
    taken: new Set(['name-ali-khan.md']),
    extras: [
      { text: 'Prefers short answers', noted: '2025/01/02', source: 'Hermes notes' },
      { text: 'user name is ali khan', noted: '', source: 'Jarvis saved memories' },
      { text: 'نوٹ', noted: '', source: 'Hermes notes about you' },
    ],
    legacy: {
      memories: [
        { uid: 'u1', type: 'identity', text_original: 'Ali ka naam Ali Khan hai', text_en: 'User name is Ali Khan', pinned: 0, scope: 'global', mentioned_at: at(2025, 3, 4), recorded_at: at(2025, 3, 1), updated_at: at(2025, 5, 1) },
        { uid: 'u2', type: 'fact', text_original: 'ALI KA NAAM ali khan hai!', text_en: '' },
        { uid: 'u3', type: 'preference', text_original: 'چائے پسند ہے', text_en: '', pinned: 1, scope: 'character:female_girlfriend', recorded_at: at(2025, 6, 1), updated_at: at(2025, 6, 2) },
        { uid: 'u4', type: 'opinion', text_original: 'Cricket football se behtar hai', text_en: 'Thinks cricket is better than football', pinned: 0, scope: 'character:custom', recorded_at: at(2025, 7, 1), updated_at: at(2025, 7, 5) },
        { uid: 'u5', type: 'identity', text_original: '  ', text_en: '' },
      ],
      intentions: [
        { uid: 'i1', what: 'Ammi ko call karna', what_en: 'Call mother', due_ts: at(2026, 12, 24, 18, 30), character_id: 'male_friend', created_at: at(2026, 12, 20) },
        { uid: 'i2', what: 'Doodh lana', what_en: '', due_ts: 0, character_id: '', created_at: 0 },
        { uid: 'i3', what: '', what_en: '' },
      ],
      episodes: [
        { uid: 'e1', title: 'Exam talk', summary_en: 'Talked about the exam.', character_id: 'female_mentor', start_ts: at(2026, 11, 24, 9, 5) },
        { uid: 'e2', title: '', summary_en: '', character_id: '', start_ts: at(2026, 11, 29, 20, 0) },
        { uid: 'e3', title: 'Month end', summary_en: 'Spans months.', character_id: '', start_ts: at(2026, 12, 1, 8, 0) },
        { uid: 'e4', title: 'Bad', summary_en: 'x', start_ts: 0 },
      ],
    },
  });
  assert.deepEqual(plan.counts, { memories: 3, followUps: 2, conversationNotes: 2, extras: 2, duplicatesSkipped: 2 });
  const head = (name, description, type = 'user') => `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\nmetadata:\n  type: ${type}\n  origin: old-jarvis-memory\n---\n`;
  assert.deepEqual(plan.notes, [
    {
      rel: 'name-ali-khan-2.md',
      text: `${head('name-ali-khan-2', 'User name is Ali Khan')}\nAli ka naam Ali Khan hai\n\nIn English: User name is Ali Khan\n\nFrom Jarvis's earlier memory — first noted 2025-03-04. Kind: identity.`,
      mtimeMs: NOW,
    },
    {
      rel: `likes-${sha6('u3')}.md`,
      text: `${head(`likes-${sha6('u3')}`, 'چائے پسند ہے')}\nچائے پسند ہے\n\nFrom Jarvis's earlier memory — first noted 2025-06-01. Kind: preference · marked important · told to Girlfriend.`,
      mtimeMs: NOW,
    },
    {
      rel: 'thinks-cricket-better-than-football.md',
      text: `${head('thinks-cricket-better-than-football', 'Thinks cricket is better than football')}\nCricket football se behtar hai\n\nIn English: Thinks cricket is better than football\n\nFrom Jarvis's earlier memory — first noted 2025-07-01. Kind: opinion · told to a custom character.`,
      mtimeMs: at(2025, 7, 5),
    },
    {
      rel: 'follow-up-call-mother.md',
      text: `${head('follow-up-call-mother', 'Follow-up: Call mother — due 2026-12-24 18:30', 'project')}\nAmmi ko call karna\n\nIn English: Call mother\n\nStatus: open. Due: 2026-12-24 18:30. Promised by Friend. Noted 2026-12-20.`,
      mtimeMs: NOW,
    },
    {
      rel: 'follow-up-doodh-lana.md',
      text: `${head('follow-up-doodh-lana', 'Follow-up: Doodh lana', 'project')}\nDoodh lana\n\nStatus: open. No time was set. Noted earlier.`,
      mtimeMs: NOW,
    },
    {
      rel: 'past-conversations-2026-11-23.md',
      text: `${head('past-conversations-2026-11-23', 'Summaries of past conversations, 23–29 Nov 2026: Exam talk', 'project')}## 2026-11-24 09:05 — Exam talk (with Mentor)\nTalked about the exam.\n\n## 2026-11-29 20:00 — Conversation\n(no summary)\n`,
      mtimeMs: at(2026, 11, 29, 20, 0),
    },
    {
      rel: 'past-conversations-2026-11-30.md',
      text: `${head('past-conversations-2026-11-30', 'Summaries of past conversations, 30 Nov – 6 Dec 2026: Month end', 'project')}## 2026-12-01 08:00 — Month end\nSpans months.\n`,
      mtimeMs: at(2026, 12, 1, 8, 0),
    },
    {
      rel: 'prefers-short-answers.md',
      text: `${head('prefers-short-answers', 'Prefers short answers')}\nPrefers short answers\n\nFrom Hermes notes (noted 2025/01/02).`,
      mtimeMs: NOW - 1000,
    },
    {
      rel: `note-${sha6('نوٹ')}.md`,
      text: `${head(`note-${sha6('نوٹ')}`, 'نوٹ')}\nنوٹ\n\nFrom Hermes notes about you.`,
      mtimeMs: NOW - 1000,
    },
  ]);
});

test('planMigration: a big week is split into parts; future times are capped at now; descriptions stay one line', () => {
  const long = 'word '.repeat(1000);
  const episodes = [1, 2, 3, 4].map((n) => ({ uid: `e${n}`, title: `T${n}`, summary_en: long, character_id: '', start_ts: at(2026, 12, 21 + (n % 2), 10, n) }));
  const plan = planMigration({ now: NOW, taken: new Set(), extras: [], legacy: { memories: [{ uid: 'f', type: 'project', text_en: `Future ${'x'.repeat(300)}`, updated_at: NOW + 10_000 }], intentions: [], episodes } });
  const parts = plan.notes.filter((n) => n.rel.startsWith('past-'));
  assert.deepEqual(parts.map((n) => n.rel), ['past-conversations-2026-12-21-part-1.md', 'past-conversations-2026-12-21-part-2.md']);
  assert.match(parts[0].text, /description: "Summaries of past conversations, 21–27 Dec 2026 \(part 1 of 2\): T1; T2; T3"/);
  for (const p of parts) assert.ok(p.mtimeMs <= NOW);
  const future = plan.notes[0];
  assert.equal(future.mtimeMs, NOW);
  const desc = /description: (.*)\n/.exec(future.text)[1];
  assert.equal(JSON.parse(desc).length, 240, 'descriptions are cut to 240 characters with "…"');
  assert.ok(JSON.parse(desc).endsWith('…'));
  assert.match(future.text, /\n {2}type: project\n/);
});

test('makeBackup: a dated hidden folder with copies of what exists and a README', (t) => {
  const dir = tmp(t);
  const old = path.join(dir, 'old');
  fs.mkdirSync(path.join(old, 'hermes'), { recursive: true });
  fs.writeFileSync(path.join(old, 'memory.db'), 'DB');
  fs.writeFileSync(path.join(old, 'memory.db-wal'), 'WAL');
  fs.writeFileSync(path.join(old, 'hermes', 'MEMORY.md'), 'H');
  fs.writeFileSync(path.join(old, 'memories.json'), '[]');
  const accountDir = path.join(dir, 'acct');
  const made = makeBackup({ accountDir, now: at(2026, 3, 4, 5, 6, 7), sources: {
    legacyDb: path.join(old, 'memory.db'), legacyHermesDir: path.join(old, 'hermes'), bootstrapMemory: path.join(old, 'none.md'), memoriesJson: path.join(old, 'memories.json'),
  } });
  assert.equal(made.dir, path.join(accountDir, '.old-memory-backup', '20260304-050607'));
  assert.deepEqual(made.copied, ['memory.db', 'hermes-MEMORY.md', 'memories.json']);
  assert.deepEqual(fs.readdirSync(made.dir).sort(), ['README.txt', 'hermes-MEMORY.md', 'memories.json', 'memory.db', 'memory.db-wal']);
  assert.equal(fs.readFileSync(path.join(made.dir, 'README.txt'), 'utf8'), [
    "Copy of Jarvis's earlier memory, made on 2026-03-04 05:06 when memory moved to this folder.",
    'Nothing here is used anymore; it is kept only as a safety copy.',
    '',
    'memory.db holds every earlier conversation word for word (table "turns").',
    'Copied: memory.db, hermes-MEMORY.md, memories.json.',
    '',
  ].join('\r\n'));
  const empty = makeBackup({ accountDir, now: at(2026, 3, 4, 5, 6, 8), sources: {} });
  assert.deepEqual(empty.copied, []);
  assert.match(fs.readFileSync(path.join(empty.dir, 'README.txt'), 'utf8'), /Copied: nothing — there was no earlier memory\.\r\n/);
});

test('runMigration: nothing old: a backup, a done marker, no notes and no index', async (t) => {
  const accountDir = path.join(tmp(t), 'acct');
  const store = new FileMemory({ dir: accountDir }).ensure();
  const logs = [];
  const res = await runMigration({ store, accountDir, sources: {}, now: NOW, log: (lvl, msg) => logs.push([lvl, msg]) });
  assert.equal(res.ok, true);
  const marker = JSON.parse(fs.readFileSync(path.join(accountDir, '.migration.json'), 'utf8'));
  assert.deepEqual(marker, {
    version: 1, done: true, at: new Date(NOW).toISOString(), attempts: 1, backup: marker.backup, copied: [],
    counts: { memories: 0, followUps: 0, conversationNotes: 0, extras: 0, duplicatesSkipped: 0, notesWritten: 0, notesFailed: 0 },
  });
  assert.deepEqual(res.marker, marker);
  assert.ok(marker.backup.startsWith(path.join(accountDir, '.old-memory-backup')));
  assert.equal(fs.readFileSync(path.join(accountDir, '.migration.json'), 'utf8').endsWith('}\n'), true, 'pretty JSON with a final newline');
  assert.equal(fs.existsSync(path.join(accountDir, 'MEMORY.md')), false);
  assert.deepEqual(logs, [['info', '[FileMemory] migration complete: 0 notes (0 memories, 0 follow-ups, 0 summaries, 0 other files)']]);
  // A run that found nothing is looked at once more (the app once handed over no sources), then never again.
  const again = await runMigration({ store, accountDir, sources: {}, now: NOW + 1 });
  assert.equal(again.skipped, undefined);
  assert.deepEqual([again.marker.done, again.marker.attempts, again.marker.recheck, again.marker.copied], [true, 2, true, []]);
  const third = await runMigration({ store, accountDir, sources: {}, now: NOW + 2 });
  assert.deepEqual(third, { ok: true, skipped: true, marker: again.marker });
});

test('runMigration: the old database is read from a temp copy of the backup; originals are never touched', async (t) => {
  const dir = tmp(t);
  const old = path.join(dir, 'old');
  fs.mkdirSync(path.join(old, 'hermes'), { recursive: true });
  fs.writeFileSync(path.join(old, 'memory.db'), 'DB');
  fs.writeFileSync(path.join(old, 'hermes', 'USER.md'), 'Prefers short answers');
  const accountDir = path.join(dir, 'acct');
  const store = new FileMemory({ dir: accountDir }).ensure();
  fs.writeFileSync(path.join(accountDir, 'name-ali-khan.md'), 'The user\'s own note with that name');
  const seen = [];
  const open = fakeSqlite({ memories: [{ uid: 'u1', type: 'identity', text_original: 'User name is Ali Khan', text_en: '' }], intentions: [], episodes: [] }, seen);
  const before = fs.statSync(path.join(old, 'memory.db')).mtimeMs;
  const res = await runMigration({ store, accountDir, openSqlite: open, now: NOW, sources: { legacyDb: path.join(old, 'memory.db'), legacyHermesDir: path.join(old, 'hermes') } });
  assert.equal(res.ok, true);
  assert.equal(seen.length, 2);
  assert.equal(seen[0].startsWith(accountDir), false, 'not the backup itself');
  assert.equal(path.basename(seen[0]), 'memory.db');
  assert.equal(fs.existsSync(path.dirname(seen[0])), false, 'the temp copy is removed');
  assert.equal(fs.readFileSync(path.join(old, 'memory.db'), 'utf8'), 'DB');
  assert.equal(fs.statSync(path.join(old, 'memory.db')).mtimeMs, before);
  assert.equal(fs.readFileSync(path.join(accountDir, 'name-ali-khan.md'), 'utf8'), 'The user\'s own note with that name', 'a name the user has is never overwritten');
  assert.match(fs.readFileSync(path.join(accountDir, 'name-ali-khan-2.md'), 'utf8'), /origin: old-jarvis-memory/);
  assert.equal(fs.existsSync(path.join(accountDir, 'prefers-short-answers.md')), true);
  assert.deepEqual(res.marker.copied, ['memory.db', 'hermes-USER.md']);
  assert.deepEqual(res.marker.counts, { memories: 1, followUps: 0, conversationNotes: 0, extras: 1, duplicatesSkipped: 0, notesWritten: 2, notesFailed: 0 });
  assert.match(fs.readFileSync(path.join(accountDir, 'MEMORY.md'), 'utf8'), /\(name-ali-khan-2\.md\)/);
});

test('runMigration: no database driver: retry every time, nothing written, the same backup reused', async (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'memory.db'), 'DB');
  fs.writeFileSync(path.join(dir, 'profile.md'), 'Lives in Lahore');
  const accountDir = path.join(dir, 'acct');
  const store = new FileMemory({ dir: accountDir }).ensure();
  const sources = { legacyDb: path.join(dir, 'memory.db'), bootstrapMemory: path.join(dir, 'profile.md') };
  for (let i = 1; i <= 4; i += 1) {
    const res = await runMigration({ store, accountDir, sources, now: NOW + i * 1000 });
    assert.deepEqual(res, { ok: false, retry: true, error: 'sqlite_unavailable' });
    const marker = JSON.parse(fs.readFileSync(path.join(accountDir, '.migration.json'), 'utf8'));
    assert.equal(marker.done, false);
    assert.equal(marker.attempts, i);
    assert.equal(marker.error, 'sqlite_unavailable');
    assert.deepEqual(marker.copied, ['memory.db', 'jarvis-data-MEMORY.md']);
  }
  assert.equal(fs.readdirSync(path.join(accountDir, '.old-memory-backup')).length, 1, 'one backup only');
  assert.equal(fs.existsSync(path.join(accountDir, 'lives-lahore.md')), false, 'the other sources wait for the database');
  const driver = await runMigration({ store, accountDir, sources, now: NOW, openSqlite: () => { throw new Error('Cannot find module better-sqlite3'); } });
  assert.equal(driver.retry, true, 'a driver load error is retried without limit too');
});

test('runMigration: a broken database is tried three times, then the rest moves without it', async (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'memory.db'), 'DB');
  fs.writeFileSync(path.join(dir, 'profile.md'), 'Lives in Lahore');
  const accountDir = path.join(dir, 'acct');
  const store = new FileMemory({ dir: accountDir }).ensure();
  const sources = { legacyDb: path.join(dir, 'memory.db'), bootstrapMemory: path.join(dir, 'profile.md') };
  const openSqlite = () => { throw new Error('file is not a database'); };
  const logs = [];
  const log = (lvl, msg) => logs.push([lvl, msg]);
  assert.deepEqual(await runMigration({ store, accountDir, sources, openSqlite, now: NOW, log }), { ok: false, retry: true, error: 'file is not a database' });
  assert.equal((await runMigration({ store, accountDir, sources, openSqlite, now: NOW, log })).retry, true);
  const third = await runMigration({ store, accountDir, sources, openSqlite, now: NOW, log });
  assert.equal(third.ok, true);
  assert.equal(third.marker.attempts, 3);
  assert.equal(third.marker.legacyError, 'file is not a database');
  assert.equal(third.marker.counts.extras, 1);
  assert.equal(fs.existsSync(path.join(accountDir, 'lives-lahore.md')), true);
  assert.deepEqual(logs.map(([lvl]) => lvl), ['warn', 'warn', 'error', 'info']);
  assert.equal(logs[0][1], '[FileMemory] the old database did not open (file is not a database) — will retry next time (1/3)');
  assert.equal(logs[2][1], '[FileMemory] the old database did not open in 3 tries — the other sources were moved, the database is kept in the backup');
});

test('runMigration: a stopped run is repeated over its own notes, not beside them', async (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'profile.md'), 'Lives in Lahore');
  const accountDir = path.join(dir, 'acct');
  const store = new FileMemory({ dir: accountDir }).ensure();
  fs.writeFileSync(path.join(accountDir, 'lives-lahore.md'), '---\nname: lives-lahore\nmetadata:\n  origin: old-jarvis-memory\n---\nhalf written');
  const res = await runMigration({ store, accountDir, sources: { bootstrapMemory: path.join(dir, 'profile.md') }, now: NOW });
  assert.equal(res.marker.counts.notesWritten, 1);
  assert.equal(fs.existsSync(path.join(accountDir, 'lives-lahore-2.md')), false);
  assert.match(fs.readFileSync(path.join(accountDir, 'lives-lahore.md'), 'utf8'), /From Jarvis profile notes\./);
});
