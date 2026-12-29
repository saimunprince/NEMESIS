// QA-SEC-06 (23 Dec 2026): with People enforced, mail, connectors, the chat list and settings changes ask
// People's rules (`personal_accounts`), in the IPC sender gate (main.js). Owner and Admin are allowed;
// a guest and any other role without the person's own permission are refused. People off: nothing changes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const rules = require('../../electron/services/identity/channel-rules');
const roles = require('../../electron/services/identity/roles');

/** A stand-in IdentityService whose typed actor has `role` (proven or not), answering by roles.js. */
function service(role, { mode = 'enforce', proven = false, overrides = {} } = {}) {
  const asked = [];
  return {
    asked,
    answerTool: (q) => {
      asked.push(q);
      if (mode === 'off') return { effect: 'allow', mode: 'log', reason: 'identity_off', who: '' };
      const effect = proven ? roles.provenEffect(role, q.action, overrides) : roles.effectFor(role, q.action, overrides);
      return { effect, mode, reason: effect === 'deny' ? (role === 'guest' ? 'not_recognized' : 'role_denies') : 'ok', who: role };
    },
  };
}

const COVERED = [
  'mail-calendar:read', 'mail-calendar:search', 'mail-calendar:send', 'mail-calendar:status', 'mail-calendar:connect',
  'connectors:list', 'connectors:add', 'connectors:set', 'connectors:remove',
  'load-chats', 'save-chats', 'chats:delete', 'chats:rename',
  'voice-beta:save-config', 'local-only:set', 'web-safety:set', 'user-blocked:set', 'assistant-name:set',
];
const OPEN = ['voice-beta:get-config', 'local-only:get', 'web-safety:get', 'language:set', 'app-config:get', 'voice-beta:start', 'load-user-profile'];

test('the covered channels ask personal_accounts; reads the app needs to run ask nothing', () => {
  for (const channel of COVERED) assert.equal(rules.actionFor(channel), 'personal_accounts', channel);
  for (const channel of OPEN) assert.equal(rules.actionFor(channel), '', channel);
  assert.equal(rules.actionFor(undefined), '');
  // A later channel under a covered prefix is covered too.
  assert.equal(rules.actionFor('mail-calendar:something-new'), 'personal_accounts');
});

test('a guest is refused (prove first), and so are Trusted, Family and Custom', () => {
  const guest = rules.check('mail-calendar:read', service('guest'));
  assert.equal(guest.ok, false);
  assert.equal(guest.success, false);
  assert.equal(guest.code, 'prove_first');
  assert.ok(guest.message && guest.error);
  for (const role of ['trusted', 'family', 'custom']) {
    for (const channel of ['load-chats', 'connectors:add', 'voice-beta:save-config', 'mail-calendar:send']) {
      const answer = rules.check(channel, service(role, { proven: true }));
      assert.equal(answer && answer.code, 'not_allowed', `${role} ${channel}`);
    }
  }
});

test('Owner and Admin are unchanged: allowed, proven or not', () => {
  for (const role of ['owner', 'admin']) {
    for (const proven of [false, true]) {
      for (const channel of COVERED) assert.equal(rules.check(channel, service(role, { proven })), null, `${role} ${channel}`);
    }
  }
});

test('a Custom person with their own permission may; a guest override is never read', () => {
  assert.equal(rules.check('load-chats', service('custom', { proven: true, overrides: { personal_accounts: 'allow' } })), null);
  assert.notEqual(rules.check('load-chats', service('guest', { overrides: { personal_accounts: 'allow' } })), null);
});

test('People off or in the log stage, or no service: nothing is blocked', () => {
  assert.equal(rules.check('mail-calendar:read', service('guest', { mode: 'off' })), null);
  assert.equal(rules.check('mail-calendar:read', service('guest', { mode: 'log' })), null);
  assert.equal(rules.check('mail-calendar:read', () => null), null);
  assert.equal(rules.check('voice-beta:get-config', service('guest')), null);
});

