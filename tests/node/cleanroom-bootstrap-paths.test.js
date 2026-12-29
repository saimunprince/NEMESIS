'use strict';
// Clean-room stage 1 (docs/cleanroom/ipc-misc.md, "data folders and paths"): black-box tests of
// the first-run data folder (Documents/Jarvis Data with SOUL.md and MEMORY.md) and of the fixed
// file names in the app's user-data folder. These names are a data contract: files written by
// earlier versions must still be found.
// Run: node --test tests/node/cleanroom-bootstrap-paths.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ensureJarvisDirectories } = require('../../electron/main/bootstrap/jarvis-bootstrap');
const { createPaths } = require('../../electron/main/shared/paths');

function fakeApp(dirs) {
  const asked = [];
  return { asked, getPath: (name) => { asked.push(name); if (!(name in dirs)) throw new Error(`unexpected ${name}`); return dirs[name]; } };
}
function quiet(fn) {
  const { log, error } = console;
  console.log = () => {}; console.error = () => {};
  try { return fn(); } finally { console.log = log; console.error = error; }
}

test('paths: each getter is a fixed file name directly in userData', () => {
  const ud = path.join(os.tmpdir(), 'jv-ud');
  const app = fakeApp({ userData: ud });
  const p = createPaths(app);
  const expected = {
    getUserProfilePath: 'user_profile.json',
    getFolderConfigPath: 'imported_folders.json',
    getSecretKeyPath: 'secret_key.json',
    getGroqKeyPath: 'groq_key.json',
    getOpenAIKeyPath: 'openai_key.json',
    getOpenRouterKeyPath: 'openrouter_key.json',
    getChatsPath: 'chats.json',
    getWhatsAppSettingsPath: 'whatsapp_settings.json',
    getGoogleAuthPath: 'google_oauth.json',
  };
  assert.deepEqual(Object.keys(p).sort(), Object.keys(expected).sort());
  for (const [getter, file] of Object.entries(expected)) assert.equal(p[getter](), path.join(ud, file), getter);
});

test('paths: userData is read on every call (not captured once)', () => {
  let ud = path.join(os.tmpdir(), 'first');
  const p = createPaths({ getPath: () => ud });
  assert.equal(p.getChatsPath(), path.join(ud, 'chats.json'));
  ud = path.join(os.tmpdir(), 'second');
  assert.equal(p.getChatsPath(), path.join(ud, 'chats.json'));
});

test('bootstrap: first run makes Documents/Jarvis Data with a persona and a memory file', () => {
  const docs = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-cr-boot-'));
  try {
    const app = fakeApp({ documents: docs });
    const out = quiet(() => ensureJarvisDirectories(app));
    const dir = path.join(docs, 'Jarvis Data');
    assert.equal(out, dir);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['MEMORY.md', 'SOUL.md']);
    const soul = fs.readFileSync(path.join(dir, 'SOUL.md'), 'utf8');
    assert.ok(soul.trim().length > 0, 'a default persona is written');
    assert.equal(fs.readFileSync(path.join(dir, 'MEMORY.md'), 'utf8'), '- [System] Jarvis Memory System Initialized.');
    assert.deepEqual([...new Set(app.asked)], ['documents']);
  } finally { fs.rmSync(docs, { recursive: true, force: true }); }
});

test('bootstrap: the user\'s own files are never overwritten, and the folder may already exist', () => {
  const docs = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-cr-boot-'));
  try {
    const dir = path.join(docs, 'Jarvis Data');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'SOUL.md'), 'my persona');
    fs.writeFileSync(path.join(dir, 'MEMORY.md'), '- my memory');
    fs.mkdirSync(path.join(dir, 'skills'));
    const out = quiet(() => ensureJarvisDirectories(fakeApp({ documents: docs })));
    assert.equal(out, dir);
    assert.equal(fs.readFileSync(path.join(dir, 'SOUL.md'), 'utf8'), 'my persona');
    assert.equal(fs.readFileSync(path.join(dir, 'MEMORY.md'), 'utf8'), '- my memory');
    // Only one of the two missing: only that one is written.
    fs.rmSync(path.join(dir, 'MEMORY.md'));
    quiet(() => ensureJarvisDirectories(fakeApp({ documents: docs })));
    assert.equal(fs.readFileSync(path.join(dir, 'SOUL.md'), 'utf8'), 'my persona');
    assert.ok(fs.existsSync(path.join(dir, 'MEMORY.md')));
  } finally { fs.rmSync(docs, { recursive: true, force: true }); }
});

