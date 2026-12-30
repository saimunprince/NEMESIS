'use strict';
// Local-drive read rule in electron/services/fs-policy.js (owner decision: Visual Hub may read
// from this PC's own fixed / removable drives; network, CD, system folders, AppData and secrets
// stay refused; open / write / delete unchanged).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  createFsPolicy, createDriveTypeCache, parseDriveList,
} = require('../../electron/services/fs-policy');

const WIN = process.platform === 'win32';
const winOnly = { skip: !WIN && 'Windows drives only' };

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'jv-drives-')));
const home = path.join(tmp, 'home');
const docs = path.join(home, 'Documents');
const userData = path.join(home, 'AppData', 'Roaming', 'jarvis');
const outside = path.join(tmp, 'outside');
const fakeWin = path.join(tmp, 'FakeWindows');
const fakeProg = path.join(tmp, 'FakeProgramFiles');
const fakeData = path.join(tmp, 'FakeProgramData');
const put = (p, s = 'x') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); return p; };
for (const d of [docs, userData, outside]) fs.mkdirSync(d, { recursive: true });
put(path.join(outside, 'photo.png'));
put(path.join(outside, 'sub', 'notes.txt'));
put(path.join(outside, '.env'));
put(path.join(outside, 'id_rsa'));
put(path.join(outside, 'cert.pem'));
put(path.join(outside, '.ssh', 'config'));
put(path.join(outside, 'Login Data'));
put(path.join(outside, 'secret_key.json'));
put(path.join(outside, 'run.exe'));
put(path.join(outside, 'Other', 'AppData', 'Local', 'app.db'));
put(path.join(fakeWin, 'win.ini'));
put(path.join(fakeProg, 'App', 'app.cfg'));
put(path.join(fakeData, 'x.dat'));
put(path.join(userData, 'groq.txt'));

const LETTER = WIN ? tmp[0].toUpperCase() : 'C';
const fakeEnv = { SystemRoot: fakeWin, ProgramFiles: fakeProg, ProgramData: fakeData };

// The temp folder lives under AppData, so the AppData segment rule is switched off in the
// fixtures that need a readable drive file; a separate test covers that rule.
function makePolicy(type, extra = {}) {
  return createFsPolicy({
    writeRoots: [docs],
    readRoots: [home],
    denyRoots: [userData],
    localDrives: {
      enabled: true,
      lookup: () => (type === undefined ? [] : [{ letter: LETTER, type }]),
      env: fakeEnv,
      denySegments: [],
      ...extra,
    },
  });
}

const refused = (fn, code) => {
  try {
    fn();
  } catch (err) {
    if (code) assert.equal(err.code, code, `expected ${code}, got ${err.code}: ${err.message}`);
    return;
  }
  assert.fail(`expected refusal ${code || ''}`);
};

test.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ } });

test('local fixed drive (3): files outside the user folders can be read', winOnly, () => {
  const policy = makePolicy(3);
  const r = policy.check(path.join(outside, 'photo.png'), 'read');
  assert.equal(r.exists, true);
  assert.equal(r.isDir, false);
  assert.equal(policy.check(path.join(outside, 'sub'), 'read').isDir, true);
  assert.equal(policy.check(path.join(outside, 'missing.txt'), 'read').exists, false);
});

test('removable drive (2) is readable too', winOnly, () => {
  assert.equal(makePolicy(2).check(path.join(outside, 'photo.png'), 'read').exists, true);
});

test('network (4), CD (5), RAM disk (6) and unknown drives are refused', winOnly, () => {
  for (const t of [4, 5, 6, 0, 1]) refused(() => makePolicy(t).check(path.join(outside, 'photo.png'), 'read'), 'drive_refused');
  refused(() => makePolicy(undefined).check(path.join(outside, 'photo.png'), 'read'), 'drive_unknown');
});

test('write, delete and open are not modes any more: only read is answered', winOnly, () => {
  const policy = makePolicy(3);
  for (const mode of ['write', 'delete', 'open']) {
    refused(() => policy.check(path.join(outside, 'photo.png'), mode), 'invalid_mode');
    refused(() => policy.check(path.join(docs, 'a.txt'), mode), 'invalid_mode');
  }
});

test('secret files are refused on a local drive', winOnly, () => {
  const policy = makePolicy(3);
  for (const f of ['.env', 'id_rsa', 'cert.pem', path.join('.ssh', 'config'), 'Login Data', 'secret_key.json']) {
    refused(() => policy.check(path.join(outside, f), 'read'), 'denied');
  }
  refused(() => policy.check(path.join(userData, 'groq.txt'), 'read'), 'denied');
});

test('system and program folders are refused (env roots, also through traversal)', winOnly, () => {
  const policy = makePolicy(3);
  refused(() => policy.check(path.join(fakeWin, 'win.ini'), 'read'), 'system_refused');
  refused(() => policy.check(path.join(fakeProg, 'App', 'app.cfg'), 'read'), 'system_refused');
  refused(() => policy.check(path.join(fakeData, 'x.dat'), 'read'), 'system_refused');
  refused(() => policy.check(path.join(outside, 'sub', '..', '..', 'FakeWindows', 'win.ini'), 'read'), 'system_refused');
});

