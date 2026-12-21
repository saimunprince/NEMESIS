'use strict';
// Phase H (docs/JARVIS_WORKSPACE_PLAN.md): recovery reported (crash restore, restore failure in
// Problems), one browser panel per workspace, map saves that never overwrite a newer row, the
// emergency stop's 'workspaces' and 'tasks' targets, engine-made tabs through the automation queue,
// and the security fixes (workspaces folder mode). The browser-side parts (overlay reset on reload,
// the live-page cap, idle suspension) are in jarvis-browser.test.js.
// Run: node --test tests/node/workspace-phase-h.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { createWorkspaceController, SINGLE_PANEL_TYPES } = require('../../electron/services/workspaces/controller');
const { watchWorkspaceRecovery, TITLES } = require('../../electron/services/workspaces/recovery');
const { createWorkspaceEngineBridge } = require('../../electron/services/workspaces/engine-bridge');
const { createEmergencyStop, TARGETS } = require('../../electron/services/emergency-stop');
const { createProblems } = require('../../electron/services/problems');
const { createFakeApp, startTestSite } = require('./_workspace-fake-app');

const ROOT = path.join(__dirname, '..', '..');
const made = [];
process.on('exit', () => { for (const dir of made) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* harmless */ } } });
const tmpDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-phase-h-')); made.push(d); return d; };
const quiet = { log() {}, warn() {} };

function make({ dir = tmpDir(), now } = {}) {
  let t = 1_000_000;
  const c = createWorkspaceController({ dir, driver: ShimDatabase, now: now || (() => { t += 1; return t; }), log: quiet });
  return { c, dir };
}

function problemsList() {
  const dir = tmpDir();
  return createProblems({ dir, now: () => Date.now() });
}

// ── recovery ────────────────────────────────────────────────────────────────

test('crash restore: the window hears recovered, Problems keeps one warning, a clean end clears it', () => {
  const dir = tmpDir();
  const first = make({ dir });
  first.c.restore();
  const keep = first.c.create({ title: 'Keep me' }).workspace.id;
  // No shutdown(): the process "died".

  const second = make({ dir });
  const problems = problemsList();
  const off = watchWorkspaceRecovery({ controller: second.c, problems });
  const r = second.c.restore();
  assert.equal(r.ok, true);
  assert.equal(r.recovered, true);
  assert.ok(r.workspaces.some((w) => w.id === keep));
  second.c.restore(); // the window reloads and reads again: still one entry
  const entries = problems.items().filter((p) => p.title === TITLES.recovered);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].kind, 'warning');
  assert.equal(entries[0].count, 1);
  off();
  second.c.shutdown();

  const third = make({ dir });
  const clean = problemsList();
  watchWorkspaceRecovery({ controller: third.c, problems: clean });
  assert.equal(third.c.restore().recovered, false);
  assert.equal(clean.items().length, 0);
  third.c.shutdown();
});

test('restore failure: answered, sent as restore-failed, and kept in Problems as failed (never hidden)', () => {
  const dir = tmpDir();
  // A file where the folder should be: the store cannot be opened.
  const blocked = path.join(dir, 'not-a-folder');
  fs.writeFileSync(blocked, 'x');
  const { c } = make({ dir: blocked });
  const events = [];
  c.on((e) => events.push(e));
  const problems = problemsList();
  watchWorkspaceRecovery({ controller: c, problems });
  const r = c.restore();
  assert.equal(r.ok, false);
  assert.equal(r.code, 'unavailable');
  assert.equal(events.at(-1).type, 'restore-failed');
  const p = problems.items().find((x) => x.title.startsWith(TITLES.failed));
  assert.ok(p, 'a Problems entry');
  assert.equal(p.kind, 'failed');
  assert.match(p.title, /\(unavailable\)$/);
});

test('recovery wiring: main.js records restore problems; the window shows the notice and the failure', () => {
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  assert.match(main, /watchWorkspaceRecovery\(\{ controller: services\.workspaces, problems \}\)/);
  const hub = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'features', 'workspaces', 'WorkspaceHub.tsx'), 'utf8');
  assert.match(hub, /ws\.recovered && !recoveredSeen/);
  assert.match(hub, /ws\.status === 'error'/);
});