test('bootstrap: a failure is reported as null, never thrown', () => {
  const docs = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-cr-boot-'));
  try {
    // "Jarvis Data" exists as a file: nothing can be written inside it.
    fs.writeFileSync(path.join(docs, 'Jarvis Data'), 'not a folder');
    assert.equal(quiet(() => ensureJarvisDirectories(fakeApp({ documents: docs }))), null);
    assert.equal(quiet(() => ensureJarvisDirectories({ getPath: () => { throw new Error('no documents'); } })), null);
  } finally { fs.rmSync(docs, { recursive: true, force: true }); }
});

// ── a smoke run never writes to the real Documents folder (production readiness, 29 Dec 2026) ──

function smokeApp(root) {
  const dirs = { userData: path.join(root, 'profile'), documents: path.join(root, 'RealDocuments') };
  fs.mkdirSync(dirs.userData, { recursive: true });
  fs.mkdirSync(dirs.documents, { recursive: true });
  return { dirs, getPath: (name) => dirs[name], setPath: (name, value) => { if (!fs.existsSync(value)) throw new Error('no such folder'); dirs[name] = value; } };
}

test('smoke run: the data folder is made inside the profile, and the real Documents folder stays untouched', (t) => {
  const { isolateSmokeData, dataFolderFor, resetSmokeDataForTests } = require('../../electron/main/bootstrap/jarvis-bootstrap');
  t.after(resetSmokeDataForTests);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-smoke-'));
  const app = smokeApp(root);
  const real = app.dirs.documents;
  const env = {};
  const docs = isolateSmokeData(app, { smoke: true, env });
  assert.equal(docs, path.join(app.dirs.userData, 'Documents'));
  assert.equal(app.getPath('documents'), docs, 'every caller of getPath(documents) follows');
  assert.equal(env.JARVIS_DATA_DIR, path.join(docs, 'Jarvis Data'), 'the engines of this run follow too');
  const made = quiet(() => ensureJarvisDirectories(app));
  assert.equal(made, path.join(app.dirs.userData, 'Documents', 'Jarvis Data'));
  assert.equal(dataFolderFor(app), made);
  assert.ok(fs.existsSync(path.join(made, 'SOUL.md')));
  assert.deepEqual(fs.readdirSync(real), [], 'nothing was written to the real Documents folder');
});

test('smoke run: a data folder the run named itself is kept, and a setPath that fails still keeps the folder in the profile', (t) => {
  const { isolateSmokeData, resetSmokeDataForTests } = require('../../electron/main/bootstrap/jarvis-bootstrap');
  t.after(resetSmokeDataForTests);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-smoke-'));
  const app = smokeApp(root);
  const real = app.dirs.documents;
  app.setPath = () => { throw new Error('not allowed'); };
  const env = { JARVIS_DATA_DIR: path.join(root, 'own') };
  quiet(() => isolateSmokeData(app, { smoke: true, env }));
  assert.equal(env.JARVIS_DATA_DIR, path.join(root, 'own'));
  assert.equal(quiet(() => ensureJarvisDirectories(app)), path.join(app.dirs.userData, 'Documents', 'Jarvis Data'));
  assert.deepEqual(fs.readdirSync(real), []);
});

test('not a smoke run: nothing moves; the data folder stays in Documents', (t) => {
  const { isolateSmokeData, dataFolderFor, resetSmokeDataForTests } = require('../../electron/main/bootstrap/jarvis-bootstrap');
  t.after(resetSmokeDataForTests);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-real-'));
  const app = smokeApp(root);
  const real = app.dirs.documents;
  app.setPath = () => { throw new Error('setPath must not be called for a real start'); };
  const env = {};
  for (const opts of [{ smoke: false, env }, { env }, { smoke: 'yes', env }]) assert.equal(isolateSmokeData(app, opts), null);
  assert.deepEqual(env, {});
  assert.equal(dataFolderFor(app), path.join(real, 'Jarvis Data'));
  assert.equal(quiet(() => ensureJarvisDirectories(app)), path.join(real, 'Jarvis Data'));
});

test('main.js: the smoke data folder is set from SMOKE (never in an installed build), before the folder is made', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  assert.match(main, /const SMOKE = !app\.isPackaged && process\.env\.AXE_SMOKE === '1';/);
  const at = main.indexOf('isolateSmokeData(app, { smoke: SMOKE })');
  assert.ok(at > 0);
  assert.ok(at > main.indexOf("app.setPath('userData', target)"), 'after the profile folder is known');
  assert.ok(at < main.indexOf('ensureJarvisDirectories(app);'), 'before the data folder is made');
});
