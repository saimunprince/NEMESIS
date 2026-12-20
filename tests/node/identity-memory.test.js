'use strict';
// People, each person's own memory (electron/services/identity/memory-scope.js): whose memory a
// read, a write or a turn of a chat belongs to; who may count, export, pause or delete it; and
// what the voice engine is told about who it is talking to.
//
// The identity service is the real one, on node:sqlite (_memory-sqlite-shim.js). The memory stores
// are spies that write down every call, so "the Owner's was never touched" is counted. One case at
// the end runs the real stores. Evidence (a face, a voice, a PIN) is handed to the service by the
// test: no camera, no microphone, and time is a clock the test moves.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const { ShimDatabase } = require('./_memory-sqlite-shim');
const { invoke } = require('./_ipc-electron-stub');
const { IdentityService, CONSENT_TEXT_VERSION } = require('../../electron/services/identity/service');
const { createMemoryScope, speakerState, sentence, DEFAULT_TIMES, META_KEY } = require('../../electron/services/identity/memory-scope');
const { createFusion } = require('../../electron/services/identity/fusion');
const { createStore } = require('../../electron/services/identity/store');
const { MIGRATIONS, LATEST, migrate } = require('../../electron/services/identity/schema');
const { createChatFeed } = require('../../electron/services/memory/chat-feed');
const { registerIdentityHandlers } = require('../../electron/main/ipc/identity-handlers');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

const PIN = '482915';   // the Owner's
const PIN2 = '730264';  // Rina's
const PIN3 = '615093';  // the Admin's
const PIN4 = '904817';  // Tom's

const SPEAKING = 'I do not know who is speaking, so I will not use memory.';
const AT_SCREEN = 'I do not know who is at the screen, so I will not use memory.';
const NO_CONSENT = 'This person has not agreed to a memory, so I will not use memory.';
const NOT_PRIVATE = 'Someone else may be here, so I will not use memory right now.';
const OWNER_ONLY = 'Reminders to follow up are kept for the Owner only for now, so this was not saved.';

// ── stand-ins ────────────────────────────────────────────────────────────────

function memoryKeyStore() {
  const files = new Map();
  return {
    readObject: (file) => (files.has(file) ? JSON.parse(files.get(file)) : null),
    writeObject: (file, data) => { files.set(file, JSON.stringify(data)); },
  };
}

/** Timers on the test's clock: `advance` moves the clock and runs what falls due on the way. */
function fakeTimers(clock) {
  const waiting = new Map();
  return {
    set: (fn, ms) => { const id = { unref() {} }; waiting.set(id, { at: clock.t + Math.max(0, Number(ms) || 0), fn }); return id; },
    clear: (id) => { waiting.delete(id); },
    advance(ms) {
      const end = clock.t + ms;
      for (;;) {
        let next = null;
        for (const [id, timer] of waiting) if (timer.at <= end && (!next || timer.at < next[1].at)) next = [id, timer];
        if (!next) break;
        waiting.delete(next[0]);
        clock.t = Math.max(clock.t, next[1].at);
        next[1].fn();
      }
      clock.t = end;
    },
  };
}

/** A memory store that writes down what it was asked and answers like the real one. */
function spyMemory(label) {
  const store = new EventEmitter();
  store.label = label;
  store.calls = [];
  store.paused = false;
  store.counts = { memories: 3, sessions: 2, turns: 9 };
  const note = (name, answer) => { store[name] = (...args) => { store.calls.push([name, ...args]); return typeof answer === 'function' ? answer(...args) : answer; }; };
  const found = { ok: true, status: 'FOUND', items: [{ id: 1, text: `${label} secret` }], text: `${label} secret` };
  note('appendTurns', (input) => ({ ok: true, added: input.turns.length }));
  note('remember', { ok: true, id: 1, message: 'Saved to memory.' });
  note('recall', found);
  note('recallHybrid', async () => found);
  note('forgetByQuery', { ok: true, message: 'Forgotten.' });
  note('followUp', { ok: true, id: 5, message: 'Saved.' });
  note('conversations', { ok: true, items: [{ opening: `${label} secret` }] });
  note('listMemories', { ok: true, items: [{ id: 1, text: `${label} secret` }] });
  note('status', () => ({ ok: true, enabled: true, ready: true, paused: store.paused, stats: { ...store.counts } }));
  note('setPaused', (on) => { store.paused = on === true; return { ok: true, paused: store.paused }; });
  note('exportTo', (file) => { fs.writeFileSync(file, JSON.stringify({ memories: [{ text: `${label} secret` }] }), 'utf8'); return { ok: true, file }; });
  note('tick', async () => ({ ran: null }));
  note('shutdown', undefined);
  return store;
}

/** A notes service (file-memory) that writes down what it was asked. */
function spyNotes(label, dir) {
  const store = new EventEmitter();
  store.label = label;
  store.dir = dir;
  store.enabled = true;
  store.calls = [];
  const note = (name, answer) => { store[name] = (...args) => { store.calls.push([name, ...args]); return typeof answer === 'function' ? answer(...args) : answer; }; };
  note('folder', () => dir);
  note('current', () => ({ dir }));
  note('list', () => ({ ok: true, enabled: true, dir, notes: [{ path: 'memories/a.md', name: 'a' }] }));
  note('read', () => ({ ok: true, text: `${label} note` }));
  note('save', async () => ({ ok: true }));
  note('remove', async () => ({ ok: true }));
  note('status', () => ({ ok: true, enabled: true, dir, notes: 1, bytes: 10 }));
  note('whenReady', async () => true);
  note('close', undefined);
  return store;
}

const names = (store) => store.calls.map((call) => call[0]);
/** The references of every turn a store was handed, in order. */
const refs = (store) => store.calls.filter((call) => call[0] === 'appendTurns').flatMap((call) => call[1].turns.map((turn) => turn.sourceRef));

/**
 * The identity service, the memory scope over spy stores, and a chat feed wired as main.js wires
 * them: a change of people, consent or a switch makes the scope look again.
 */
function world(t, { times, stores } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-identity-memory-'));
  const clock = { t: 1_800_000_000_000 };
  const ctx = {
    dir,
    clock,
    timers: fakeTimers(clock),
    state: { account: 'acct1', talking: false },
    audit: [],
    pushes: [],
    opened: { memory: [], notes: [] },
  };
  ctx.owner = stores ? stores.owner(dir) : { memory: spyMemory('owner'), notes: spyNotes('owner', path.join(dir, 'owner-notes')) };
  ctx.service = new IdentityService({
    rootDir: path.join(dir, 'identity'),
    ownerProvider: () => ctx.state.account,
    loadDriver: () => ShimDatabase,
    keyStore: memoryKeyStore(),
    isProtected: () => true,
    audit: (kind, fields) => ctx.audit.push({ kind, ...fields }),
    send: (event) => { if (event && event.type === 'changed') ctx.scope?.refresh('change'); },
    now: () => clock.t,
    log: { warn() {} },
  });
  ctx.scope = createMemoryScope({
    identity: ctx.service,
    ownerMemory: () => ctx.owner.memory,
    ownerNotes: () => ctx.owner.notes,
    openMemory: (at) => { const store = stores ? stores.memory(at) : Object.assign(spyMemory('person'), { dir: at }); ctx.opened.memory.push(store); return store; },
    openNotes: (at) => { const store = stores ? stores.notes(at) : Object.assign(spyNotes('person', path.join(at, 'notes')), { root: at }); ctx.opened.notes.push(store); return store; },
    talking: () => ctx.state.talking,
    onSpeakerState: (state) => ctx.pushes.push(state),
    setTimer: ctx.timers.set,
    clearTimer: ctx.timers.clear,
    times,
    log: { warn() {} },
  });
  ctx.service.attachMemoryScope(ctx.scope);
  ctx.service.onProfileDeleted((id) => { ctx.scope.removePerson(id); });
  ctx.feed = createChatFeed({ appendTurns: (input) => ctx.owner.memory.appendTurns(input), now: () => clock.t, setTimer: ctx.timers.set, clearTimer: ctx.timers.clear });
  ctx.feed.setRouter(ctx.scope);
  t.after(() => {
    try { ctx.feed.close(); } catch { /* */ }
    try { ctx.scope.shutdown(); } catch { /* */ }
    try { ctx.service.close(); } catch { /* */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows may still hold a file */ }
  });
  return ctx;
}

/**
 * People on, with a proven Owner and three more people: Rina and Tom (family) and an Admin.
 * `consent`: who agreed to a memory. `on`: "each person has their own memory" is switched on.
 */
function people(ctx, { consent = ['owner', 'rina'], on = true } = {}) {
  const s = ctx.service;
  assert.equal(s.setEnabled({ enabled: true, ownerName: 'Owner One', pin: PIN }).ok, true);
  ctx.ownerP = s.listProfiles().profiles[0];
  const add = (input) => { const made = s.saveProfile(input); assert.equal(made.ok, true, made.reason); return made.profile; };
  ctx.rina = add({ name: 'Rina Akter', nickname: 'Rina', role: 'family', language: 'bn', style: 'short answers', pin: PIN2 });
  ctx.admin = add({ name: 'Adnan', role: 'admin', pin: PIN3 });
  ctx.tom = add({ name: 'Tom', role: 'family', pin: PIN4 });
  const who = { owner: ctx.ownerP, rina: ctx.rina, admin: ctx.admin, tom: ctx.tom };
  for (const name of consent) assert.equal(s.setConsent({ profileId: who[name].id, modality: 'memory', granted: true, textVersion: CONSENT_TEXT_VERSION }).ok, true);
  if (on) assert.equal(s.setPersonMemory({ on: true }).ok, true);
  return ctx;
}

// Evidence, as the page's camera reading, the engine's speaker print and a PIN would give it.
const UNKNOWN_FACE = { verdict: 'unknown', profileId: null };
/**
 * A voice, handed to fusion directly. It stands for an enrolled person's speaker print: from the
 * first one on, speech is judged by its prints (D1), as it is once someone has voice samples.
 * Before any, speech is the active person's (D2, plan 3.2).
 */
const usePrints = (ctx) => { ctx.service._printsWanted = () => true; ctx.service.fusion.setPrintsInUse(true); };
const hears = (ctx, profile, verdict = 'recognized') => { usePrints(ctx); return ctx.service.fusion.observeVoice({ verdict: profile ? verdict : 'unknown', profileId: profile ? profile.id : null }); };
const sees = (ctx, ...faces) => ctx.service.fusion.observeFace(faces.map((face) => (face.role ? { verdict: 'recognized', profileId: face.id } : face)));
const proves = (ctx, profile, pin) => { const done = ctx.service.authenticate({ profileId: profile.id, pin }); assert.equal(done.ok, true, done.reason); };
/** What a locked screen does: nobody is seen, heard or proved any more. */
const nobody = (ctx) => ctx.service.reset('lock-screen');

const personDir = (ctx, id) => path.join(ctx.dir, 'identity', ctx.state.account, 'people', id);
const peopleDir = (ctx) => path.join(ctx.dir, 'identity', ctx.state.account, 'people');

// A chat as the page saves it. A message is stamped with the clock at the moment it is made.
const spoken = (ctx, id, text) => ({ id, role: 'user', text, timestamp: ctx.clock.t, source: 'voice' });
const typed = (ctx, id, text) => ({ id, role: 'user', text, timestamp: ctx.clock.t, source: 'chat' });
const answer = (ctx, id, text) => ({ id, role: 'assistant', text, timestamp: ctx.clock.t, source: 'voice' });
const chatOf = (ctx, id, messages, title = 'A chat') => ({ id, title, timestamp: ctx.clock.t, messages: [...messages] });

// ── the switch off ───────────────────────────────────────────────────────────

test('switch off: the very same owner services are handed back, whoever is there', (t) => {
  const ctx = world(t);
  const { scope, owner, service } = ctx;

  // People was never switched on.
  assert.equal(service.status().personMemory, false);
  assert.equal(service.personMemory(), false);
  assert.equal(scope.active(), false);
  assert.equal(scope.memory(), owner.memory);
  assert.equal(scope.fileMemory(), owner.notes);
  assert.deepEqual(scope.workMemory(), { ok: true, store: owner.memory });
  assert.deepEqual(scope.pick('voice'), { ok: true, key: 'owner', owner: true, profileId: '' });

  // People on, the switch still off: the same, whoever is seen, heard or proved.
  people(ctx, { on: false });
  assert.equal(service.status().personMemory, false);
  const moments = [
    () => nobody(ctx),
    () => hears(ctx, ctx.rina),
    () => hears(ctx, null),
    () => sees(ctx, ctx.rina, UNKNOWN_FACE),
    () => { nobody(ctx); proves(ctx, ctx.tom, PIN4); },
  ];
  for (const moment of moments) {
    moment();
    assert.equal(scope.active(), false);
    assert.equal(scope.memory(), owner.memory);
    assert.equal(scope.fileMemory(), owner.notes);
    assert.equal(scope.workMemory().store, owner.memory);
    assert.deepEqual(scope.pick('typed'), { ok: true, key: 'owner', owner: true, profileId: '' });
    assert.equal(scope.look('voice').private, true);
  }
  assert.deepEqual(owner.memory.calls, [], 'handing the service back asks it nothing');
  assert.deepEqual(ctx.opened, { memory: [], notes: [] });
  assert.equal(fs.existsSync(peopleDir(ctx)), false, 'no folder is made for anybody');
  assert.deepEqual(scope.stats(), { open: 0, voice: 0, typed: 0, decisions: 0 }, 'and nothing is written down about who was there');
});

