'use strict';
// "Delete all my data" (electron/services/data-wipe.js, main/ipc/privacy-handlers.js) and the
// pre-rename profile move (INS-04, main/bootstrap/legacy-profile.js). Everything runs in temp folders.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const wipe = require('../../electron/services/data-wipe');
const { migrateLegacyProfile } = require('../../electron/main/bootstrap/legacy-profile');
const { registerPrivacyHandlers, legalFile } = require('../../electron/main/ipc/privacy-handlers');

const quiet = { log() {}, warn() {} };

function sandbox(t, profile = 'jarvis') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-wipe-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dirs = {
    userDataDir: path.join(root, 'appdata', profile),
    appDataDir: path.join(root, 'appdata'),
    documentsDir: path.join(root, 'docs'),
    homeDir: path.join(root, 'home'),
  };
  const put = (p, text = 'x') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
  // A profile with the kinds of data the app keeps.
  put(path.join(dirs.userDataDir, 'chats.json'), '[{"id":"a"}]');
  put(path.join(dirs.userDataDir, 'chats-archive.jsonl'), '{"id":"old"}\n');
  put(path.join(dirs.userDataDir, 'memory', 'acct', 'memory.db'));
  put(path.join(dirs.userDataDir, 'memory', 'acct', 'backups', 'memory-20261201-100000.db'));
  put(path.join(dirs.userDataDir, 'secret_key.json'), '{"enc":"..."}');
  put(path.join(dirs.userDataDir, 'account.json'));
  put(path.join(dirs.userDataDir, 'logs', 'axe-main.log'));
  put(path.join(dirs.userDataDir, 'identity', 'acct', 'identity.db'));
  put(path.join(dirs.userDataDir, 'os-reminders.json'));
  put(path.join(dirs.userDataDir, 'Local Storage', 'leveldb', '000003.log'));
  put(path.join(dirs.appDataDir, 'Jarvis', 'Memory', 'acct', 'MEMORY.md'));
  put(path.join(dirs.appDataDir, 'Jarvis', 'Faces', 'acct.json'));
  put(path.join(dirs.documentsDir, 'Jarvis Data', 'SOUL.md'));
  put(path.join(dirs.documentsDir, 'Other things', 'keep.txt'));
  put(path.join(dirs.homeDir, '.claude', 'scheduled_tasks.json'), JSON.stringify({ tasks: [{ id: 'r1', cron: '0 9 * * *', prompt: 'x' }], other: 1 }));
  put(path.join(dirs.homeDir, '.claude', 'settings.json'), '{}');
  put(path.join(dirs.appDataDir, 'SomeOtherApp', 'data.txt'));
  return { root, dirs };
}

test('no marker: nothing is touched', (t) => {
  const { dirs } = sandbox(t);
  assert.deepEqual(wipe.runPendingWipe(dirs, { log: quiet }), { ran: false });
  assert.ok(fs.existsSync(path.join(dirs.userDataDir, 'chats.json')));
});

test('after requestWipe the next start erases the profile, file memory, faces, Jarvis Data and the harness reminders; nothing else', (t) => {
  const { dirs } = sandbox(t);
  wipe.requestWipe(dirs.userDataDir);
  assert.equal(wipe.pending(dirs.userDataDir), true);
  const r = wipe.runPendingWipe(dirs, { log: quiet, now: 1234 });
  assert.equal(r.ran, true);
  assert.deepEqual(r.failed, []);
  // The profile folder stays (the app starts in it) but holds only the result note.
  assert.deepEqual(fs.readdirSync(dirs.userDataDir), ['erase-result.json']);
  for (const gone of [path.join(dirs.appDataDir, 'Jarvis', 'Memory'), path.join(dirs.appDataDir, 'Jarvis', 'Faces'), path.join(dirs.documentsDir, 'Jarvis Data')]) {
    assert.equal(fs.existsSync(gone), false, gone);
  }
  const harness = JSON.parse(fs.readFileSync(path.join(dirs.homeDir, '.claude', 'scheduled_tasks.json'), 'utf8'));
  assert.deepEqual(harness, { tasks: [], other: 1 });
  // Not ours: kept.
  assert.ok(fs.existsSync(path.join(dirs.documentsDir, 'Other things', 'keep.txt')));
  assert.ok(fs.existsSync(path.join(dirs.homeDir, '.claude', 'settings.json')));
  assert.ok(fs.existsSync(path.join(dirs.appDataDir, 'SomeOtherApp', 'data.txt')));
  // The marker is gone: a second start erases nothing.
  assert.equal(wipe.pending(dirs.userDataDir), false);
  fs.writeFileSync(path.join(dirs.userDataDir, 'chats.json'), '[]');
  assert.deepEqual(wipe.runPendingWipe(dirs, { log: quiet }), { ran: false });
  // The page reads the result once.
  assert.deepEqual(wipe.takeResult(dirs.userDataDir), { at: 1234, left: [] });
  assert.equal(wipe.takeResult(dirs.userDataDir), null);
});

