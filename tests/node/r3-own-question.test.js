'use strict';
// Round 3 security review: what a script in the page (or the engine's own screen hands) could still do with nobody saying yes.
//   R3-SEC-1  the native "Show the key" question could be answered by the engine's screen hands
//   R3-SEC-2  voice-beta:save-config switched asking off (ask → full trust) on the page's word alone
//   R3-SEC-3  connectors:add started a program on this PC on the page's own "confirmLine"
// Run: node --test tests/node/r3-own-question.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const stub = require('./_ipc-electron-stub');

const { createOwnQuestion, handsWereQuiet } = require('../../electron/services/own-question');
const { SYNTH_QUIET_MS } = require('../../electron/services/approval-gesture');

function fakeDialog(response = 0, onAsk = () => {}) {
  const d = { response, asked: [] };
  d.showMessageBox = async (win, options) => { d.asked.push({ win, options }); await onAsk(); return { response: d.response }; };
  return d;
}
const WIN = { isDestroyed: () => false };
const WORDS = { message: 'Do it?', detail: 'It does it.', yes: 'Do it', cancel: 'Cancel' };

// ── the question itself ─────────────────────────────────────────────────────

test('own question: only button 0 is a yes; Cancel is the default and the Esc answer', async () => {
  const dialog = fakeDialog(0);
  const ask = createOwnQuestion({ dialog, getWindow: () => WIN });
  assert.equal(await ask(WORDS), true);
  const o = dialog.asked[0].options;
  assert.equal(dialog.asked[0].win, WIN);
  assert.deepEqual(o.buttons, ['Do it', 'Cancel']);
  assert.equal(o.defaultId, 1);
  assert.equal(o.cancelId, 1);
  assert.equal(o.message, 'Do it?');
  dialog.response = 1;
  assert.equal(await ask(WORDS), false);
});

test('own question: no dialog, no window, a destroyed window, a fault or missing words is a no', async () => {
  assert.equal(await createOwnQuestion({ dialog: null, getWindow: () => WIN })(WORDS), false);
  assert.equal(await createOwnQuestion({ dialog: fakeDialog(0), getWindow: () => null })(WORDS), false);
  assert.equal(await createOwnQuestion({ dialog: fakeDialog(0), getWindow: () => ({ isDestroyed: () => true }) })(WORDS), false);
  assert.equal(await createOwnQuestion({ dialog: { showMessageBox: async () => { throw new Error('gone'); } }, getWindow: () => WIN })(WORDS), false);
  assert.equal(await createOwnQuestion({ dialog: fakeDialog(0), getWindow: () => WIN })({ ...WORDS, yes: '' }), false);
});

test('own question: one at a time; a second one while the first is open is a no', async () => {
  let release;
  const dialog = { showMessageBox: () => new Promise((r) => { release = () => r({ response: 0 }); }) };
  const ask = createOwnQuestion({ dialog, getWindow: () => WIN });
  const first = ask(WORDS);
  assert.equal(await ask(WORDS), false);
  release();
  assert.equal(await first, true);
});

test('own question: a yes while the engine\'s screen hands were making input is a no, and is written down', async () => {
  let t = 1_000_000;
  const now = () => t;
  const risks = [];
  // The dialog stays open for 5 s; the hands last made input 1 s before the answer.
  const dialog = fakeDialog(0, () => { t += 5000; });
  let age = 1000;
  const ask = createOwnQuestion({ dialog, getWindow: () => WIN, syntheticAge: async () => age, record: (f) => risks.push(f), now });
  assert.equal(await ask({ ...WORDS, what: 'test_question' }), false);
  assert.deepEqual(risks, [{ what: 'own_question_during_synthetic_input', about: 'test_question' }]);
  // Quiet from SYNTH_QUIET_MS before the question until the answer: a person's.
  age = 5000 + SYNTH_QUIET_MS;
  assert.equal(await ask(WORDS), true);
  // Just inside the quiet time before the question opened: still refused.
  age = 5000 + SYNTH_QUIET_MS - 1;
  assert.equal(await ask(WORDS), false);
  // No engine, or its hands were never used.
  age = null;
  assert.equal(await ask(WORDS), true);
});

