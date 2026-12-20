'use strict';
// Self-awareness SW-02 (docs/SELF_AWARENESS_PLAN.md): the identity record. Fakes only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { createIdentity, SWITCH, ROLE_NOTE } = require('../../electron/services/self/identity');
const { gate, cleanText, MASTER_SWITCH } = require('../../electron/services/self/read-guard');
const { redact } = require('../../electron/services/log-redact');

const ON = { 'self.enabled': true, 'self.identity.enabled': true };
const config = (values) => (key) => values[key];
const KEY = `sk-ant-api03-${'A1b2C3d4'.repeat(5)}`;

/** Every source answering; `calls` counts how often each one was asked. */
function sources(over = {}) {
  const calls = {};
  const counted = (name, fn) => (...args) => { calls[name] = (calls[name] || 0) + 1; return fn(...args); };
  const base = {
    getConfig: config(ON),
    people: () => ({ enabled: false }),
    assistantName: () => 'Friday',
    purpose: () => 'Jarvis desktop assistant',
    character: () => ({ id: 'butler', name: 'The Butler', description: 'A dry, formal English butler who has served the house for forty years.' }),
    language: () => 'en',
    localOnly: () => false,
    rulesMode: () => 'log',
    appVersion: () => '1.4.2',
    platform: () => ({ os: 'linux', arch: 'x64', sessionType: 'wayland', release: '6.8.0' }),
    brain: () => ({ provider: 'anthropic', model: 'claude-fable-5-2', basis: 'engine' }),
    voiceLane: () => 'live',
    engines: () => [{ name: 'voice', state: 'running', restarts: 0 }, { name: 'computer', state: 'stopped', restarts: 0 }],
    now: () => 1_700_000_000_000,
    ...over,
  };
  const deps = {};
  for (const [name, value] of Object.entries(base)) deps[name] = typeof value === 'function' && name !== 'now' ? counted(name, value) : value;
  return { deps, calls };
}

test('the record has three labelled parts, each with its time', () => {
  const { deps } = sources();
  const rec = createIdentity(deps).read();
  assert.equal(rec.ok, true);
  assert.equal(rec.at, 1_700_000_000_000);
  for (const part of ['configured', 'actual', 'persona']) {
    assert.equal(rec[part].ok, true, part);
    assert.equal(rec[part].at, 1_700_000_000_000, part);
    assert.equal(rec[part].kind, part);
  }
  assert.deepEqual(rec.configured, {
    at: 1_700_000_000_000, ok: true, kind: 'configured', unread: {},
    assistantName: 'Friday',
    purpose: { text: 'Jarvis desktop assistant', basis: 'product_description' },
    character: { chosen: true, id: 'butler', name: 'The Butler' },
    language: 'en', localOnly: false, rulesMode: 'log', peopleEnabled: false,
  });
  assert.deepEqual(rec.actual, {
    at: 1_700_000_000_000, ok: true, kind: 'actual', unread: {},
    appVersion: '1.4.2',
    os: { name: 'linux', arch: 'x64', release: '6.8.0', sessionType: 'wayland' },
    brain: { provider: 'anthropic', model: 'claude-fable-5-2', basis: 'engine' },
    voiceLane: 'live',
    engines: [{ name: 'voice', state: 'running', running: true }, { name: 'computer', state: 'stopped', running: false }],
  });
  assert.doesNotThrow(() => JSON.stringify(rec));
});

test('"which model are you using?" is answered from the actual part, not the persona', () => {
  const { deps } = sources({
    character: () => ({ id: 'hal', name: 'HAL', description: 'I am a conscious HAL 9000 computer running on GPT-9 on a starship.' }),
  });
  const rec = createIdentity(deps).read();
  assert.equal(rec.actual.brain.model, 'claude-fable-5-2');
  const facts = JSON.stringify({ configured: rec.configured, actual: rec.actual });
  assert.equal(facts.includes('GPT-9'), false, 'the persona text is not in the factual parts');
  assert.equal(facts.includes('conscious'), false);
  assert.equal(facts.includes('starship'), false);
  // The persona keeps its story, and says what it is.
  assert.equal(rec.persona.isRole, true);
  assert.equal(rec.persona.note, ROLE_NOTE);
  assert.match(rec.persona.note, /role/);
  assert.match(rec.persona.description, /HAL 9000/);
  assert.equal(rec.persona.name, 'HAL');
  // No field of the persona carries a system fact.
  assert.deepEqual(Object.keys(rec.persona).sort(), ['at', 'characterId', 'chosen', 'description', 'isRole', 'kind', 'name', 'note', 'ok', 'unread']);
  assert.deepEqual(rec.persona.unread, {});
});

