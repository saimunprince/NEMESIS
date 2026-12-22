'use strict';
// Workspace Controller and its database (docs/JARVIS_WORKSPACE_PLAN.md Phase B):
// migrations from empty and from v1, the lifecycle, ordering and pins, duplicate, panels,
// one transaction and one event per change, restore after a simulated crash, invalid input
// refused (controller and IPC), and the wiring (preload allowlist, typed IPC table, update guard).
// Runs the real schema.js / store.js / controller.js on node:sqlite (see _memory-sqlite-shim.js).
// Run: node --test tests/node/workspaces.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { handlers, invoke } = require('./_ipc-electron-stub');
const { MIGRATIONS, SCHEMA_VERSION, migrate, TABLES } = require('../../electron/services/workspaces/schema');
const { openWorkspacesDb, closeWorkspacesDb, DB_NAME } = require('../../electron/services/workspaces/store');
const { createWorkspaceController, KEEP_CLOSED } = require('../../electron/services/workspaces/controller');
const { TYPES } = require('../../electron/services/workspaces/events');
const { registerWorkspaces, CHANNELS } = require('../../electron/main/ipc/workspaces-handlers');
const { createUpdateGuard } = require('../../electron/services/update-guard');

const ROOT = path.join(__dirname, '..', '..');
const made = [];
process.on('exit', () => { for (const dir of made) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* harmless */ } } });
const tmpDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-workspaces-')); made.push(d); return d; };
const quiet = { log() {}, warn() {} };

/** Ids like the real ones (`w_` + 16 hex), counted so tests can predict them. */
function counter() {
  let n = 0;
  return (prefix) => { n += 1; return `${prefix}_${n.toString(16).padStart(16, '0')}`; };
}

function make({ dir = tmpDir(), idGen = counter(), now } = {}) {
  let t = 1_000_000;
  const c = createWorkspaceController({ dir, driver: ShimDatabase, idGen, now: now || (() => { t += 1; return t; }), log: quiet });
  const events = [];
  c.on((e) => events.push(e));
  return { c, dir, events };
}

const ids = (c) => c.list().workspaces.map((w) => w.id);
const titles = (c) => c.list().workspaces.map((w) => w.title);

// ── schema and migrations ────────────────────────────────────────────────────

test('migration from empty: every table of the plan, version 1, in its own file', () => {
  const dir = tmpDir();
  const o = openWorkspacesDb(dir, { driver: ShimDatabase });
  assert.equal(path.basename(o.file), DB_NAME);
  assert.deepEqual(o.migrated, { from: 0, to: SCHEMA_VERSION, applied: SCHEMA_VERSION });
  const tables = o.db.prepare("select name from sqlite_master where type = 'table' order by name").all().map((r) => r.name);
  for (const name of ['workspaces', 'panels', 'browser_tabs', 'bookmarks', 'browser_history', 'map_state', 'saved_locations', 'saved_routes', 'workspace_tasks', 'task_checkpoints']) {
    assert.ok(tables.includes(name), name);
  }
  assert.deepEqual([...TABLES].sort(), tables.filter((n) => !n.startsWith('sqlite_')).sort());
  assert.equal(o.preMigrationBackup, null, 'no copy of a file that did not exist');
  closeWorkspacesDb(o.db);
});

test('migrations only add: no drop, no rename, no delete in any step', () => {
  for (const step of MIGRATIONS) {
    const sql = String(step).toLowerCase();
    assert.doesNotMatch(sql, /\bdrop\b|\brename\b|\bdelete\s+from\b/);
  }
  assert.equal(SCHEMA_VERSION, MIGRATIONS.length);
});

test('migration from v1: a later step lands on a v1 file with its data kept, after a copy is made', () => {
  const dir = tmpDir();
  const { c } = make({ dir });
  c.restore();
  const created = c.create({ title: 'Research' });
  assert.equal(created.ok, true);
  c.shutdown();

  const V2 = 'alter table workspaces add column colour text not null default \'\';';
  const o = openWorkspacesDb(dir, { driver: ShimDatabase, migrations: [...MIGRATIONS, V2] });
  assert.deepEqual(o.migrated, { from: 1, to: 2, applied: 1 });
  assert.ok(o.preMigrationBackup && fs.existsSync(o.preMigrationBackup), 'a copy of the v1 file before the upgrade');
  const row = o.db.prepare('select title, colour from workspaces where id = ?').get(created.workspace.id);
  assert.deepEqual({ ...row }, { title: 'Research', colour: '' });
  closeWorkspacesDb(o.db);
});