test('own question: an engine that cannot say when its hands last moved refuses the yes', async () => {
  const dialog = fakeDialog(0);
  assert.equal(await createOwnQuestion({ dialog, getWindow: () => WIN, syntheticAge: async () => { throw new Error('no answer'); } })(WORDS), false);
  assert.equal(await createOwnQuestion({ dialog, getWindow: () => WIN, syntheticAge: async () => 'soon' })(WORDS), false);
  assert.equal(await createOwnQuestion({ dialog, getWindow: () => WIN, syntheticAge: async () => -5 })(WORDS), false);
  assert.equal(await handsWereQuiet(null, 0), true);
});

// ── R3-SEC-1: the saved key ─────────────────────────────────────────────────

test('R3-SEC-1: "Show the key" pressed while the screen hands made input shows nothing', async () => {
  const { registerKeyReveal } = require('../../electron/main/ipc/key-reveal-handlers');
  const KEY = 'AIzaFAKEfakeFAKEfakeFAKEfakeFAKEfake012';
  const run = async (age) => {
    const handlers = new Map();
    const dialog = fakeDialog(0);
    registerKeyReveal({
      getVoiceBeta: () => ({ savedKey: () => KEY }), isLocked: () => false, getSecurityLog: () => null, getIdentity: () => null,
      ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) }, clipboard: { readText: async () => '', writeText: async () => {} },
      dialog, getWindow: () => WIN, getLanguage: () => 'en', syntheticAge: async () => age, log: { warn() {} },
    });
    const answer = await handlers.get('keys:show-saved')({ sender: { id: 1 } }, { slot: 'gemini', confirmed: true });
    return { answer, asked: dialog.asked.length };
  };
  const during = await run(300);
  assert.equal(during.asked, 1);
  assert.equal(during.answer.ok, false);
  assert.equal(during.answer.code, 'not_confirmed');
  assert.ok(!JSON.stringify(during.answer).includes(KEY));
  const person = await run(null);
  assert.equal(person.answer.ok, true);
  assert.equal(person.answer.key, KEY);
});

// ── R3-SEC-2: asking switched off ───────────────────────────────────────────

function voiceHandlers({ config, question }) {
  const saved = [];
  const mgr = {
    isAllowed: () => true,
    getConfig: () => ({ ok: true, ...config }),
    saveConfig: async (args) => { saved.push(args); Object.assign(config, args); return { ok: true, ...config }; },
  };
  const asked = [];
  require('../../electron/main/ipc/voice-beta-handlers').registerVoiceBetaHandlers({
    getVoiceBetaManager: () => mgr,
    getOwnQuestion: question === undefined ? undefined : () => (question === null ? null : async (q) => { asked.push(q); return question; }),
    getLanguage: () => 'en',
  });
  return { saved, asked, save: (args) => stub.invoke('voice-beta:save-config', args) };
}

test('R3-SEC-2: ask → full trust is not saved on the page\'s word: without main\'s own question it is refused', async () => {
  for (const question of [undefined, null, false]) {
    const h = voiceHandlers({ config: { approvals: 'ask', askBeforeIrreversible: true }, question });
    const r = await h.save({ approvals: 'full-trust' });
    assert.equal(r.ok, false, String(question));
    assert.equal(r.code, 'not_confirmed');
    assert.ok(r.message);
    assert.deepEqual(h.saved, []);
  }
});

test('R3-SEC-2: a yes in main\'s own question saves it, and the question says what changes', async () => {
  const h = voiceHandlers({ config: { approvals: 'ask', askBeforeIrreversible: true }, question: true });
  const r = await h.save({ approvals: 'full-trust' });
  assert.equal(r.ok, true);
  assert.deepEqual(h.saved, [{ approvals: 'full-trust' }]);
  assert.equal(h.asked.length, 1);
  assert.equal(h.asked[0].what, 'approvals_full_trust');
  assert.match(h.asked[0].message, /without asking/i);
  assert.ok(h.asked[0].yes && h.asked[0].cancel);
});

test('R3-SEC-2: "Ask before irreversible actions" switched off is asked the same way', async () => {
  const no = voiceHandlers({ config: { approvals: 'ask', askBeforeIrreversible: true }, question: false });
  assert.equal((await no.save({ askBeforeIrreversible: false })).code, 'not_confirmed');
  assert.deepEqual(no.saved, []);
  const yes = voiceHandlers({ config: { approvals: 'ask', askBeforeIrreversible: true }, question: true });
  assert.equal((await yes.save({ askBeforeIrreversible: false })).ok, true);
  assert.equal(yes.asked[0].what, 'approvals_irreversible_off');
});

