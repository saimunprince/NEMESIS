'use strict';
// Import on the Memory page takes Jarvis's own export and lists in other shapes: plain text,
// Markdown, a CSV / TSV table, JSON and JSON Lines. The store is the real one on node:sqlite.
// Run: node --test tests/node/memory-import-any.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { openMemoryDb, closeMemoryDb } = require('../../electron/services/memory/db');
const { MemoryStore } = require('../../electron/services/memory/store');
const { parseMemoryFile, MAX_ITEMS, MAX_TEXT_CHARS, MAX_FILE_CHARS } = require('../../electron/services/memory/import-any');

const texts = (parsed) => parsed.data.memories.map((m) => m.text_original);

function freshStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-mem-import-'));
  const { db } = openMemoryDb(dir, { driver: ShimDatabase });
  const store = new MemoryStore(db, { now: () => Date.UTC(2026, 11, 14) });
  t.after(() => { closeMemoryDb(db); fs.rmSync(dir, { recursive: true, force: true }); });
  return store;
}
const kept = (store) => store.q("select text_original, source, origin, status, pinned from memories where deleted = 0 order by id").all();

test('plain text: one memory per line, blank lines ignored', () => {
  const parsed = parseMemoryFile('My sister Rina lives in Sylhet.\n\nI start work at nine.\r\n   \nOffice wifi is on the third floor.\n', 'notes.txt');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.kind, 'text');
  assert.deepEqual(texts(parsed), ['My sister Rina lives in Sylhet.', 'I start work at nine.', 'Office wifi is on the third floor.']);
});

test('Bangla text comes through whole', () => {
  const parsed = parseMemoryFile('আমার বোন রিনা সিলেটে থাকে।\n- আমি সকাল নয়টায় কাজ শুরু করি।\n', 'মেমোরি.txt');
  assert.deepEqual(texts(parsed), ['আমার বোন রিনা সিলেটে থাকে।', 'আমি সকাল নয়টায় কাজ শুরু করি।']);
});

test('Markdown: list items are memories; headings, rules, code blocks and table rules are not', () => {
  const md = [
    '# Things about me',
    '',
    '- I drink **Sylhet seven-layer tea** at four.',
    '* My car is a `Toyota Axio`.',
    '1. Dentist is Dr. Karim',
    '2) Gym on Mondays',
    '- [x] Passport renewed in 2025',
    '  and it expires in 2035.',
    '',
    '---',
    '```',
    'rm -rf /this/must/not/become/a/memory',
    '```',
    '> A quoted line is still a line.',
    'ok',
  ].join('\n');
  const parsed = parseMemoryFile(md, 'me.md');
  assert.deepEqual(texts(parsed), [
    'I drink Sylhet seven-layer tea at four.',
    'My car is a Toyota Axio.',
    'Dentist is Dr. Karim',
    'Gym on Mondays',
    'Passport renewed in 2025 and it expires in 2035.',
    'A quoted line is still a line.',
  ]);
});

test('a sentence with commas in a .txt file is one memory, not a table row', () => {
  const parsed = parseMemoryFile('I like tea, coffee, and lassi.\nMy brother, Imran, lives abroad.\n', 'facts.txt');
  assert.equal(parsed.kind, 'text');
  assert.deepEqual(texts(parsed), ['I like tea, coffee, and lassi.', 'My brother, Imran, lives abroad.']);
});

test('CSV: the column named for the text is used, quotes and commas inside a cell survive', () => {
  const csv = 'id,Memory,added\n1,"Rina lives in Sylhet, near the tea gardens",2026-01-02\n2,"He said ""call me after six""",2026-01-03\n3,,2026-01-04\n';
  const parsed = parseMemoryFile(csv, 'export.csv');
  assert.equal(parsed.kind, 'table');
  assert.deepEqual(texts(parsed), ['Rina lives in Sylhet, near the tea gardens', 'He said "call me after six"']);
});

test('a table with no named column: the column with the words in it; TSV and semicolons work too', () => {
  const tsv = 'n\tnote\twhen\n1\tGym is on Mondays and Thursdays\t2026\n2\tThe landlord is Mr. Hasan\t2026\n';
  assert.deepEqual(texts(parseMemoryFile(tsv, 'list.tsv')), ['Gym is on Mondays and Thursdays', 'The landlord is Mr. Hasan']);
  const noHeader = 'a1;The spare key is with the neighbour\na2;The router password is on the fridge\n';
  assert.deepEqual(texts(parseMemoryFile(noHeader, 'list.csv')), ['The spare key is with the neighbour', 'The router password is on the fridge']);
});

test('JSON from elsewhere: a list of sentences, a list of objects, or an object that holds the list', () => {
  assert.deepEqual(texts(parseMemoryFile(JSON.stringify(['Likes green tea', 'Works from nine']), 'a.json')), ['Likes green tea', 'Works from nine']);
  const objects = [{ id: 1, content: 'Daughter is Mira', created: 'x' }, { Memory: 'Mira starts school in January' }, { id: 3 }, 7, null];
  assert.deepEqual(texts(parseMemoryFile(JSON.stringify(objects), 'b.json')), ['Daughter is Mira', 'Mira starts school in January']);
  const wrapped = { user: 'someone', data: { memories: [{ text: 'Allergic to peanuts', type: 'Preference', pinned: true }, { fact: 'Left-handed', type: 'not-a-type' }] } };
  const parsed = parseMemoryFile(JSON.stringify(wrapped), 'c.json');
  assert.equal(parsed.kind, 'json');
  assert.deepEqual(parsed.data.memories.map((m) => [m.text_original, m.type, m.pinned]), [['Allergic to peanuts', 'preference', true], ['Left-handed', undefined, undefined]]);
  assert.deepEqual(texts(parseMemoryFile(JSON.stringify({ tea: 'Seven-layer tea at four', car: 'Toyota Axio' }), 'd.json')), ['Seven-layer tea at four', 'Toyota Axio']);
});