test('a test profile (only userDataDir given) never touches the shared folders', (t) => {
  // (On Windows <appData>/Jarvis is the real profile folder itself, so the test profile has its own name.)
  const { dirs } = sandbox(t, 'jarvis-smoke');
  wipe.requestWipe(dirs.userDataDir);
  wipe.runPendingWipe({ userDataDir: dirs.userDataDir, appDataDir: '', documentsDir: '', homeDir: '' }, { log: quiet });
  assert.ok(fs.existsSync(path.join(dirs.documentsDir, 'Jarvis Data', 'SOUL.md')));
  assert.ok(fs.existsSync(path.join(dirs.appDataDir, 'Jarvis', 'Memory', 'acct', 'MEMORY.md')));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dirs.homeDir, '.claude', 'scheduled_tasks.json'), 'utf8')).tasks.length, 1);
  assert.equal(fs.existsSync(path.join(dirs.userDataDir, 'chats.json')), false);
});

test('a harness file that is not the harness shape is left alone', (t) => {
  const { dirs } = sandbox(t);
  const file = path.join(dirs.homeDir, '.claude', 'scheduled_tasks.json');
  fs.writeFileSync(file, '[1,2,3]');
  wipe.requestWipe(dirs.userDataDir);
  wipe.runPendingWipe(dirs, { log: quiet });
  assert.equal(fs.readFileSync(file, 'utf8'), '[1,2,3]');
});

// ── BL-05: the leftovers the first version missed ──

test('BL-05: the old "axe" profile and a renamed leftover of it are erased; other apps are not', (t) => {
  const { dirs } = sandbox(t);
  const put = (p) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'x'); };
  put(path.join(dirs.appDataDir, 'axe', 'secret_key.json'));
  put(path.join(dirs.appDataDir, 'axe.migrated-20261201', 'chats.json'));
  put(path.join(dirs.appDataDir, 'axes-tool', 'keep.txt'));
  wipe.requestWipe(dirs.userDataDir);
  const r = wipe.runPendingWipe(dirs, { log: quiet });
  assert.deepEqual(r.failed, []);
  assert.equal(fs.existsSync(path.join(dirs.appDataDir, 'axe')), false);
  assert.equal(fs.existsSync(path.join(dirs.appDataDir, 'axe.migrated-20261201')), false);
  assert.ok(fs.existsSync(path.join(dirs.appDataDir, 'axes-tool', 'keep.txt')));
  assert.ok(fs.existsSync(path.join(dirs.appDataDir, 'SomeOtherApp', 'data.txt')));
});

test('BL-05: the Linux screen-hands token file is erased (and its folder when empty)', (t) => {
  const { dirs, root } = sandbox(t);
  const token = path.join(root, 'state', 'jarvis', 'screen-hands.token');
  fs.mkdirSync(path.dirname(token), { recursive: true });
  fs.writeFileSync(token, 'not-a-real-token');
  const neighbour = path.join(root, 'state', 'other-app.state');
  fs.writeFileSync(neighbour, 'x');
  wipe.requestWipe(dirs.userDataDir);
  const r = wipe.runPendingWipe({ ...dirs, extraFiles: [token] }, { log: quiet });
  assert.deepEqual(r.failed, []);
  assert.equal(fs.existsSync(token), false);
  assert.equal(fs.existsSync(path.dirname(token)), false);
  assert.ok(fs.existsSync(neighbour));
});