test('switch off: the chat feed makes the one call to the one store, exactly as with no router', (t) => {
  const ctx = people(world(t), { on: false });
  hears(ctx, ctx.rina);
  ctx.timers.advance(5000);
  const chats = () => [
    chatOf(ctx, 'c1', [
      { id: 'm1', role: 'user', text: ' I like tea ', timestamp: ctx.clock.t - 4000, source: 'voice' },
      { id: 'm2', role: 'assistant', text: 'Noted.', timestamp: ctx.clock.t - 3000 },
      { id: 'm3', role: 'tool', text: 'never a turn' },
      { id: 4, role: 'user', text: 'and coffee', source: 'chat' },
    ], 'Tea'),
    chatOf(ctx, 'c2', [{ id: 'x1', role: 'assistant', text: 'no user turn: skipped' }]),
  ];
  const plain = [];
  const routed = [];
  const before = createChatFeed({ appendTurns: (input) => plain.push(input), now: () => ctx.clock.t });
  const after = createChatFeed({ appendTurns: (input) => routed.push(input), now: () => ctx.clock.t, setTimer: ctx.timers.set, clearTimer: ctx.timers.clear });
  after.setRouter(ctx.scope);

  assert.deepEqual(after.feed(chats()), before.feed(chats()));
  assert.deepEqual(routed, plain);
  assert.deepEqual(routed, [{
    channel: 'voice',
    sessionId: 'c1',
    title: 'Tea',
    turns: [
      { speaker: 'user', text: 'I like tea', ts: ctx.clock.t - 4000, sourceRef: 'c1:m1' },
      { speaker: 'assistant', text: 'Noted.', ts: ctx.clock.t - 3000, sourceRef: 'c1:m2' },
      { speaker: 'user', text: 'and coffee', ts: undefined, sourceRef: 'c1:4' },
    ],
  }]);
  assert.equal(after.waiting(), 0);
  assert.equal(ctx.scope.stats().decisions, 0, 'the router was not asked');
  assert.deepEqual(ctx.opened.memory, []);

  // A router that cannot say whether it is on counts as off.
  const broken = createChatFeed({ appendTurns: (input) => routed.push(input), now: () => ctx.clock.t });
  broken.setRouter({ active: () => { throw new Error('closed'); }, fileTurns: () => { throw new Error('not reached'); } });
  assert.deepEqual(broken.feed(chats()), { fed: 1, turns: 3 });
});

test('the switch: only a proven Owner turns it (D8); with People off it reads as off', (t) => {
  const ctx = world(t);
  const { service, scope } = ctx;
  assert.deepEqual(service.setPersonMemory({ on: true }), { ok: false, reason: 'disabled' });

  people(ctx, { on: false });
  assert.deepEqual(service.setPersonMemory({ on: 'yes' }), { ok: false, reason: 'bad_input' });
  assert.deepEqual(service.setPersonMemory({}), { ok: false, reason: 'bad_input' });

  nobody(ctx);
  assert.deepEqual(service.setPersonMemory({ on: true }), { ok: false, reason: 'prove_first' });
  sees(ctx, ctx.ownerP);
  assert.deepEqual(service.setPersonMemory({ on: true }), { ok: false, reason: 'prove_first' }, 'a face is not a proof');
  nobody(ctx);
  proves(ctx, ctx.rina, PIN2);
  // D8/D10: the Owner's alone, and someone proven is told so rather than asked to prove.
  assert.deepEqual(service.setPersonMemory({ on: true }), { ok: false, reason: 'owner_only' }, 'not a family member\'s to switch');
  assert.equal(scope.active(), false);

  nobody(ctx);
  proves(ctx, ctx.admin, PIN3);
  assert.deepEqual(service.setPersonMemory({ on: true }), { ok: false, reason: 'owner_only' }, 'a master switch: not an Admin\'s');
  assert.equal(scope.active(), false);

  nobody(ctx);
  proves(ctx, ctx.ownerP, PIN);
  const on = service.setPersonMemory({ on: true });
  assert.equal(on.ok, true);
  assert.equal(on.status.personMemory, true);
  assert.equal(scope.active(), true);
  assert.notEqual(scope.memory(), ctx.owner.memory);

  // People off: nothing is routed. The stored choice is kept for when People is on again.
  nobody(ctx);
  proves(ctx, ctx.ownerP, PIN);
  assert.equal(service.setEnabled({ enabled: false }).ok, true);
  assert.equal(service.status().personMemory, false);
  assert.equal(scope.active(), false);
  assert.equal(scope.memory(), ctx.owner.memory);
  assert.equal(scope.fileMemory(), ctx.owner.notes);
  assert.equal(service.store.meta.get(META_KEY, '0'), '1');
  assert.equal(service.setEnabled({ enabled: true, pin: PIN }).ok, true);
  assert.equal(scope.active(), true);

  const off = service.setPersonMemory({ on: false });
  assert.equal(off.status.personMemory, false);
  assert.equal(scope.memory(), ctx.owner.memory);
  assert.deepEqual(
    ctx.audit.filter((entry) => /^person_memory_/.test(entry.what || '')).map((entry) => [entry.kind, entry.what, entry.by]),
    [['identity_change', 'person_memory_on', ctx.ownerP.id], ['identity_change', 'person_memory_off', ctx.ownerP.id]],
  );
});

// ── whose memory ─────────────────────────────────────────────────────────────

test('the Owner: their memory is the app\'s existing one, and no folder is made for them', async (t) => {
  const ctx = people(world(t));
  const { scope, owner } = ctx;
  const memory = scope.memory();
  assert.notEqual(memory, owner.memory, 'a router stands in while the switch is on');
  assert.equal(scope.memory(), memory, 'and it is one object, so the page\'s handlers wire it once');
  assert.equal(scope.look('typed').key, 'owner');

  // The Memory page (by hand) and the work desk: the person at the screen, here the proven Owner.
  assert.deepEqual(memory.remember({ text: 'I like tea', source: 'user' }), { ok: true, id: 1, message: 'Saved to memory.' });
  assert.equal(memory.listMemories({ limit: 5 }).items[0].text, 'owner secret');
  assert.equal(memory.status().ready, true);
  assert.deepEqual(scope.workMemory(), { ok: true, store: owner.memory });
  assert.equal(scope.ownerAtScreen(), true);

  // A conversation with no voice heard yet: the proof stands in for the speaker.
  ctx.state.talking = true;
  assert.equal((await memory.recallHybrid({ query: 'tea', mind: 'voice', purpose: 'answer' })).text, 'owner secret');
  assert.equal(memory.followUp({ what: 'call the bank', source: 'voice' }).ok, true);
  // And when the Owner's own voice is recognised.
  hears(ctx, ctx.ownerP);
  assert.equal(memory.forgetByQuery({ query: 'tea', mind: 'voice' }).ok, true);
  assert.equal(memory.conversations({ query: 'tea' }).ok, true);

  assert.deepEqual(names(owner.memory), ['remember', 'listMemories', 'status', 'recallHybrid', 'followUp', 'forgetByQuery', 'conversations']);
  assert.deepEqual(owner.memory.calls[0], ['remember', { text: 'I like tea', source: 'user' }], 'the call arrives as it was made');

  // Notes: the Owner's own folder.
  ctx.state.talking = false;
  nobody(ctx);
  proves(ctx, ctx.ownerP, PIN);
  assert.equal(scope.fileMemory().list().dir, owner.notes.dir);
  assert.equal(scope.fileMemory().enabled, true);
  assert.equal(scope.notesDir('typed'), `${path.resolve(owner.notes.dir)}${path.sep}`);

  assert.deepEqual(ctx.opened, { memory: [], notes: [] });
  assert.equal(fs.existsSync(peopleDir(ctx)), false);
});

test('a person: their own store in their own folder, and the Owner\'s is never touched', async (t) => {
  const ctx = people(world(t));
  const { scope, owner, rina } = ctx;
  const memory = scope.memory();
  const notes = scope.fileMemory();
  const folder = path.join(personDir(ctx, rina.id), 'memory');

  // In a conversation Rina's voice is recognised: the brain's memory tools are hers.
  ctx.state.talking = true;
  hears(ctx, rina);
  assert.equal(scope.look('voice').key, `p:${rina.id}`);
  assert.deepEqual(ctx.opened.memory, [], 'nothing is opened before it is used');
  assert.equal(fs.existsSync(folder), false);

  assert.equal(memory.remember({ text: 'My exam is on Friday', source: 'voice' }).ok, true);
  assert.equal((await memory.recallHybrid({ query: 'exam', mind: 'voice', purpose: 'answer' })).text, 'person secret');
  assert.equal(memory.forgetByQuery({ query: 'exam', mind: 'voice' }).ok, true);
  assert.equal(memory.conversations({ query: 'exam' }).ok, true);

  assert.equal(ctx.opened.memory.length, 1, 'opened once, then kept');
  const hers = ctx.opened.memory[0];
  assert.deepEqual(names(hers), ['remember', 'recallHybrid', 'forgetByQuery', 'conversations']);
  assert.equal(hers.dir, path.join(folder, 'db'));
  assert.equal(fs.existsSync(folder), true);

  // At the screen, proved by her PIN: the Memory page, the work desk and the notes are hers too.
  ctx.state.talking = false;
  nobody(ctx);
  proves(ctx, rina, PIN2);
  assert.equal(memory.listMemories({ limit: 5 }).items[0].text, 'person secret');
  assert.equal(memory.remember({ text: 'typed by hand', source: 'user' }).ok, true);
  assert.equal(memory.status().ready, true);
  assert.deepEqual(scope.workMemory(), { ok: true, store: hers });
  assert.equal(scope.ownerAtScreen(), false);
  assert.equal(notes.list().dir, path.join(folder, 'notes'));
  assert.equal((await notes.save('memories/a.md', 'text')).ok, true);
  assert.equal(notes.read('memories/a.md').text, 'person note');
  assert.equal(scope.notesDir('typed'), `${path.join(folder, 'notes')}${path.sep}`);

  assert.equal(ctx.opened.memory.length, 1);
  assert.equal(ctx.opened.notes.length, 1);
  assert.equal(ctx.opened.notes[0].root, folder);
  assert.equal(scope.stats().open, 1);
  assert.deepEqual(owner.memory.calls, [], 'the Owner\'s memory was never asked anything');
  assert.deepEqual(owner.notes.calls, [], 'nor the Owner\'s notes');
});

test('nobody known: nothing is read, nothing is written, and the tool says so in one sentence', async (t) => {
  const ctx = people(world(t));
  const { scope, owner, rina } = ctx;
  const memory = scope.memory();
  const notes = scope.fileMemory();

  // In a conversation: who is speaking.
  ctx.state.talking = true;
  const speaking = [
    ['nobody heard', () => nobody(ctx)],
    ['an unknown voice', () => { nobody(ctx); hears(ctx, null); }],
    ['a voice that may be Rina', () => { nobody(ctx); hears(ctx, rina, 'candidate'); }],
    ['a voice that fits two people', () => { nobody(ctx); ctx.service.fusion.observeVoice({ verdict: 'ambiguous', profileId: null }); }],
    ['Rina\'s voice with another person\'s face at the screen', () => { nobody(ctx); sees(ctx, ctx.tom); hears(ctx, rina); }],
  ];
  for (const [name, arrange] of speaking) {
    arrange();
    const replies = [
      memory.remember({ text: 'x', source: 'voice' }),
      await memory.recallHybrid({ query: 'x', mind: 'voice', purpose: 'answer' }),
      memory.forgetByQuery({ query: 'x', mind: 'voice' }),
      memory.followUp({ what: 'x', source: 'voice' }),
      memory.conversations({ query: 'x' }),
    ];
    for (const reply of replies) {
      assert.deepEqual(reply, { ok: false, enabled: false, reason: 'unknown_person', message: SPEAKING, error: SPEAKING, status: 'NONE', items: [], text: '' }, name);
    }
    assert.equal(scope.notesDir('voice'), '', name);
  }

  // At the screen: who is sitting there.
  ctx.state.talking = false;
  const sitting = [
    ['nobody seen', () => nobody(ctx)],
    ['a face that may be Rina', () => { nobody(ctx); sees(ctx, { verdict: 'candidate', profileId: rina.id }); }],
    ['two faces', () => { nobody(ctx); sees(ctx, rina, ctx.ownerP); }],
    ['a stranger', () => { nobody(ctx); sees(ctx, UNKNOWN_FACE); }],
    ['a face that fits two people', () => { nobody(ctx); sees(ctx, { verdict: 'ambiguous', profileId: null }); }],
  ];
  for (const [name, arrange] of sitting) {
    arrange();
    assert.equal(memory.remember({ text: 'x', source: 'user' }).message, AT_SCREEN, name);
    assert.equal(memory.listMemories({}).reason, 'unknown_person', name);
    assert.equal((await memory.recallHybrid({ query: 'x', kinds: ['memory'] })).reason, 'unknown_person', name);
    // The Memory page reads "off, and why" from the status.
    assert.deepEqual(memory.status(), { ok: true, enabled: false, ready: false, reason: 'unknown_person', message: AT_SCREEN }, name);
    assert.deepEqual(scope.workMemory(), { ok: false, code: 'unknown_person', message: AT_SCREEN }, name);
    assert.equal(scope.notesDir('typed'), '', name);
    assert.equal(scope.ownerAtScreen(), false, name);
    assert.deepEqual(notes.list(), { ok: false, enabled: false, reason: 'unknown_person', text: AT_SCREEN, notes: [] }, name);
    assert.deepEqual(notes.read('memories/a.md'), { ok: false, reason: 'unknown_person', text: '' }, name);
    assert.deepEqual(await notes.save('memories/a.md', 'x'), { ok: false, enabled: false, reason: 'unknown_person', text: AT_SCREEN }, name);
    assert.equal(notes.folder(), '', name);
    assert.equal(notes.current(), null, name);
    assert.equal(await notes.whenReady(), false, name);
  }

  assert.deepEqual(owner.memory.calls, [], 'the Owner\'s memory was not read or written');
  assert.deepEqual(owner.notes.calls, []);
  assert.deepEqual(ctx.opened, { memory: [], notes: [] }, 'and nobody else\'s was opened');
  assert.equal(fs.existsSync(peopleDir(ctx)), false);
  assert.equal(sentence('unknown_person'), SPEAKING);
  assert.equal(sentence('unknown_person', 'typed'), AT_SCREEN);
});

