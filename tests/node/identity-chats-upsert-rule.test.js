'use strict';
// The chat list is the account owner's (identity/channel-rules.js). `chats:upsert` is how the page
// saves a chat since PS-02 (one chat per turn); it asks the same People rule as `save-chats`, the
// whole-list write it replaced: Owner and Admin save as before, People off blocks nothing.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const rules = require('../../electron/services/identity/channel-rules');
const roles = require('../../electron/services/identity/roles');

function service(role, { mode = 'enforce', proven = false, overrides = {} } = {}) {
  return {
    answerTool: (q) => {
      if (mode === 'off') return { effect: 'allow', mode: 'log', reason: 'identity_off', who: '' };
      const effect = proven ? roles.provenEffect(role, q.action, overrides) : roles.effectFor(role, q.action, overrides);
      return { effect, mode, reason: effect === 'deny' ? (role === 'guest' ? 'not_recognized' : 'role_denies') : 'ok', who: role };
    },
  };
}

test('chats:upsert asks the same rule as save-chats', () => {
  assert.equal(rules.actionFor('save-chats'), 'personal_accounts');
  assert.equal(rules.actionFor('chats:upsert'), rules.actionFor('save-chats'));
});

test('every chat-list channel the page may call is covered', () => {
  const preload = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'preload.js'), 'utf8');
  const chatChannels = [...new Set([...preload.matchAll(/'((?:load|save)-chats|chats:[\w-]+)'/g)].map((m) => m[1]))];
  assert.ok(chatChannels.includes('chats:upsert'));
  for (const channel of chatChannels) assert.equal(rules.actionFor(channel), 'personal_accounts', channel);
});

test('the owner and an admin save as before; a guest and other roles are refused, with a reply the page reads as "not saved"', () => {
  for (const role of ['owner', 'admin']) {
    for (const proven of [false, true]) assert.equal(rules.check('chats:upsert', service(role, { proven })), null, role);
  }
  const guest = rules.check('chats:upsert', service('guest'));
  assert.equal(guest.success, false);
  assert.equal(guest.ok, false);
  assert.equal(guest.code, 'prove_first');
  assert.ok(guest.message);
  for (const role of ['trusted', 'family', 'custom']) assert.equal(rules.check('chats:upsert', service(role, { proven: true }))?.code, 'not_allowed', role);
});

test('People off or in the log stage: saving a chat is never blocked', () => {
  assert.equal(rules.check('chats:upsert', service('guest', { mode: 'off' })), null);
  assert.equal(rules.check('chats:upsert', service('guest', { mode: 'log' })), null);
  assert.equal(rules.check('chats:upsert', () => null), null);
});