test('BL-05: a JARVIS_DATA_DIR folder loses only what Jarvis writes there; anything else stays', (t) => {
  const { dirs, root } = sandbox(t);
  const custom = path.join(root, 'portable-data');
  const put = (p) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'x'); };
  for (const p of ['SOUL.md', 'MEMORY.md', 'usage/usage-2026-12.jsonl', 'tasks/t1/task.json', 'research/history/r.json', 'agents/a.md', 'skills/s/SKILL.md', 'cache/models.json', 'effort/e.jsonl', 'screen-timing/s.json']) put(path.join(custom, p));
  wipe.requestWipe(dirs.userDataDir);
  let r = wipe.runPendingWipe({ ...dirs, dataDirOverride: custom }, { log: quiet });
  assert.deepEqual(r.failed, []);
  // Only Jarvis's entries were there: the folder itself goes too.
  assert.equal(fs.existsSync(custom), false);
  // A folder that also holds the user's own files keeps them (and stays).
  put(path.join(custom, 'usage', 'u.jsonl'));
  put(path.join(custom, 'my-thesis.docx'));
  wipe.requestWipe(dirs.userDataDir);
  r = wipe.runPendingWipe({ ...dirs, dataDirOverride: custom }, { log: quiet });
  assert.equal(fs.existsSync(path.join(custom, 'usage')), false);
  assert.ok(fs.existsSync(path.join(custom, 'my-thesis.docx')));
});

test('BL-05: a JARVIS_DATA_DIR that is a drive root, the home or the Documents folder is never emptied', (t) => {
  const { dirs } = sandbox(t);
  for (const bad of [path.parse(dirs.homeDir).root, dirs.homeDir, dirs.documentsDir, dirs.appDataDir, 'relative/path']) {
    assert.equal(wipe.safeDataOverride(bad, dirs), '', bad);
  }
});

test('BL-05: the saved-key store entry is removed through the given remover; a failure is listed, never thrown', (t) => {
  const { dirs } = sandbox(t);
  let calls = 0;
  wipe.requestWipe(dirs.userDataDir);
  let r = wipe.runPendingWipe(dirs, { log: quiet, removeKey: () => { calls += 1; return { ok: true }; } });
  assert.equal(calls, 1);
  assert.deepEqual(r.failed, []);
  wipe.requestWipe(dirs.userDataDir);
  r = wipe.runPendingWipe(dirs, { log: quiet, removeKey: () => { throw new Error('no keyring'); } });
  assert.deepEqual(r.failed.map((f) => f.path), ['saved-key-store-entry']);
  wipe.requestWipe(dirs.userDataDir);
  r = wipe.runPendingWipe(dirs, { log: quiet, removeKey: () => ({ ok: false, code: 'denied' }) });
  assert.deepEqual(r.failed, [{ path: 'saved-key-store-entry', code: 'denied' }]);
});

test('BL-05: a test profile (no appData given) never touches the old axe folder', (t) => {
  const { dirs } = sandbox(t, 'jarvis-smoke');
  const axe = path.join(dirs.appDataDir, 'axe', 'secret_key.json');
  fs.mkdirSync(path.dirname(axe), { recursive: true });
  fs.writeFileSync(axe, 'x');
  wipe.requestWipe(dirs.userDataDir);
  wipe.runPendingWipe({ userDataDir: dirs.userDataDir, appDataDir: '', documentsDir: '', homeDir: '' }, { log: quiet });
  assert.ok(fs.existsSync(axe));
});