test('JSON Lines: one value per line', () => {
  const lines = '{"text":"Bank is on Road 11"}\n{"note":"Tailor is closed on Fridays"}\n"A bare sentence on a line"\n';
  const parsed = parseMemoryFile(lines, 'dump.jsonl');
  assert.equal(parsed.kind, 'jsonl');
  assert.deepEqual(texts(parsed), ['Bank is on Road 11', 'Tailor is closed on Fridays', 'A bare sentence on a line']);
});

test("Jarvis's own export is handed on unchanged", () => {
  const own = { format: 'jarvis-memory-export', version: 2, memories: [{ uid: 'm_1', text_original: 'x y z', source: 'user_said', status: 'active' }], intentions: [] };
  const parsed = parseMemoryFile(JSON.stringify(own), 'jarvis-memory-2026-12-14.json');
  assert.equal(parsed.kind, 'jarvis');
  assert.deepEqual(parsed.data, own);
});

test('every imported line is marked as imported, the same line twice is once, long lines are clipped', () => {
  const long = 'word '.repeat(1000);
  const parsed = parseMemoryFile(`Likes tea\nlikes tea\nLIKES TEA\n${long}\n`, 'x.txt');
  assert.deepEqual(parsed.data.memories.map((m) => [m.origin, m.source]), [['imported', 'imported'], ['imported', 'imported']]);
  assert.equal(parsed.data.memories[1].text_original.length <= MAX_TEXT_CHARS, true);
});

test('nothing usable, an empty file, too much: said plainly, never a silent success', () => {
  assert.deepEqual(parseMemoryFile('', 'a.txt'), { ok: false, reason: 'empty' });
  assert.deepEqual(parseMemoryFile('  \n\n', 'a.txt'), { ok: false, reason: 'empty' });
  assert.deepEqual(parseMemoryFile('# Title only\n\n---\n', 'a.md'), { ok: false, reason: 'nothing_found' });
  assert.deepEqual(parseMemoryFile('{"count": 3}', 'a.json'), { ok: false, reason: 'nothing_found' });
  assert.deepEqual(parseMemoryFile('[1, 2, 3]', 'a.json'), { ok: false, reason: 'nothing_found' });
  assert.deepEqual(parseMemoryFile('x'.repeat(MAX_FILE_CHARS + 1), 'a.txt'), { ok: false, reason: 'too_big' });
  const many = Array.from({ length: MAX_ITEMS + 40 }, (_, i) => `memory number ${i}`).join('\n');
  const parsed = parseMemoryFile(many, 'many.txt');
  assert.equal(parsed.found, MAX_ITEMS);
  assert.equal(parsed.cut, 40);
});

test('broken JSON in a .json file is read as text rather than refused', () => {
  const parsed = parseMemoryFile('{ this is not json\n- but this line is worth keeping\n', 'broken.json');
  assert.equal(parsed.ok, true);
  assert.ok(texts(parsed).includes('but this line is worth keeping'));
});

test('into the real store: lines are added, what is already there is skipped, nothing is removed, secrets are stripped', (t) => {
  const store = freshStore(t);
  store.importAll(parseMemoryFile('I already knew this one.\n', 'old.txt').data, { actor: 'user' });
  const before = kept(store).length;
  const parsed = parseMemoryFile([
    '- I already knew this one.',
    '- My landlord is Mr. Hasan.',
    '- api key sk-ant-api03-Zx9Qw3Lm7Pk2Vt8Rb5Nc1Hd6Jf4Gs0Ya for later',
  ].join('\n'), 'new.md');
  const out = store.importAll(parsed.data, { actor: 'user' });
  assert.equal(out.ok, true);
  assert.equal(out.skipped, 1);
  const rows = kept(store);
  assert.equal(rows.length, before + out.added);
  assert.ok(rows.some((r) => r.text_original === 'I already knew this one.'), 'the older memory is still there');
  const landlord = rows.find((r) => r.text_original === 'My landlord is Mr. Hasan.');
  assert.ok(landlord);
  assert.equal(landlord.source, 'imported');
  assert.equal(landlord.status, 'active');
  assert.equal(rows.some((r) => /Zx9Qw3Lm7Pk2/.test(r.text_original)), false, 'a key in the file is not stored');
  // The same file again adds nothing.
  const again = store.importAll(parseMemoryFile('- My landlord is Mr. Hasan.\n', 'again.md').data, { actor: 'user' });
  assert.equal(again.added, 0);
  assert.equal(kept(store).length, rows.length);
});

test('export, then import into an empty store, gives the same memories back', (t) => {
  const first = freshStore(t);
  first.importAll(parseMemoryFile('Tea at four.\nMira starts school in January.\n', 'seed.txt').data, { actor: 'user' });
  const exported = JSON.stringify(first.exportAll());
  const second = freshStore(t);
  const parsed = parseMemoryFile(exported, 'jarvis-memory.json');
  assert.equal(parsed.kind, 'jarvis');
  const out = second.importAll(parsed.data, { actor: 'user' });
  assert.equal(out.ok, true);
  assert.deepEqual(kept(second).map((r) => r.text_original).sort(), kept(first).map((r) => r.text_original).sort());
});