test('R3-SEC-2: asking more, the same mode again, and every other setting need no question', async () => {
  const strict = voiceHandlers({ config: { approvals: 'full-trust', askBeforeIrreversible: false }, question: false });
  assert.equal((await strict.save({ approvals: 'ask' })).ok, true);
  assert.equal((await strict.save({ askBeforeIrreversible: true })).ok, true);
  assert.equal((await strict.save({ captions: true })).ok, true);
  assert.equal(strict.asked.length, 0);
  const same = voiceHandlers({ config: { approvals: 'full-trust', askBeforeIrreversible: false }, question: false });
  assert.equal((await same.save({ approvals: 'full-trust' })).ok, true);
  assert.equal((await same.save({ askBeforeIrreversible: false })).ok, true);
  assert.equal(same.asked.length, 0);
});

test('R3-SEC-2: the question is in Bangla when the interface is', async () => {
  const saved = [];
  const asked = [];
  const mgr = { isAllowed: () => true, getConfig: () => ({ ok: true, approvals: 'ask' }), saveConfig: async (a) => { saved.push(a); return { ok: true }; } };
  require('../../electron/main/ipc/voice-beta-handlers').registerVoiceBetaHandlers({ getVoiceBetaManager: () => mgr, getOwnQuestion: () => async (q) => { asked.push(q); return false; }, getLanguage: () => 'bn' });
  const r = await stub.invoke('voice-beta:save-config', { approvals: 'full-trust' });
  assert.equal(r.code, 'not_confirmed');
  assert.match(asked[0].message, /[\u0980-\u09FF]/);
  assert.match(r.message, /[\u0980-\u09FF]/);
});

// ── R3-SEC-3: a program added as a connector ────────────────────────────────

function connectorHandlers({ question }) {
  const { registerConnectors } = require('../../electron/main/ipc/connectors-handlers');
  const handlers = new Map();
  const added = [];
  const asked = [];
  const service = {
    preview: (d) => (d.kind === 'local' ? { ok: true, kind: 'local', commandLine: [d.command, ...(d.args || [])].join(' '), resolved: 'C:\\tools\\npx.cmd', found: true } : { ok: true, kind: 'remote', url: d.url }),
    add: async (d, o) => { added.push([d, o]); return { ok: true, connector: { id: 'abc123' } }; },
    list: () => ({ ok: true, connectors: [] }), busyNow: () => [], shutdown() {},
  };
  registerConnectors({
    userDataDir: '', keyStore: null, isLocked: () => false, ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) }, service, log: { warn() {} },
    ...(question === undefined ? {} : { ownQuestion: question === null ? null : async (q) => { asked.push(q); return question; } }),
    getLanguage: () => 'en',
  });
  return { added, asked, add: (args) => handlers.get('connectors:add')({ sender: { id: 1 } }, args) };
}
const LOCAL = { kind: 'local', name: 'files', command: 'npx', args: ['-y', 'some-server'] };

test('R3-SEC-3: a program is not added (and so not started) on the page\'s own confirm line', async () => {
  for (const question of [undefined, null, false]) {
    const h = connectorHandlers({ question });
    const r = await h.add({ draft: LOCAL, confirmLine: 'npx -y some-server' });
    assert.equal(r.ok, false, String(question));
    assert.equal(r.code, 'not_confirmed');
    assert.deepEqual(h.added, []);
  }
});

test('R3-SEC-3: main asks with the exact command line and where the program is; a yes adds it', async () => {
  const h = connectorHandlers({ question: true });
  const r = await h.add({ draft: LOCAL, confirmLine: 'npx -y some-server' });
  assert.equal(r.ok, true);
  assert.equal(h.added.length, 1);
  assert.equal(h.added[0][1].confirmLine, 'npx -y some-server');
  assert.equal(h.asked.length, 1);
  assert.equal(h.asked[0].what, 'connector_program');
  assert.ok(h.asked[0].detail.includes('npx -y some-server'));
  assert.ok(h.asked[0].detail.includes('C:\\tools\\npx.cmd'));
});