test('BL-05: platform layer: the token path exists only on Linux; the key remover asks the right store', () => {
  const extras = require('../../electron/platform/wipe-extras');
  assert.equal(extras.screenHandsTokenFile({ platform: 'win32', env: {}, homeDir: '/h' }), '');
  assert.equal(extras.screenHandsTokenFile({ platform: 'darwin', env: {}, homeDir: '/h' }), '');
  assert.equal(extras.screenHandsTokenFile({ platform: 'linux', env: {}, homeDir: '/h' }).replace(/\\/g, '/'), '/h/.local/state/jarvis/screen-hands.token');
  assert.equal(extras.screenHandsTokenFile({ platform: 'linux', env: { XDG_STATE_HOME: '/s' }, homeDir: '/h' }).replace(/\\/g, '/'), '/s/jarvis/screen-hands.token');
  const seen = [];
  const spawn = (cmd, args) => { seen.push([cmd, ...args]); return { status: 0 }; };
  assert.deepEqual(extras.removeSafeStorageKey({ appName: 'Jarvis', platform: 'win32', spawn }), { ok: true, skipped: 'in_profile' });
  assert.equal(seen.length, 0);
  assert.equal(extras.removeSafeStorageKey({ appName: 'Jarvis', platform: 'darwin', spawn }).ok, true);
  assert.deepEqual(seen.pop(), ['security', 'delete-generic-password', '-s', 'Jarvis Safe Storage']);
  assert.equal(extras.removeSafeStorageKey({ appName: 'Jarvis', platform: 'linux', spawn }).ok, true);
  assert.deepEqual(seen.pop(), ['secret-tool', 'clear', 'xdg:schema', 'chrome_libsecret_os_crypt_password_v2', 'application', 'jarvis']);
  // "Not found" (nothing stored) is fine; a missing tool is reported.
  assert.equal(extras.removeSafeStorageKey({ appName: 'Jarvis', platform: 'darwin', spawn: () => ({ status: 44 }) }).ok, true);
  assert.equal(extras.removeSafeStorageKey({ appName: 'Jarvis', platform: 'linux', spawn: () => ({ error: Object.assign(new Error('x'), { code: 'ENOENT' }) }) }).code, 'tool_missing');
  // A name with odd characters is refused, not passed on.
  assert.equal(extras.removeSafeStorageKey({ appName: 'J"; rm', platform: 'darwin', spawn }).ok, false);
});

// ── the IPC: three confirmations, Face Lock, People ──

function handlers(t, over = {}) {
  const { dirs } = sandbox(t);
  const legalDir = path.join(dirs.userDataDir, '..', 'legal');
  fs.mkdirSync(legalDir, { recursive: true });
  fs.writeFileSync(path.join(legalDir, 'privacy.html'), '<!doctype html>');
  const table = new Map();
  const calls = { opened: [], before: 0, restart: 0 };
  registerPrivacyHandlers({
    handle: (ch, fn) => table.set(ch, fn),
    legalDir,
    openPath: async (p) => { calls.opened.push(p); return ''; },
    dirs: () => dirs,
    isLocked: () => false,
    peopleGate: () => ({ ok: true }),
    confirmNative: async () => true,
    beforeErase: async () => { calls.before += 1; },
    restart: () => { calls.restart += 1; },
    log: quiet,
    ...over,
  });
  return { dirs, call: (ch, arg) => table.get(ch)(arg), calls, legalDir };
}

test('legal:open opens only the three bundled documents', async (t) => {
  const h = handlers(t);
  assert.deepEqual(await h.call('legal:open', { doc: 'privacy' }), { ok: true });
  assert.deepEqual(h.calls.opened, [path.join(h.legalDir, 'privacy.html')]);
  assert.equal((await h.call('legal:open', { doc: 'terms' })).code, 'missing');
  assert.equal((await h.call('legal:open', { doc: '../secret_key.json' })).code, 'unknown_doc');
  assert.equal((await h.call('legal:open', { doc: 'constructor' })).code, 'unknown_doc');
  assert.equal(legalFile('/x', 'eula'), path.join('/x', 'eula.html'));
});