test('the workspaces folder is made owner-only (it holds browsing history and places)', { skip: process.platform === 'win32' && 'POSIX modes only' }, () => {
  const dir = path.join(tmpDir(), 'workspaces');
  const { c } = make({ dir });
  c.restore();
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  c.shutdown();
});

test('a workspaces folder made before Phase H (0755) is tightened to owner-only at start', { skip: process.platform === 'win32' && 'POSIX modes only' }, () => {
  const dir = path.join(tmpDir(), 'workspaces');
  fs.mkdirSync(dir, { mode: 0o755 });
  fs.chmodSync(dir, 0o755);
  const { c } = make({ dir });
  c.restore();
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  c.shutdown();
});

test('ownerOnlyDir: skipped on Windows, unchanged when already 0700, never throws', () => {
  const { ownerOnlyDir } = require('../../electron/platform/paths');
  let chmods = 0;
  const chmod = () => { chmods += 1; };
  assert.equal(ownerOnlyDir('/x', { platform: 'win32', stat: () => { throw new Error('no'); }, chmod }), 'skipped');
  assert.equal(ownerOnlyDir('/x', { platform: 'linux', stat: () => ({ mode: 0o40700 }), chmod }), 'unchanged');
  assert.equal(ownerOnlyDir('/x', { platform: 'darwin', stat: () => ({ mode: 0o40755 }), chmod }), 'tightened');
  assert.equal(chmods, 1);
  assert.equal(ownerOnlyDir('/x', { platform: 'linux', stat: () => { throw new Error('gone'); }, chmod }), 'failed');
});

// ── one browser panel per workspace ─────────────────────────────────────────

test('one browser panel per workspace: a second open answers the first; moving one into a workspace with one is refused', () => {
  assert.deepEqual([...SINGLE_PANEL_TYPES], ['browser']);
  const { c } = make();
  c.restore();
  const a = c.create({ title: 'A' }).workspace.id;
  const b = c.create({ title: 'B' }).workspace.id;
  const first = c.openPanel({ workspaceId: a, type: 'browser' });
  assert.equal(first.ok, true);
  const again = c.openPanel({ workspaceId: a, type: 'browser', state: { initialUrl: 'https://example.com/' } });
  assert.equal(again.ok, true);
  assert.equal(again.existed, true);
  assert.equal(again.panel.id, first.panel.id);
  assert.equal(c.get({ id: a }).workspace.panels.filter((p) => p.type === 'browser').length, 1);
  // Other types are not limited.
  c.openPanel({ workspaceId: a, type: 'visual' });
  assert.equal(c.openPanel({ workspaceId: a, type: 'visual' }).existed, undefined);
  const other = c.openPanel({ workspaceId: b, type: 'browser' });
  const moved = c.movePanel({ panelId: other.panel.id, workspaceId: a });
  assert.equal(moved.ok, false);
  assert.equal(moved.code, 'limit');
  // Into a workspace without one it moves.
  const empty = c.create({ title: 'C' }).workspace.id;
  assert.equal(c.movePanel({ panelId: other.panel.id, workspaceId: empty }).ok, true);
  c.shutdown();
});

// ── map saves ───────────────────────────────────────────────────────────────

