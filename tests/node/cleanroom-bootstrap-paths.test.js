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