test('no consent to a memory: nothing is kept or read for that person, the Owner included', async (t) => {
  // Only Rina agreed. The Owner did not: with the switch on, their memory waits for their yes.
  const ctx = people(world(t), { consent: ['rina'] });
  const { scope, owner, rina, timers } = ctx;
  const memory = scope.memory();

  ctx.state.talking = true;
  nobody(ctx);
  hears(ctx, ctx.tom);
  assert.deepEqual(memory.remember({ text: 'x', source: 'voice' }), { ok: false, enabled: false, reason: 'no_consent', message: NO_CONSENT, error: NO_CONSENT, status: 'NONE', items: [], text: '' });
  assert.equal((await memory.recallHybrid({ query: 'x', purpose: 'answer' })).reason, 'no_consent');

  // Later (Tom's voice is no longer "somebody else just heard"), the Owner at the screen, proved.
  ctx.state.talking = false;
  timers.advance(181_000);
  nobody(ctx);
  proves(ctx, ctx.ownerP, PIN);
  assert.equal(memory.listMemories({}).reason, 'no_consent');
  assert.deepEqual(scope.workMemory(), { ok: false, code: 'no_consent', message: NO_CONSENT });
  assert.equal(scope.ownerAtScreen(), false);
  assert.equal(scope.fileMemory().list().reason, 'no_consent');
  // A turn typed by the Owner now is nobody's.
  timers.advance(1000);
  assert.deepEqual(ctx.feed.feed([chatOf(ctx, 'c0', [typed(ctx, 'k1', 'note to self')])]), { fed: 0, turns: 0 });
  assert.deepEqual(owner.memory.calls, []);
  assert.deepEqual(owner.notes.calls, []);
  assert.deepEqual(ctx.opened, { memory: [], notes: [] });

  // The Owner agrees: from then on their memory is the app's existing one.
  assert.equal(ctx.service.setConsent({ profileId: ctx.ownerP.id, modality: 'memory', granted: true, textVersion: CONSENT_TEXT_VERSION }).ok, true);
  assert.equal(memory.listMemories({}).ok, true);
  assert.deepEqual(names(owner.memory), ['listMemories']);

  // Rina agreed: her turn is kept, and her tools work ...
  ctx.state.talking = true;
  nobody(ctx);
  hears(ctx, rina);
  timers.advance(1000);
  const messages = [spoken(ctx, 'm1', 'My exam is on Friday')];
  timers.advance(3000);
  assert.deepEqual(ctx.feed.feed([chatOf(ctx, 'c1', messages)]), { fed: 1, turns: 1 });
  const hers = ctx.opened.memory[0];
  assert.deepEqual(refs(hers), ['c1:m1']);
  assert.equal(memory.remember({ text: 'x', source: 'voice' }).ok, true);

  // ... until she takes her yes back, which stops both at once. She has a PIN, so taking it back
  // needs her own proof (CORE-04: nobody else takes it back in her name).
  assert.equal(ctx.service.setConsent({ profileId: rina.id, modality: 'memory', granted: false }).reason, 'prove_first');
  proves(ctx, rina, PIN2);
  assert.equal(ctx.service.setConsent({ profileId: rina.id, modality: 'memory', granted: false }).ok, true);
  const asked = hers.calls.length;
  assert.equal(memory.remember({ text: 'y', source: 'voice' }).reason, 'no_consent');
  assert.deepEqual(ctx.service.speakerState().voice, { known: true, name: 'Rina', language: 'bn', style: 'short answers', private: false });
  // What she said before, saved after: not filed any more. Nor is Jarvis's answer to it.
  messages.push(answer(ctx, 'm2', 'Good luck.'));
  timers.advance(1000);
  assert.deepEqual(ctx.feed.feed([chatOf(ctx, 'c1', messages)]), { fed: 0, turns: 0 });
  assert.equal(hers.calls.length, asked);
  // Taking the yes back stops the use. Deleting what is kept is its own step.
  assert.equal(fs.existsSync(personDir(ctx, rina.id)), true);
});

// ── a turn belongs to the moment it happened ─────────────────────────────────

test('a spoken turn is filed under whoever was speaking when it happened, not when the chat is saved', (t) => {
  const ctx = people(world(t));
  const { clock, timers, owner, rina, feed, scope } = ctx;
  ctx.state.talking = true;
  const started = clock.t;
  const messages = [];
  const save = () => feed.feed([chatOf(ctx, 'c1', messages, 'Exam week')]);

  // Rina speaks, Jarvis answers.
  timers.advance(10_000);
  hears(ctx, rina);
  timers.advance(1000);
  messages.push(spoken(ctx, 'm1', 'My exam is on Friday'));
  timers.advance(2000);
  messages.push(answer(ctx, 'm2', 'Good luck, Rina.'));

  // The Owner takes over before the chat file is written.
  timers.advance(7000);
  hears(ctx, ctx.ownerP);
  timers.advance(1000);
  messages.push(spoken(ctx, 'm3', 'Remind me about the bank'));
  timers.advance(2000);
  messages.push(answer(ctx, 'm4', 'I will.'));

  timers.advance(7000);
  assert.equal(scope.look('voice').key, 'owner', 'at the save the Owner is the one speaking');
  assert.deepEqual(save(), { fed: 1, turns: 4 });
  const hers = ctx.opened.memory[0];
  assert.deepEqual(refs(hers), ['c1:m1', 'c1:m2'], 'Rina\'s question and its answer are hers');
  assert.deepEqual(refs(owner.memory), ['c1:m3', 'c1:m4'], 'the Owner\'s are the Owner\'s');
  // The call is the one the store has always had.
  assert.deepEqual(hers.calls[0][1], {
    channel: 'voice',
    sessionId: 'c1',
    title: 'Exam week',
    turns: [
      { speaker: 'user', text: 'My exam is on Friday', ts: started + 11_000, sourceRef: 'c1:m1' },
      { speaker: 'assistant', text: 'Good luck, Rina.', ts: started + 13_000, sourceRef: 'c1:m2' },
    ],
  });
  // A chat's title is its first words: it goes with the person who said them, and to nobody else.
  assert.equal(owner.memory.calls[0][1].title, undefined);

  // Saved again later, while somebody else is speaking: every turn stays where it went.
  timers.advance(5000);
  hears(ctx, rina);
  timers.advance(3000);
  assert.deepEqual(save(), { fed: 1, turns: 4 });
  assert.deepEqual([...new Set(refs(hers))], ['c1:m1', 'c1:m2']);
  assert.deepEqual([...new Set(refs(owner.memory))], ['c1:m3', 'c1:m4']);

  // A spoken turn waits a moment for the print of its own speech; the feed tries the chat again.
  timers.advance(500);
  messages.push(spoken(ctx, 'm5', 'What time is it'));
  timers.advance(500);
  assert.deepEqual(save(), { fed: 1, turns: 4 }, 'the turn that waits is not counted yet');
  assert.equal(feed.waiting(), 1);
  assert.equal(refs(hers).includes('c1:m5'), false);
  timers.advance(1600);
  assert.equal(feed.waiting(), 0);
  assert.equal(refs(hers).includes('c1:m5'), true, 'filed once the wait is over');

  // The print that arrives just after a turn says it was somebody else: that turn is nobody's.
  timers.advance(3000);
  messages.push(spoken(ctx, 'm6', 'My salary is a secret'));
  timers.advance(800);
  hears(ctx, ctx.ownerP);
  timers.advance(3000);
  save();
  assert.equal(refs(hers).includes('c1:m6'), false);
  assert.equal(refs(owner.memory).includes('c1:m6'), false);

  // Half a minute with no voice heard: a turn after that is nobody's, and so is its answer,
  // also when somebody known speaks again before the chat is saved.
  timers.advance(40_000);
  messages.push(spoken(ctx, 'm7', 'Anyone there'));
  messages.push(answer(ctx, 'm8', 'Yes.'));
  timers.advance(3000);
  hears(ctx, ctx.ownerP);
  timers.advance(3000);
  save();
  for (const ref of ['c1:m7', 'c1:m8']) {
    assert.equal(refs(hers).includes(ref), false, ref);
    assert.equal(refs(owner.memory).includes(ref), false, ref);
  }

  // An unknown voice: the turn and the answer to it are stored nowhere.
  timers.advance(1000);
  hears(ctx, null);
  timers.advance(500);
  messages.push(spoken(ctx, 'm9', 'I am a visitor'));
  messages.push(answer(ctx, 'm10', 'Hello.'));
  timers.advance(3000);
  save();
  assert.deepEqual([...new Set(refs(hers))], ['c1:m1', 'c1:m2', 'c1:m5']);
  assert.deepEqual([...new Set(refs(owner.memory))], ['c1:m3', 'c1:m4']);
  assert.equal(ctx.opened.memory.length, 1, 'no other store was ever opened');
});

test('a typed turn follows the person at the screen at that moment', (t) => {
  const ctx = people(world(t));
  const { timers, owner, rina, feed } = ctx;
  const messages = [];
  const save = () => feed.feed([chatOf(ctx, 'c1', messages)]);

  // The Owner, proved at the app.
  timers.advance(1000);
  messages.push(typed(ctx, 'k1', 'note to self'));
  // The screen locks; whoever types next is nobody.
  timers.advance(4000);
  nobody(ctx);
  timers.advance(1000);
  messages.push(typed(ctx, 'k2', 'typed by a passer-by'));
  messages.push(answer(ctx, 'k3', 'Who are you?'));
  // Rina sits down and enters her PIN.
  timers.advance(4000);
  proves(ctx, rina, PIN2);
  timers.advance(1000);
  messages.push(typed(ctx, 'k4', 'what is on my list'));
  messages.push(answer(ctx, 'k5', 'Your exam.'));
  // Her proof runs out after five minutes; nobody is seen at the screen. D4: she stays
  // recognised (never proven) from the proof that ran out: the session.
  timers.advance(5 * 60_000);
  messages.push(typed(ctx, 'k6', 'still me?'));
  // Then her face is the one at the screen.
  timers.advance(1000);
  sees(ctx, rina);
  timers.advance(1000);
  messages.push(typed(ctx, 'k7', 'back again'));
  // And 45 seconds after the last look of the camera: still her session.
  timers.advance(46_000);
  messages.push(typed(ctx, 'k8', 'camera went off'));
  // A stranger's face alone at the screen ends the session (D3; Rina has no face samples, so only
  // one single recognised other person would; an unknown face does not).
  timers.advance(1000);
  sees(ctx, ctx.tom);
  timers.advance(1000);
  messages.push(typed(ctx, 'k9', 'typed while Tom is at the screen'));

  assert.deepEqual(save(), { fed: 1, turns: 6 });
  const hers = ctx.opened.memory[0];
  assert.deepEqual(refs(owner.memory), ['c1:k1']);
  assert.deepEqual(refs(hers), ['c1:k4', 'c1:k5', 'c1:k6', 'c1:k7', 'c1:k8']);
});

test('turns the timeline cannot place are stored nowhere', (t) => {
  const ctx = people(world(t), { on: false });
  const { clock, timers, owner, feed, service, scope } = ctx;

  // Said while the switch was still off: the old single call. Then the switch goes on.
  timers.advance(1000);
  const early = typed(ctx, 'e1', 'said before the switch');
  timers.advance(1000);
  assert.deepEqual(feed.feed([chatOf(ctx, 'c0', [early])]), { fed: 1, turns: 1 });
  assert.deepEqual(refs(owner.memory), ['c0:e1']);
  assert.equal(service.setPersonMemory({ on: true }).ok, true);
  const switched = clock.t;
  timers.advance(5000);

  const odd = [
    { id: 'o1', role: 'user', text: 'no time on this one', source: 'chat' },
    { id: 'o2', role: 'user', text: 'from before the timeline began', timestamp: switched - 1, source: 'chat' },
    { id: 'o3', role: 'user', text: 'stamped a minute ahead', timestamp: clock.t + 60_000, source: 'chat' },
    { id: 'o4', role: 'assistant', text: 'an answer to nobody' },
  ];
  assert.deepEqual(feed.feed([chatOf(ctx, 'c2', odd)]), { fed: 0, turns: 0 });
  // The same chat that went to the one store before the switch: its old turn is not filed again by guess.
  timers.advance(1000);
  assert.deepEqual(feed.feed([chatOf(ctx, 'c0', [early, { id: 'e2', role: 'assistant', text: 'late answer' }])]), { fed: 0, turns: 0 });
  assert.deepEqual(refs(owner.memory), ['c0:e1'], 'nothing new reached the Owner\'s store');

  // A turn from the moment of the switch on is the Owner's: the timeline begins there.
  assert.deepEqual(feed.feed([chatOf(ctx, 'c3', [{ id: 'n1', role: 'user', text: 'now', timestamp: switched, source: 'chat' }])]), { fed: 1, turns: 1 });
  assert.deepEqual(refs(owner.memory), ['c0:e1', 'c3:n1']);

  // After a restart the timeline is empty: a recent chat seen again is stored nowhere.
  const again = world(t);
  people(again);
  again.timers.advance(60_000);
  const old = [{ id: 'm1', role: 'user', text: 'said before the restart', timestamp: again.clock.t - 120_000, source: 'chat' }];
  assert.deepEqual(again.feed.feed([chatOf(again, 'c9', old)]), { fed: 0, turns: 0 });
  assert.deepEqual(again.owner.memory.calls, []);

  // The switch off while a spoken turn still waits for its speaker: the turn is dropped, not guessed.
  ctx.state.talking = true;
  hears(ctx, ctx.ownerP);
  timers.advance(100);
  const waiting = [spoken(ctx, 'w1', 'this one waits')];
  timers.advance(100);
  assert.deepEqual(feed.feed([chatOf(ctx, 'c4', waiting)]), { fed: 0, turns: 0 });
  assert.equal(feed.waiting(), 1);
  proves(ctx, ctx.ownerP, PIN);
  assert.equal(service.setPersonMemory({ on: false }).ok, true);
  timers.advance(5000);
  assert.equal(feed.waiting(), 0);
  assert.equal(refs(owner.memory).includes('c4:w1'), false);
  assert.deepEqual(scope.stats(), { open: 0, voice: 0, typed: 0, decisions: scope.stats().decisions }, 'the timeline is dropped with the switch');
});

