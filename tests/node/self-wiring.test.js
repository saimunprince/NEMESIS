'use strict';
// Self-awareness: the small readers main.js hands to createSelf (electron/services/self/wiring.js).
// Pure functions, fake settings and a fake memory scope.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { characterOf, brainOf, modelLimitsOf, memoryFor, fromMemory, isCloud } = require('../../electron/services/self/wiring');
const { createIdentity } = require('../../electron/services/self/identity');
const { createCapabilities, REASONS } = require('../../electron/services/self/capabilities');

const ROOT = path.join(__dirname, '..', '..');
const ON = () => true;

test('character: not read is undefined, read and none is null, and identity.js keeps the two apart', () => {
  assert.equal(characterOf(null, null), undefined);
  assert.equal(characterOf(undefined, undefined), undefined);
  assert.equal(characterOf(null, 'x'), undefined);
  assert.equal(characterOf(null, {}), null);
  assert.equal(characterOf(null, { characterId: '   ' }), null);
  assert.equal(characterOf(null, { characterId: 5 }), null);
  assert.deepEqual(characterOf(null, { characterId: ' calm ' }), { id: 'calm' });
  const last = { id: 'calm', name: 'Calm', description: 'A calm butler.' };
  assert.equal(characterOf(last, null), last, 'the last conversation knows more than the saved id');

  // The review's case: the voice settings could not be read.
  const read = (character) => createIdentity({ getConfig: ON, people: () => ({ enabled: false }), assistantName: () => 'Nova', appVersion: () => '1.2.3', character, now: () => 1 }).read();
  const unread = read(() => characterOf(null, null));
  assert.equal(unread.configured.character, null);
  assert.equal(unread.configured.unread.character, 'not_measured');
  assert.deepEqual([unread.persona.ok, unread.persona.reason], [false, 'not_measured']);
  assert.equal(JSON.stringify(unread).includes('"chosen":false'), false, 'never "no character chosen" for a setting that was not read');

  const none = read(() => characterOf(null, {}));
  assert.deepEqual(none.configured.character, { chosen: false });
  assert.equal('character' in none.configured.unread, false);
  assert.equal(none.persona.chosen, false);

  // Only the saved id is known before the first conversation: the name and the text are unread, with a reason.
  const idOnly = read(() => characterOf(null, { characterId: 'calm' }));
  assert.deepEqual([idOnly.configured.character.chosen, idOnly.configured.character.id, idOnly.configured.character.name], [true, 'calm', null]);
  assert.equal(idOnly.configured.unread['character.name'], 'not_measured');
  assert.equal(idOnly.persona.unread.name, 'not_measured');
});

test('brain: cloud mode is the cloud whatever provider is saved; a swapped model is the one the engine reported', () => {
  assert.equal(brainOf(null), null);
  assert.equal(brainOf('x'), null);
  assert.equal(isCloud({ mode: 'cloud' }), true);
  assert.equal(isCloud({ mode: 'byok' }), false);
  assert.equal(isCloud(null), false);
  assert.deepEqual(brainOf({ mode: 'cloud', provider: 'ollama', models: { ollama: 'llama' } }), { provider: 'cloud', basis: 'config' });
  const cfg = { mode: 'byok', provider: 'anthropic', models: { anthropic: 'model-old' } };
  assert.deepEqual(brainOf(cfg), { provider: 'anthropic', model: 'model-old', basis: 'config' });
  assert.deepEqual(brainOf(cfg, { provider: 'anthropic', wanted: 'model-old', using: 'model-new' }), { provider: 'anthropic', model: 'model-new', basis: 'engine', configuredModel: 'model-old' });
  // A report about another provider, another model, or with no model is not used.
  for (const stale of [{ provider: 'openai', wanted: 'model-old', using: 'x' }, { provider: 'anthropic', wanted: 'other', using: 'x' }, { provider: 'anthropic', wanted: 'model-old', using: '' }, { provider: 'anthropic', wanted: 'model-old' }, 'x', null]) {
    assert.deepEqual(brainOf(cfg, stale), { provider: 'anthropic', model: 'model-old', basis: 'config' }, JSON.stringify(stale));
  }
  assert.deepEqual(brainOf({ provider: 'anthropic' }), { provider: 'anthropic', model: undefined, basis: 'config' });
  assert.deepEqual(brainOf({}), { provider: undefined, model: undefined, basis: 'config' });

  // Through identity.js: a model that is not known is null WITH a reason; the engine's word is marked.
  const read = (brain) => createIdentity({ getConfig: ON, people: () => ({ enabled: false }), assistantName: () => 'Nova', appVersion: () => '1.2.3', brain: () => brain, now: () => 1 }).read().actual;
  const cloud = read(brainOf({ mode: 'cloud', provider: 'ollama' }));
  assert.deepEqual([cloud.brain.provider, cloud.brain.model, cloud.brain.basis], ['cloud', null, 'config']);
  assert.equal(cloud.unread['brain.model'], 'not_measured');
  const swapped = read(brainOf(cfg, { provider: 'anthropic', wanted: 'model-old', using: 'model-new' }));
  assert.deepEqual([swapped.brain.model, swapped.brain.basis, swapped.brain.configuredModel], ['model-new', 'engine', 'model-old']);
  assert.equal('brain.model' in swapped.unread, false);
});

