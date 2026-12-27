'use strict';
// Wave 0 R4: the app log is written off the main thread (electron/services/log-writer.js).
// Order is kept, nothing is lost at quit or on an uncaught error, rotation is as before.
// Temp folders only. Run: node --test tests/node/log-writer.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createLogWriter } = require('../../electron/services/log-writer');
const { consoleLine } = require('../../electron/services/log');

function setup(t, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-log-writer-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'axe-main.log');
  const oldFile = path.join(dir, 'axe-main.old.log');
  return { dir, file, oldFile, writer: createLogWriter({ file, oldFile, maxBytes: 3 * 1024 * 1024, ...opts }) };
}

const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
const lines = (n, from = 0) => Array.from({ length: n }, (_, i) => `line ${from + i}\n`);

/** fs with counters, and appendFile held back until `release()` when `hold` is on. */
function spyFs({ hold = false } = {}) {
  const counts = { appendFileSync: 0, statSync: 0, appendFile: 0 };
  const gates = [];
  const spy = {
    ...fs,
    statSync: (...a) => { counts.statSync += 1; return fs.statSync(...a); },
    appendFileSync: (...a) => { counts.appendFileSync += 1; return fs.appendFileSync(...a); },
    promises: {
      ...fs.promises,
      appendFile: async (...a) => {
        counts.appendFile += 1;
        if (hold) await new Promise((resolve) => gates.push(resolve));
        return fs.promises.appendFile(...a);
      },
    },
  };
  return { spy, counts, release: () => { const g = gates.shift(); if (g) g(); } };
}

test('a line is only queued: no blocking write, no stat per line; one write carries the batch', async (t) => {
  const { spy, counts } = spyFs();
  const { file, writer } = setup(t, { fs: spy });
  const startStats = counts.statSync;
  for (const l of lines(500)) writer.write(l);
  assert.equal(counts.appendFileSync, 0);
  assert.equal(counts.statSync, startStats, 'the size is read once, at the start');
  assert.equal(read(file), '', 'nothing written yet');
  await writer.flush();
  assert.equal(read(file), lines(500).join(''));
  assert.equal(counts.appendFile, 1);
  assert.equal(counts.appendFileSync, 0);
});

test('lines reach the file by themselves a moment later', async (t) => {
  const { file, writer } = setup(t, { flushMs: 10 });
  writer.write('one\n');
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(read(file), 'one\n');
});

test('order is kept across many writes while earlier ones are still running', async (t) => {
  const { file, writer } = setup(t, { flushMs: 1 });
  const all = [];
  for (let round = 0; round < 20; round += 1) {
    const batch = lines(50, round * 50);
    all.push(...batch);
    for (const l of batch) writer.write(l);
    await new Promise((r) => setImmediate(r));
  }
  await writer.flush();
  assert.equal(read(file), all.join(''));
});

test('flushSync writes what is queued at once (an uncaught error)', (t) => {
  const { file, writer } = setup(t);
  for (const l of lines(3)) writer.write(l);
  writer.flushSync();
  assert.equal(read(file), lines(3).join(''));
  assert.equal(writer.queued(), 0);
});

test('flushSync while a write is running: the rest follows it in order, without waiting for a timer', async (t) => {
  const { spy, counts, release } = spyFs({ hold: true });
  const { file, writer } = setup(t, { fs: spy });
  writer.write('first\n');
  const done = writer.flush();
  await new Promise((r) => setImmediate(r));
  assert.equal(counts.appendFile, 1, 'the first write is with the disk');
  writer.write('second\n');
  writer.write('third\n');
  writer.flushSync();
  assert.equal(read(file), '', 'not written ahead of the running write');
  release();
  await done;
  assert.equal(read(file), 'first\nsecond\nthird\n');
  assert.equal(counts.appendFileSync, 1, 'the rest went in one blocking write');
});

test('the last moment of the process: queued lines are written even while a write is running', async (t) => {
  const { spy, release } = spyFs({ hold: true });
  const { file, writer } = setup(t, { fs: spy });
  writer.write('first\n');
  const done = writer.flush();
  await new Promise((r) => setImmediate(r));
  writer.write('last words\n');
  writer.flushSync({ final: true });
  assert.equal(read(file), 'last words\n', 'on disk before the process ends');
  release();
  await done;
  assert.deepEqual(read(file).split('\n').filter(Boolean).sort(), ['first', 'last words'], 'nothing lost, nothing twice');
});