// ── not private while others are around ──────────────────────────────────────

test('not private: with another voice around, the tools refuse; the person\'s own turn is still theirs', async (t) => {
  const ctx = people(world(t));
  const { scope, owner, rina, timers } = ctx;
  const memory = scope.memory();
  ctx.state.talking = true;

  // An unknown voice, and a minute later Rina's.
  nobody(ctx);
  hears(ctx, null);
  timers.advance(60_000);
  hears(ctx, rina);
  const seen = scope.look('voice');
  assert.deepEqual([seen.key, seen.others, seen.private, seen.reason], [`p:${rina.id}`, true, false, 'not_private']);
  const replies = [
    memory.remember({ text: 'x', source: 'voice' }),
    await memory.recallHybrid({ query: 'x', mind: 'voice', purpose: 'answer' }),
    memory.forgetByQuery({ query: 'x', mind: 'voice' }),
    memory.conversations({ query: 'x' }),
  ];
  for (const reply of replies) assert.deepEqual([reply.ok, reply.reason, reply.message], [false, 'not_private', NOT_PRIVATE]);
  assert.equal(scope.notesDir('voice'), '');
  assert.deepEqual(ctx.service.speakerState().voice, { known: true, name: 'Rina', language: 'bn', style: 'short answers', private: false });
  assert.deepEqual(ctx.opened, { memory: [], notes: [] }, 'her store is not even opened');

  // What she says is still hers and is filed: nothing is read or spoken by that.
  timers.advance(1000);
  const messages = [spoken(ctx, 'm1', 'Is it going to rain')];
  timers.advance(3000);
  assert.deepEqual(ctx.feed.feed([chatOf(ctx, 'c1', messages)]), { fed: 1, turns: 1 });
  const hers = ctx.opened.memory[0];
  assert.deepEqual(names(hers), ['appendTurns']);

  // Three minutes after the unknown voice, with only her own heard since: private again.
  timers.advance(120_000);
  hears(ctx, rina);
  assert.equal(scope.look('voice').private, true);
  assert.equal(memory.remember({ text: 'x', source: 'voice' }).ok, true);
  assert.equal(ctx.service.speakerState().voice.private, true);

  // A different, known voice counts the same.
  hears(ctx, ctx.ownerP);
  hears(ctx, rina);
  assert.equal(memory.remember({ text: 'y', source: 'voice' }).reason, 'not_private');
  // And for the person at the screen too: the Owner, proved, with Rina's voice just heard.
  ctx.state.talking = false;
  proves(ctx, ctx.ownerP, PIN);
  assert.equal(memory.listMemories({}).reason, 'not_private');
  assert.deepEqual(scope.workMemory(), { ok: false, code: 'not_private', message: NOT_PRIVATE });
  assert.deepEqual(owner.memory.calls, []);
});

test('not private: a face that is not theirs in the picture; and the profile that allows it', async (t) => {
  const ctx = people(world(t));
  const { scope, owner, rina, service } = ctx;
  const memory = scope.memory();
  const notes = scope.fileMemory();

  // The Owner, proved, alone: private.
  assert.equal(scope.look('typed').private, true);
  assert.equal(memory.listMemories({}).ok, true);

  // A stranger steps into the picture.
  sees(ctx, UNKNOWN_FACE);
  assert.deepEqual(memory.listMemories({}), { ok: false, enabled: false, reason: 'not_private', message: NOT_PRIVATE, error: NOT_PRIVATE, status: 'NONE', items: [], text: '' });
  assert.equal((await memory.recallHybrid({ query: 'x', kinds: ['memory'] })).reason, 'not_private');
  assert.deepEqual(memory.status(), { ok: true, enabled: false, ready: false, reason: 'not_private', message: NOT_PRIVATE });
  assert.equal(notes.list().reason, 'not_private');
  assert.equal(scope.notesDir('typed'), '');
  assert.deepEqual(scope.workMemory(), { ok: false, code: 'not_private', message: NOT_PRIVATE });
  assert.equal(scope.ownerAtScreen(), false);
  assert.equal(service.speakerState().typed.private, false);
  // Pausing shows nothing of the memory: it needs only to be theirs.
  assert.deepEqual(memory.setPaused(true), { ok: true, paused: true });
  assert.equal(owner.memory.paused, true);

  // The Owner and another known person, or a face that cannot be told apart: the same.
  sees(ctx, ctx.ownerP, rina);
  assert.equal(memory.listMemories({}).reason, 'not_private');
  sees(ctx, ctx.ownerP, { verdict: 'ambiguous', profileId: null });
  assert.equal(memory.listMemories({}).reason, 'not_private');
  // Two faces that both look like the Owner: one of them is somebody else.
  sees(ctx, ctx.ownerP, { verdict: 'candidate', profileId: ctx.ownerP.id });
  assert.equal(memory.listMemories({}).reason, 'not_private');

  // Only their own face in the picture, even a weak look of it: private.
  sees(ctx, { verdict: 'candidate', profileId: ctx.ownerP.id });
  assert.equal(memory.listMemories({}).ok, true);
  sees(ctx, ctx.ownerP);
  assert.equal(memory.listMemories({}).ok, true);
  // Nobody in the picture any more (the camera looked and saw an empty chair).
  sees(ctx);
  assert.equal(memory.listMemories({}).ok, true);

  // The profile allows its memory while others are around.
  sees(ctx, ctx.ownerP, UNKNOWN_FACE);
  assert.equal(memory.listMemories({}).reason, 'not_private');
  assert.equal(service.saveProfile({ id: ctx.ownerP.id, name: 'Owner One', privateWithOthers: true }).ok, true);
  assert.equal(scope.look('typed').others, true);
  assert.equal(scope.look('typed').private, true);
  assert.equal(memory.listMemories({}).ok, true);
  assert.equal(service.speakerState().typed.private, true);
  assert.equal(scope.ownerAtScreen(), true);
  assert.deepEqual(ctx.opened, { memory: [], notes: [] });
});

// ── what else the router decides ─────────────────────────────────────────────

test('follow-up reminders stay the Owner\'s: somebody else is told so and nothing is saved', (t) => {
  const ctx = people(world(t));
  const { scope, owner, rina } = ctx;
  const memory = scope.memory();
  ctx.state.talking = true;

  hears(ctx, rina);
  assert.deepEqual(memory.followUp({ what: 'my exam', source: 'voice', when: 'tomorrow 10:00' }), { ok: false, reason: 'owner_only', message: OWNER_ONLY, error: OWNER_ONLY });
  // By hand at the screen (the meeting page saves follow-ups with source "user"): the same.
  ctx.state.talking = false;
  nobody(ctx);
  proves(ctx, rina, PIN2);
  assert.equal(memory.followUp({ what: 'send the budget', source: 'user' }).reason, 'owner_only');
  assert.deepEqual(ctx.opened.memory, [], 'her store was not opened for it');
  assert.deepEqual(owner.memory.calls, [], 'and it did not land in the Owner\'s');

  // The Owner, later and alone at the screen.
  ctx.timers.advance(181_000);
  nobody(ctx);
  proves(ctx, ctx.ownerP, PIN);
  assert.equal(memory.followUp({ what: 'call the bank', source: 'user' }).ok, true);
  assert.deepEqual(owner.memory.calls, [['followUp', { what: 'call the bank', source: 'user' }]]);
});

test('the Memory page\'s own export needs a proof while the switch is on, as the People page\'s does', (t) => {
  const ctx = people(world(t));
  const { scope, owner, rina } = ctx;
  const memory = scope.memory();
  const file = path.join(ctx.dir, 'page-export.json');

  nobody(ctx);
  sees(ctx, rina);
  assert.equal(memory.listMemories({}).ok, true, 'by face she reads her own');
  assert.deepEqual(memory.exportTo(file), { ok: false, enabled: false, reason: 'prove_first', message: 'Enter your PIN first, then try again.', error: 'Enter your PIN first, then try again.', status: 'NONE', items: [], text: '' });
  assert.equal(fs.existsSync(file), false);
  proves(ctx, rina, PIN2);
  assert.deepEqual(memory.exportTo(file), { ok: true, file });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).memories[0].text, 'person secret');

  nobody(ctx);
  sees(ctx, ctx.ownerP);
  assert.equal(memory.exportTo(file).reason, 'prove_first');
  assert.deepEqual(owner.memory.calls, []);
  proves(ctx, ctx.ownerP, PIN);
  assert.equal(memory.exportTo(file).ok, true);
  assert.deepEqual(names(owner.memory), ['exportTo']);
});

test('a change in the Owner\'s store or in a person\'s is announced to the page once', async (t) => {
  const ctx = people(world(t));
  const { scope, owner, rina } = ctx;
  const memory = scope.memory();
  const notes = scope.fileMemory();
  const heard = [];
  const noted = [];
  memory.on('changed', (info) => heard.push(info));
  notes.on('changed', (info) => noted.push(info));

  owner.memory.emit('changed', { kind: 'memories' });
  owner.notes.emit('changed', { op: 'update' });
  assert.deepEqual(heard, [{ kind: 'memories' }]);
  assert.deepEqual(noted, [{ op: 'update' }]);

  nobody(ctx);
  proves(ctx, rina, PIN2);
  memory.remember({ text: 'x', source: 'user' });
  await notes.save('memories/a.md', 'x');
  ctx.opened.memory[0].emit('changed', { kind: 'turns' });
  ctx.opened.notes[0].emit('changed', { op: 'create' });
  assert.deepEqual(heard, [{ kind: 'memories' }, { kind: 'turns' }]);
  assert.deepEqual(noted, [{ op: 'update' }, { op: 'create' }]);

  // Asked for again and again, the router is wired to the Owner's store only once.
  for (let i = 0; i < 5; i += 1) { scope.memory(); scope.fileMemory(); }
  owner.memory.emit('changed', { kind: 'settings' });
  assert.equal(heard.length, 3);
  assert.equal(owner.memory.listenerCount('changed'), 1);
  assert.equal(owner.notes.listenerCount('changed'), 1);
});

// ── a person's own controls ──────────────────────────────────────────────────

test('counts and the paused state: for the person, the Owner and an Admin; never a word of it', async (t) => {
  const ctx = people(world(t), { consent: ['owner', 'rina', 'admin', 'tom'] });
  const { service, scope, rina, admin, tom } = ctx;

  // Rina has a memory of her own.
  nobody(ctx);
  proves(ctx, rina, PIN2);
  scope.memory().remember({ text: 'My exam is on Friday', source: 'user' });
  await scope.fileMemory().save('memories/exam.md', 'Friday');
  const hers = ctx.opened.memory[0];
  const herNotes = ctx.opened.notes[0];
  hers.counts = { memories: 4, sessions: 2, turns: 11 };
  const info = () => service.memoryInfo({ profileId: rina.id });

  const mine = info();
  assert.deepEqual(mine, { ok: true, info: { profileId: rina.id, ownStore: true, consent: true, kept: true, paused: false, memories: 4, conversations: 2, turns: 11, notes: 1 } });
  for (const value of Object.values(mine.info)) assert.ok(typeof value === 'boolean' || typeof value === 'number' || value === rina.id, 'numbers and yes or no only');
  assert.equal(JSON.stringify(mine).includes('secret'), false);

  // The Owner and an Admin, proved or only seen at the screen: the same numbers.
  for (const [who, pin] of [[ctx.ownerP, PIN], [admin, PIN3]]) {
    nobody(ctx);
    proves(ctx, who, pin);
    assert.deepEqual(info(), mine);
    nobody(ctx);
    sees(ctx, who);
    assert.deepEqual(info(), mine);
  }
  // Somebody else of the family, and nobody: no.
  nobody(ctx);
  proves(ctx, tom, PIN4);
  assert.deepEqual(info(), { ok: false, reason: 'not_yours' });
  nobody(ctx);
  assert.deepEqual(info(), { ok: false, reason: 'not_yours' });
  sees(ctx, rina, ctx.ownerP);
  assert.deepEqual(info(), { ok: false, reason: 'not_yours' }, 'two faces: nobody in particular is at the screen');
  assert.deepEqual(service.memoryInfo({ profileId: 'ffffffffffffffff' }), { ok: false, reason: 'not_found' });
  // Counting asked the stores for their counts and for nothing else.
  assert.deepEqual([...new Set(names(hers).slice(1))], ['status']);
  assert.deepEqual([...new Set(names(herNotes).slice(1))], ['status']);

  // Somebody with nothing kept: zeros, and looking makes no folder.
  nobody(ctx);
  proves(ctx, ctx.ownerP, PIN);
  assert.deepEqual(service.memoryInfo({ profileId: tom.id }), { ok: true, info: { profileId: tom.id, ownStore: true, consent: true, kept: false, paused: false, memories: 0, conversations: 0, turns: 0, notes: 0 } });
  assert.equal(fs.existsSync(personDir(ctx, tom.id)), false);
  assert.equal(ctx.opened.memory.length, 1);
  // The Owner's own: the app's existing memory.
  assert.deepEqual(service.memoryInfo({ profileId: ctx.ownerP.id }).info, { profileId: ctx.ownerP.id, ownStore: false, consent: true, kept: true, paused: false, memories: 3, conversations: 2, turns: 9, notes: 1 });

  // Pause: only the person themself (no proof needed: it shows nothing).
  assert.deepEqual(service.pauseMemory({ profileId: rina.id, paused: true }), { ok: false, reason: 'not_yours' }, 'not the Owner');
  nobody(ctx);
  proves(ctx, admin, PIN3);
  assert.deepEqual(service.pauseMemory({ profileId: rina.id, paused: true }), { ok: false, reason: 'not_yours' }, 'not an Admin');
  assert.equal(hers.paused, false);
  nobody(ctx);
  sees(ctx, rina);
  assert.deepEqual(service.pauseMemory({ profileId: rina.id, paused: true }), { ok: true, paused: true });
  assert.equal(hers.paused, true);
  assert.equal(info().info.paused, true);
  assert.deepEqual(service.pauseMemory({ profileId: rina.id, paused: false }), { ok: true, paused: false });
  assert.deepEqual(
    ctx.audit.filter((entry) => /^memory_(paused|resumed)$/.test(entry.what || '')).map((entry) => [entry.kind, entry.what, entry.profile, entry.by]),
    [['identity_change', 'memory_paused', rina.id, rina.id], ['identity_change', 'memory_resumed', rina.id, rina.id]],
  );

  // With no scope attached the controls answer "unavailable".
  service.attachMemoryScope(null);
  for (const reply of [service.memoryInfo({ profileId: rina.id }), service.mayExportMemory({ profileId: rina.id }), service.pauseMemory({ profileId: rina.id, paused: true }), service.deleteMemory({ profileId: rina.id })]) {
    assert.deepEqual(reply, { ok: false, reason: 'unavailable' });
  }
  assert.deepEqual(await service.exportMemory({ profileId: rina.id }, path.join(ctx.dir, 'x.json')), { ok: false, reason: 'unavailable' });
});