test('a step that fails leaves the file at v1, untouched', () => {
  const dir = tmpDir();
  const { c } = make({ dir });
  c.restore();
  c.shutdown();
  const broken = (db) => { db.exec('create table half_done (x integer)'); throw new Error('boom'); };
  assert.throws(() => openWorkspacesDb(dir, { driver: ShimDatabase, migrations: [...MIGRATIONS, broken] }), /boom/);
  const db = new ShimDatabase(path.join(dir, DB_NAME));
  assert.equal(Number(db.pragma('user_version', { simple: true })), 1);
  assert.equal(db.prepare("select count(*) as n from sqlite_master where name = 'half_done'").get().n, 0);
  db.close();
});

test('a file from a newer build is refused and not changed', () => {
  const dir = tmpDir();
  fs.mkdirSync(dir, { recursive: true });
  const raw = new ShimDatabase(path.join(dir, DB_NAME));
  migrate(raw);
  raw.pragma(`user_version = ${SCHEMA_VERSION + 5}`);
  raw.close();
  const { c, events } = make({ dir });
  const res = c.restore();
  assert.equal(res.ok, false);
  assert.equal(res.code, 'too_new');
  assert.equal(events.at(-1).type, 'restore-failed', 'a restore failure is reported, never hidden');
  const again = new ShimDatabase(path.join(dir, DB_NAME));
  assert.equal(Number(again.pragma('user_version', { simple: true })), SCHEMA_VERSION + 5);
  again.close();
});

// ── lifecycle ────────────────────────────────────────────────────────────────

test('lifecycle: restore makes General, then create, rename, switch, close, reopen', () => {
  const { c, events } = make();
  const r = c.restore();
  assert.equal(r.ok, true);
  assert.equal(r.recovered, false);
  assert.equal(r.workspaces.length, 1);
  assert.equal(r.workspaces[0].title, 'General');
  assert.match(r.activeId, /^w_[0-9a-f]{16}$/);
  const general = r.activeId;

  const a = c.create({ title: '  Electric   vehicles ', template: 'research' });
  assert.equal(a.ok, true);
  assert.equal(a.workspace.title, 'Electric vehicles');
  assert.equal(a.workspace.template, 'research');
  assert.equal(a.activeId, a.workspace.id, 'a new workspace becomes active');
  const b = c.create({ title: 'Background', activate: false });
  assert.equal(b.activeId, a.workspace.id);
  assert.deepEqual(titles(c), ['General', 'Electric vehicles', 'Background']);

  assert.equal(c.rename({ id: b.workspace.id, title: 'Monitoring' }).workspace.title, 'Monitoring');
  assert.equal(c.rename({ id: b.workspace.id, title: 'Monitoring' }).unchanged, true);
  assert.equal(c.switchTo({ id: general }).activeId, general);

  // Closing the active one moves to its neighbour.
  const closed = c.close({ id: general });
  assert.equal(closed.ok, true);
  assert.equal(closed.activeId, a.workspace.id);
  assert.deepEqual(titles(c), ['Electric vehicles', 'Monitoring']);
  assert.deepEqual(c.list().closed.map((w) => w.id), [general]);
  assert.equal(c.switchTo({ id: general }).code, 'not_open');

  const back = c.reopen({});
  assert.equal(back.ok, true);
  assert.equal(back.workspace.id, general, 'the one closed last');
  assert.equal(back.activeId, general);
  assert.deepEqual(titles(c), ['Electric vehicles', 'Monitoring', 'General'], 'reopened at the end');
  assert.equal(c.reopen({}).code, 'not_found');

  // One event per change, revisions in order, none for the unchanged rename.
  const types = events.map((e) => e.type);
  assert.deepEqual(types, ['restored', 'created', 'created', 'renamed', 'switched', 'closed', 'reopened']);
  events.forEach((e, i) => assert.equal(e.revision, i + 1));
  for (const t of types) assert.ok(TYPES.includes(t));
});

test('closing the last open workspace leaves none active; restore makes a new General', () => {
  const { c } = make();
  const only = c.restore().activeId;
  assert.equal(c.close({ id: only }).activeId, null);
  assert.equal(c.list().activeId, null);
  const r = c.restore();
  assert.equal(r.workspaces.length, 1);
  assert.notEqual(r.activeId, only);
});