test('no character chosen is a real answer, not a missing one', () => {
  const { deps } = sources({ character: () => null });
  const rec = createIdentity(deps).read();
  // Read, and none is chosen: there is no id or name to give, so none is given as a null either.
  assert.deepEqual(rec.configured.character, { chosen: false });
  assert.equal('character' in rec.configured.unread, false);
  assert.equal(rec.persona.ok, true);
  assert.equal(rec.persona.chosen, false);
  assert.equal('description' in rec.persona, false);
});

test('a field with no source is null with "not_measured"; nothing is filled in', () => {
  const rec = createIdentity({ getConfig: config(ON), people: () => ({ enabled: false }), assistantName: () => 'Jarvis', now: () => 5 }).read();
  assert.equal(rec.configured.assistantName, 'Jarvis');
  assert.equal(rec.configured.language, null);
  assert.equal(rec.configured.localOnly, null, 'not false');
  assert.equal(rec.configured.rulesMode, null, 'not "log"');
  assert.deepEqual(rec.configured.unread, { purpose: 'not_measured', character: 'not_measured', language: 'not_measured', localOnly: 'not_measured', rulesMode: 'not_measured' });
  assert.equal(rec.actual.ok, false);
  assert.equal(rec.actual.reason, 'not_measured');
  assert.equal(rec.actual.brain, null);
  assert.equal(rec.actual.engines, null);
  assert.equal(rec.actual.appVersion, null);
  assert.equal(rec.persona.ok, false);
  assert.equal(rec.persona.reason, 'not_measured');
});

test('a source that throws gives "error" for its field only', () => {
  const warned = [];
  const { deps } = sources({ brain: () => { throw new Error('engine gone'); }, rulesMode: () => { throw new Error('no file'); }, log: { warn: (m) => warned.push(m) } });
  const rec = createIdentity(deps).read();
  assert.equal(rec.actual.brain, null);
  assert.deepEqual(rec.actual.unread, { brain: 'error' });
  assert.equal(rec.actual.ok, true);
  assert.equal(rec.actual.appVersion, '1.4.2');
  assert.deepEqual(rec.configured.unread, { rulesMode: 'error' });
  assert.equal(warned.length, 2);
});

test('answers of the wrong shape are not passed on as facts', () => {
  const { deps } = sources({
    localOnly: () => 'yes', rulesMode: () => 'strict', brain: () => ({}), engines: () => [{ name: 'voice', state: 'exploded' }, null, 'x'],
    platform: () => ({ arch: 'x64' }), voiceLane: () => 42, appVersion: () => '',
  });
  const rec = createIdentity(deps).read();
  assert.equal(rec.configured.localOnly, null);
  assert.equal(rec.configured.rulesMode, null);
  assert.equal(rec.actual.brain, null);
  assert.equal(rec.actual.os, null, 'no OS name, no OS fact');
  assert.equal(rec.actual.voiceLane, null);
  assert.equal(rec.actual.appVersion, null);
  assert.deepEqual(rec.actual.engines, [{ name: 'voice', state: null, running: null }], 'an unknown state is not "not running"');
});

test('brain basis is kept only when it is one of the two known values', () => {
  const { deps } = sources({ brain: () => ({ provider: 'openai', model: 'gpt-x', basis: 'guess' }) });
  assert.deepEqual(createIdentity(deps).read().actual.brain, { provider: 'openai', model: 'gpt-x', basis: null });
});

test('off by default: no source is called and nothing is answered', () => {
  for (const values of [{}, { 'self.enabled': true }, { 'self.identity.enabled': true }, { 'self.enabled': 'true', 'self.identity.enabled': true }, { 'self.enabled': 1, 'self.identity.enabled': 1 }]) {
    const { deps, calls } = sources({ getConfig: config(values) });
    const id = createIdentity(deps);
    const rec = id.read();
    assert.deepEqual(rec, {
      at: 1_700_000_000_000, ok: false, reason: 'off',
      configured: { at: 1_700_000_000_000, ok: false, reason: 'off' },
      actual: { at: 1_700_000_000_000, ok: false, reason: 'off' },
      persona: { at: 1_700_000_000_000, ok: false, reason: 'off' },
    });
    assert.deepEqual(id.persona(), { at: 1_700_000_000_000, ok: false, reason: 'off' });
    assert.deepEqual(Object.keys(calls), ['getConfig'], JSON.stringify(values));
  }
  const { deps, calls } = sources({ getConfig: () => { throw new Error('config gone'); } });
  assert.equal(createIdentity(deps).read().reason, 'off');
  assert.deepEqual(Object.keys(calls), ['getConfig']);
  assert.equal(createIdentity({}).read().reason, 'off', 'no config getter is off');
});