test('export: only the person themself, proved; not the Owner, not an Admin', async (t) => {
  const ctx = people(world(t), { consent: ['owner', 'rina', 'admin', 'tom'] });
  const { service, scope, owner, rina, admin, tom } = ctx;
  nobody(ctx);
  proves(ctx, rina, PIN2);
  scope.memory().remember({ text: 'My exam is on Friday', source: 'user' });
  const hers = ctx.opened.memory[0];
  const file = path.join(ctx.dir, 'export.json');
  const ask = { profileId: rina.id };

  // At the screen by face only: a proof first.
  nobody(ctx);
  sees(ctx, rina);
  assert.deepEqual(service.mayExportMemory(ask), { ok: false, reason: 'prove_first' });
  assert.deepEqual(await service.exportMemory(ask, file), { ok: false, reason: 'prove_first' });
  // The Owner and an Admin, proved: never.
  for (const [who, pin] of [[ctx.ownerP, PIN], [admin, PIN3], [tom, PIN4]]) {
    nobody(ctx);
    proves(ctx, who, pin);
    assert.deepEqual(service.mayExportMemory(ask), { ok: false, reason: 'not_yours' });
    assert.deepEqual(await service.exportMemory(ask, file), { ok: false, reason: 'not_yours' });
  }
  nobody(ctx);
  assert.deepEqual(service.mayExportMemory(ask), { ok: false, reason: 'not_yours' });
  assert.equal(fs.existsSync(file), false);
  assert.equal(names(hers).includes('exportTo'), false);
  assert.equal(names(hers).includes('listMemories'), false);

  // Herself, proved. The file is the one handed in by the main process; a relative one is refused.
  proves(ctx, rina, PIN2);
  assert.deepEqual(service.mayExportMemory(ask), { ok: true });
  assert.deepEqual(await service.exportMemory(ask, 'export.json'), { ok: false, reason: 'bad_file' });
  assert.deepEqual(await service.exportMemory(ask, undefined), { ok: false, reason: 'bad_file' });
  assert.deepEqual(await service.exportMemory(ask, file), { ok: true, file, notes: 1 });
  const written = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(written.memories[0].text, 'person secret');
  assert.deepEqual(written.notes, [{ path: 'memories/a.md', name: 'a', text: 'person note' }]);
  assert.deepEqual(
    ctx.audit.filter((entry) => entry.what === 'memory_exported').map((entry) => [entry.kind, entry.profile, entry.by]),
    [['identity_change', rina.id, rina.id]],
  );
  assert.equal(JSON.stringify(ctx.audit).includes('secret'), false, 'the audit log carries no content');
  assert.equal(JSON.stringify(ctx.audit).includes(file), false, 'and no file path');

  // Somebody with nothing kept has nothing to export; the Owner exports the app's own memory.
  nobody(ctx);
  proves(ctx, tom, PIN4);
  assert.deepEqual(service.mayExportMemory({ profileId: tom.id }), { ok: false, reason: 'nothing_kept' });
  assert.equal(fs.existsSync(personDir(ctx, tom.id)), false);
  nobody(ctx);
  proves(ctx, ctx.ownerP, PIN);
  const own = path.join(ctx.dir, 'owner-export.json');
  assert.equal((await service.exportMemory({ profileId: ctx.ownerP.id }, own)).ok, true);
  assert.equal(JSON.parse(fs.readFileSync(own, 'utf8')).memories[0].text, 'owner secret');
  assert.equal(names(owner.memory).includes('exportTo'), true);
});

test('delete: the person themself or the Owner, proved; an Admin never; the Owner deletes without reading', async (t) => {
  const ctx = people(world(t), { consent: ['owner', 'rina', 'admin', 'tom'] });
  const { service, scope, owner, rina, admin, tom, timers, feed } = ctx;
  const folder = personDir(ctx, rina.id);
  const ask = { profileId: rina.id };

  // Rina has a memory: a filed turn, a saved fact, a note.
  ctx.state.talking = true;
  hears(ctx, rina);
  timers.advance(1000);
  const messages = [spoken(ctx, 'm1', 'My exam is on Friday')];
  timers.advance(3000);
  assert.deepEqual(feed.feed([chatOf(ctx, 'c1', messages)]), { fed: 1, turns: 1 });
  ctx.state.talking = false;
  nobody(ctx);
  proves(ctx, rina, PIN2);
  await scope.fileMemory().save('memories/exam.md', 'Friday');
  const hers = ctx.opened.memory[0];
  const herNotes = ctx.opened.notes[0];
  fs.mkdirSync(path.join(folder, 'memory', 'db'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'memory', 'db', 'memory.db'), 'x');
  assert.equal(fs.existsSync(folder), true);

  // An Admin, somebody else of the family, nobody: no.
  for (const [who, pin] of [[admin, PIN3], [tom, PIN4]]) {
    nobody(ctx);
    proves(ctx, who, pin);
    assert.deepEqual(service.deleteMemory(ask), { ok: false, reason: 'not_yours' });
  }
  nobody(ctx);
  assert.deepEqual(service.deleteMemory(ask), { ok: false, reason: 'not_yours' });
  // Herself or the Owner, at the screen by face only: a proof first.
  for (const who of [rina, ctx.ownerP]) {
    nobody(ctx);
    sees(ctx, who);
    assert.deepEqual(service.deleteMemory(ask), { ok: false, reason: 'prove_first' });
  }
  assert.equal(fs.existsSync(path.join(folder, 'memory', 'db', 'memory.db')), true);
  assert.equal(scope.stats().open, 1);

  // The Owner's own memory is the app's existing one: it is not deleted from here, by anybody.
  nobody(ctx);
  proves(ctx, ctx.ownerP, PIN);
  assert.deepEqual(service.deleteMemory({ profileId: ctx.ownerP.id }), { ok: false, reason: 'owner_memory' });
  assert.deepEqual(service.deleteMemory({ profileId: 'ffffffffffffffff' }), { ok: false, reason: 'not_found' });

  // The Owner, proved, deletes Rina's: her stores are closed and never asked for a word.
  const asked = hers.calls.length;
  const askedNotes = herNotes.calls.length;
  assert.deepEqual(service.deleteMemory(ask), { ok: true, removed: true });
  assert.equal(fs.existsSync(folder), false);
  assert.deepEqual(names(hers).slice(asked), ['shutdown']);
  assert.deepEqual(names(herNotes).slice(askedNotes), ['close']);
  assert.equal(scope.stats().open, 0);
  assert.deepEqual(owner.memory.calls, []);
  assert.deepEqual(
    ctx.audit.filter((entry) => entry.what === 'memory_deleted').map((entry) => [entry.kind, entry.profile, entry.by]),
    [['identity_change', rina.id, ctx.ownerP.id]],
  );
  assert.deepEqual(service.deleteMemory(ask), { ok: true, removed: false }, 'nothing was left to delete');

  // The chat saved again: what she said before the deletion does not come back.
  timers.advance(1000);
  messages.push(answer(ctx, 'm2', 'Good luck.'));
  assert.deepEqual(feed.feed([chatOf(ctx, 'c1', messages)]), { fed: 0, turns: 0 });
  assert.equal(fs.existsSync(folder), false);
  assert.equal(ctx.opened.memory.length, 1);

  // She is still a person with a yes to memory: what she says from now on starts a new, empty one.
  ctx.state.talking = true;
  nobody(ctx);
  hears(ctx, rina);
  timers.advance(1000);
  messages.push(spoken(ctx, 'm3', 'A new start'));
  timers.advance(3000);
  assert.deepEqual(feed.feed([chatOf(ctx, 'c1', messages)]), { fed: 1, turns: 1 });
  assert.equal(ctx.opened.memory.length, 2);
  assert.deepEqual(refs(ctx.opened.memory[1]), ['c1:m3']);

  // And she deletes her own, proved.
  ctx.state.talking = false;
  nobody(ctx);
  proves(ctx, rina, PIN2);
  assert.deepEqual(service.deleteMemory(ask), { ok: true, removed: true });
  assert.equal(fs.existsSync(folder), false);
  assert.equal(names(ctx.opened.memory[1]).at(-1), 'shutdown');
});

test('deleting a profile closes and deletes that person\'s memory folder', async (t) => {
  const ctx = people(world(t));
  const { service, scope, owner, rina, timers, feed } = ctx;
  const folder = personDir(ctx, rina.id);

  ctx.state.talking = true;
  hears(ctx, rina);
  timers.advance(1000);
  const messages = [spoken(ctx, 'm1', 'My exam is on Friday')];
  timers.advance(3000);
  feed.feed([chatOf(ctx, 'c1', messages)]);
  ctx.state.talking = false;
  nobody(ctx);
  proves(ctx, rina, PIN2);
  await scope.fileMemory().save('memories/exam.md', 'Friday');
  const hers = ctx.opened.memory[0];
  const herNotes = ctx.opened.notes[0];
  fs.writeFileSync(path.join(folder, 'memory', 'kept.txt'), 'x');
  assert.equal(scope.stats().open, 1);

  nobody(ctx);
  proves(ctx, ctx.ownerP, PIN);
  assert.equal(service.deleteProfile({ id: rina.id }).ok, true);
  assert.equal(fs.existsSync(folder), false, 'the whole folder of that person is gone');
  assert.equal(names(hers).at(-1), 'shutdown');
  assert.equal(names(herNotes).at(-1), 'close');
  assert.equal(scope.stats().open, 0);
  assert.deepEqual(owner.memory.calls, []);

  // Her old turn, saved again, goes nowhere and brings no folder back.
  timers.advance(1000);
  messages.push(answer(ctx, 'm2', 'Good luck.'));
  assert.deepEqual(feed.feed([chatOf(ctx, 'c1', messages)]), { fed: 0, turns: 0 });
  assert.equal(fs.existsSync(folder), false);
  assert.equal(ctx.opened.memory.length, 1);
  // An id that is not a profile id never reaches the file system.
  assert.equal(scope.removePerson('../../acct1'), false);
  assert.equal(scope.removePerson(''), false);
  assert.equal(fs.existsSync(path.join(ctx.dir, 'identity', 'acct1')), true);
});

test('another account, and quitting: every open store is closed, and nothing of it is kept in mind', async (t) => {
  const ctx = people(world(t));
  const { service, scope, owner, rina, timers, pushes } = ctx;
  nobody(ctx);
  proves(ctx, rina, PIN2);
  scope.memory().remember({ text: 'x', source: 'user' });
  await scope.fileMemory().save('memories/a.md', 'x');
  timers.advance(1000);
  ctx.feed.feed([chatOf(ctx, 'c1', [typed(ctx, 'k1', 'hello')])]);
  const hers = ctx.opened.memory[0];
  const herNotes = ctx.opened.notes[0];
  assert.equal(scope.stats().open, 1);
  assert.ok(scope.stats().typed > 0 && scope.stats().decisions > 0);

  // Somebody else signs in to the app.
  ctx.state.account = 'acct2';
  service.accountChanged();
  assert.equal(names(hers).at(-1), 'shutdown');
  assert.equal(names(herNotes).at(-1), 'close');
  assert.deepEqual(scope.stats(), { open: 0, voice: 0, typed: 0, decisions: 0 });
  assert.deepEqual(pushes.at(-1).voice, { known: false, name: '', language: '', style: '', private: false }, 'the engine is told at once that nobody is known');
  timers.advance(10);
  assert.equal(scope.active(), false, 'People is off in the new account');
  assert.equal(scope.memory(), owner.memory);
  assert.deepEqual(pushes.at(-1), { on: false });
  assert.equal(fs.existsSync(path.join(ctx.dir, 'identity', 'acct1', 'people', rina.id)), true, 'the first account\'s folders are left alone');
  assert.equal(fs.existsSync(path.join(ctx.dir, 'identity', 'acct2', 'people')), false);

  // Quitting.
  const other = people(world(t));
  nobody(other);
  proves(other, other.rina, PIN2);
  other.scope.memory().remember({ text: 'x', source: 'user' });
  const store = other.opened.memory[0];
  const sent = other.pushes.length;
  other.scope.shutdown();
  assert.equal(names(store).at(-1), 'shutdown');
  assert.equal(other.scope.stats().open, 0);
  hears(other, other.ownerP);
  other.scope.refresh('change');
  assert.equal(other.pushes.length, sent, 'after quitting nothing more is sent');
});