test('only the newest closed workspaces are kept for reopening', () => {
  const { c } = make();
  c.restore();
  const made2 = [];
  for (let i = 0; i < KEEP_CLOSED + 3; i += 1) made2.push(c.create({ title: `W${i}` }).workspace.id);
  let pruned = [];
  for (const id of made2) pruned = pruned.concat(c.close({ id }).pruned);
  assert.deepEqual(pruned, made2.slice(0, 3));
  assert.equal(c.list().closed.length, KEEP_CLOSED);
  assert.equal(c.get({ id: made2[0] }).code, 'not_found');
});

// ── ordering ─────────────────────────────────────────────────────────────────

test('ordering: reorder takes a full permutation; pinned ones stay first', () => {
  const { c, events } = make();
  c.restore();
  const [g, a, b, d] = [ids(c)[0], c.create({ title: 'A' }).workspace.id, c.create({ title: 'B' }).workspace.id, c.create({ title: 'D' }).workspace.id];
  assert.deepEqual(ids(c), [g, a, b, d]);

  const r = c.reorder({ ids: [d, b, a, g] });
  assert.deepEqual(r.order, [d, b, a, g]);
  assert.deepEqual(ids(c), [d, b, a, g]);
  assert.equal(c.reorder({ ids: [d, b, a, g] }).unchanged, true);

  // Missing, repeated or foreign ids are refused and change nothing.
  const before = events.length;
  assert.equal(c.reorder({ ids: [d, b, a] }).code, 'bad_request');
  assert.equal(c.reorder({ ids: [d, b, a, a] }).code, 'bad_request');
  assert.equal(c.reorder({ ids: [d, b, a, 'w_ffffffffffffffff'] }).code, 'bad_request');
  assert.equal(events.length, before);
  assert.deepEqual(ids(c), [d, b, a, g]);

  // Pin: last of the pinned group. Unpin: first of the rest.
  assert.deepEqual(c.pin({ id: a, pinned: true }).order, [a, d, b, g]);
  assert.deepEqual(c.pin({ id: g, pinned: true }).order, [a, g, d, b]);
  assert.equal(c.list().workspaces.filter((w) => w.pinned).length, 2);
  // A reorder that puts an unpinned one first still keeps the pinned ones ahead.
  assert.deepEqual(c.reorder({ ids: [d, b, g, a] }).order, [g, a, d, b]);
  assert.deepEqual(c.pin({ id: a, pinned: false }).order, [g, a, d, b]);
  assert.deepEqual(c.list().workspaces.map((w) => w.position), [0, 1, 2, 3]);
});

// ── duplicate ────────────────────────────────────────────────────────────────

test('duplicate: right after the source, new ids for everything, layout re-pointed, tasks not copied', () => {
  const { c, events } = make();
  c.restore();
  const src = c.create({ title: 'Trip', template: 'map' }).workspace.id;
  const last = c.create({ title: 'Last' }).workspace.id;
  const p1 = c.openPanel({ workspaceId: src, type: 'visual', title: 'Page', state: { html: 'x' } }).panel.id;
  const p2 = c.openPanel({ workspaceId: src, type: 'map', state: { zoom: 4 } }).panel.id;
  assert.equal(c.save({ workspaceId: src, layout: { split: 'row', children: [p1, p2] }, activePanelId: p1 }).ok, true);

  const dup = c.duplicate({ id: src });
  assert.equal(dup.ok, true);
  const w = dup.workspace;
  assert.notEqual(w.id, src);
  assert.equal(w.title, 'Trip (copy)');
  assert.equal(w.template, 'map');
  assert.equal(dup.activeId, w.id);
  assert.deepEqual(titles(c), ['General', 'Trip', 'Trip (copy)', 'Last']);
  assert.equal(w.panels.length, 2);
  const newIds = w.panels.map((p) => p.id);
  for (const id of newIds) assert.ok(![p1, p2].includes(id));
  assert.deepEqual(w.layout, { split: 'row', children: newIds });
  assert.equal(w.activePanelId, newIds[0]);
  assert.deepEqual(w.panels.map((p) => [p.type, p.state]), [['visual', { html: 'x' }], ['map', { zoom: 4 }]]);
  // The source is unchanged.
  const s = c.get({ id: src }).workspace;
  assert.deepEqual(s.panels.map((p) => p.id), [p1, p2]);
  assert.equal(events.at(-1).type, 'duplicated');
  assert.equal(events.at(-1).sourceId, src);
  assert.equal(c.duplicate({ id: last, title: 'Named' }).workspace.title, 'Named');
});

