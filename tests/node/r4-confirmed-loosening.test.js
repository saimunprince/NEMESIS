'use strict';
// Round 4, the check of the real app (evidence 62-security-log-summary.txt): the security log held
// every REFUSED loosening (approvals_full_trust_not_confirmed …) and nothing for the one that was
// confirmed. A reader of the log could see that full trust had been asked for and turned down three
// times, and not that it was then switched on. A confirmed loosening is written down too: asking
// switched off (full trust, "ask before irreversible actions" off), a program added as a connector,
// a connector allowed to run without asking. Only what was confirmed and done; no names, command
// lines or addresses.
// Run: node --test tests/node/r4-confirmed-loosening.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const stub = require('./_ipc-electron-stub');
const securityLog = require('../../electron/services/security-log');

/** A security log of this test's own, in its own folder; what it holds as { area, what, … } rows. */
function ownLog(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-r4-seclog-'));
  securityLog.createSecurityLog({ dir, asDefault: true });
  t.after(() => { securityLog.resetDefaultLog(); fs.rmSync(dir, { recursive: true, force: true }); });
  return () => fs.readdirSync(dir).flatMap((name) => fs.readFileSync(path.join(dir, name), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)))
    .filter((row) => row.kind === 'risky_action').map(({ area, what, policy }) => ({ area, what, ...(policy ? { policy } : {}) }));
}

function voiceHandlers({ config, question, saveOk = true }) {
  const mgr = {
    isAllowed: () => true,
    getConfig: () => ({ ok: true, ...config }),
    saveConfig: async (args) => { if (!saveOk) return { ok: false, code: 'save_failed' }; Object.assign(config, args); return { ok: true, ...config }; },
  };
  require('../../electron/main/ipc/voice-beta-handlers').registerVoiceBetaHandlers({ getVoiceBetaManager: () => mgr, getOwnQuestion: () => async () => question, getLanguage: () => 'en' });
  return (args) => stub.invoke('voice-beta:save-config', args);
}

test('a confirmed switch to full trust is written to the security log, like a refused one', async (t) => {
  const rows = ownLog(t);
  const refused = await voiceHandlers({ config: { approvals: 'ask', askBeforeIrreversible: true }, question: false })({ approvals: 'full-trust' });
  assert.equal(refused.ok, false);
  const saved = await voiceHandlers({ config: { approvals: 'ask', askBeforeIrreversible: true }, question: true })({ approvals: 'full-trust' });
  assert.equal(saved.ok, true);
  assert.deepEqual(rows(), [
    { area: 'approval', what: 'approvals_full_trust_not_confirmed' },
    { area: 'approval', what: 'approvals_full_trust_confirmed' },
  ]);
});

test('"ask before irreversible actions" switched off with a yes is written down', async (t) => {
  const rows = ownLog(t);
  const saved = await voiceHandlers({ config: { approvals: 'ask', askBeforeIrreversible: true }, question: true })({ askBeforeIrreversible: false });
  assert.equal(saved.ok, true);
  assert.deepEqual(rows(), [{ area: 'approval', what: 'approvals_irreversible_off_confirmed' }]);
});

test('a yes whose save then failed is not written as a loosening, and a save that loosens nothing writes nothing', async (t) => {
  const rows = ownLog(t);
  const failed = await voiceHandlers({ config: { approvals: 'ask', askBeforeIrreversible: true }, question: true, saveOk: false })({ approvals: 'full-trust' });
  assert.equal(failed.ok, false);
  const same = voiceHandlers({ config: { approvals: 'full-trust', askBeforeIrreversible: true }, question: true });
  assert.equal((await same({ approvals: 'full-trust' })).ok, true);
  assert.equal((await same({ approvals: 'ask' })).ok, true);
  assert.deepEqual(rows(), []);
});