test('upkeep: the open stores get their own tick; the Owner\'s keeps its own', async (t) => {
  const ctx = people(world(t));
  nobody(ctx);
  proves(ctx, ctx.rina, PIN2);
  ctx.scope.memory().remember({ text: 'x', source: 'user' });
  await ctx.scope.tick();
  assert.equal(names(ctx.opened.memory[0]).at(-1), 'tick');
  assert.deepEqual(ctx.owner.memory.calls, [], 'the Owner\'s tick is main.js\'s own interval');
});

// ── what the engine is told ──────────────────────────────────────────────────

test('the speaker state: People off is { on: false }, said once', (t) => {
  const ctx = world(t);
  ctx.scope.refresh('change');
  ctx.scope.refresh('change');
  hears(ctx, null);
  assert.deepEqual(ctx.pushes, [{ on: false }]);
  assert.deepEqual(ctx.service.speakerState(), { on: false });
  assert.deepEqual(speakerState(ctx.service), { on: false });
});

test('the speaker state: with the switch off, names and preferences, and memory is open for everyone', (t) => {
  const ctx = people(world(t), { on: false });
  const { service } = ctx;
  const NONE = { known: false, name: '', language: '', style: '', private: true };
  const OWNER = { known: true, name: 'Owner One', language: '', style: '', private: true };

  assert.deepEqual(service.speakerState(), { on: true, voice: OWNER, typed: OWNER }, 'the proven Owner; with no voice heard the proof stands in');
  assert.deepEqual(ctx.pushes.at(-1), service.speakerState());
  nobody(ctx);
  assert.deepEqual(service.speakerState(), { on: true, voice: NONE, typed: NONE });
  // Tom never agreed to a memory. With the switch off that changes nothing: memory is the account's.
  hears(ctx, ctx.tom);
  assert.deepEqual(service.speakerState().voice, { known: true, name: 'Tom', language: '', style: '', private: true });
  hears(ctx, ctx.rina);
  sees(ctx, ctx.rina, UNKNOWN_FACE);
  assert.deepEqual(service.speakerState(), { on: true, voice: { known: true, name: 'Rina', language: 'bn', style: 'short answers', private: true }, typed: NONE });
  hears(ctx, ctx.rina, 'candidate');
  assert.deepEqual(service.speakerState().voice, NONE, 'a "may be" is not a known person');
  // Without a scope attached the service still answers, from the same rule.
  service.attachMemoryScope(null);
  assert.deepEqual(service.speakerState().voice, NONE);
});

test('the speaker state: with the switch on, "private" says whether this person\'s memory may be used now', (t) => {
  const ctx = people(world(t));
  const { service, rina } = ctx;
  const CLOSED = { known: false, name: '', language: '', style: '', private: false };
  const OWNER = { known: true, name: 'Owner One', language: '', style: '', private: true };
  const RINA = { known: true, name: 'Rina', language: 'bn', style: 'short answers', private: true };

  assert.deepEqual(service.speakerState(), { on: true, voice: OWNER, typed: OWNER });
  // Rina speaks: her name (the short one), her language and style. A voice never ends the typed
  // use of a proof (D3): the Owner is still at the screen, now with Rina's voice in the room.
  hears(ctx, rina);
  assert.deepEqual(service.speakerState(), { on: true, voice: RINA, typed: { ...OWNER, private: false } });
  // Known, but never agreed to a memory.
  nobody(ctx);
  hears(ctx, ctx.tom);
  assert.deepEqual(service.speakerState().voice, { known: true, name: 'Tom', language: '', style: '', private: false });
  // Unknown, may-be, cannot-tell: nobody, and no memory.
  for (const arrange of [() => hears(ctx, null), () => hears(ctx, rina, 'candidate'), () => ctx.service.fusion.observeVoice({ verdict: 'ambiguous', profileId: null }), () => nobody(ctx)]) {
    arrange();
    assert.deepEqual(service.speakerState().voice, CLOSED);
  }
  // Rina again, with those other voices only just heard: known, not private.
  hears(ctx, rina);
  assert.deepEqual(service.speakerState().voice, { ...RINA, private: false });
  // Her profile allows it.
  proves(ctx, ctx.ownerP, PIN);
  assert.equal(service.saveProfile({ id: rina.id, name: 'Rina Akter', nickname: 'Rina', role: 'family', language: 'bn', style: 'short answers', privateWithOthers: true }).ok, true);
  assert.deepEqual(service.speakerState().voice, RINA);
  // The Owner at the screen, with her voice in the room: known, not private.
  assert.deepEqual(service.speakerState().typed, { ...OWNER, private: false });
  // No id, no score, nothing else rides along.
  assert.deepEqual(Object.keys(service.speakerState()), ['on', 'voice', 'typed']);
  assert.equal(JSON.stringify(service.speakerState()).includes(rina.id), false);

  // A profile disabled while it is the speaker is nobody at once: her voice is no evidence any
  // more, and a print that still pointed at her would not count. Speaker prints are in use here
  // (D1), so the proof does not stand in for a voice: nobody speaks until someone is heard.
  assert.equal(service.saveProfile({ id: rina.id, name: 'Rina Akter', nickname: 'Rina', role: 'family', enabled: false }).ok, true);
  assert.deepEqual(service.speakerState().voice, CLOSED);
  assert.equal(service.speakerState().typed.name, 'Owner One');
  service.endProof();
  assert.deepEqual(service.speakerState().voice, CLOSED);
  hears(ctx, rina);
  assert.deepEqual(service.speakerState().voice, CLOSED);
});

test('the speaker state: a name is one line of at most 60 characters', () => {
  const clock = { t: 5_000_000 };
  const fusion = createFusion({ now: () => clock.t });
  const profile = { id: 'aaaaaaaaaaaaaaaa', role: 'family', enabled: true, name: 'N'.repeat(200), nickname: '', language: 'en', style: 'calm' };
  const identity = {
    isEnabled: () => true,
    now: () => clock.t,
    fusion,
    store: { meta: { get: () => '0' }, profiles: { get: () => profile }, consents: { granted: () => true } },
  };
  fusion.observeVoice({ verdict: 'recognized', profileId: profile.id });
  assert.equal(speakerState(identity).voice.name, 'N'.repeat(60));
  profile.nickname = 'Li\nla\u0000';
  assert.equal(speakerState(identity).voice.name, 'Li la');
});

test('the speaker state is sent when it changes, also when evidence goes stale by itself', (t) => {
  const ctx = people(world(t));
  const { service, scope, pushes, timers, rina } = ctx;
  const CLOSED = { known: false, name: '', language: '', style: '', private: false };

  const before = pushes.length;
  scope.refresh('change');
  scope.refresh('change');
  assert.equal(pushes.length, before, 'no change, nothing sent');

  service.endProof();
  hears(ctx, rina);
  assert.equal(pushes.length, before + 2);
  assert.equal(pushes.at(-1).voice.name, 'Rina');
  assert.deepEqual(pushes.at(-1), service.speakerState());
  hears(ctx, rina);
  assert.equal(pushes.length, before + 2, 'the same speaker again changes nothing');

  // Half a minute with no voice: the engine is told that nobody is speaking any more.
  timers.advance(DEFAULT_TIMES.settleMs);
  assert.equal(pushes.length, before + 2);
  timers.advance(31_000);
  assert.equal(pushes.length, before + 3);
  assert.deepEqual(pushes.at(-1), { on: true, voice: CLOSED, typed: CLOSED });

  // An unknown voice, then Rina: not private until three minutes have passed since it.
  hears(ctx, null);
  timers.advance(20_000);
  hears(ctx, rina);
  assert.equal(pushes.at(-1).voice.private, false);
  for (let i = 0; i < 9; i += 1) { timers.advance(20_000); hears(ctx, rina); }
  assert.equal(pushes.at(-1).voice.private, true, 'sent by the clock, with nothing new heard but her own voice');

  // People off: { on: false }, once.
  proves(ctx, ctx.ownerP, PIN);
  assert.equal(service.setEnabled({ enabled: false }).ok, true);
  assert.deepEqual(pushes.at(-1), { on: false });
  const off = pushes.length;
  scope.refresh('change');
  hears(ctx, rina);
  assert.equal(pushes.length, off);
});

// ── the voice manager ────────────────────────────────────────────────────────

function managerFor(ctx) {
  const mgr = new VoiceBetaManager({ userDataDir: ctx.dir, memory: ctx.owner.memory });
  const posts = [];
  mgr._request = async (method, route, body) => { posts.push([method, route, body]); return { status: 200, data: { ok: true } }; };
  mgr.setFileMemory(ctx.owner.notes);
  mgr.setMemoryScope(ctx.scope);
  return { mgr, posts };
}

test('the voice manager: the work desk\'s memory tools and notes folder follow the person at the screen', async (t) => {
  const ctx = people(world(t), { on: false });
  const { owner, rina, service } = ctx;
  const { mgr, posts } = managerFor(ctx);
  const ownerDir = `${path.resolve(owner.notes.dir)}${path.sep}`;
  const agent = { tools: [], memory: 'the account\'s memory text', memory_dir: owner.notes.dir, user_name: 'Owner One' };

  // The switch off: as it has always been.
  await mgr._onMemory({ id: 'a1', action: 'remember', args: { text: 'I like tea' } });
  assert.deepEqual(owner.memory.calls.at(-1), ['remember', { text: 'I like tea', source: 'voice', sourceRef: 'remember:work' }]);
  assert.equal(mgr._worldMemoryDir(), ownerDir);
  assert.equal(mgr._agentPayload(agent).memory, 'the account\'s memory text');
  assert.equal(mgr._agentPayload(agent).memory_dir, ownerDir);

  // The switch on, Rina at the screen.
  assert.equal(service.setPersonMemory({ on: true }).ok, true);
  nobody(ctx);
  proves(ctx, rina, PIN2);
  const asked = owner.memory.calls.length;
  await mgr._onMemory({ id: 'a2', action: 'remember', args: { text: 'My exam is on Friday' } });
  const hers = ctx.opened.memory[0];
  assert.deepEqual(hers.calls, [['remember', { text: 'My exam is on Friday', source: 'voice', sourceRef: 'remember:work' }]]);
  assert.deepEqual(posts.at(-1), ['POST', '/memory/result', { id: 'a2', result: { ok: true, message: 'Saved to memory.' } }]);
  await mgr._onMemory({ id: 'a3', action: 'recall', args: { query: 'exam' } });
  assert.deepEqual(posts.at(-1)[2].result, { ok: true, status: 'FOUND', text: 'person secret' });
  await mgr._onMemory({ id: 'a4', action: 'forget', args: { query: 'exam' } });
  assert.deepEqual(names(hers), ['remember', 'recallHybrid', 'forgetByQuery']);
  assert.equal(owner.memory.calls.length, asked, 'the Owner\'s memory was not asked');
  assert.equal(mgr._worldMemoryDir(), `${path.join(personDir(ctx, rina.id), 'memory', 'notes')}${path.sep}`);
  // The rules of the tool itself still apply on her store.
  await mgr._onMemory({ id: 'a5', action: 'remember', args: { text: '   ' } });
  assert.equal(posts.at(-1)[2].result.code, 'empty');
  await mgr._onMemory({ id: 'a6', action: 'listMemories', args: {} });
  assert.equal(posts.at(-1)[2].result.code, 'bad_action');

  // A conversation starts with nobody's memory text and nobody's notes folder: the speaker can change.
  const start = mgr._agentPayload(agent);
  assert.equal(start.memory, '');
  assert.equal('memory_dir' in start, false);
  assert.equal(start.user_name, 'Owner One', 'the rest of the payload is as it was');

  // Nobody at the screen: one sentence, and no store is asked.
  nobody(ctx);
  const before = [owner.memory.calls.length, hers.calls.length];
  await mgr._onMemory({ id: 'a7', action: 'recall', args: { query: 'exam' } });
  assert.deepEqual(posts.at(-1), ['POST', '/memory/result', { id: 'a7', result: { ok: false, code: 'unknown_person', message: AT_SCREEN } }]);
  await mgr._onMemory({ id: 'a8', action: 'remember', args: { text: 'x' } });
  assert.equal(posts.at(-1)[2].result.code, 'unknown_person');
  assert.deepEqual([owner.memory.calls.length, hers.calls.length], before);
  assert.equal(mgr._worldMemoryDir(), '');

  // A scope that fails is "no memory", never the Owner's by default.
  mgr.setMemoryScope({ active: () => true, workMemory: () => { throw new Error('closed'); }, notesDir: () => { throw new Error('closed'); } });
  await mgr._onMemory({ id: 'a9', action: 'recall', args: { query: 'exam' } });
  assert.deepEqual(posts.at(-1)[2].result, { ok: false, code: 'unavailable', message: 'Memory is not available right now.' });
  assert.equal(mgr._worldMemoryDir(), '');
  assert.equal(owner.memory.calls.length, before[0]);

  // "A conversation is open" is what makes the brain's tools the speaker's.
  mgr.setMemoryScope(null);
  assert.equal(mgr.inConversation(), false);
  mgr._session = { id: 's1' };
  assert.equal(mgr.inConversation(), true);
  mgr._session = null;
  mgr._classicLive = { id: 'c1' };
  assert.equal(mgr.inConversation(), true);
});

