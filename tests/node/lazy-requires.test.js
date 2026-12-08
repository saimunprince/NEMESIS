'use strict';
// Start-up cost: phone-push.js and skills/library.js are required while the app starts, and the
// libraries they use (`web-push`, `js-yaml`) must load only when first needed.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const servicesDir = path.join(__dirname, '..', '..', 'electron', 'services');
const loaded = (name) => Boolean(require.cache[require.resolve(name, { paths: [servicesDir] })]);

test('phone-push: web-push is not loaded until a key pair is made or a push is sent', () => {
  const { createPhonePush, createPhoneTaskFeed } = require('../../electron/services/phone-push');
  createPhonePush({ account: {} });
  createPhoneTaskFeed({ send() {} });
  assert.equal(loaded('web-push'), false);
});

test('skills library: js-yaml is not loaded until a skill file is read or written', () => {
  const library = require('../../electron/services/skills/library');
  assert.equal(loaded('js-yaml'), false);
  const parsed = library.splitSkill('---\nname: demo\ndescription: A demo skill\n---\nBody text\n');
  assert.equal(loaded('js-yaml'), true);
  assert.deepEqual(parsed.data, { name: 'demo', description: 'A demo skill' });
  assert.equal(parsed.error, null);
});