test('data:erase-all: refused without the typed word, while locked, for a guest, or when the native dialog is cancelled', async (t) => {
  assert.equal((await handlers(t).call('data:erase-all', {})).code, 'confirm');
  assert.equal((await handlers(t).call('data:erase-all', { confirm: 'yes' })).code, 'confirm');
  assert.equal((await handlers(t, { isLocked: () => true }).call('data:erase-all', { confirm: wipe.CONFIRM_TOKEN })).code, 'locked');
  assert.equal((await handlers(t, { peopleGate: () => ({ ok: false, reason: 'prove_first' }) }).call('data:erase-all', { confirm: wipe.CONFIRM_TOKEN })).code, 'prove_first');
  const cancelled = handlers(t, { confirmNative: async () => false });
  assert.equal((await cancelled.call('data:erase-all', { confirm: wipe.CONFIRM_TOKEN })).code, 'canceled');
  assert.equal(wipe.pending(cancelled.dirs.userDataDir), false);
  assert.equal(cancelled.calls.before, 0);
});

test('data:erase-all: confirmed → steps before, marker written, restart; erase-info lists the folders', async (t) => {
  const h = handlers(t);
  const info = await h.call('data:erase-info');
  assert.equal(info.ok, true);
  assert.equal(info.token, wipe.CONFIRM_TOKEN);
  assert.ok(info.targets.some((x) => x.path.endsWith('Jarvis Data')));
  assert.deepEqual(await h.call('data:erase-all', { confirm: wipe.CONFIRM_TOKEN }), { ok: true });
  assert.equal(h.calls.before, 1);
  assert.equal(wipe.pending(h.dirs.userDataDir), true);
  await new Promise((r) => setTimeout(r, 350));
  assert.equal(h.calls.restart, 1);
});

// ── INS-04 ──

function legacySandbox(t) {
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-legacy-'));
  t.after(() => fs.rmSync(appData, { recursive: true, force: true }));
  const put = (rel, text) => { const p = path.join(appData, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
  put('axe/secret_key.json', '{"enc":"abc"}');
  put('axe/memory/acct/memory.db', 'db-bytes');
  return { appData, put };
}

test('INS-04: the old profile is copied, verified, then removed', (t) => {
  const { appData } = legacySandbox(t);
  const r = migrateLegacyProfile({ appDataDir: appData, targetName: 'jarvis', log: quiet });
  assert.deepEqual(r, { action: 'moved', removed: true });
  assert.equal(fs.readFileSync(path.join(appData, 'jarvis', 'secret_key.json'), 'utf8'), '{"enc":"abc"}');
  assert.equal(fs.readFileSync(path.join(appData, 'jarvis', 'memory', 'acct', 'memory.db'), 'utf8'), 'db-bytes');
  assert.deepEqual(fs.readdirSync(appData), ['jarvis']);
});

test('INS-04: a copy that does not verify keeps the old folder', (t) => {
  const { appData } = legacySandbox(t);
  const realCp = fs.cpSync;
  // A copy that silently misses a file.
  fs.cpSync = (from, to, opts) => { realCp(from, to, opts); fs.rmSync(path.join(to, 'memory', 'acct', 'memory.db')); };
  try {
    assert.equal(migrateLegacyProfile({ appDataDir: appData, targetName: 'jarvis', log: quiet }).action, 'unverified');
  } finally {
    fs.cpSync = realCp;
  }
  assert.ok(fs.existsSync(path.join(appData, 'axe', 'memory', 'acct', 'memory.db')));
});

test('INS-04: nothing happens when the new profile already exists or there is no old one; a failed copy keeps the old folder', (t) => {
  const { appData, put } = legacySandbox(t);
  put('jarvis/chats.json', '[]');
  assert.equal(migrateLegacyProfile({ appDataDir: appData, targetName: 'jarvis', log: quiet }).action, 'none');
  assert.ok(fs.existsSync(path.join(appData, 'axe')));
  fs.rmSync(path.join(appData, 'jarvis'), { recursive: true });
  const realCp = fs.cpSync;
  fs.cpSync = () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); };
  try {
    assert.equal(migrateLegacyProfile({ appDataDir: appData, targetName: 'jarvis', log: quiet }).action, 'copy_failed');
  } finally {
    fs.cpSync = realCp;
  }
  assert.ok(fs.existsSync(path.join(appData, 'axe', 'secret_key.json')));
});

