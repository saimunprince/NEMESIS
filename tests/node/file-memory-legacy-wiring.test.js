'use strict';
// Wave 0 R2: the shipped app handed the notes service `legacy: { memory: <service> }`, a key the
// service never reads, so the one-time move of older memory copied nothing. main.js now builds the
// option with legacySources(); these tests run that same function through the real service and the
// real memory database. Temp folders only; no Electron.
// Run: node --test tests/node/file-memory-legacy-wiring.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { FileMemoryService, legacySources } = require('../../electron/services/file-memory/service');
const { MemoryService } = require('../../electron/services/memory/service');
const { loadDriver } = require('../../electron/services/memory/db');
const { dataFolderFor } = require('../../electron/main/bootstrap/jarvis-bootstrap');

const ACCOUNT = 'u-1';

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-legacy-wiring-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows */ } });
  return dir;
}

/** The same opener main.js hands over. */
const openSqlite = (file) => { const Sqlite = loadDriver(); return new Sqlite(file, { readonly: true, fileMustExist: true }); };

test('legacySources: the option names are the ones the service reads', (t) => {
  const root = tmp(t);
  const given = legacySources({ memoryRoot: path.join(root, 'memory'), dataDir: path.join(root, 'Jarvis Data'), userDataDir: root });
  assert.deepEqual(given, {
    memoryRoot: path.join(root, 'memory'),
    bootstrapMemory: path.join(root, 'Jarvis Data', 'MEMORY.md'),
    memoriesJson: path.join(root, 'memories.json'),
  });
  const svc = new FileMemoryService({ rootDir: path.join(root, 'Memory'), ownerProvider: () => ACCOUNT, watch: false, legacy: given });
  t.after(() => svc.close());
  assert.deepEqual(svc._oldSources(ACCOUNT), {
    legacyDb: path.join(root, 'memory', ACCOUNT, 'memory.db'),
    legacyHermesDir: null,
    bootstrapMemory: given.bootstrapMemory,
    memoriesJson: given.memoriesJson,
  });
  assert.deepEqual(legacySources(), { memoryRoot: null, bootstrapMemory: null, memoriesJson: null });
});

test('the data folder is the one the app creates at start-up', () => {
  const app = { getPath: (name) => path.join('X:', name) };
  assert.equal(dataFolderFor(app), path.join('X:', 'documents', 'Jarvis Data'));
});

test('through the service: a real memory database, the old profile notes and memories.json are moved', async (t) => {
  const userData = tmp(t);
  const dataDir = path.join(userData, 'Jarvis Data');
  const memory = new MemoryService({ rootDir: path.join(userData, 'memory'), ownerProvider: () => ACCOUNT });
  assert.equal(memory.init().ok, true, memory.reason);
  const kept = await memory.remember({ text: 'Drinks tea without sugar', source: 'voice' });
  assert.equal(kept.ok, true);
  memory.shutdown();
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'MEMORY.md'), 'Lives in Lahore');
  fs.writeFileSync(path.join(userData, 'memories.json'), JSON.stringify([{ content: 'Plays cricket' }]));

  const svc = new FileMemoryService({
    rootDir: path.join(userData, 'Memory'), ownerProvider: () => ACCOUNT, watch: false, openSqlite,
    legacy: legacySources({ memoryRoot: memory.rootDir, dataDir, userDataDir: userData }),
  });
  t.after(() => svc.close());
  assert.equal(await svc.ready(), true);
  const marker = JSON.parse(fs.readFileSync(path.join(svc.rootDir, ACCOUNT, '.migration.json'), 'utf8'));
  assert.equal(marker.done, true);
  assert.deepEqual(marker.copied, ['memory.db', 'jarvis-data-MEMORY.md', 'memories.json']);
  assert.equal(marker.counts.memories, 1);
  assert.equal(marker.counts.notesWritten, 3);
  const text = svc.list().notes.map((n) => fs.readFileSync(path.join(svc.rootDir, ACCOUNT, ...n.path.split('/').filter(Boolean).slice(1)), 'utf8')).join('\n');
  for (const said of ['Drinks tea without sugar', 'Lives in Lahore', 'Plays cricket']) assert.ok(text.includes(said), said);
  // The originals are only copied.
  assert.ok(fs.existsSync(path.join(memory.rootDir, ACCOUNT, 'memory.db')));
  assert.ok(fs.existsSync(path.join(userData, 'memories.json')));
});