test('map save conflict: a save from an older row is refused with the current map; Jarvis saves never carry a base', () => {
  const { c } = make();
  c.restore();
  const ws = c.list().activeId;
  // The panel loaded "no row yet" (base 0) and the user starts editing...
  const user = { workspaceId: ws, center: { lat: 1, lng: 2 }, zoom: 5, layers: { markers: [{ id: 'u1', lat: 1, lng: 2, label: 'mine' }] } };
  // ...meanwhile Jarvis's map_add_marker writes the row.
  const jarvis = c.mapSave({ workspaceId: ws, center: { lat: 9, lng: 9 }, zoom: 3, layers: { markers: [{ id: 'j1', lat: 9, lng: 9, label: 'jarvis' }] }, origin: 'jarvis' });
  assert.equal(jarvis.ok, true);
  const stale = c.mapSave({ ...user, baseUpdatedAt: 0 });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'conflict');
  assert.equal(stale.map.layers.markers[0].id, 'j1', 'the answer carries the current map');
  assert.equal(c.mapGet({ workspaceId: ws }).map.layers.markers[0].id, 'j1', 'nothing overwritten');
  // The panel merges and saves again from the current row: accepted.
  const merged = c.mapSave({ ...user, layers: { markers: [...stale.map.layers.markers, ...user.layers.markers] }, baseUpdatedAt: stale.map.updatedAt });
  assert.equal(merged.ok, true);
  assert.deepEqual(merged.map.layers.markers.map((m) => m.id), ['j1', 'u1']);
  assert.ok(merged.map.updatedAt > stale.map.updatedAt);
  // updatedAt always goes up, even within one millisecond.
  const fixed = make({ now: () => 5_000 });
  fixed.c.restore();
  const w2 = fixed.c.list().activeId;
  const s1 = fixed.c.mapSave({ workspaceId: w2, zoom: 1 });
  const s2 = fixed.c.mapSave({ workspaceId: w2, zoom: 2 });
  assert.ok(s2.map.updatedAt > s1.map.updatedAt);
  assert.equal(fixed.c.mapSave({ workspaceId: w2, zoom: 3, baseUpdatedAt: s1.map.updatedAt }).code, 'conflict');
  assert.equal(fixed.c.mapSave({ workspaceId: w2, zoom: 3, baseUpdatedAt: -1 }).code, 'bad_request');
  fixed.c.shutdown();
  c.shutdown();
});

// ── emergency stop ──────────────────────────────────────────────────────────

test('emergency stop: the workspaces target ends engine calls in flight; tasks hooks are each called once', async () => {
  assert.ok(TARGETS.includes('browser'));
  assert.ok(TARGETS.includes('workspaces'));
  assert.ok(TARGETS.includes('tasks'));
  // An engine call that would never end on its own.
  let release;
  const slow = { run: () => new Promise((r) => { release = r; }) };
  const ws = createWorkspaceController({ dir: tmpDir(), driver: ShimDatabase, log: quiet });
  ws.restore();
  const bridge = createWorkspaceEngineBridge({
    getWorkspaces: () => ws,
    getBrowser: () => ({ list: () => ({ ok: true, activeId: 't_0000000000000001', tabs: [] }) }),
    getAutomation: () => slow,
    log: quiet,
  });
  const pending = bridge.run('browser.read_page', {});
  await new Promise((r) => setImmediate(r));
  assert.equal(bridge.status().running, 1);

  const stop = createEmergencyStop({ targets: { workspaces: (why) => bridge.stopAll(why) }, record() {}, log: quiet, targetWaitMs: 200 });
  const calls = [];
  const offA = stop.addStopHook('workspace-tasks', (why) => { calls.push(['a', why]); return { ok: true, stopped: 2 }; });
  stop.addStopHook('later-part', () => { throw new Error('boom'); });
  assert.deepEqual(stop.stopHooks(), ['later-part', 'workspace-tasks']);
  const r = await stop.stopAll('shortcut');
  assert.equal((await pending).code, 'stopped');
  assert.equal(r.results.workspaces.stopped, 1);
  assert.deepEqual(calls, [['a', 'shortcut']]);
  assert.equal(r.results.tasks.ok, false, 'a failing hook is reported');
  assert.equal(r.results.tasks.hooks['workspace-tasks'].stopped, 2, 'the others still ran');
  assert.equal(bridge.status().running, 0);
  release?.({ ok: true });
  offA();
  assert.deepEqual(stop.stopHooks(), ['later-part']);
  assert.throws(() => stop.addStopHook('Bad Name!', () => {}));
  assert.throws(() => stop.addStopHook('x', 'not a function'));
  // No hooks: 'tasks' is "nothing to stop".
  const bare = createEmergencyStop({ targets: {}, record() {}, log: quiet, now: () => 99_999 });
  assert.equal((await bare.stopAll('app')).results.tasks.absent, true);
  // After a stop, new calls work again.
  const fresh = await bridge.run('workspace.list', {});
  assert.equal(fresh.ok, true);
  ws.shutdown();
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  assert.match(main, /workspaces: \(reason\) => services\.workspaceEngine\?\.stopAll\?\.\(reason\)/);
});