test('the IPC sender gate in main.js asks the rules before any handler runs', async () => {
  // The wrapping moved to services/ipc-sender-gate.js (N8, 29 Dec 2026); main.js hands it People's rules.
  const src = fs.readFileSync(path.join(__dirname, '../../electron/main.js'), 'utf8');
  const install = src.slice(src.indexOf("require('./services/ipc-sender-gate').installSenderGate("), src.indexOf('// ─── identity, paths, flags'));
  assert.match(install, /rules: \[peopleRefusal\]/);
  assert.match(src, /require\('\.\/services\/identity\/channel-rules'\)\.check\(channel/);
  // And the gate itself: a rule's refusal is the answer, the handler never runs.
  const { installSenderGate } = require('../../electron/services/ipc-sender-gate');
  const handlers = new Map(); const ran = [];
  const ipcMain = { handle: (c, fn) => handlers.set(c, fn), on: () => {} };
  installSenderGate({ ipcMain, trusted: () => true, rules: [(channel) => (channel === 'mail-calendar:read' ? { ok: false, code: 'not_allowed' } : null)] });
  ipcMain.handle('mail-calendar:read', () => { ran.push('mail'); return { ok: true }; });
  ipcMain.handle('weather:get', () => { ran.push('weather'); return { ok: true }; });
  assert.deepEqual(await handlers.get('mail-calendar:read')({}), { ok: false, code: 'not_allowed' });
  assert.deepEqual(await handlers.get('weather:get')({}), { ok: true });
  assert.deepEqual(ran, ['weather']);
});

// ── with the real People service ────────────────────────────────────────────

test('real service: off lets all through; enforced, the proven Owner opens mail, nobody known is told to prove first; roleOf', (t) => {
  const os = require('os');
  const { ShimDatabase } = require('./_memory-sqlite-shim');
  const { IdentityService } = require('../../electron/services/identity/service');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-secdo6-'));
  const files = new Map();
  const svc = new IdentityService({
    rootDir: dir,
    ownerProvider: () => 'acct1',
    loadDriver: () => ShimDatabase,
    keyStore: { readObject: (f) => (files.has(f) ? JSON.parse(files.get(f)) : null), writeObject: (f, d) => { files.set(f, JSON.stringify(d)); } },
    isProtected: () => true,
    audit: () => {},
    send: () => {},
    log: { warn() {} },
  });
  t.after(() => { try { svc.close(); } catch { /* closed */ } fs.rmSync(dir, { recursive: true, force: true }); });
  assert.equal(rules.check('mail-calendar:read', svc), null);
  assert.equal(svc.roleOf('anyone'), '');
  assert.equal(svc.setEnabled({ enabled: true, ownerName: 'Owner', pin: '482915' }).ok, true);
  const owner = svc.listProfiles().profiles[0];
  assert.equal(svc.roleOf(owner.id), 'owner');
  assert.equal(svc.setPolicyMode({ mode: 'enforce' }).ok, true);
  assert.equal(rules.check('mail-calendar:read', svc), null);
  assert.equal(rules.check('load-chats', svc), null);
  svc.endProof();
  const refused = rules.check('load-chats', svc);
  assert.equal(refused && refused.code, 'prove_first');
  assert.equal(rules.check('voice-beta:get-config', svc), null);
});

// Production readiness 5A (26 Dec 2026): Chrome control's allowlist and pairing were half covered: a guest
// could not remove a site or switch it off, yet could add a site (widen what the assistant may drive) or pair
// an extension. Every change to Chrome control now asks the same rule; status and stop stay open.
test('every Chrome control change asks personal_accounts; status and stop stay open', () => {
  for (const channel of ['chrome:set', 'chrome:remove-site', 'chrome:add-site', 'chrome:pair', 'chrome:unpair']) {
    assert.equal(rules.actionFor(channel), 'personal_accounts', channel);
  }
  for (const channel of ['chrome:status', 'chrome:stop']) assert.equal(rules.actionFor(channel), '', channel);
});
