'use strict';
// Plan R9: the assistant's name is one setting, kept in userData.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createAssistantName, cleanName, FILE_NAME } = require('../../electron/services/assistant-name');

function store(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-name-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, name: createAssistantName({ userDataDir: dir }) };
}

test('the factory name with no file; a new name is kept; back to factory removes the file', (t) => {
  const { dir, name } = store(t);
  assert.equal(name.get(), 'Jarvis');
  assert.deepEqual(name.set(' Nova '), { ok: true, name: 'Nova', changed: true });
  assert.equal(createAssistantName({ userDataDir: dir }).get(), 'Nova');
  assert.deepEqual(name.set('Nova'), { ok: true, name: 'Nova', changed: false });
  assert.deepEqual(name.set(''), { ok: true, name: 'Jarvis', changed: true });
  assert.equal(fs.existsSync(path.join(dir, FILE_NAME)), false);
});

test('a bad name is refused and a broken file means the factory name', (t) => {
  const { dir, name } = store(t);
  assert.deepEqual(name.set('<b>'), { ok: false, code: 'bad_name' });
  assert.deepEqual(name.set('A'), { ok: false, code: 'bad_name' });
  fs.writeFileSync(path.join(dir, FILE_NAME), '{not json');
  assert.equal(name.get(), 'Jarvis');
  assert.equal(cleanName('নোভা'), 'নোভা');
});