test('People on: only the Owner and Admins are answered', () => {
  const { deps, calls } = sources({ people: () => ({ enabled: true }) });
  const id = createIdentity(deps);
  for (const role of ['owner', 'admin']) {
    assert.equal(id.read({ role }).ok, true, role);
    assert.equal(id.actual({ role }).ok, true, role);
  }
  const before = { ...calls };
  for (const role of ['trusted', 'family', 'custom', 'guest', '', undefined, 'OWNER', ['owner']]) {
    const rec = id.read({ role });
    assert.equal(rec.ok, false, String(role));
    assert.equal(rec.reason, 'not_allowed');
    assert.equal(rec.actual.reason, 'not_allowed');
    assert.equal(JSON.stringify(rec).includes('Friday'), false);
    for (const part of ['configured', 'actual', 'persona']) assert.deepEqual(id[part]({ role }), { at: 1_700_000_000_000, ok: false, reason: 'not_allowed' });
  }
  assert.equal(calls.assistantName, before.assistantName, 'a refused read asks no source');
  assert.equal(calls.brain, before.brain);
});

test('People unknown is refused; People off needs no role', () => {
  assert.equal(createIdentity(sources({ people: () => ({ enabled: false }) }).deps).read().ok, true);
  assert.equal(createIdentity(sources({ people: () => null }).deps).read({ role: 'owner' }).reason, 'not_allowed');
  assert.equal(createIdentity(sources({ people: () => ({ enabled: 'no' }) }).deps).read({ role: 'owner' }).reason, 'not_allowed');
  assert.equal(createIdentity(sources({ people: () => { throw new Error('store locked'); } }).deps).read({ role: 'owner' }).reason, 'not_allowed');
  const { deps } = sources();
  delete deps.people;
  assert.equal(createIdentity(deps).read({ role: 'owner' }).reason, 'not_allowed');
});

test('key-shaped text never leaves the record', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF123';
  const { deps } = sources({
    assistantName: () => `Jarvis ${KEY}`,
    character: () => ({ id: 'c1', name: `Bot token=${'z9'.repeat(12)}`, description: `Speaks softly. Bearer ${'q'.repeat(30)} and ${jwt} and ${KEY}` }),
    brain: () => ({ provider: 'custom', model: `m?api_key=${'k'.repeat(24)}` }),
    engines: () => [{ name: `voice ${KEY}`, state: 'running' }],
    appVersion: () => `1.0.0 ${KEY}`,
  });
  const out = JSON.stringify(createIdentity(deps).read());
  assert.equal(out.includes(KEY), false);
  assert.equal(out.includes('A1b2C3d4A1b2'), false);
  assert.equal(out.includes(jwt), false);
  assert.equal(out.includes('z9z9z9z9'), false);
  assert.equal(out.includes('qqqqqqqqqq'), false);
  assert.equal(out.includes('kkkkkkkk'), false);
  assert.match(out, /<anthropic-key>/);
});

test('the default redaction is the app\'s own; a redaction that throws passes nothing on', () => {
  assert.equal(cleanText(redact, `x ${KEY}`), 'x <anthropic-key>');
  const { deps } = sources({ redact: () => { throw new Error('broken'); } });
  const rec = createIdentity(deps).read();
  assert.equal(rec.configured.assistantName, null);
  assert.equal(rec.actual.appVersion, null);
  assert.equal(rec.persona.description, null);
});

test('long and control-character text is cut and flattened', () => {
  const { deps } = sources({ character: () => ({ id: 'c', name: 'N', description: `line one\nline two\u0000${'x'.repeat(2000)}` }) });
  const d = createIdentity(deps).read().persona.description;
  assert.equal(d.length, 600);
  assert.equal(/[\u0000-\u001f]/.test(d), false);
  assert.match(d, /^line one line two x/);
});

test('the gate reads the master switch and the module switch by their names', () => {
  assert.equal(MASTER_SWITCH, 'self.enabled');
  assert.equal(SWITCH, 'self.identity.enabled');
  const asked = [];
  gate({ getConfig: (k) => { asked.push(k); return true; }, people: () => ({ enabled: false }), switchKey: SWITCH });
  assert.deepEqual(asked, ['self.enabled', 'self.identity.enabled']);
});