function connectorHandlers({ question, current = 'ask', addOk = true }) {
  const { registerConnectors } = require('../../electron/main/ipc/connectors-handlers');
  const handlers = new Map();
  const service = {
    preview: (d) => (d.kind === 'local' ? { ok: true, kind: 'local', commandLine: [d.command, ...(d.args || [])].join(' '), resolved: '/usr/bin/npx', found: true } : { ok: true, kind: 'remote', url: d.url }),
    add: async () => (addOk ? { ok: true, connector: { id: 'abc123' } } : { ok: false, code: 'refused' }),
    set: (id, patch) => ({ ok: true, connector: { id, ...patch } }),
    list: () => ({ ok: true, connectors: [{ id: 'abc123', name: 'Secret notes server', kind: 'remote', url: 'https://mcp.example.test/private', policy: current }] }),
    busyNow: () => [], shutdown() {},
  };
  registerConnectors({ userDataDir: '', keyStore: null, isLocked: () => false, ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) }, service, log: { warn() {} }, ownQuestion: async () => question, getLanguage: () => 'en' });
  const call = (ch) => (args) => handlers.get(ch)({ sender: { id: 1 } }, args);
  return { add: call('connectors:add'), set: call('connectors:set') };
}
const LOCAL = { kind: 'local', name: 'my private files', command: 'npx', args: ['-y', 'some-server', '--token=hunter2word'] };

test('a program confirmed and added as a connector is written down, with no name or command line', async (t) => {
  const rows = ownLog(t);
  assert.equal((await connectorHandlers({ question: false }).add({ draft: LOCAL })).ok, false);
  assert.equal((await connectorHandlers({ question: true }).add({ draft: LOCAL })).ok, true);
  assert.equal((await connectorHandlers({ question: true }).add({ draft: { ...LOCAL, policy: 'all' } })).ok, true);
  assert.deepEqual(rows(), [
    { area: 'connector', what: 'program_not_confirmed' },
    { area: 'connector', what: 'program_confirmed' },
    { area: 'connector', what: 'program_confirmed', policy: 'all' },
  ]);
});

test('a connector confirmed to run without asking is written down: when added, and when switched', async (t) => {
  const rows = ownLog(t);
  const yes = connectorHandlers({ question: true });
  assert.equal((await yes.add({ draft: { kind: 'remote', name: 'Secret notes server', url: 'https://mcp.example.test/private', policy: 'reads' } })).ok, true);
  assert.equal((await yes.set({ id: 'abc123', policy: 'all' })).ok, true);
  assert.equal((await connectorHandlers({ question: false }).set({ id: 'abc123', policy: 'all' })).ok, false);
  assert.deepEqual(rows(), [
    { area: 'connector', what: 'policy_confirmed', policy: 'reads' },
    { area: 'connector', what: 'policy_confirmed', policy: 'all' },
    { area: 'connector', what: 'policy_not_confirmed' },
  ]);
});

test('nothing is written for what needed no question, or for a confirmed add the service then refused', async (t) => {
  const rows = ownLog(t);
  const yes = connectorHandlers({ question: true, current: 'all' });
  assert.equal((await yes.add({ draft: { kind: 'remote', name: 'x', url: 'https://mcp.example.test/' } })).ok, true);
  assert.equal((await yes.set({ id: 'abc123', policy: 'reads' })).ok, true);      // stricter
  assert.equal((await yes.set({ id: 'abc123', enabled: false })).ok, true);
  assert.equal((await connectorHandlers({ question: true, addOk: false }).add({ draft: LOCAL })).ok, false);
  assert.deepEqual(rows(), []);
});

test('the log lines carry nothing private', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-r4-seclog-'));
  securityLog.createSecurityLog({ dir, asDefault: true });
  t.after(() => { securityLog.resetDefaultLog(); fs.rmSync(dir, { recursive: true, force: true }); });
  const yes = connectorHandlers({ question: true });
  await yes.add({ draft: { ...LOCAL, policy: 'all' } });
  await yes.set({ id: 'abc123', policy: 'all' });
  const text = fs.readdirSync(dir).map((name) => fs.readFileSync(path.join(dir, name), 'utf8')).join('\n');
  assert.ok(text.includes('program_confirmed') && text.includes('policy_confirmed'));
  for (const word of ['hunter2word', 'some-server', 'npx', 'private', 'Secret', 'mcp.example.test', 'abc123']) assert.ok(!text.includes(word), word);
});
