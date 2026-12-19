'use strict';
// Plan R3 commitments: whose they are, and the channels. A commitment belongs to the memory it was
// said into; with People on and "each person has their own memory" on, the Memory page's list and
// buttons reach only the person at the screen (identity/memory-scope.js), and the nudge reads only
// that person's memory while nobody else is there. The channels (main/ipc/commitments-handlers.js)
// are refused while the switch is off or Face Lock is on.
//
// The identity service and the memory stores are the real ones on node:sqlite. Evidence (a face, a
// PIN) is handed to the service by the test: no camera, no microphone.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { invoke } = require('./_ipc-electron-stub');
const { IdentityService, CONSENT_TEXT_VERSION } = require('../../electron/services/identity/service');
const { createMemoryScope } = require('../../electron/services/identity/memory-scope');
const { MemoryService } = require('../../electron/services/memory/service');
const { registerCommitments } = require('../../electron/main/ipc/commitments-handlers');

const PIN = '482915';
const PIN2 = '730264';
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const quiet = { log() {}, warn() {} };

function memoryKeyStore() {
  const files = new Map();
  return {
    readObject: (file) => (files.has(file) ? JSON.parse(files.get(file)) : null),
    writeObject: (file, data) => { files.set(file, JSON.stringify(data)); },
  };
}

function loads() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-commit-probe-'));
  const probe = new MemoryService({ baseDir: dir, log: () => {} });
  const ok = probe.init().ok === true;
  probe.shutdown();
  fs.rmSync(dir, { recursive: true, force: true });
  return ok;
}

