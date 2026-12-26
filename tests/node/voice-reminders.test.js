'use strict';
// Tests for electron/services/voice-reminders.js: reading the harness's scheduled_tasks.json.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseReminders, readReminders, remindersFile } = require('../../electron/services/voice-reminders');

const task = (extra = {}) => ({ id: 'abc', cron: '30 14 28 2 *', prompt: 'Call mom', ...extra });

test('parseReminders: broken or unexpected JSON → empty list', () => {
  assert.deepEqual(parseReminders('{oops'), []);
  assert.deepEqual(parseReminders('null'), []);
  assert.deepEqual(parseReminders('[]'), []);
  assert.deepEqual(parseReminders('{"tasks": "x"}'), []);
});

test('parseReminders: maps a valid task', () => {
  const items = parseReminders(JSON.stringify({ tasks: [task({ recurring: true, createdAt: 1700000000000 })] }));
  assert.deepEqual(items, [{ id: 'abc', cron: '30 14 28 2 *', prompt: 'Call mom', recurring: true, createdAt: 1700000000000 }]);
});

test('parseReminders: skips invalid tasks', () => {
  const tasks = [
    null, 'x',
    task({ id: 5 }), task({ id: '' }), task({ id: 'x'.repeat(65) }),
    task({ cron: 7 }), task({ cron: '   ' }), task({ cron: '*'.repeat(81) }),
    task({ prompt: null }),
    task({ id: 'ok' }),
  ];
  assert.deepEqual(parseReminders(JSON.stringify({ tasks })).map((item) => item.id), ['ok']);
});

test('parseReminders: normalises cron, flattens and clips prompts, sanitises flags', () => {
  const [item] = parseReminders(JSON.stringify({ tasks: [task({ cron: '  0   9 *  * 1 ', prompt: `Line 1\n\n  Line 2 ${'x'.repeat(700)}`, recurring: 'yes', createdAt: -5 })] }));
  assert.equal(item.cron, '0 9 * * 1');
  assert.equal(item.prompt.length, 600);
  assert.ok(item.prompt.startsWith('Line 1 Line 2 x'));
  assert.ok(item.prompt.endsWith('…'));
  assert.equal(item.recurring, false);
  assert.equal(item.createdAt, 0);
});

test('parseReminders: at most 100 items', () => {
  const tasks = Array.from({ length: 150 }, (_, i) => task({ id: `t${i}` }));
  const items = parseReminders(JSON.stringify({ tasks }));
  assert.equal(items.length, 100);
  assert.equal(items[99].id, 't99');
});

test('readReminders: reads <home>/.claude/scheduled_tasks.json; missing / too big → empty', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-reminders-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const file = remindersFile(home);
  assert.equal(file, path.join(home, '.claude', 'scheduled_tasks.json'));
  assert.deepEqual(await readReminders(home), { ok: true, items: [] });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ tasks: [task()] }));
  const read = await readReminders(home);
  assert.equal(read.ok, true);
  assert.equal(read.items[0].prompt, 'Call mom');
  fs.writeFileSync(file, JSON.stringify({ tasks: [task()], pad: 'x'.repeat(1024 * 1024) }));
  assert.deepEqual(await readReminders(home), { ok: true, items: [] });
});

test('readReminders: a file that is there but cannot be read as JSON is a failed read, not an empty list', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-reminders-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const file = remindersFile(home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{"tasks": [{"id": "abc", "cr'); // caught half-written by the harness
  const read = await readReminders(home);
  assert.equal(read.ok, false);
  assert.equal(read.code, 'unreadable');
  assert.deepEqual(read.items, []);
});