test('R3-SEC-3: a command line too long to show whole is refused, never asked about in part', async () => {
  const h = connectorHandlers({ question: true });
  const r = await h.add({ draft: { ...LOCAL, args: ['-y', 'x'.repeat(1900), 'y'.repeat(1900)] }, confirmLine: 'anything' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'too_long_to_confirm');
  assert.equal(h.asked.length, 0);
  assert.deepEqual(h.added, []);
});

test('R3-SEC-3: a command the service refuses is answered as before, with no question', async () => {
  const { registerConnectors } = require('../../electron/main/ipc/connectors-handlers');
  const handlers = new Map();
  const asked = [];
  const service = { preview: () => ({ ok: false, code: 'refused', message: 'no' }), add: async () => { throw new Error('must not run'); }, list: () => ({}), busyNow: () => [], shutdown() {} };
  registerConnectors({ userDataDir: '', keyStore: null, isLocked: () => false, ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) }, service, log: { warn() {} }, ownQuestion: async (q) => { asked.push(q); return true; } });
  const r = await handlers.get('connectors:add')({}, { draft: LOCAL, confirmLine: 'npx -y some-server' });
  assert.equal(r.code, 'refused');
  assert.equal(asked.length, 0);
});

test('R3-SEC-3: a remote server starts nothing on this PC and is added as before', async () => {
  const h = connectorHandlers({ question: false });
  const r = await h.add({ draft: { kind: 'remote', name: 'x', url: 'https://mcp.example.test/' } });
  assert.equal(r.ok, true);
  assert.equal(h.asked.length, 0);
  assert.equal(h.added.length, 1);
});

// ── R3-SEC-5: a connector's permission choice is not loosened on the page's word ──────────────
// 'ask' = every tool asks; 'reads' = tools that only read run without a question; 'all' = every tool does.
// A script in the page could add a remote server (any URL) as 'all', or switch an added one to 'all'.

function policyHandlers({ question, current = 'ask' }) {
  const { registerConnectors } = require('../../electron/main/ipc/connectors-handlers');
  const handlers = new Map();
  const added = [];
  const sets = [];
  const asked = [];
  const service = {
    preview: (d) => (d.kind === 'local' ? { ok: true, kind: 'local', commandLine: [d.command, ...(d.args || [])].join(' '), resolved: 'C:\\tools\\npx.cmd', found: true } : { ok: true, kind: 'remote', url: d.url }),
    add: async (d, o) => { added.push([d, o]); return { ok: true, connector: { id: 'abc123' } }; },
    set: (id, patch) => { sets.push([id, patch]); return { ok: true, connector: { id, ...patch } }; },
    list: () => ({ ok: true, connectors: [{ id: 'abc123', name: 'Notes server', kind: 'remote', url: 'https://mcp.example.test/', policy: current }] }),
    busyNow: () => [], shutdown() {},
  };
  registerConnectors({
    userDataDir: '', keyStore: null, isLocked: () => false, ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) }, service, log: { warn() {} },
    ...(question === undefined ? {} : { ownQuestion: async (q) => { asked.push(q); return question; } }),
    getLanguage: () => 'en',
  });
  const call = (ch) => (args) => handlers.get(ch)({ sender: { id: 1 } }, args);
  return { added, sets, asked, add: call('connectors:add'), set: call('connectors:set') };
}

test('R3-SEC-5: a remote server is not added as "run without asking" on the page\'s word', async () => {
  for (const policy of ['reads', 'all']) {
    for (const question of [undefined, false]) {
      const h = policyHandlers({ question });
      const r = await h.add({ draft: { kind: 'remote', name: 'x', url: 'https://mcp.example.test/', policy } });
      assert.equal(r.ok, false, `${policy} ${question}`);
      assert.equal(r.code, 'not_confirmed');
      assert.deepEqual(h.added, []);
    }
  }
  const yes = policyHandlers({ question: true });
  const r = await yes.add({ draft: { kind: 'remote', name: 'x', url: 'https://mcp.example.test/', policy: 'all' } });
  assert.equal(r.ok, true);
  assert.equal(yes.asked.length, 1);
  assert.equal(yes.asked[0].what, 'connector_policy');
  assert.ok(yes.asked[0].detail.includes('https://mcp.example.test/'), 'the question names the server');
  assert.match(yes.asked[0].message, /without asking/i);
});