test('the voice manager: the speaker state is kept, cut to the agreed fields, and sent to the engine', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-vb-speaker-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mgr = new VoiceBetaManager({ userDataDir: dir });
  const sent = [];
  let reply = { status: 200, data: { ok: true, on: true } };
  mgr._request = async (method, route, body) => { sent.push({ method, route, body }); if (reply instanceof Error) throw reply; return reply; };
  const CLOSED = { known: false, name: '', language: '', style: '', private: false };
  const state = {
    on: true,
    voice: { known: true, name: 'Rina', language: 'bn', style: 'short answers', private: true, profileId: 'a1b2c3d4e5f60718', score: 0.93 },
    typed: CLOSED,
    extra: 'dropped',
  };

  // No engine yet: kept for when one starts.
  assert.deepEqual(await mgr.setSpeakerState(state), { ok: false, code: 'engine_stopped' });
  assert.deepEqual(sent, []);
  assert.deepEqual(mgr._speakerState, { on: true, voice: { known: true, name: 'Rina', language: 'bn', style: 'short answers', private: true }, typed: CLOSED });

  mgr.child = { pid: 1 };
  mgr.port = 5999;
  assert.deepEqual(await mgr._pushSpeakerState(), { ok: true });
  assert.deepEqual(sent[0], { method: 'POST', route: '/beta/identity/speaker', body: { on: true, voice: { known: true, name: 'Rina', language: 'bn', style: 'short answers', private: true }, typed: CLOSED } });

  // Only a literal true opens anything; a missing person is an unknown one with memory closed.
  await mgr.setSpeakerState({ on: true, voice: { known: 'yes', name: 'x'.repeat(100), language: 'l'.repeat(40), style: 's'.repeat(400), private: 1 } });
  assert.deepEqual(sent.at(-1).body, { on: true, voice: { known: false, name: 'x'.repeat(60), language: 'l'.repeat(16), style: 's'.repeat(200), private: false }, typed: CLOSED });

  // People off, or anything that is not a state: { on: false }.
  for (const off of [{ on: false, voice: state.voice }, null, 'on', { on: 1, voice: state.voice }]) {
    await mgr.setSpeakerState(off);
    assert.deepEqual(sent.at(-1).body, { on: false });
  }

  // An engine that refuses or cannot be reached is reported, not thrown.
  reply = { status: 400, data: { ok: false, code: 'bad_request' } };
  assert.deepEqual(await mgr.setSpeakerState(state), { ok: false, code: 'bad_request' });
  reply = Object.assign(new Error('gone'), { code: 'engine_unreachable' });
  assert.deepEqual(await mgr.setSpeakerState(state), { ok: false, code: 'engine_unreachable' });

  // A new engine knows nobody: the state is sent again when it becomes ready, as the rules switch is.
  const source = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'services', 'voice-beta-manager.js'), 'utf8');
  const ready = source.slice(source.indexOf("message.event === 'ready'"), source.indexOf("message.event === 'fatal'"));
  assert.match(ready, /if \(this\._speakerState\?\.on\) void this\._pushSpeakerState\(\);/);
});

// ── the page's channels ──────────────────────────────────────────────────────

test('ipc: the five channels are the main window\'s, shape-checked, and an export path never comes from the page', async (t) => {
  const ctx = people(world(t), { on: false });
  const { service, scope, rina } = ctx;
  const mainContents = { id: 'main' };
  const otherContents = { id: 'player' };
  const picker = { asked: [], next: '' };
  registerIdentityHandlers({
    getIdentityService: () => service,
    getMainWindow: () => ({ isDestroyed: () => false, webContents: mainContents }),
    pickSaveFile: async (name) => { picker.asked.push(name); return picker.next; },
  });
  const call = (channel, args, sender = mainContents) => invoke(channel, args, sender);
  const channels = [
    ['identity:set-person-memory', { on: true }],
    ['identity:memory-info', { profileId: rina.id }],
    ['identity:memory-export', { profileId: rina.id }],
    ['identity:memory-pause', { profileId: rina.id, paused: true }],
    ['identity:memory-delete', { profileId: rina.id }],
  ];

  // Another window of the app (the player, the browser): nothing.
  for (const [channel, args] of channels) assert.deepEqual(await call(channel, args, otherContents), { ok: false, reason: 'forbidden' }, channel);
  assert.equal(service.status().personMemory, false);

  // A malformed payload never reaches the service.
  const bad = [
    ['identity:set-person-memory', {}],
    ['identity:set-person-memory', { on: 'yes' }],
    ['identity:set-person-memory', undefined],
    ['identity:set-person-memory', [true]],
    ['identity:memory-info', {}],
    ['identity:memory-info', { profileId: '../../etc' }],
    ['identity:memory-export', { profileId: 'DROP TABLE' }],
    ['identity:memory-export', { profileId: `${rina.id}/../x` }],
    ['identity:memory-pause', { profileId: rina.id }],
    ['identity:memory-pause', { profileId: rina.id, paused: 'no' }],
    ['identity:memory-delete', { profileId: 5 }],
    ['identity:memory-delete', { profileId: 'A1B2C3D4E5F60718' }],
  ];
  for (const [channel, args] of bad) assert.deepEqual(await call(channel, args), { ok: false, reason: 'bad_input' }, `${channel} ${JSON.stringify(args)}`);
  assert.equal(service.status().personMemory, false);

  // The switch, by the proven Owner at the main window.
  const on = await call('identity:set-person-memory', { on: true });
  assert.equal(on.ok, true);
  assert.equal(on.status.personMemory, true);

  // Rina, proved, has a memory.
  nobody(ctx);
  proves(ctx, rina, PIN2);
  scope.memory().remember({ text: 'My exam is on Friday', source: 'user' });
  const info = await call('identity:memory-info', { profileId: rina.id });
  assert.deepEqual([info.ok, info.info.kept, info.info.memories], [true, true, 3]);
  assert.deepEqual(await call('identity:memory-pause', { profileId: rina.id, paused: true }), { ok: true, paused: true });
  assert.equal(ctx.opened.memory[0].paused, true);

  // Export: a path the page sends is not used. No file chosen in the dialog: cancelled.
  const planted = path.join(ctx.dir, 'planted.json');
  assert.deepEqual(await call('identity:memory-export', { profileId: rina.id, path: planted, file: planted, filePath: planted }), { ok: false, reason: 'cancelled' });
  assert.equal(picker.asked.length, 1);
  assert.match(picker.asked[0], /^jarvis-memory-\d{4}-\d{2}-\d{2}\.json$/);
  picker.next = path.join(ctx.dir, 'chosen.json');
  assert.deepEqual(await call('identity:memory-export', { profileId: rina.id, path: planted }), { ok: true, file: picker.next, notes: 1 });
  assert.equal(fs.existsSync(picker.next), true);
  assert.equal(fs.existsSync(planted), false);

  // Somebody who may not export never gets a dialog.
  nobody(ctx);
  proves(ctx, ctx.ownerP, PIN);
  const dialogs = picker.asked.length;
  assert.deepEqual(await call('identity:memory-export', { profileId: rina.id }), { ok: false, reason: 'not_yours' });
  assert.equal(picker.asked.length, dialogs);

  // Delete, by the proven Owner.
  assert.deepEqual(await call('identity:memory-delete', { profileId: rina.id }), { ok: true, removed: true });
  assert.equal(fs.existsSync(personDir(ctx, rina.id)), false);

  // The profile's own choice goes through the same shape check.
  assert.deepEqual(await call('identity:profile-save', { id: rina.id, name: 'Rina Akter', privateWithOthers: 'yes' }), { ok: false, reason: 'bad_input' });
  const saved = await call('identity:profile-save', { id: rina.id, name: 'Rina Akter', nickname: 'Rina', privateWithOthers: true });
  assert.equal(saved.profile.privateWithOthers, true);
});

// ── the profile's own choice, and the pieces under it ────────────────────────

test('schema: version 2 adds the choice, off for everyone already there', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-identity-memory-'));
  const db = new ShimDatabase(path.join(dir, 'x.db'));
  try {
    // A database as version 1 left it, with one person in it.
    db.exec(MIGRATIONS[0].sql);
    db.pragma('user_version = 1');
    db.prepare("insert into profiles (id, name, role, created_at, updated_at) values ('aaaaaaaaaaaaaaaa', 'Before', 'family', 1, 1)").run();
    assert.ok(LATEST >= 2);
    assert.deepEqual(migrate(db), { from: 1, to: LATEST });
    const store = createStore(db, { now: () => 5 });
    assert.equal(store.profiles.get('aaaaaaaaaaaaaaaa').privateWithOthers, false);
    assert.equal(store.profiles.get('aaaaaaaaaaaaaaaa').name, 'Before');

    // A save that does not name the choice leaves it as it is.
    const fresh = store.profiles.insert({ name: 'New', role: 'family', privateWithOthers: true });
    assert.equal(fresh.privateWithOthers, true);
    assert.equal(store.profiles.update(fresh.id, { name: 'New', role: 'family' }).privateWithOthers, true);
    assert.equal(store.profiles.update(fresh.id, { name: 'New', role: 'family', privateWithOthers: false }).privateWithOthers, false);
    assert.equal(store.profiles.insert({ name: 'Plain', role: 'family' }).privateWithOthers, false);
    assert.equal(store.profiles.list().every((p) => typeof p.privateWithOthers === 'boolean'), true);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the profile\'s choice: saved by a proven Owner or Admin, kept when not named, shown to the page, audited', (t) => {
  const ctx = people(world(t), { on: false });
  const { service, rina } = ctx;
  const view = () => service.listProfiles().profiles.find((p) => p.id === rina.id);
  const base = { id: rina.id, name: 'Rina Akter', nickname: 'Rina', role: 'family', language: 'bn', style: 'short answers' };

  assert.equal(view().privateWithOthers, false, 'off until the profile says otherwise');
  assert.equal(service.saveProfile({ ...base, privateWithOthers: true }).profile.privateWithOthers, true);
  assert.equal(service.saveProfile({ ...base, nickname: 'Rin' }).profile.privateWithOthers, true, 'not named: as it was');
  assert.equal(view().privateWithOthers, true);
  assert.equal(service.saveProfile({ ...base, privateWithOthers: 'no' }).profile.privateWithOthers, true, 'only a yes or a no changes it');
  assert.equal(service.saveProfile({ ...base, privateWithOthers: false }).profile.privateWithOthers, false);
  assert.deepEqual(
    ctx.audit.filter((entry) => /^memory_with_others_/.test(entry.what || '')).map((entry) => [entry.kind, entry.what, entry.profile, entry.by]),
    [['identity_change', 'memory_with_others_on', rina.id, ctx.ownerP.id], ['identity_change', 'memory_with_others_off', rina.id, ctx.ownerP.id]],
  );

  nobody(ctx);
  assert.deepEqual(service.saveProfile({ ...base, privateWithOthers: true }), { ok: false, reason: 'prove_first' });
  sees(ctx, rina);
  assert.deepEqual(service.saveProfile({ ...base, privateWithOthers: true }), { ok: false, reason: 'prove_first' });
  // Someone not proven sees only the short rows (CORE-15).
  assert.equal(view().reduced, true);
  assert.equal(view().privateWithOthers, undefined);
  proves(ctx, ctx.ownerP, PIN);
  assert.equal(view().privateWithOthers, false);
});

test('fusion: looking ahead, the moments it changes by itself, who is in the picture, who was heard', () => {
  const clock = { t: 1_000_000 };
  const told = [];
  const f = createFusion({ now: () => clock.t });
  const stop = f.subscribe((kind, detail) => told.push(detail ? `${kind}:${detail}` : kind));
  const start = clock.t;

  f.prove('A', 'pin');
  f.observeFace([{ verdict: 'recognized', profileId: 'A' }, { verdict: 'candidate', profileId: 'B' }, { verdict: 'ambiguous', profileId: 'C' }, { verdict: 'nonsense', profileId: 'D' }]);
  f.observeVoice({ verdict: 'recognized', profileId: 'A' });
  assert.deepEqual(told, ['proof', 'face', 'voice']);
  // The voice and the face go stale, the proof runs out, and then its session ends (D4).
  assert.deepEqual(f.deadlines(), [start + 30_001, start + 45_001, start + 300_000, start + 300_000 + f.times.sessionMs]);
  assert.deepEqual(f.faces(), [
    { verdict: 'recognized', profileId: 'A' },
    { verdict: 'candidate', profileId: 'B' },
    { verdict: 'ambiguous', profileId: null },
    { verdict: 'unknown', profileId: null },
  ]);
  assert.deepEqual(f.faces(start + 45_001), [], 'an old look of the camera is no look');

  // Looking ahead: what the state will be if nothing new is seen or heard. It changes nothing.
  assert.equal(f.snapshot('voice').basis, 'voice');
  // Speaker prints are in use (D1): a stale voice is nobody, the proof does not stand in for it.
  assert.equal(f.snapshot('voice', start + 30_001).basis, 'none', 'the voice is stale then');
  assert.equal(f.snapshot('voice', start + 30_001).state, 'unknown');
  assert.equal(f.snapshot('voice', start + 300_000).state, 'unknown');
  // D4: at the screen the person stays recognised from the proof that ran out.
  assert.equal(f.snapshot('typed', start + 300_000).state, 'recognized');
  assert.equal(f.snapshot('typed', start + 300_000).basis, 'session');
  assert.equal(f.snapshot('typed', start + 300_000 + f.times.sessionMs).state, 'unknown');
  assert.equal(f.snapshot('typed', start - 99_000).state, 'authenticated', 'a past time is read as now');
  assert.equal(f.snapshot('typed').state, 'authenticated', 'the proof was not ended by looking ahead');

  // Who was heard: a verdict and an id, kept for the last minutes, never a print.
  clock.t += 10_000;
  f.observeVoice({ verdict: 'candidate', profileId: 'B' });
  clock.t += 10_000;
  f.observeVoice({ verdict: 'unknown', profileId: 'ignored' });
  assert.deepEqual(f.heard(60_000), [
    { at: start, verdict: 'recognized', profileId: 'A' },
    { at: start + 10_000, verdict: 'candidate', profileId: 'B' },
    { at: start + 20_000, verdict: 'unknown', profileId: null },
  ]);
  assert.deepEqual(f.heard(5000).map((h) => h.verdict), ['unknown']);
  assert.equal(f.lastProofEnd(), '', 'a voice never ends a proof (D1): "may be B" only names nobody');
  assert.equal(f.snapshot('typed').state, 'authenticated');

  // A forgotten person stays "somebody spoke", without their id.
  f.forget('A');
  assert.deepEqual(f.heard(60_000)[0], { at: start, verdict: 'unknown', profileId: null });
  // A lock keeps who was heard (the room is the same room); another account starts clean.
  f.reset('lock-screen');
  assert.equal(f.heard(60_000).length, 3);
  assert.deepEqual(f.deadlines(), []);
  f.reset('account');
  assert.deepEqual(f.heard(60_000), []);
  assert.deepEqual(told.slice(3), ['voice', 'voice', 'forget:A', 'reset:lock-screen', 'reset:account']);

  // A listener that throws does not break the state, and a stopped one hears nothing more.
  f.subscribe(() => { throw new Error('listener'); });
  stop();
  const count = told.length;
  assert.equal(f.observeVoice({ verdict: 'recognized', profileId: 'A' }).state, 'recognized');
  assert.equal(told.length, count);
});

// ── the whole path, and the real stores ──────────────────────────────────────

/** A made-up "person": a direction in space; readings are that direction plus a little noise. */
function person(seed, dim) {
  let s = seed * 9973 + 17;
  const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648 - 0.5; };
  const base = Array.from({ length: dim }, rnd);
  return (noise = 0.05, n = 1) => Array.from({ length: n }, () => base.map((v) => v + rnd() * noise));
}

