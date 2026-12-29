'use strict';
// electron/services/facelock-manager.js: a lock file that cannot be read reads as "off" (a half-written
// file must never shut the owner out). Before a new lock is written over such a file it is COPIED
// aside, once: the read may have failed only because the key store was not ready, so the file
// itself is never moved away.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { FaceLockManager, FILE_NAME } = require('../../electron/services/facelock-manager');

const base = Array.from({ length: 128 }, (_, i) => (i % 7) + 1);
const near = (n) => base.map((v, i) => (i === n ? v + 0.5 : v));
const TEMPLATES = [base, near(1), near(2)];
const PIN = '482915';

/** A key store on disk: a file that is not JSON reads as null (as the real one does), or throws. */
function diskStore({ throws = false } = {}) {
  return {
    encryptionAvailable: () => true,
    storageBackend: () => '',
    readObject: (file) => {
      let text;
      try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
      try { return JSON.parse(text); } catch (err) { if (throws) throw err; return null; }
    },
    writeObject: (file, value) => fs.writeFileSync(file, JSON.stringify(value)),
  };
}

function setup(t, content, opts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-fl-unreadable-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, FILE_NAME);
  if (content !== undefined) fs.writeFileSync(file, content);
  const warn = console.warn;
  const warned = [];
  console.warn = (...a) => warned.push(a.join(' '));
  t.after(() => { console.warn = warn; });
  const mgr = new FaceLockManager({ userDataDir: dir, store: diskStore(opts), platform: 'win32', now: () => 1_000_000 });
  const asides = () => fs.readdirSync(dir).filter((n) => n.startsWith(`${FILE_NAME}.damaged-`));
  return { mgr, dir, file, asides, warned };
}

for (const throws of [false, true]) {
  test(`an unreadable lock file (${throws ? 'the read throws' : 'the read gives nothing'}) is off, and is copied aside before the first write over it`, async (t) => {
    const damaged = '{"enc":"v1","data":"AAAA-half';
    const { mgr, file, asides, warned } = setup(t, damaged, { throws });
    assert.equal(mgr.isEnabled(), false, 'unreadable reads as off: the owner is never shut out');
    assert.equal(mgr.isLocked(), false);
    assert.deepEqual(asides(), [], 'reading alone copies nothing');
    assert.equal(fs.readFileSync(file, 'utf8'), damaged, 'and never moves the file');

    assert.equal((await mgr.enroll({ templates: TEMPLATES, pin: PIN })).ok, true);
    const kept = asides();
    assert.equal(kept.length, 1, 'one copy');
    assert.equal(fs.readFileSync(path.join(path.dirname(file), kept[0]), 'utf8'), damaged);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).enabled, true, 'the new lock is in place');
    assert.equal(warned.filter((l) => /FaceLock/.test(l) && /damaged-/.test(l)).length, 1, 'said once in the log');

    // Later writes (a wrong PIN counts an attempt) copy nothing more.
    mgr.lock();
    mgr.verifyPin({ pin: '000001' });
    assert.equal(asides().length, 1);
  });
}

test('no file, and a readable file: nothing is copied', async (t) => {
  const fresh = setup(t, undefined);
  assert.equal((await fresh.mgr.enroll({ templates: TEMPLATES, pin: PIN })).ok, true);
  assert.deepEqual(fresh.asides(), []);

  const again = setup(t, fs.readFileSync(fresh.file, 'utf8'));
  assert.equal(again.mgr.isEnabled(), true);
  again.mgr.verifyPin({ pin: '000001' });
  assert.deepEqual(again.asides(), []);
});