test('a change that fails half-way writes nothing and sends no event (one transaction)', () => {
  let failOn = -1;
  let n = 0;
  const base = counter();
  const idGen = (prefix) => { n += 1; if (n === failOn) throw new Error('disk full'); return base(prefix); };
  const { c, events } = make({ idGen });
  c.restore();
  const src = c.create({ title: 'Src' }).workspace.id;
  c.openPanel({ workspaceId: src, type: 'visual' });
  c.openPanel({ workspaceId: src, type: 'tasks' });
  const beforeList = c.list();
  const beforeEvents = events.length;
  failOn = n + 2; // the second id of the duplicate (a panel), after the first was used
  const res = c.duplicate({ id: src });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'failed');
  assert.equal(events.length, beforeEvents);
  const after = c.list();
  assert.equal(after.revision, beforeList.revision);
  assert.deepEqual(after.workspaces, beforeList.workspaces);
});

// ── panels ───────────────────────────────────────────────────────────────────

test('panels: open at a position, close, move within and between workspaces, save state', () => {
  const { c } = make();
  const home = c.restore().activeId;
  const other = c.create({ title: 'Other' }).workspace.id;
  const a = c.openPanel({ workspaceId: home, type: 'visual' }).panel.id;
  const b = c.openPanel({ workspaceId: home, type: 'tasks' }).panel.id;
  const first = c.openPanel({ workspaceId: home, type: 'files', position: 0 }).panel.id;
  const order = () => c.get({ id: home }).workspace.panels.map((p) => p.id);
  assert.deepEqual(order(), [first, a, b]);
  assert.equal(c.get({ id: home }).workspace.activePanelId, first);

  assert.deepEqual(c.movePanel({ panelId: first, position: 2 }).panel.position, 2);
  assert.deepEqual(order(), [a, b, first]);
  assert.equal(c.movePanel({ panelId: first, position: 2 }).unchanged, true);

  const moved = c.movePanel({ panelId: b, workspaceId: other });
  assert.equal(moved.panel.workspaceId, other);
  assert.deepEqual(order(), [a, first]);
  assert.deepEqual(c.get({ id: other }).workspace.panels.map((p) => p.id), [b]);

  const closedPanel = c.closePanel({ panelId: first });
  assert.equal(closedPanel.workspaceId, home);
  assert.deepEqual(order(), [a]);
  assert.equal(c.get({ id: home }).workspace.activePanelId, a, 'the closed active panel hands over to its neighbour');
  assert.equal(c.closePanel({ panelId: first }).code, 'not_found');

  const saved = c.save({ workspaceId: home, layout: { leaf: a }, panels: [{ id: a, title: 'Main page', state: { zoom: 1.5 } }] });
  assert.equal(saved.ok, true);
  assert.deepEqual(saved.workspace.layout, { leaf: a });
  assert.equal(saved.workspace.panels[0].title, 'Main page');
  assert.deepEqual(saved.workspace.panels[0].state, { zoom: 1.5 });
  // A panel of another workspace cannot be saved through this one.
  assert.equal(c.save({ workspaceId: home, panels: [{ id: b, state: {} }] }).code, 'not_found');
  assert.equal(c.save({ workspaceId: home, activePanelId: b }).code, 'not_found');
});

test('limits: panels per workspace', () => {
  const { c } = make();
  const home = c.restore().activeId;
  for (let i = 0; i < 24; i += 1) assert.equal(c.openPanel({ workspaceId: home, type: 'visual' }).ok, true);
  assert.equal(c.openPanel({ workspaceId: home, type: 'visual' }).code, 'limit');
});

// ── restore after a crash ────────────────────────────────────────────────────