// ── engine-made tabs go through the automation queue ────────────────────────

let site;
test.before(async () => { site = await startTestSite(); });
test.after(() => { site?.server.close(); });

test('engine-made tabs run through the automation queue, in the active workspace', async () => {
  const a = createFakeApp(site.base);
  try {
    const wsId = a.workspaces.list().activeId;
    const r = await a.bridge.run('browser.new_tab', { url: 'https://ev-research.test/ev/battery' });
    assert.equal(r.ok, true);
    assert.deepEqual(a.automation.actions.at(-1), { action: 'new_tab', args: { url: 'https://ev-research.test/ev/battery', workspaceId: wsId } });
    const opened = await a.bridge.run('browser.open', { url: 'https://ev-research.test/ev/charging', new_tab: true });
    assert.equal(opened.ok, true);
    assert.equal(a.automation.actions.at(-1).action, 'new_tab');
    const src = fs.readFileSync(path.join(ROOT, 'electron', 'services', 'workspaces', 'engine-bridge.js'), 'utf8');
    assert.doesNotMatch(src, /b\.newTab\(/, 'the bridge never opens a tab past the queue');
  } finally {
    a.workspaces.shutdown();
    fs.rmSync(a.dir, { recursive: true, force: true });
  }
});

test('automation accepts the workspace of a new tab and refuses a bad one', () => {
  const { validateBrowserAction } = require('../../electron/services/browser/automation');
  assert.deepEqual(validateBrowserAction('new_tab', { url: 'https://example.com/', workspaceId: 'w_0123456789abcdef' }).args, { url: 'https://example.com/', workspaceId: 'w_0123456789abcdef' });
  assert.equal(validateBrowserAction('new_tab', { workspaceId: '../x' }).code, 'bad_request');
});

// ── security review checks (docs/SECURITY_REVIEW_ELECTRON.md, Phase H) ──────

test('jarvis-tiles: no path traversal, GET/HEAD only, served on the app session only (not to browser tabs)', async () => {
  const { upstreamUrl } = require('../../electron/services/geo/maptiler');
  const { registerTileProtocol } = require('../../electron/services/geo/tile-protocol');
  const { PARTITION, PERSIST_PARTITION } = require('../../electron/services/browser/tabs');
  for (const p of ['/maps/../../etc/passwd', '/maps/%2e%2e/x', '/maps/a%2fb/c', '/maps/a%5cb/c', '/tiles/./x', '/unknown/a']) {
    assert.equal(upstreamUrl(p, '', 'KEY'), null, p);
  }
  const ok = upstreamUrl('/maps/streets-v2/style.json', '?key=stolen&x=1', 'KEY');
  assert.match(ok, /key=KEY$/, 'a key in the page URL is dropped, ours is added');
  assert.doesNotMatch(ok, /stolen/);
  let handler = null;
  registerTileProtocol({ handle: (scheme, fn) => { assert.equal(scheme, 'jarvis-tiles'); handler = fn; } }, () => ({ tile: async () => ({ status: 200, headers: {}, body: 'x' }) }), { log: quiet });
  assert.equal((await handler({ method: 'POST', url: 'jarvis-tiles://maptiler/maps/a/b' })).status, 405);
  // main.js registers it on Electron's `protocol` (the default session); the browser tabs use their own partitions.
  assert.ok(PARTITION && PERSIST_PARTITION && PARTITION !== PERSIST_PARTITION);
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  assert.match(main, /registerTileProtocol\(protocol, /);
  assert.doesNotMatch(main, /fromPartition\('jarvis-browser'\)\.protocol/);
});

test('the window cannot mark a map save as Jarvis\'s: geo:map-save drops `origin`', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'main', 'ipc', 'geo-handlers.js'), 'utf8');
  const block = src.slice(src.indexOf("'geo:map-save': (a) => ({"), src.indexOf("'geo:locations'"));
  assert.doesNotMatch(block, /origin/);
  assert.match(block, /baseUpdatedAt/);
});