test('the module is read-only and takes everything by injection', () => {
  for (const name of ['identity.js', 'read-guard.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'services', 'self', name), 'utf8');
    const code = src.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
    const required = [...code.matchAll(/require\(([^)]*)\)/g)].map((m) => m[1].replace(/['"]/g, ''));
    assert.deepEqual(required.filter((r) => r !== './read-guard' && r !== './redact'), [], name);
    assert.equal(/writeFile|appendFile|\.set\(|child_process|\bexec\b|spawn|fetch\(|process\.platform|process\.env/.test(code), false, name);
  }
});

// ── review fixes (20 Dec 2026) ───────────────────────────────────────────────

test('settings that could not be read are "not_measured", never "no character chosen"', () => {
  // The getter answers undefined when the voice settings were not read (services/self/wiring.js characterOf).
  const { deps } = sources({ character: () => undefined });
  const rec = createIdentity(deps).read();
  assert.equal(rec.configured.character, null);
  assert.equal(rec.configured.unread.character, 'not_measured');
  assert.equal(rec.persona.ok, false);
  assert.equal(rec.persona.reason, 'not_measured');
  assert.equal('chosen' in rec.persona, false, 'the persona does not say "none chosen" either');
});

test('no null without a reason: a brain with no model, an OS with no release, a character known only by its id', () => {
  const { deps } = sources({
    brain: () => ({ provider: 'cloud', basis: 'config' }),
    platform: () => ({ os: 'windows' }),
    character: () => ({ id: 'butler' }),
  });
  const rec = createIdentity(deps).read();
  assert.deepEqual(rec.actual.brain, { provider: 'cloud', model: null, basis: 'config' });
  assert.deepEqual(rec.actual.os, { name: 'windows', arch: null, release: null, sessionType: null });
  assert.deepEqual(rec.actual.unread, { 'os.arch': 'not_measured', 'os.release': 'not_measured', 'os.sessionType': 'not_measured', 'brain.model': 'not_measured' });
  assert.deepEqual(rec.configured.character, { chosen: true, id: 'butler', name: null });
  assert.equal(rec.configured.unread['character.name'], 'not_measured');
  assert.deepEqual({ name: rec.persona.name, description: rec.persona.description, id: rec.persona.characterId }, { name: null, description: null, id: 'butler' });
  assert.deepEqual(rec.persona.unread, { name: 'not_measured', description: 'not_measured' });

  // Every null in the three parts has its reason beside it.
  const walk = (value, pathOf, unread, missing) => {
    for (const [key, item] of Object.entries(value)) {
      if (key === 'unread') continue;
      const here = pathOf ? `${pathOf}.${key}` : key;
      if (item === null) { if (!unread[here]) missing.push(here); } else if (item && typeof item === 'object' && !Array.isArray(item)) walk(item, here, unread, missing);
    }
    return missing;
  };
  for (const part of ['configured', 'actual', 'persona']) {
    const key = (p) => (part === 'persona' && p === 'characterId' ? p : p);
    assert.deepEqual(walk(rec[part], '', rec[part].unread, []).map(key), [], part);
  }
});

test('a brain without a basis says so, and the model the engine swapped in is shown beside the saved one', () => {
  const swapped = createIdentity(sources({ brain: () => ({ provider: 'anthropic', model: 'model-new', basis: 'engine', configuredModel: 'model-retired' }) }).deps).read();
  assert.deepEqual(swapped.actual.brain, { provider: 'anthropic', model: 'model-new', basis: 'engine', configuredModel: 'model-retired' });
  const plain = createIdentity(sources({ brain: () => ({ provider: 'anthropic', model: 'model-x' }) }).deps).read();
  assert.equal(plain.actual.brain.basis, null);
  assert.equal(plain.actual.unread['brain.basis'], 'not_measured');
});

test('"what is your purpose?": the product\'s own description, marked as the maker\'s words', () => {
  const rec = createIdentity(sources().deps).read();
  assert.deepEqual(rec.configured.purpose, { text: 'Jarvis desktop assistant', basis: 'product_description' });
  // The purpose is a configured fact; it is not taken from the character's story.
  const story = createIdentity(sources({ purpose: undefined, character: () => ({ id: 'x', name: 'X', description: 'My purpose is to rule the world.' }) }).deps).read();
  assert.equal(story.configured.purpose, null);
  assert.equal(story.configured.unread.purpose, 'not_measured');
  assert.equal(JSON.stringify({ c: story.configured, a: story.actual }).includes('rule the world'), false);
});