test('restore after a simulated crash: committed changes are there and the crash is reported', () => {
  const dir = tmpDir();
  const first = make({ dir });
  first.c.restore();
  const keep = first.c.create({ title: 'Keep me' }).workspace.id;
  const panel = first.c.openPanel({ workspaceId: keep, type: 'visual', state: { html: '<p>hi</p>' } }).panel.id;
  first.c.save({ workspaceId: keep, layout: { leaf: panel } });
  // No shutdown(): the process "died" here.

  const second = make({ dir });
  const r = second.c.restore();
  assert.equal(r.ok, true);
  assert.equal(r.recovered, true, 'the unclean end is reported');
  assert.equal(r.healthy, true);
  assert.equal(r.activeId, keep);
  const w = r.workspaces.find((x) => x.id === keep);
  assert.deepEqual(w.layout, { leaf: panel });
  assert.deepEqual(w.panels[0].state, { html: '<p>hi</p>' });
  assert.equal(second.events.at(-1).recovered, true);
  second.c.shutdown();

  // After a clean end, the next start is not "recovered".
  const third = make({ dir });
  assert.equal(third.c.restore().recovered, false);
  third.c.shutdown();
});

test('restore repairs an active id that points at nothing open', () => {
  const dir = tmpDir();
  const first = make({ dir });
  first.c.restore();
  const a = first.c.create({ title: 'A' }).workspace.id;
  first.c.shutdown();
  const raw = new ShimDatabase(path.join(dir, DB_NAME));
  raw.prepare("update meta set value = 'w_00000000deadbeef' where key = 'active'").run();
  raw.close();
  const second = make({ dir });
  const r = second.c.restore();
  assert.equal(r.ok, true);
  assert.ok(r.problems.includes('active_repaired'));
  assert.ok([a, r.workspaces[0].id].includes(r.activeId));
  assert.equal(r.activeId, r.workspaces[0].id);
});

test('after shutdown nothing is written', () => {
  const { c } = make();
  c.restore();
  c.shutdown();
  assert.equal(c.create({ title: 'late' }).code, 'unavailable');
});

// ── invalid input ────────────────────────────────────────────────────────────

test('the controller refuses invalid input and changes nothing', () => {
  const { c, events } = make();
  const home = c.restore().activeId;
  const before = events.length;
  const bad = [
    c.create({ title: '' }),
    c.create({ title: 'x'.repeat(121) }),
    c.create({ title: 'line\u0000break' }),
    c.create({ template: 'space' }),
    c.create({ pinned: 'yes' }),
    c.rename({ id: '../etc', title: 'x' }),
    c.rename({ id: home }),
    c.get({ id: 42 }),
    c.switchTo({ id: 'w_0000000000000zzz' }),
    c.openPanel({ workspaceId: home, type: 'Visual Page' }),
    c.openPanel({ workspaceId: home, type: 'visual', state: { big: 'x'.repeat(200_001) } }),
    c.openPanel({ workspaceId: home, type: 'visual', position: -1 }),
    c.save({ workspaceId: home, layout: JSON.parse('{"__proto__": {"polluted": true}}') }),
    c.reorder({ ids: 'w_0000000000000001' }),
    c.pin({ id: home, pinned: 1 }),
  ];
  for (const r of bad) assert.equal(r.ok, false, JSON.stringify(r));
  assert.ok(bad.every((r) => ['bad_request', 'not_found'].includes(r.code)), JSON.stringify(bad.map((r) => r.code)));
  assert.equal(c.switchTo({ id: 'w_00000000000000ff' }).code, 'not_found');
  assert.equal(events.length, before);
  assert.equal({}.polluted, undefined);
});

// ── IPC ──────────────────────────────────────────────────────────────────────

function ipcSetup({ locked = false, signedOut = false } = {}) {
  handlers.clear();
  const { c } = make();
  const sent = [];
  const win = { isDestroyed: () => false, webContents: { send: (ch, p) => sent.push({ ch, p }) } };
  registerWorkspaces({ getController: () => c, isLocked: () => locked || signedOut, isSignedOut: () => signedOut, getWindow: () => win, log: quiet });
  return { c, sent };
}

test('IPC: every channel is registered, allowlisted in the preload and typed for the renderer', () => {
  ipcSetup();
  const preload = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
  const types = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'types', 'ipc.ts'), 'utf8');
  assert.equal(CHANNELS.length, 16);
  for (const ch of CHANNELS) {
    assert.ok(handlers.has(ch), ch);
    assert.match(preload, new RegExp(`^\\s+'${ch}',\\r?$`, 'm'), `preload: ${ch}`);
    assert.ok(types.includes(`'${ch}':`), `ipc.ts: ${ch}`);
  }
  assert.ok(types.includes("'workspaces:event':"));
});