test('R3-SEC-5: a program added as "run without asking" is one question that says both', async () => {
  const h = policyHandlers({ question: true });
  const r = await h.add({ draft: { ...LOCAL, policy: 'all' }, confirmLine: 'npx -y some-server' });
  assert.equal(r.ok, true);
  assert.equal(h.asked.length, 1);
  assert.equal(h.asked[0].what, 'connector_program');
  assert.ok(h.asked[0].detail.includes('npx -y some-server'));
  assert.match(h.asked[0].detail, /without asking/i);
});

test('R3-SEC-5: switching an added connector to a looser choice needs main\'s own question', async () => {
  for (const [current, policy] of [['ask', 'reads'], ['ask', 'all'], ['reads', 'all']]) {
    for (const question of [undefined, false]) {
      const h = policyHandlers({ question, current });
      const r = await h.set({ id: 'abc123', policy });
      assert.equal(r.ok, false, `${current} -> ${policy} ${question}`);
      assert.equal(r.code, 'not_confirmed');
      assert.deepEqual(h.sets, []);
    }
    const yes = policyHandlers({ question: true, current });
    const r = await yes.set({ id: 'abc123', policy });
    assert.equal(r.ok, true);
    assert.deepEqual(yes.sets, [['abc123', { policy }]]);
    assert.equal(yes.asked[0].what, 'connector_policy');
    assert.ok(yes.asked[0].detail.includes('Notes server'));
  }
});

test('R3-SEC-5: a stricter or equal choice, a rename and on / off ask nothing', async () => {
  for (const [current, patch] of [['all', { policy: 'reads' }], ['all', { policy: 'ask' }], ['reads', { policy: 'reads' }], ['ask', { enabled: false }], ['ask', { name: 'New name' }]]) {
    const h = policyHandlers({ question: false, current });
    const r = await h.set({ id: 'abc123', ...patch });
    assert.equal(r.ok, true, JSON.stringify(patch));
    assert.equal(h.asked.length, 0);
    assert.equal(h.sets.length, 1);
  }
});

test('R3-SEC-5: a connector that is not in the list is answered by the service, with no question', async () => {
  const h = policyHandlers({ question: false });
  await h.set({ id: 'ffffff', policy: 'all' });
  assert.equal(h.asked.length, 0);
  assert.equal(h.sets.length, 1, 'the service says not_found itself');
});

test('R3-SEC-3: variables set for the program are named in the question (they can change what it runs)', async () => {
  const { registerConnectors } = require('../../electron/main/ipc/connectors-handlers');
  const handlers = new Map();
  const asked = [];
  const service = {
    preview: (d) => ({ ok: true, kind: 'local', commandLine: 'npx -y some-server', resolved: 'C:\\tools\\npx.cmd', found: true, envNames: d.env.map((e) => e.name) }),
    add: async () => ({ ok: true, connector: { id: 'abc123' } }), list: () => ({ ok: true, connectors: [] }), busyNow: () => [], shutdown() {},
  };
  registerConnectors({ userDataDir: '', keyStore: null, isLocked: () => false, ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) }, service, log: { warn() {} }, ownQuestion: async (q) => { asked.push(q); return true; }, getLanguage: () => 'en' });
  await handlers.get('connectors:add')({ sender: { id: 1 } }, { draft: { ...LOCAL, env: [{ name: 'NODE_OPTIONS', value: '--require x', secret: true }, { name: 'FAKE_KEY', value: 'fake' }] }, confirmLine: 'npx -y some-server' });
  assert.equal(asked.length, 1);
  assert.match(asked[0].detail, /NODE_OPTIONS, FAKE_KEY/);
});

// ── main.js hands the question to all three ─────────────────────────────────

test('main.js gives its own question to the key reveal, the approvals setting and the connectors', () => {
  const main = fs.readFileSync(path.join(__dirname, '../../electron/main.js'), 'utf8');
  assert.match(main, /createOwnQuestion\(\{/);
  assert.match(main, /ipcIndex\.setOwnQuestion\(ownQuestion\)/);
  assert.match(main, /registerConnectors\(\{[\s\S]{0,400}ownQuestion,/);
  assert.match(main, /registerKeyReveal\(\{[^\n]*syntheticAge:/);
  void os;
});