/** People on, the Owner and Rina, both agreed to a memory, one memory each; real stores. */
function world(t, { personMemory = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-commit-scope-'));
  const clock = { t: new Date(2026, 11, 19, 10, 0).getTime() };
  const ctx = { dir, clock, opened: [] };
  ctx.owner = new MemoryService({ rootDir: path.join(dir, 'memory'), ownerProvider: () => 'acct1', enabled: true, now: () => clock.t, log: () => {} });
  ctx.service = new IdentityService({
    rootDir: path.join(dir, 'identity'),
    ownerProvider: () => 'acct1',
    loadDriver: () => ShimDatabase,
    keyStore: memoryKeyStore(),
    isProtected: () => true,
    audit: () => {},
    send: (event) => { if (event && event.type === 'changed') ctx.scope?.refresh('change'); },
    now: () => clock.t,
    log: { warn() {} },
  });
  ctx.scope = createMemoryScope({
    identity: ctx.service,
    ownerMemory: () => ctx.owner,
    ownerNotes: () => null,
    openMemory: (at) => { const m = new MemoryService({ baseDir: at, enabled: true, now: () => clock.t, log: () => {} }); ctx.opened.push(m); return m; },
    openNotes: null,
    talking: () => false,
    setTimer: () => ({ unref() {} }),
    clearTimer: () => {},
    log: { warn() {} },
  });
  ctx.service.attachMemoryScope(ctx.scope);
  t.after(() => {
    try { ctx.scope.shutdown(); } catch { /* */ }
    try { ctx.owner.shutdown(); } catch { /* */ }
    try { ctx.service.close(); } catch { /* */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows may still hold a file */ }
  });
  const s = ctx.service;
  assert.equal(s.setEnabled({ enabled: true, ownerName: 'Owner One', pin: PIN }).ok, true);
  ctx.ownerP = s.listProfiles().profiles[0];
  const made = s.saveProfile({ name: 'Rina Akter', nickname: 'Rina', role: 'family', language: 'bn', pin: PIN2 });
  assert.equal(made.ok, true, made.reason);
  ctx.rina = made.profile;
  for (const p of [ctx.ownerP, ctx.rina]) assert.equal(s.setConsent({ profileId: p.id, modality: 'memory', granted: true, textVersion: CONSENT_TEXT_VERSION }).ok, true);
  if (personMemory) assert.equal(s.setPersonMemory({ on: true }).ok, true);
  return ctx;
}

const proves = (ctx, profile, pin) => { ctx.service.reset('lock-screen'); const done = ctx.service.authenticate({ profileId: profile.id, pin }); assert.equal(done.ok, true, done.reason); };
const sees = (ctx, ...faces) => ctx.service.fusion.observeFace(faces);
const said = (memory, what, dueTs) => {
  assert.equal(memory.ensure(), true, memory.reason);
  const made = memory.store.addIntention({ what, cueType: 'time', dueTs, expiryTs: dueTs + 14 * DAY, createdBy: 'digest', actor: 'digest' });
  assert.equal(made.ok, true, made.reason);
  return made.id;
};

/** The nudge source exactly as main.js builds it. */
const nudgeSource = (ctx) => () => {
  const scope = ctx.scope;
  if (scope && scope.active()) {
    const work = scope.workMemory();
    return work && work.ok ? { memory: work.store, shared: true } : null;
  }
  return { memory: ctx.owner, shared: false };
};

test('per person: each person sees, closes, moves and forgets only their own commitments', (t) => {
  if (!loads()) { t.skip('the memory database driver does not load under plain node here'); return; }
  const ctx = world(t);
  const page = ctx.scope.memory();

  // The Owner, proved at the screen, says one thing.
  proves(ctx, ctx.ownerP, PIN);
  said(ctx.owner, 'water the roof garden', ctx.clock.t + 30 * MIN);
  const ownerId = said(ctx.owner, 'send the tax papers to the accountant', ctx.clock.t + HOUR);
  assert.deepEqual(page.listCommitments({}).items.map((c) => c.what), ['water the roof garden', 'send the tax papers to the accountant']);

  // Rina, proved: her own memory, empty of the Owner's.
  proves(ctx, ctx.rina, PIN2);
  assert.deepEqual(page.listCommitments({}).items, [], 'nothing of the Owner\'s');
  const rinaStore = ctx.scope.workMemory().store;
  assert.notEqual(rinaStore, ctx.owner);
  const rinaId = said(rinaStore, 'chemistry notes Tania-ke dibo', ctx.clock.t + 2 * HOUR);
  assert.deepEqual(page.listCommitments({}).items.map((c) => c.what), ['chemistry notes Tania-ke dibo']);
  // The Owner's id reaches nothing of the Owner's from here (each memory numbers its own rows).
  assert.notEqual(ownerId, rinaId);
  assert.equal(page.commitmentForget({ id: ownerId }).reason, 'not_found');
  assert.equal(page.commitmentDone({ id: ownerId }).reason, 'not_found');
  assert.equal(page.commitmentReschedule({ id: rinaId, dueTs: ctx.clock.t + 3 * HOUR }).ok, true);
  assert.equal(page.commitmentForget({ id: rinaId }).ok, true);
  assert.deepEqual(page.listCommitments({}).items, []);
  assert.equal(ctx.owner.store.getIntention(ownerId).what, 'send the tax papers to the accountant', 'the Owner\'s is untouched');

  // Somebody else in the picture: nobody's commitments are read.
  sees(ctx, { verdict: 'recognized', profileId: ctx.rina.id }, { verdict: 'unknown', profileId: null });
  const refused = page.listCommitments({});
  assert.equal(refused.ok, false);
  assert.deepEqual(refused.items, []);
  assert.equal(JSON.stringify(refused).includes('tax papers'), false);

  // Locked screen, nobody proved: nothing either.
  ctx.service.reset('lock-screen');
  assert.equal(page.listCommitments({}).ok, false);
});

test('per person: the nudge reads only the memory of the person at the screen, alone, and names no content', async (t) => {
  if (!loads()) { t.skip('the memory database driver does not load under plain node here'); return; }
  const ctx = world(t);
  const sent = [];
  const { createCommitmentNudge } = require('../../electron/services/memory/commitments');
  const nudge = createCommitmentNudge({
    userDataDir: fs.mkdtempSync(path.join(ctx.dir, 'ud-')),
    getSource: nudgeSource(ctx),
    notify: async (alert) => { sent.push(alert); return { ok: true }; },
    now: () => ctx.clock.t,
    log: quiet,
  });
  assert.equal(nudge.setSettings({ enabled: true }).ok, true);
  proves(ctx, ctx.ownerP, PIN);
  said(ctx.owner, 'renew the car insurance', ctx.clock.t + MIN);
  ctx.clock.t += 2 * MIN;

  // Rina at the screen: the Owner's due commitment is not hers to see.
  proves(ctx, ctx.rina, PIN2);
  assert.deepEqual(await nudge.tick(), { nudged: null, held: '' });
  // Nobody known: no memory, no nudge.
  ctx.service.reset('lock-screen');
  assert.equal((await nudge.tick()).held, 'nobody');
  // The Owner with somebody else in the picture: still nothing.
  proves(ctx, ctx.ownerP, PIN);
  sees(ctx, { verdict: 'recognized', profileId: ctx.ownerP.id }, { verdict: 'unknown', profileId: null });
  assert.equal((await nudge.tick()).held, 'nobody');
  assert.equal(sent.length, 0);
  // The Owner alone: nudged, without the words.
  sees(ctx, { verdict: 'recognized', profileId: ctx.ownerP.id });
  const res = await nudge.tick();
  assert.ok(res.nudged);
  assert.equal(sent.length, 1);
  assert.equal(JSON.stringify(sent[0]).includes('insurance'), false);
});

test('per person: a list read for one person cannot touch the other person\'s row with the same number', async (t) => {
  if (!loads()) { t.skip('the memory database driver does not load under plain node here'); return; }
  const ctx = world(t);
  const ud = fs.mkdtempSync(path.join(ctx.dir, 'ud-'));
  const reg = registerCommitments({
    userDataDir: ud,
    getPageMemory: () => ctx.scope.memory(),
    getOwnerMemory: () => ctx.owner,
    getNudgeSource: nudgeSource(ctx),
    notify: async () => ({ ok: true }),
    log: quiet,
    timers: { setInterval: () => ({ unref() {} }), clearInterval: () => {} },
    now: () => ctx.clock.t,
  });
  t.after(() => reg.stop());
  assert.equal((await invoke('commitments:set', { enabled: true })).ok, true);

  // The Owner's page shows the Owner's first commitment: row 1 of the Owner's memory.
  proves(ctx, ctx.ownerP, PIN);
  const ownerId = said(ctx.owner, 'send the tax papers', ctx.clock.t + HOUR);
  const shown = (await invoke('commitments:list', {})).items;
  assert.equal(shown.length, 1);

  // Rina sits down without the page reading again. Her own first commitment is row 1 of hers.
  proves(ctx, ctx.rina, PIN2);
  const rinaStore = ctx.scope.workMemory().store;
  const rinaId = said(rinaStore, 'chemistry notes Tania-ke dibo', ctx.clock.t + 2 * HOUR);
  assert.equal(rinaId, ownerId, 'both memories number their rows from 1: the case that matters');

  // Every button on the old list is refused, and Rina's row stays as it was.
  const old = shown[0];
  assert.equal((await invoke('commitments:forget', { id: old.id, uid: old.uid })).reason, 'not_found');
  assert.equal((await invoke('commitments:done', { id: old.id, uid: old.uid })).reason, 'not_found');
  assert.equal((await invoke('commitments:time', { id: old.id, uid: old.uid, dueTs: ctx.clock.t + 5 * HOUR })).reason, 'not_found');
  const hers = rinaStore.store.getIntention(rinaId);
  assert.equal(hers.what, 'chemistry notes Tania-ke dibo');
  assert.equal(hers.status, 'open');
  assert.equal(Number(hers.due_ts), ctx.clock.t + 2 * HOUR);
  assert.equal(rinaStore.store.q('select count(*) as n from tombstones').get().n, 0, 'no tombstone written');
  // The Owner's own row is untouched too.
  assert.equal(ctx.owner.store.getIntention(ownerId).status, 'open');

  // Her own list, read now, works for her.
  const mine = (await invoke('commitments:list', {})).items;
  assert.deepEqual(mine.map((c) => c.what), ['chemistry notes Tania-ke dibo']);
  assert.equal((await invoke('commitments:forget', { id: mine[0].id, uid: mine[0].uid })).ok, true);
  assert.equal(rinaStore.store.getIntention(rinaId), null);
  assert.equal(ctx.owner.store.getIntention(ownerId).status, 'open');
});

test('channels: refused while off and while locked; then they reach the memory of the person at the screen', async (t) => {
  if (!loads()) { t.skip('the memory database driver does not load under plain node here'); return; }
  const ctx = world(t);
  const state = { locked: false };
  const ud = fs.mkdtempSync(path.join(ctx.dir, 'ud-'));
  const reg = registerCommitments({
    userDataDir: ud,
    getPageMemory: () => ctx.scope.memory(),
    getOwnerMemory: () => ctx.owner,
    getNudgeSource: nudgeSource(ctx),
    notify: async () => ({ ok: true }),
    isLocked: () => state.locked,
    log: quiet,
    timers: { setInterval: () => ({ unref() {} }), clearInterval: () => {} },
    now: () => ctx.clock.t,
  });
  t.after(() => reg.stop());

  proves(ctx, ctx.ownerP, PIN);
  const id = said(ctx.owner, 'pay the school fees', ctx.clock.t + HOUR);
  const uid = ctx.owner.store.getIntention(id).uid;

  // Off by default: nothing is listed or changed.
  assert.deepEqual(await invoke('commitments:state'), { ok: true, settings: { enabled: false }, held: 'off' });
  assert.deepEqual(await invoke('commitments:list', {}), { ok: false, code: 'off' });
  assert.deepEqual(await invoke('commitments:forget', { id, uid }), { ok: false, code: 'off' });
  assert.equal(ctx.owner.store.getIntention(id).status, 'open');
  // Off: the reminder watch reads the digest's commitments as before.
  assert.equal(ctx.owner._commitmentsGate(), false);

  // Locked: the switch cannot be changed.
  state.locked = true;
  assert.deepEqual(await invoke('commitments:set', { enabled: true }), { ok: false, code: 'locked' });
  state.locked = false;
  assert.equal((await invoke('commitments:set', { enabled: 'on' })).code, 'bad_request');
  assert.deepEqual(await invoke('commitments:set', { enabled: true }), { ok: true, settings: { enabled: true } });
  assert.equal(ctx.owner._commitmentsGate(), true, 'on: the digest\'s commitments are the nudge\'s');

  const listed = await invoke('commitments:list', {});
  assert.equal(listed.ok, true);
  assert.deepEqual(listed.items.map((c) => c.what), ['pay the school fees']);
  assert.equal(listed.items[0].uid, uid, 'the list gives each row its own key');
  state.locked = true;
  assert.deepEqual(await invoke('commitments:list', {}), { ok: false, code: 'locked' });
  state.locked = false;

  // Bad input is refused before anything is touched.
  assert.equal((await invoke('commitments:done', { id: 'x', uid })).code, 'bad_request');
  assert.equal((await invoke('commitments:time', { id, uid, dueTs: 'tomorrow' })).code, 'bad_request');
  // A button must name the row's own key too: without it, or with a made-up one, nothing is touched.
  assert.equal((await invoke('commitments:done', { id })).code, 'bad_request');
  assert.equal((await invoke('commitments:forget', { id })).code, 'bad_request');
  assert.equal((await invoke('commitments:time', { id, dueTs: ctx.clock.t + 2 * HOUR })).code, 'bad_request');
  assert.equal((await invoke('commitments:forget', { id, uid: 'i_; drop table' })).code, 'bad_request');
  assert.equal((await invoke('commitments:forget', { id, uid: 'i_0000000000000000' })).reason, 'not_found');
  assert.equal(ctx.owner.store.getIntention(id).status, 'open');
  assert.equal((await invoke('commitments:time', { id, uid, dueTs: ctx.clock.t - 1 })).reason, 'bad_time');
  assert.equal((await invoke('commitments:time', { id, uid, dueTs: ctx.clock.t + 2 * HOUR })).ok, true);

  // Rina at the screen reaches only her own (none).
  proves(ctx, ctx.rina, PIN2);
  assert.deepEqual((await invoke('commitments:list', {})).items, []);
  const herTry = await invoke('commitments:forget', { id, uid });
  assert.equal(herTry.ok, false);
  assert.equal(ctx.owner.store.getIntention(id).status, 'open', 'the Owner\'s commitment is untouched');

  // The Owner again: Done.
  proves(ctx, ctx.ownerP, PIN);
  assert.equal((await invoke('commitments:done', { id, uid })).ok, true);
  assert.deepEqual((await invoke('commitments:list', {})).items, []);

  // Off again: everything refused, and the gate given back.
  assert.equal((await invoke('commitments:set', { enabled: false })).ok, true);
  assert.equal(ctx.owner._commitmentsGate(), false);
});

test('people off: one memory serves the PC; the nudge may name the commitment', async (t) => {
  if (!loads()) { t.skip('the memory database driver does not load under plain node here'); return; }
  const ctx = world(t, { personMemory: false });
  assert.equal(ctx.scope.active(), false);
  assert.equal(ctx.scope.memory(), ctx.owner, 'the same object as without People');
  const src = nudgeSource(ctx)();
  assert.equal(src.memory, ctx.owner);
  assert.equal(src.shared, false);
});