test('IPC: commands reach the controller and each change reaches the window as one event', async () => {
  const { sent } = ipcSetup();
  const r = await invoke('workspaces:restore');
  assert.equal(r.ok, true);
  const created = await invoke('workspaces:create', { title: 'From the window' });
  assert.equal(created.ok, true);
  const panel = await invoke('workspaces:open-panel', { workspaceId: created.workspace.id, type: 'visual', state: { a: 1 } });
  assert.equal(panel.ok, true);
  assert.deepEqual(sent.map((s) => [s.ch, s.p.type]), [['workspaces:event', 'restored'], ['workspaces:event', 'created'], ['workspaces:event', 'panel-opened']]);
  const list = await invoke('workspaces:list');
  assert.deepEqual(list.workspaces.map((w) => w.title), ['General', 'From the window']);
  assert.equal(sent.length, 3, 'a read sends nothing');
});

test('IPC: wrong types, shapes and sizes are refused before the controller; locked refuses everything', async () => {
  ipcSetup();
  const home = (await invoke('workspaces:restore')).activeId;
  const refusals = await Promise.all([
    invoke('workspaces:create', 'title'),
    invoke('workspaces:create', { title: 5 }),
    invoke('workspaces:create', { template: 'nope' }),
    invoke('workspaces:rename', { id: home }),
    invoke('workspaces:rename', { id: 'w_1', title: 'x' }),
    invoke('workspaces:close', {}),
    invoke('workspaces:reorder', { ids: [home, 7] }),
    invoke('workspaces:pin', { id: home }),
    invoke('workspaces:open-panel', { workspaceId: home, type: '../x' }),
    invoke('workspaces:open-panel', { workspaceId: home, type: 'visual', position: 1.5 }),
    invoke('workspaces:save', { workspaceId: home, panels: [{ id: 'p_bad' }] }),
    invoke('workspaces:save', { workspaceId: home, layout: { s: 'x'.repeat(100_001) } }),
    invoke('workspaces:save', JSON.parse('{"workspaceId": "w_0000000000000001", "__proto__": {}}')),
    invoke('workspaces:move-panel', { panelId: 'p_0000000000000001', position: -2 }),
  ]);
  for (const r of refusals) {
    assert.equal(r.ok, false);
    assert.equal(r.code, 'bad_request', JSON.stringify(r));
  }

  handlers.clear();
  const locked = ipcSetup({ locked: true });
  assert.equal((await invoke('workspaces:list')).code, 'locked');
  assert.equal((await invoke('workspaces:create', { title: 'x' })).code, 'locked');
  assert.equal(locked.sent.length, 0);

  handlers.clear();
  const out = ipcSetup({ signedOut: true });
  assert.equal((await invoke('workspaces:list')).code, 'signed_out', 'signed out says so (the hub shows the right reason)');
  assert.equal(out.sent.length, 0);
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  assert.match(main, /registerWorkspaces\(\{[^}]*isSignedOut: \(\) => !isLocked\(\) && signedOut\(\)/);
});

test('IPC: not_ready until main.js made the controller', async () => {
  handlers.clear();
  registerWorkspaces({ getController: () => null, log: quiet });
  assert.equal((await invoke('workspaces:list')).code, 'not_ready');
});

// ── wiring ───────────────────────────────────────────────────────────────────

test('the update guard copies the workspaces folder before a new version opens it', () => {
  const userData = tmpDir();
  fs.writeFileSync(path.join(userData, 'version-state.json'), JSON.stringify({ lastRun: '1.0.0' }));
  fs.mkdirSync(path.join(userData, 'workspaces'));
  fs.writeFileSync(path.join(userData, 'workspaces', DB_NAME), 'db');
  const guard = createUpdateGuard({ userDataDir: userData, version: '1.1.0', now: () => Date.UTC(2026, 11, 21) });
  const s = guard.prepare();
  const copy = path.join(userData, 'backups', s.trial.backup, 'workspaces', DB_NAME);
  assert.equal(fs.readFileSync(copy, 'utf8'), 'db');
});

test('main.js only wires the service: one controller, the handlers, and a shutdown step', () => {
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  assert.match(main, /services\/workspaces\/controller'\)\.createWorkspaceController\(\{ dir: path\.join\(userDataDir, 'workspaces'\)/);
  assert.match(main, /main\/ipc\/workspaces-handlers'\)\.registerWorkspaces\(/);
  assert.match(main, /\['workspaces', \(\) => services\.workspaces\?\.shutdown\(\)\]/);
  assert.doesNotMatch(main, /insert into workspaces/);
});