test('model limits: "can see images" is read only for the user\'s own Ollama brain, never in cloud mode', () => {
  assert.equal(modelLimitsOf(null), null);
  assert.deepEqual(modelLimitsOf({ provider: 'ollama', localVision: { ollama: 'no' } }), { lite: false, seesImages: false });
  assert.deepEqual(modelLimitsOf({ provider: 'ollama', localVision: { ollama: 'yes' }, lite: true }), { lite: true, seesImages: true });
  assert.deepEqual(modelLimitsOf({ provider: 'ollama', localVision: { ollama: 'unset' } }), { lite: false, seesImages: null });
  assert.deepEqual(modelLimitsOf({ provider: 'ollama' }), { lite: false, seesImages: null });
  assert.deepEqual(modelLimitsOf({ provider: 'anthropic', localVision: { ollama: 'no' } }), { lite: false, seesImages: null });
  // The review's case: cloud mode with Ollama still saved as the provider.
  const cloud = { mode: 'cloud', provider: 'ollama', localVision: { ollama: 'no' } };
  assert.deepEqual(modelLimitsOf(cloud), { lite: false, seesImages: null });
  const list = createCapabilities({ getConfig: ON, people: { isEnabled: () => false }, modelLimits: () => modelLimitsOf(cloud), now: () => 1, log: { warn() {} } }).list();
  const images = list.items.find((it) => it.id === 'model.images');
  assert.deepEqual([images.available, images.reason], [null, 'not_measured']);
  const own = createCapabilities({ getConfig: ON, people: { isEnabled: () => false }, modelLimits: () => modelLimitsOf({ ...cloud, mode: 'byok' }), now: () => 1, log: { warn() {} } }).list();
  assert.deepEqual([own.items.find((it) => it.id === 'model.images').available, own.items.find((it) => it.id === 'model.images').reason], [false, REASONS.MODEL_LIMIT]);
});

/** A memory scope that remembers which channel it was asked for. */
function fakeScope({ active = true, stores = {}, refuse = {} } = {}) {
  const asked = [];
  return {
    asked,
    active: () => { if (active === 'throws') throw new Error('store fault'); return active; },
    workMemory: (channel) => {
      asked.push(channel);
      if (refuse[channel]) return { ok: false, code: refuse[channel], message: 'no' };
      return { ok: true, store: stores[channel] };
    },
  };
}

test('memory: the store of the person on the asking channel, never the other one\'s', () => {
  const owner = { name: 'owner' };
  const hers = { name: 'hers' };
  const his = { name: 'his' };
  // People off, or "each person has their own memory" off: the app's memory, and the scope is not asked.
  assert.equal(memoryFor(null, owner, 'voice'), owner);
  const off = fakeScope({ active: false });
  assert.equal(memoryFor(off, owner, 'voice'), owner);
  assert.deepEqual(off.asked, []);
  assert.equal(memoryFor(null, null, 'typed'), null);

  const scope = fakeScope({ stores: { typed: his, voice: hers } });
  assert.deepEqual(memoryFor(scope, owner, 'voice'), { ok: true, store: hers });
  assert.deepEqual(memoryFor(scope, owner, 'typed'), { ok: true, store: his });
  assert.deepEqual(memoryFor(scope, owner), { ok: true, store: his });
  assert.deepEqual(memoryFor(scope, owner, 'anything'), { ok: true, store: his });
  assert.deepEqual(scope.asked, ['voice', 'typed', 'typed', 'typed']);

  // The scope's own refusal is passed on as it is; a scope that cannot be read gives nobody's memory.
  assert.deepEqual(memoryFor(fakeScope({ refuse: { voice: 'not_private' } }), owner, 'voice'), { ok: false, code: 'not_private', message: 'no' });
  assert.deepEqual(memoryFor(fakeScope({ active: 'throws' }), owner, 'voice'), { ok: false, code: 'unavailable' });
});

test('memory lists for the goals view: that person\'s store, or the refusal as a reason', () => {
  const owner = { list: () => ['owner item'] };
  const hers = { list: () => ['her item'] };
  const his = { list: () => ['his item'] };
  const scope = fakeScope({ stores: { typed: his, voice: hers }, refuse: {} });
  const call = (store) => store.list();
  assert.deepEqual(fromMemory(scope, owner, 'voice', call), ['her item']);
  assert.deepEqual(fromMemory(scope, owner, 'typed', call), ['his item']);
  assert.deepEqual(fromMemory(null, owner, 'voice', call), ['owner item']);
  assert.deepEqual(fromMemory(null, null, 'voice', call), { ok: false, reason: 'not_measured' });
  let called = 0;
  const refused = fromMemory(fakeScope({ refuse: { voice: 'unknown_person' } }), owner, 'voice', () => { called += 1; return ['x']; });
  assert.deepEqual(refused, { ok: false, reason: 'unknown_person' });
  assert.equal(called, 0, 'no list is read for a person who may not use memory');
});

test('main.js uses these readers, with the asking channel, for the memory report and the goals lists', () => {
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  assert.match(main, /getMemory: \(channel\) => selfWiring\.memoryFor\(services\.memoryScope, services\.memory, channel\)/);
  assert.match(main, /const memoryList = \(channel, call\) => selfWiring\.fromMemory\(services\.memoryScope, services\.memory, channel, call\)/);
  for (const name of ['commitments', 'followUps']) assert.match(main, new RegExp(`${name}: \\(\\{ channel \\} = \\{\\}\\) => memoryList\\(channel,`), name);
  assert.match(main, /character: \(\) => selfWiring\.characterOf\(/);
  assert.match(main, /brain: \(\) => selfWiring\.brainOf\(/);
  assert.match(main, /modelLimits: \(\) => selfWiring\.modelLimitsOf\(/);
  // The emergency stop reaches the roll-up.
  assert.match(main, /services\.self\?\.emergencyStop\?\.\(\)/);
});

test('the readers read nothing by themselves', () => {
  const text = fs.readFileSync(path.join(ROOT, 'electron', 'services', 'self', 'wiring.js'), 'utf8');
  assert.doesNotMatch(text, /require\(/);
  assert.doesNotMatch(text, /process\.platform|child_process/);
});
