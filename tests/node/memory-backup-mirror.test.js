'use strict';
// Version 1: the second copy of each memory backup (electron/services/memory/service.js `mirrorRoot`)
// is wired up from main and has a switch on the Memory page, on unless turned off.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MemoryService } = require('../../electron/services/memory/service');

const ROOT = path.join(__dirname, '..', '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'jv-mirror-'));
const copies = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => /^memory-.*\.db$/.test(n)).sort() : []);

function open(extra = {}) {
  const clock = { t: Date.UTC(2027, 0, 2, 10, 0, 0) };
  const dir = tmp();
  const svc = new MemoryService({ baseDir: dir, now: () => clock.t, log: () => {}, ...extra });
  return { svc, dir, clock };
}

test('on by default: a backup is also copied to the second folder, and the status says where', async (t) => {
  const mirrorRoot = tmp();
  const { svc, clock } = open({ mirrorRoot });
  if (!svc.ensure()) return t.skip('the SQLite driver is not available here');
  const folder = path.join(mirrorRoot, 'local');
  assert.deepEqual(svc.status().mirror, { enabled: true, folder });
  const made = await svc.backup();
  assert.equal(made.ok, true);
  assert.equal(made.mirrored, path.join(folder, path.basename(made.file)));
  assert.deepEqual(copies(folder), [path.basename(made.file)]);
  assert.equal(fs.statSync(made.mirrored).size, fs.statSync(made.file).size);
  // The two newest copies are kept.
  for (let i = 0; i < 3; i += 1) { clock.t += 60_000; await svc.backup(); }
  assert.equal(copies(folder).length, 2);
  svc.close?.();
});

test('turned off: no new copy is made, the old ones stay, and the choice is kept when the store is opened again', async (t) => {
  const mirrorRoot = tmp();
  const { svc, dir, clock } = open({ mirrorRoot });
  if (!svc.ensure()) return t.skip('the SQLite driver is not available here');
  const folder = path.join(mirrorRoot, 'local');
  await svc.backup();
  const before = copies(folder);
  assert.equal(before.length, 1);
  assert.deepEqual(svc.setMirrorEnabled(false), { ok: true, enabled: false });
  assert.deepEqual(svc.status().mirror, { enabled: false, folder });
  assert.equal(svc.status().backup.mirrorDir, null);
  clock.t += 60_000;
  const made = await svc.backup();
  assert.equal(made.ok, true);
  assert.equal(made.mirrored, null);
  assert.deepEqual(copies(folder), before, 'nothing added, nothing removed');
  svc.close?.();
  const again = new MemoryService({ baseDir: dir, now: () => clock.t, log: () => {}, mirrorRoot });
  assert.equal(again.status().mirror.enabled, false);
  assert.deepEqual(again.setMirrorEnabled(true), { ok: true, enabled: true });
  clock.t += 60_000;
  assert.ok((await again.backup()).mirrored);
  again.close?.();
});

test('without a folder from main there is no second copy and no switch to show', async (t) => {
  const { svc } = open();
  if (!svc.ensure()) return t.skip('the SQLite driver is not available here');
  assert.equal('mirror' in svc.status(), false);
  assert.equal((await svc.backup()).mirrored, null);
  svc.close?.();
});

test('main gives the folder, in the Jarvis data folder, apart for any profile but the real one; the page can switch it', () => {
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  assert.match(main, /mirrorRoot: \(\(\) => \{ try \{ return path\.join\(dataFolderFor\(app\), 'memory-backups', \.\.\.\(USER_DATA_NAME === 'jarvis' \? \[\] : \[USER_DATA_NAME\]\)\); \} catch \{ return null; \} \}\)\(\),/);
  const handlers = fs.readFileSync(path.join(ROOT, 'electron', 'main', 'ipc', 'memory-handlers.js'), 'utf8');
  assert.match(handlers, /case 'backupMirror': return m\.setMirrorEnabled\(yes\(a\.enabled\)\);/);
  // "Delete all my data" removes the Jarvis data folder whole, so the copies go with it.
  const wipe = fs.readFileSync(path.join(ROOT, 'electron', 'services', 'data-wipe.js'), 'utf8');
  assert.match(wipe, /path\.join\(documentsDir, 'Jarvis Data'\)/);
});