test('INS-04: a copy that stopped half way never passes for the new profile, and the next start moves everything', (t) => {
  const { appData } = legacySandbox(t);
  const realCp = fs.cpSync;
  // The copy dies after a part of it was written (a crash, a full disk).
  fs.cpSync = (from, to) => { fs.mkdirSync(to, { recursive: true }); fs.writeFileSync(path.join(to, 'half.json'), '{'); throw new Error('stopped'); };
  try {
    assert.equal(migrateLegacyProfile({ appDataDir: appData, targetName: 'jarvis', log: quiet }).action, 'copy_failed');
  } finally {
    fs.cpSync = realCp;
  }
  assert.equal(fs.existsSync(path.join(appData, 'jarvis')), false, 'no half profile under the new name');
  // A half copy left by a start that was killed outright is made anew as well.
  fs.mkdirSync(path.join(appData, 'jarvis.incoming'), { recursive: true }); fs.writeFileSync(path.join(appData, 'jarvis.incoming', 'half.json'), '{');
  const r = migrateLegacyProfile({ appDataDir: appData, targetName: 'jarvis', log: quiet });
  assert.equal(r.action, 'moved');
  assert.ok(fs.existsSync(path.join(appData, 'jarvis', 'memory', 'acct', 'memory.db')));
  assert.equal(fs.existsSync(path.join(appData, 'jarvis', 'half.json')), false);
  assert.equal(fs.existsSync(path.join(appData, 'jarvis.incoming')), false);
});

test('INS-04: a renamed leftover from a start whose delete failed is removed next time; other folders are not', (t) => {
  const { appData, put } = legacySandbox(t);
  put('jarvis/chats.json', '[]');
  put('axe.migrated-20261201/secret_key.json', 'x');
  put('axe.backup/keep.txt', 'x');
  migrateLegacyProfile({ appDataDir: appData, targetName: 'jarvis', log: quiet });
  assert.equal(fs.existsSync(path.join(appData, 'axe.migrated-20261201')), false);
  assert.ok(fs.existsSync(path.join(appData, 'axe.backup', 'keep.txt')));
});

// Production readiness (29 Dec 2026): the cockpit's files are in the profile folder, so the erase takes them.
test('the erase takes the cockpit: its two settings files, its folder and its session partition', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-wipe-cockpit-'));
  const userDataDir = path.join(root, 'jarvis');
  const { FILE_NAME: UI_FILE } = require('../../electron/services/cockpit-ui');
  const { FILE_NAME: LINK_FILE } = require('../../electron/services/cockpit-link');
  assert.deepEqual([UI_FILE, LINK_FILE], ['cockpit-ui.json', 'cockpit-link.json']);
  for (const dir of ['cockpit', path.join('Partitions', 'cockpit', 'Local Storage')]) fs.mkdirSync(path.join(userDataDir, dir), { recursive: true });
  for (const name of [UI_FILE, LINK_FILE, path.join('cockpit', 'rights.json'), path.join('Partitions', 'cockpit', 'Local Storage', 'db')]) fs.writeFileSync(path.join(userDataDir, name), 'x');
  wipe.requestWipe(userDataDir);
  const done = wipe.runPendingWipe({ userDataDir, appDataDir: '', documentsDir: '', homeDir: '' }, { log: { log() {}, warn() {} } });
  assert.equal(done.ran, true);
  assert.deepEqual(done.failed, []);
  assert.deepEqual(fs.readdirSync(userDataDir), ['erase-result.json'], 'only the note about the erase is left');
  fs.rmSync(root, { recursive: true, force: true });
});