test('rotation: a log larger than the limit is moved to the old file before the next write', async (t) => {
  const { file, oldFile, writer } = setup(t, { maxBytes: 100 });
  writer.write(`${'a'.repeat(150)}\n`);
  await writer.flush();
  assert.equal(fs.existsSync(oldFile), false, 'the limit is checked before a write, as before');
  writer.write('after\n');
  await writer.flush();
  assert.equal(read(oldFile), `${'a'.repeat(150)}\n`);
  assert.equal(read(file), 'after\n');
});

test('rotation also counts what was in the file at the start, and works in a blocking flush', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-log-writer-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'axe-main.log');
  const oldFile = path.join(dir, 'axe-main.old.log');
  fs.writeFileSync(file, 'x'.repeat(200));
  const writer = createLogWriter({ file, oldFile, maxBytes: 100 });
  writer.write('new run\n');
  writer.flushSync();
  assert.equal(read(oldFile), 'x'.repeat(200));
  assert.equal(read(file), 'new run\n');
});

test('a disk that does not keep up: the queue is bounded and the gap is named', async (t) => {
  const { spy, release } = spyFs({ hold: true });
  const { file, writer } = setup(t, { fs: spy, maxQueuedBytes: 50 });
  writer.write('first\n');
  const done = writer.flush();
  await new Promise((r) => setImmediate(r));
  for (let i = 0; i < 100; i += 1) writer.write(`line ${i} of a storm\n`);
  assert.ok(writer.queued() < 10);
  const pump = setInterval(release, 5);
  await done;
  clearInterval(pump);
  const text = read(file);
  assert.ok(text.startsWith('first\nline 0 of a storm\n'));
  assert.match(text, /--- 9\d log lines were left out: the disk did not keep up ---\n$/);
});

test('a write that fails never throws and later lines are still written', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-log-writer-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let broken = true;
  const spy = { ...fs, promises: { ...fs.promises, appendFile: async (...a) => { if (broken) throw new Error('ENOSPC'); return fs.promises.appendFile(...a); } } };
  const file = path.join(dir, 'axe-main.log');
  const writer = createLogWriter({ file, oldFile: `${file}.old`, maxBytes: 1000, fs: spy });
  writer.write('lost to the disk\n');
  await writer.flush();
  broken = false;
  writer.write('kept\n');
  await writer.flush();
  assert.equal(read(file), 'kept\n');
});

test('redaction is unchanged: the line main.js queues is the redacted one', async (t) => {
  const { file, writer } = setup(t);
  const key = `sk-ant-${'a1B2c3D4'.repeat(6)}`;
  writer.write(`${consoleLine('INFO', ['[Keys] saved', key])}\n`);
  await writer.flush();
  assert.ok(!read(file).includes(key));
  assert.match(read(file), /INFO\s+\[Keys\] saved/);
});

test('main.js: console lines go through the writer; no blocking append is left in the logger', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  const start = source.indexOf('function setupFileLogging()');
  const body = source.slice(start, source.indexOf('setupFileLogging();', start));
  assert.ok(start > 0 && body.length > 200);
  assert.doesNotMatch(body, /appendFileSync|statSync/);
  assert.match(body, /logWriter\.write\(line\)/);
  assert.match(body, /consoleLine\(level, args\)/, 'still the redacting formatter');
  assert.match(body, /process\.on\('exit', \(\) => logWriter\.flushSync\(\{ final: true \}\)\)/);
  assert.match(source, /for \(const fault of \['uncaughtException', 'unhandledRejection'\]\) process\.on\(fault, \(\) => logWriter\?\.flushSync\(\)\);/);
  const policyAt = source.indexOf("process.on('uncaughtException', (err) => faultPolicy.onUncaught(err));");
  assert.ok(policyAt > 0 && policyAt < source.indexOf("for (const fault of ['uncaughtException'"), 'the policy logs first, then the queue is written');
  assert.match(source, /return logWriter\?\.flush\(\); \}\)\.finally\(\(\) => app\.quit\(\)\)/, 'a quit waits for the queue');
});