test('real Windows system folders and $-folders are refused with the real environment', winOnly, () => {
  const policy = createFsPolicy({
    writeRoots: [docs], readRoots: [home], denyRoots: [userData],
    localDrives: { lookup: () => [{ letter: 'C', type: 3 }, { letter: LETTER, type: 3 }] },
  });
  const sysDrive = (process.env.SystemDrive || 'C:') + '\\';
  for (const p of [
    path.join(process.env.SystemRoot || 'C:\\Windows', 'win.ini'),
    path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'config', 'SAM'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'x.txt'),
    path.join(process.env.ProgramData || 'C:\\ProgramData', 'x.txt'),
    path.join(sysDrive, '$Recycle.Bin', 'x'),
    path.join(sysDrive, 'System Volume Information', 'x'),
    path.join(sysDrive, 'pagefile.sys'),
    path.join(sysDrive, 'Users', 'someone', 'AppData', 'Local', 'Google', 'x.txt'),
  ]) {
    refused(() => policy.check(p, 'read'), null);
  }
  // Default rule: any AppData segment is refused. The fixture has one of its own, so this holds
  // wherever the temp folder is (it is under AppData by default, but TEMP can be anywhere).
  refused(() => policy.check(path.join(outside, 'Other', 'AppData', 'Local', 'app.db'), 'read'), 'system_refused');
});

test('AppData segment rule applies anywhere below a drive root', winOnly, () => {
  const policy = makePolicy(3, { denySegments: ['appdata'] });
  refused(() => policy.check(path.join(outside, 'Other', 'AppData', 'Local', 'app.db'), 'read'), 'system_refused');
});

test('UNC, device paths and ADS are still refused with drive reads on', winOnly, () => {
  const policy = makePolicy(3);
  for (const p of ['\\\\server\\share\\a.txt', '//server/share/a.txt', '\\\\?\\C:\\Windows\\win.ini', '\\\\.\\PhysicalDrive0']) {
    refused(() => policy.check(p, 'read'), 'unc_refused');
  }
  refused(() => policy.check(`${path.join(outside, 'photo.png')}:hidden`, 'read'), 'ads_refused');
  refused(() => policy.check(path.join(outside, 'NEWFIL~1.TXT'), 'read'), 'short_name_refused');
});

test('without localDrives the old rule holds: outside the profile is refused', winOnly, () => {
  const policy = createFsPolicy({ writeRoots: [docs], readRoots: [home], denyRoots: [userData] });
  refused(() => policy.check(path.join(outside, 'photo.png'), 'read'), 'outside_allowed');
});

test('readFilter skips secrets, deny roots and system folders during a walk', winOnly, () => {
  const allow = makePolicy(3).readFilter();
  assert.equal(allow(path.join(outside, 'photo.png')), true);
  assert.equal(allow(path.join(outside, '.env')), false);
  assert.equal(allow(path.join(outside, '.ssh', 'config')), false);
  assert.equal(allow(path.join(userData, 'groq.txt')), false);
  assert.equal(allow(path.join(fakeWin, 'win.ini')), false);
  assert.equal(allow(path.join(home, 'notes.txt')), true);
  const off = createFsPolicy({ writeRoots: [docs], readRoots: [home], denyRoots: [userData] }).readFilter();
  assert.equal(off(path.join(outside, 'photo.png')), false);
  assert.equal(off(path.join(home, 'notes.txt')), true);
});

test('drive cache: loads at start, refreshes at most every ttl, retries a failed load', async () => {
  let t = 1000;
  let calls = 0;
  let list = [{ letter: 'D', type: 3 }];
  const cache = createDriveTypeCache({ lookup: () => { calls += 1; return list; }, now: () => t, ttlMs: 60000, retryMs: 5000 });
  assert.equal(calls, 1);
  assert.equal(cache.typeOf('D'), 3);
  assert.equal(cache.typeOf('d:'), 3);
  assert.equal(cache.typeOf('E'), null);
  t += 59000;
  list = [{ letter: 'D', type: 4 }];
  assert.equal(cache.typeOf('D'), 3, 'no refresh inside the ttl');
  assert.equal(calls, 1);
  t += 2000;
  assert.equal(cache.typeOf('D'), 4, 'refreshed after the ttl');
  assert.equal(calls, 2);

  // Async lookup that fails first, then works after retryMs.
  let n = 0;
  let t2 = 0;
  const c2 = createDriveTypeCache({
    lookup: () => { n += 1; return n === 1 ? Promise.reject(new Error('boom')) : Promise.resolve([{ letter: 'E', type: 2 }]); },
    now: () => t2,
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(c2.typeOf('E'), null);
  assert.equal(n, 1, 'no retry before retryMs');
  t2 += 5000;
  assert.equal(c2.typeOf('E'), null); // starts the retry
  await c2.refresh();
  assert.equal(n, 2);
  assert.equal(c2.typeOf('E'), 2);

  // A throwing lookup does not throw out of the cache.
  const c3 = createDriveTypeCache({ lookup: () => { throw new Error('x'); } });
  assert.equal(c3.typeOf('C'), null);
});

test('parseDriveList reads "C:=3" lines and ignores junk', () => {
  assert.deepEqual(parseDriveList('C:=3\r\nd:=2\r\n\r\nZ:=4\nbad\nAB:=3\n'), [
    { letter: 'C', type: 3 }, { letter: 'D', type: 2 }, { letter: 'Z', type: 4 },
  ]);
  assert.deepEqual(parseDriveList(''), []);
});

test('default lookup (PowerShell CIM) reports the system drive as a local disk', { ...winOnly, timeout: 60000 }, async () => {
  const cache = createDriveTypeCache();
  const sys = (process.env.SystemDrive || 'C:')[0];
  await cache.refresh();
  // A cold WMI on a busy CI runner can pass the lookup's 15 s limit once; the second call is warm.
  if (cache.typeOf(sys) == null) await cache.refresh();
  assert.equal(cache.typeOf(sys), 3);
});
