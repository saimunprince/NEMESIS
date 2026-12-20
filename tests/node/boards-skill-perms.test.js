'use strict';
// Boards on USB (docs/ARDUINO_SENSORS_PLAN.md A3): the skill permission `devices` in the Node mirrors of the
// engine's map (skill_perms.py is compared as text in skill-dev.test.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const map = require('../../tools/skill-dev/perms-map');
const library = require('../../electron/services/skills/library');

test('board tools need the devices permission; a skill without it is refused', () => {
  for (const name of ['mcp__boards__board_list', 'mcp__boards__board_read', 'mcp__boards__board_set']) {
    assert.equal(map.permissionFor(name), 'devices', name);
    assert.equal(map.allowed(name, ['devices']).allowed, true, name);
    assert.equal(map.allowed(name, ['web', 'screen', 'shell']).allowed, false, name);
  }
});

test('the library knows the word, labels it and shows such a skill as needing confirmation', () => {
  assert.ok(library.PERMISSIONS.includes('devices'));
  assert.ok(library.CONFIRM_PERMISSIONS.has('devices'));
  const perms = library.permissionsFor({ permissions: ['devices'] });
  assert.deepEqual(perms.permissions, ['devices']);
  assert.equal(perms.needsConfirmation, true);
});