test('the old call shape copies nothing (what the shipped app did)', async (t) => {
  const userData = tmp(t);
  fs.writeFileSync(path.join(userData, 'memories.json'), JSON.stringify([{ content: 'Plays cricket' }]));
  const svc = new FileMemoryService({ rootDir: path.join(userData, 'Memory'), ownerProvider: () => ACCOUNT, watch: false, legacy: { memory: { rootDir: path.join(userData, 'memory') } } });
  t.after(() => svc.close());
  assert.equal(await svc.ready(), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(svc.rootDir, ACCOUNT, '.migration.json'), 'utf8')).copied, []);
});

test('main.js builds the option with legacySources and hands over a database opener', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  const start = source.indexOf('services.fileMemory = new FileMemoryService({');
  assert.ok(start > 0);
  const call = source.slice(start, source.indexOf('});', start));
  assert.match(call, /legacy: legacySources\(\{ memoryRoot: services\.memory\.rootDir, dataDir: dataFolderFor\(app\), userDataDir \}\)/);
  assert.match(call, /openSqlite: /);
  assert.doesNotMatch(call, /legacy: \{ memory:/);
});

test('an account the old app marked done with nothing copied is moved once, then left alone', async (t) => {
  const userData = tmp(t);
  const file = path.join(userData, 'memories.json');
  const marker = () => JSON.parse(fs.readFileSync(path.join(userData, 'Memory', ACCOUNT, '.migration.json'), 'utf8'));
  const open = async (legacy) => {
    const svc = new FileMemoryService({ rootDir: path.join(userData, 'Memory'), ownerProvider: () => ACCOUNT, watch: false, legacy });
    assert.equal(await svc.ready(), true);
    svc.close();
  };
  fs.writeFileSync(file, JSON.stringify([{ content: 'Plays cricket' }]));
  // What the shipped app did: done, nothing copied.
  await open({ memory: { rootDir: path.join(userData, 'memory') } });
  assert.deepEqual([marker().done, marker().copied, marker().recheck], [true, [], undefined]);
  // The repaired app looks once more and moves it.
  await open(legacySources({ userDataDir: userData }));
  assert.deepEqual([marker().done, marker().copied, marker().recheck, marker().counts.notesWritten], [true, ['memories.json'], true, 1]);
  // Never a third time.
  const at = marker().at;
  fs.writeFileSync(file, JSON.stringify([{ content: 'Plays cricket' }, { content: 'Likes mangoes' }]));
  await open(legacySources({ userDataDir: userData }));
  assert.equal(marker().at, at);
});

test('an account with no earlier memory is looked at twice at most', async (t) => {
  const userData = tmp(t);
  const dir = path.join(userData, 'Memory', ACCOUNT);
  const open = async () => {
    const svc = new FileMemoryService({ rootDir: path.join(userData, 'Memory'), ownerProvider: () => ACCOUNT, watch: false, legacy: legacySources({ userDataDir: userData }) });
    assert.equal(await svc.ready(), true);
    svc.close();
  };
  const marker = () => JSON.parse(fs.readFileSync(path.join(dir, '.migration.json'), 'utf8'));
  await open();
  assert.equal(marker().recheck, undefined);
  await open();
  assert.equal(marker().recheck, true);
  const attempts = marker().attempts;
  await open();
  assert.equal(marker().attempts, attempts);
});