test('the whole path: the engine\'s speaker print and the camera\'s face reading decide whose memory it is', async (t) => {
  const ctx = people(world(t));
  const { service, scope, owner, rina } = ctx;
  const memory = scope.memory();
  const model = { name: 'm1', version: '1' };
  const voices = { owner: person(1, 192), rina: person(2, 192), stranger: person(9, 192) };
  const faces = { owner: person(11, 128), rina: person(12, 128), stranger: person(19, 128) };
  for (const [profile, name] of [[ctx.ownerP, 'owner'], [rina, 'rina']]) {
    for (const modality of ['voice', 'face']) assert.equal(service.setConsent({ profileId: profile.id, modality, granted: true, textVersion: CONSENT_TEXT_VERSION }).ok, true);
    assert.equal(service.enrollVoice({ profileId: profile.id, templates: voices[name](0.05, 4), model }).ok, true);
    assert.equal(service.enrollFace({ profileId: profile.id, templates: faces[name](0.05, 5) }).ok, true);
  }
  service.endProof();
  ctx.state.talking = true;

  // The voice is Rina's: her store.
  assert.equal(service.observeVoice({ probes: voices.rina(0.05, 1), model }).verdict, 'recognized');
  assert.equal(memory.remember({ text: 'My exam is on Friday', source: 'voice' }).ok, true);
  const hers = ctx.opened.memory[0];
  assert.deepEqual(names(hers), ['remember']);
  // A stranger's voice: nobody's, and Rina is not private for the next minutes.
  assert.equal(service.observeVoice({ probes: voices.stranger(0.05, 1), model }).verdict, 'unknown');
  assert.equal(memory.remember({ text: 'x', source: 'voice' }).message, SPEAKING);
  assert.equal(service.observeVoice({ probes: voices.rina(0.05, 1), model }).verdict, 'recognized');
  assert.equal(memory.remember({ text: 'x', source: 'voice' }).message, NOT_PRIVATE);
  // An unknown stretch heard while Jarvis itself was talking names nobody and does not keep Rina
  // as the speaker (D1). It says nothing about who else is here: her next stretch is private again.
  ctx.timers.advance(181_000);
  assert.equal(service.observeVoice({ probes: voices.rina(0.05, 1), model }).verdict, 'recognized');
  assert.equal(service.observeVoice({ probes: voices.stranger(0.05, 1), model, overJarvis: true }).verdict, 'unknown');
  assert.equal(memory.remember({ text: 'x', source: 'voice' }).message, SPEAKING);
  assert.equal(service.observeVoice({ probes: voices.rina(0.05, 1), model }).verdict, 'recognized');
  assert.equal(memory.remember({ text: 'still hers', source: 'voice' }).ok, true);
  // The Owner's voice: the app's existing memory.
  ctx.timers.advance(181_000);
  assert.equal(service.observeVoice({ probes: voices.owner(0.05, 1), model }).verdict, 'recognized');
  assert.equal(memory.remember({ text: 'I like tea', source: 'voice' }).ok, true);
  assert.deepEqual(names(owner.memory), ['remember']);
  assert.deepEqual(names(hers), ['remember', 'remember']);

  // At the screen: the one face the camera sees.
  ctx.state.talking = false;
  ctx.timers.advance(181_000);
  assert.equal(service.observeFaces({ faces: [faces.rina(0.05, 3)] }).state.state, 'recognized');
  assert.equal(memory.listMemories({}).items[0].text, 'person secret');
  // Looks are at least 2 s apart (service.js LOOK_MIN_GAP_MS).
  ctx.timers.advance(2_000);
  assert.equal(service.observeFaces({ faces: [faces.rina(0.05, 3), faces.stranger(0.05, 3)] }).state.state, 'ambiguous');
  assert.equal(memory.listMemories({}).message, AT_SCREEN);
  ctx.timers.advance(2_000);
  assert.equal(service.observeFaces({ faces: [faces.stranger(0.05, 3)] }).state.state, 'unknown');
  assert.equal(memory.listMemories({}).message, AT_SCREEN);
  ctx.timers.advance(2_000);
  assert.equal(service.observeFaces({ faces: [faces.owner(0.05, 3)] }).state.state, 'recognized');
  assert.equal(memory.listMemories({}).items[0].text, 'owner secret');
  // The camera switched off: old evidence is no evidence.
  service.cameraOff();
  assert.equal(memory.listMemories({}).message, AT_SCREEN);

  // The switch that stops all matching: nobody is recognised, so nobody's memory is used.
  assert.equal(service.setBiometrics({ on: false }).ok, true);
  assert.equal(service.observeVoice({ probes: voices.rina(0.05, 1), model }).reason, 'disabled');
  ctx.state.talking = true;
  assert.equal(memory.remember({ text: 'x', source: 'voice' }).message, SPEAKING);
  assert.equal(ctx.opened.memory.length, 1);
});

test('real stores: a person\'s database and notes are their own files, apart from the Owner\'s, and deleting removes them', async (t) => {
  const { MemoryService } = require('../../electron/services/memory/service');
  const { FileMemoryService } = require('../../electron/services/file-memory/service');
  // The app's database driver is built for Electron; where plain node cannot load it, this case is skipped.
  const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-identity-memory-probe-'));
  const probe = new MemoryService({ baseDir: probeDir, log: () => {} });
  const loads = probe.init().ok === true;
  probe.shutdown();
  fs.rmSync(probeDir, { recursive: true, force: true });
  if (!loads) { t.skip('the memory database driver does not load under plain node here'); return; }

  const log = () => {};
  // The same two constructors main.js hands to the scope.
  const ctx = people(world(t, {
    stores: {
      owner: (dir) => ({
        memory: new MemoryService({ rootDir: path.join(dir, 'memory'), ownerProvider: () => 'acct1', enabled: true, log }),
        notes: new FileMemoryService({ rootDir: path.join(dir, 'Memory'), ownerProvider: () => 'acct1', enabled: true, legacy: {}, log }),
      }),
      memory: (at) => new MemoryService({ baseDir: at, enabled: true, log }),
      notes: (at) => new FileMemoryService({ rootDir: at, ownerProvider: () => 'notes', enabled: true, legacy: {}, log }),
    },
  }));
  const { service, scope, owner, rina } = ctx;
  t.after(() => { try { owner.memory.shutdown(); } catch { /* */ } try { owner.notes.close(); } catch { /* */ } });
  const memory = scope.memory();
  const notes = scope.fileMemory();
  const folder = personDir(ctx, rina.id);

  // The Owner, proved at the screen: the app's own memory.
  const kept = memory.remember({ text: 'The owner drinks green tea in the morning', source: 'user' });
  assert.equal(kept.ok, true, kept.message);
  assert.equal(memory.status().stats.memories, 1);

  // Rina, proved: her own database and her own notes folder.
  nobody(ctx);
  proves(ctx, rina, PIN2);
  assert.equal(memory.status().stats.memories, 0, 'hers starts empty: nothing of the Owner\'s is in it');
  const hers = memory.remember({ text: 'Rina has a chemistry exam on Friday', source: 'user' });
  assert.equal(hers.ok, true, hers.message);
  const saved = await notes.save('/memories/exam.md', 'Chemistry exam on Friday.');
  assert.equal(saved.ok, true, saved.text);
  const found = await memory.recallHybrid({ query: 'exam', kinds: ['memory'] });
  assert.equal(JSON.stringify(found).includes('chemistry'), true);
  assert.equal(JSON.stringify(found).includes('green tea'), false);
  assert.equal(JSON.stringify(await memory.recallHybrid({ query: 'green tea', kinds: ['memory'] })).includes('green tea'), false, 'the Owner\'s fact is not in her memory');
  assert.equal(notes.folder(), path.join(folder, 'memory', 'notes'));
  assert.equal(fs.existsSync(path.join(folder, 'memory', 'db')), true);
  assert.equal(fs.readdirSync(path.join(folder, 'memory', 'db')).some((name) => /\.db$/.test(name)), true);

  // Counts for her; a turn of hers filed by the feed lands in her database.
  ctx.timers.advance(1000);
  assert.deepEqual(ctx.feed.feed([chatOf(ctx, 'c1', [typed(ctx, 'k1', 'When is my chemistry exam?'), answer(ctx, 'k2', 'On Friday.')])]), { fed: 1, turns: 2 });
  const info = service.memoryInfo({ profileId: rina.id }).info;
  assert.deepEqual([info.kept, info.memories, info.conversations, info.turns, info.notes], [true, 1, 1, 2, 1]);

  // Her export: her memory and her notes in one file, and nothing of the Owner's.
  const file = path.join(ctx.dir, 'rina.json');
  const exported = await service.exportMemory({ profileId: rina.id }, file);
  assert.deepEqual(exported, { ok: true, file, notes: 1 });
  const text = fs.readFileSync(file, 'utf8');
  assert.equal(text.includes('chemistry'), true);
  assert.equal(text.includes('Chemistry exam on Friday.'), true);
  assert.equal(text.includes('green tea'), false);

  // The Owner again: their one fact, and nothing of hers.
  nobody(ctx);
  proves(ctx, ctx.ownerP, PIN);
  assert.equal(memory.status().stats.memories, 1);
  assert.equal(JSON.stringify(await memory.recallHybrid({ query: 'exam', kinds: ['memory'] })).includes('chemistry'), false);
  assert.equal(JSON.stringify(memory.listMemories({})).includes('chemistry'), false);
  // The Owner's own export still reads back into a memory (the notes part is left alone by the import).
  const ownFile = path.join(ctx.dir, 'owner.json');
  assert.equal((await service.exportMemory({ profileId: ctx.ownerP.id }, ownFile)).ok, true);
  assert.equal(owner.memory.importFrom(ownFile).ok, true);

  // The Owner deletes hers: files closed, folder gone, at once.
  assert.deepEqual(service.deleteMemory({ profileId: rina.id }), { ok: true, removed: true });
  assert.equal(fs.existsSync(folder), false);
  assert.equal(memory.status().stats.memories, 1, 'the Owner\'s is as it was');
});

test('the work memory of the person speaking: asked by voice it is the speaker\'s store, not the one at the screen (self-awareness)', async (t) => {
  const ctx = people(world(t));
  const { scope, owner, rina } = ctx;
  ctx.state.talking = true;
  hears(ctx, rina);
  const spoken = scope.workMemory('voice');
  assert.equal(spoken.ok, true);
  assert.equal(ctx.opened.memory.length, 1);
  assert.equal(spoken.store, ctx.opened.memory[0], 'the speaker\'s own store');
  assert.notEqual(spoken.store, owner.memory);
  // Nobody proved themselves at the screen: the screen has no memory, and any other word is the screen.
  for (const channel of [undefined, 'typed', 'VOICE', null, 5]) {
    const atScreen = channel === undefined ? scope.workMemory() : scope.workMemory(channel);
    assert.equal(atScreen.ok, false, String(channel));
    assert.ok(['unknown_person', 'not_private'].includes(atScreen.code), `${String(channel)}: ${atScreen.code}`);
    assert.equal('store' in atScreen, false);
  }
  // The Owner proves himself at the screen while Rina is the voice: each channel keeps its own person
  // (or the scope\'s own refusal), never the other one\'s store.
  proves(ctx, ctx.ownerP, PIN);
  const typedNow = scope.workMemory('typed');
  const voiceNow = scope.workMemory('voice');
  if (typedNow.ok) assert.equal(typedNow.store, owner.memory);
  else assert.equal(typedNow.code, 'not_private');
  if (voiceNow.ok) assert.equal(voiceNow.store, ctx.opened.memory[0]);
  else assert.equal(voiceNow.code, 'not_private');
  assert.deepEqual(owner.memory.calls, []);
});
