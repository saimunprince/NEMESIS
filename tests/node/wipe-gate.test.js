'use strict';
// R1: "Delete all my data" runs only in the instance that holds the single-instance lock. A second
// start while the first is still closing must not wipe against open files and must leave the
// marker for the start that does hold the lock.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { wipeDecision, LOCK_FILES } = require('../../electron/main/bootstrap/wipe-gate');
const wipe = require('../../electron/services/data-wipe');

const quiet = { log() {}, warn() {} };

test('wipeDecision: nothing pending, the lock holder runs it, anyone else keeps the request', () => {
  assert.equal(wipeDecision({ pending: false, holdsLock: true }), 'none');
  assert.equal(wipeDecision({ pending: false, holdsLock: false }), 'none');
  assert.equal(wipeDecision({ pending: true, holdsLock: true }), 'run');
  assert.equal(wipeDecision({ pending: true, holdsLock: false }), 'keep');
  // Anything but a plain true is not the lock.
  for (const holdsLock of [undefined, null, 1, 'yes', {}]) assert.equal(wipeDecision({ pending: true, holdsLock }), 'keep');
  assert.equal(wipeDecision(), 'none');
});

test('the wipe leaves the files of the single-instance lock it runs under, and removes everything else', (t) => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-wipe-gate-'));
  t.after(() => fs.rmSync(userDataDir, { recursive: true, force: true }));
  for (const name of [...LOCK_FILES, 'chats.json', 'keys.bin']) fs.writeFileSync(path.join(userDataDir, name), 'x');
  fs.mkdirSync(path.join(userDataDir, 'logs'));
  wipe.requestWipe(userDataDir);
  const r = wipe.runPendingWipe({ userDataDir, appDataDir: '', documentsDir: '', homeDir: '' }, { log: quiet, keep: LOCK_FILES });
  assert.deepEqual(r, { ran: true, failed: [] });
  assert.deepEqual(fs.readdirSync(userDataDir).sort(), [...LOCK_FILES, 'erase-result.json'].sort());
  // Only plain names are kept: nothing else can be spared through this list.
  assert.ok(LOCK_FILES.every((n) => /^[A-Za-z]+$/.test(n)));
  assert.equal(LOCK_FILES.includes(wipe.MARKER), false);
});

test('a start that does not hold the lock leaves the marker and the data as they are', (t) => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-wipe-gate-'));
  t.after(() => fs.rmSync(userDataDir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(userDataDir, 'chats.json'), 'x');
  wipe.requestWipe(userDataDir);
  const decision = wipeDecision({ pending: wipe.pending(userDataDir), holdsLock: false });
  if (decision === 'run') wipe.runPendingWipe({ userDataDir, appDataDir: '', documentsDir: '', homeDir: '' }, { log: quiet });
  assert.equal(decision, 'keep');
  assert.equal(wipe.pending(userDataDir), true, 'the request is still there for the start that holds the lock');
  assert.equal(fs.existsSync(path.join(userDataDir, 'chats.json')), true);
});

// electron/main.js start-up order (a Windows checkout has CRLF line ends).
const main = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
const at = (needle) => { const i = main.indexOf(needle); assert.ok(i >= 0, `main.js has: ${needle}`); return i; };

test('main.js: the lock is taken before the wipe, the wipe before anything opens a file in the profile', () => {
  const order = [
    "app.setPath('userData', target)",                       // the lock and the wipe are per profile
    'cw.startAgain(',                                         // Linux: the X11 restart stays before the lock
    'app.requestSingleInstanceLock(SINGLE_INSTANCE_DATA)',    // first try
    'wipeDecision({',                                         // decided with the lock in hand
    "require('./services/data-wipe').runPendingWipe(",
    "require('./platform/cockpit-window').startSwitches(",   // reads the profile: after the wipe
    "require('./services/local-only').install(",
    'securityLog = createSecurityLog(',
    'setupFileLogging();',
  ].map(at);
  assert.deepEqual(order, [...order].sort((a, b) => a - b), 'in this order');
  assert.equal(main.split('runPendingWipe(').length, 2, 'one place runs the wipe');
});

test('main.js: the wipe runs only on "run", decided from the lock this process holds', () => {
  const block = main.slice(at('wipeDecision({'), at("require('./services/data-wipe').runPendingWipe(") + 900);
  assert.match(block, /holdsLock: app\.hasSingleInstanceLock\(\)/);
  assert.match(block, /if \(decision === 'run'\) \{\s*\n[\s\S]*runPendingWipe\(/);
  assert.match(block, /keep: wipeGate\.LOCK_FILES/);
  assert.match(block, /decision === 'keep'/, 'a refused wipe is said in the log');
  // A start that was refused the lock twice ends before the decision is reached.
  const lock = main.slice(at('app.requestSingleInstanceLock(SINGLE_INSTANCE_DATA)'), at('wipeDecision({'));
  assert.match(lock, /requestSingleInstanceLock\(SINGLE_INSTANCE_DATA\)\) \{[\s\S]*app\.exit\(0\);/);
});
