'use strict';
// B4 smart home: the service against a local fake Home Assistant (REST, 127.0.0.1 only).
// Ported tests from the owner's ERIX repo (tests/test_home.py) plus the JARVIS rules:
// allowlist, fixed actions, approval every time for risky kinds, lock checks, privacy flag events.
// Run: node --test tests/node/home-assistant.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const ha = require('../../electron/services/home-assistant');

const TOKEN = 'test-long-lived-token';

function seedStates() {
  return [
    { entity_id: 'light.kitchen', state: 'off', attributes: { friendly_name: 'Kitchen light', brightness: 128 } },
    { entity_id: 'light.bedroom', state: 'on', attributes: { friendly_name: 'Bedroom light' } },
    { entity_id: 'switch.fan_plug', state: 'off', attributes: { friendly_name: 'Fan plug' } },
    { entity_id: 'lock.front_door', state: 'locked', attributes: { friendly_name: 'Front door' } },
    { entity_id: 'cover.garage', state: 'closed', attributes: { friendly_name: 'Garage', device_class: 'garage' } },
    { entity_id: 'climate.hall', state: 'heat', attributes: { friendly_name: 'Hall thermostat', temperature: 21, current_temperature: 19.5 } },
    { entity_id: 'media_player.tv', state: 'playing', attributes: { friendly_name: 'TV', volume_level: 0.3, entity_picture: '/api/media_player_proxy/media_player.tv?token=SECRET123' } },
    { entity_id: 'sensor.outside', state: '12.5', attributes: { friendly_name: 'Outside', unit_of_measurement: '°C' } },
    { entity_id: 'automation.night', state: 'on', attributes: { friendly_name: 'Night' } },
  ];
}
const AREAS = { 'light.kitchen': 'Kitchen', 'light.bedroom': 'Bedroom', 'lock.front_door': 'Hall', 'switch.fan_plug': 'Bedroom' };

/** A small stand-in for Home Assistant's REST API. */
function fakeHA({ templateWorks = true, redirect = false } = {}) {
  const states = seedStates();
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      calls.push({ method: req.method, url: req.url, body: body ? JSON.parse(body) : null, auth: req.headers.authorization });
      const send = (status, data, type = 'application/json') => { res.writeHead(status, { 'Content-Type': type }); res.end(typeof data === 'string' ? data : JSON.stringify(data)); };
      if (redirect) { res.writeHead(302, { Location: 'http://example.com/' }); res.end(); return; }
      if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { message: 'unauthorized' });
      if (req.method === 'GET' && req.url === '/api/config') return send(200, { version: '2026.12.1', location_name: 'Home' });
      if (req.method === 'GET' && req.url === '/api/states') return send(200, states);
      const one = /^\/api\/states\/([a-z_]+\.[a-z0-9_]+)$/.exec(req.url);
      if (req.method === 'GET' && one) {
        const s = states.find((x) => x.entity_id === one[1]);
        return s ? send(200, s) : send(404, { message: 'Entity not found.' });
      }
      if (req.method === 'POST' && req.url === '/api/template') {
        if (!templateWorks) return send(400, { message: 'template error' });
        return send(200, states.map((s) => `${s.entity_id}\t${AREAS[s.entity_id] || ''}\n`).join(''), 'text/plain');
      }
      const svc = /^\/api\/services\/([a-z_]+)\/([a-z_]+)$/.exec(req.url);
      if (req.method === 'POST' && svc) {
        const s = states.find((x) => x.entity_id === JSON.parse(body).entity_id);
        if (!s) return send(400, { message: 'no entity' });
        const next = { turn_on: 'on', turn_off: 'off', lock: 'locked', unlock: 'unlocked', open_cover: 'open', close_cover: 'closed' }[svc[2]];
        if (next) s.state = next;
        return send(200, [s]);
      }
      return send(404, { message: 'not found' });
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, calls, states, url: `http://127.0.0.1:${server.address().port}` })));
}

function memoryKeyStore() {
  const files = new Map();
  return {
    files,
    readObject: (f) => (files.has(f) ? JSON.parse(JSON.stringify(files.get(f))) : null),
    writeObject: (f, data) => { files.set(f, JSON.parse(JSON.stringify(data))); },
    encryptionAvailable: () => true,
  };
}

function makeService({ askUser = async () => false, locked = { value: false } } = {}) {
  const events = [];
  const asked = [];
  const keyStore = memoryKeyStore();
  const svc = ha.createHomeAssistant({
    userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'home-')),
    keyStore,
    isLocked: () => locked.value,
    askUser: async (q) => { asked.push(q); return askUser(q); },
    emit: (e) => events.push(e),
    log: { log() {}, warn() {} },
  });
  return { svc, events, asked, keyStore, locked };
}

async function connected(opts = {}) {
  const fake = await fakeHA(opts.fake);
  const s = makeService(opts);
  const res = await s.svc.setConnection({ url: fake.url, token: TOKEN });
  assert.equal(res.ok, true, JSON.stringify(res));
  return { ...s, fake, close: () => new Promise((r) => fake.server.close(r)) };
}

// ── pure parts ──

test('kindFor: garage / gate / unknown covers are doors, blinds are covers (ERIX fix)', () => {
  assert.equal(ha.kindFor('cover', 'garage'), 'garage');
  assert.equal(ha.kindFor('cover', 'gate'), 'garage');
  assert.equal(ha.kindFor('cover', ''), 'door');
  assert.equal(ha.kindFor('cover', 'blind'), 'cover');
  assert.equal(ha.kindFor('lock', ''), 'lock');
  assert.equal(ha.kindFor('alarm_control_panel', ''), 'alarm');
  assert.equal(ha.kindFor('light', ''), 'light');
});

test('checkUrl: http on the home network is fine, http on the internet is warned, junk refused', () => {
  assert.deepEqual(pick(ha.checkUrl('http://192.168.1.20:8123/')), { ok: true, base: 'http://192.168.1.20:8123', https: false, local: true, warn: false });
  assert.equal(ha.checkUrl('http://homeassistant.local:8123').warn, false);
  assert.equal(ha.checkUrl('http://homeassistant:8123').warn, false);
  assert.equal(ha.checkUrl('http://10.0.0.5').local, true);
  assert.equal(ha.checkUrl('http://172.20.1.1').local, true);
  assert.equal(ha.checkUrl('http://172.40.1.1').local, false);
  assert.equal(ha.checkUrl('http://[fd00::1]:8123').local, true);
  assert.equal(ha.checkUrl('http://my-home.example.com:8123').warn, true);
  assert.equal(ha.checkUrl('https://my-home.example.com').warn, false);
  assert.equal(ha.checkUrl('ftp://x').ok, false);
  assert.equal(ha.checkUrl('http://user:pw@192.168.1.2').ok, false);
  assert.equal(ha.checkUrl('http://192.168.1.2/?a=1').ok, false);
  assert.equal(ha.checkUrl('not a url').ok, false);
  function pick(r) { return { ok: r.ok, base: r.base, https: r.https, local: r.local, warn: r.warn }; }
});

test('toEntity keeps a few plain attributes and never entity_picture (it holds a token)', () => {
  const e = ha.toEntity(seedStates()[6], new Map([['media_player.tv', 'Living room']]));
  assert.equal(e.name, 'TV');
  assert.equal(e.area, 'Living room');
  assert.equal(e.info.volume_pct, 30);
  assert.ok(!JSON.stringify(e).includes('SECRET123'));
  assert.equal(ha.toEntity({ entity_id: 'bad id' }), null);
  assert.equal(ha.toEntity(seedStates()[0]).info.brightness_pct, 50);
});

test('serviceFor: only the fixed table, values range-checked', () => {
  assert.deepEqual(ha.serviceFor('light', 'turn_on', 40), { data: { brightness_pct: 40 } });
  assert.deepEqual(ha.serviceFor('light', 'turn_on'), { data: {} });
  assert.equal(ha.serviceFor('light', 'turn_on', 400).error, 'value_invalid');
  assert.equal(ha.serviceFor('light', 'unlock').error, 'action_invalid');
  assert.equal(ha.serviceFor('switch', 'turn_on', 3).error, 'value_invalid');
  assert.deepEqual(ha.serviceFor('media_player', 'volume_set', 25), { data: { volume_level: 0.25 } });
  assert.deepEqual(ha.serviceFor('media_player', 'volume_mute', undefined, 'on'), { data: { is_volume_muted: true } });
  assert.deepEqual(ha.serviceFor('climate', 'set_hvac_mode', undefined, 'heat'), { data: { hvac_mode: 'heat' } });
  assert.equal(ha.serviceFor('climate', 'set_hvac_mode', undefined, 'boil').error, 'value_invalid');
  assert.equal(ha.serviceFor('climate', 'set_temperature', 120).error, 'value_invalid');
  assert.equal(ha.serviceFor('automation', 'trigger').error, 'action_invalid');
  assert.equal(ha.serviceFor('sensor', 'turn_on').error, 'action_invalid');
});

test('cleanAllow: defaults, and risky kinds can never be set to plain "control"', () => {
  const d = ha.defaultAllow();
  assert.equal(d.domains.light, 'control');
  assert.equal(d.domains.switch, 'control');
  assert.equal(d.domains.media_player, 'control');
  assert.equal(d.domains.climate, 'read');
  assert.equal(d.domains.lock, 'off');
  assert.equal(d.domains.cover, 'off');
  assert.equal(d.domains.alarm_control_panel, 'off');
  assert.equal(ha.cleanAllow({ domains: { lock: 'control' } }), null);
  assert.equal(ha.cleanAllow({ domains: { climate: 'control' } }), null);
  assert.equal(ha.cleanAllow({ domains: { sensor: 'approve' } }), null);
  assert.equal(ha.cleanAllow({ domains: { automation: 'read' } }), null);
  assert.equal(ha.cleanAllow({ entities: ['automation.night'] }), null);
  assert.equal(ha.cleanAllow({ domains: { lock: 'approve' } }).domains.lock, 'approve');
});

// ── against the fake Home Assistant ──

test('the token is never handed back, and a new address needs the token again', async () => {
  const s = await connected();
  try {
    const st = s.svc.status();
    assert.equal(st.configured, true);
    assert.equal(st.hasToken, true);
    assert.ok(!JSON.stringify(st).includes(TOKEN));
    assert.equal((await s.svc.setConnection({ url: 'http://192.168.9.9:8123' })).code, 'token_needed');
    assert.equal((await s.svc.setConnection({ url: `${s.fake.url}/` })).ok, true); // same origin: token kept
    assert.equal((await s.svc.setConnection({ url: s.fake.url, token: 'has space' })).code, 'token_invalid');
    assert.equal((await s.svc.setConnection({ url: 'javascript:alert(1)', token: 'x' })).code, 'url_invalid');
  } finally { await s.close(); }
});

test('Test shows the version, the counts and the areas; the privacy flag goes on and off', async () => {
  const s = await connected();
  try {
    const r = await s.svc.test();
    assert.equal(r.ok, true);
    assert.equal(r.version, '2026.12.1');
    assert.equal(r.total, 9);
    // default allowlist: 2 lights, 1 switch, 1 media player, climate (read) = 5
    assert.equal(r.visible, 5);
    assert.deepEqual(r.areas, ['Bedroom', 'Hall', 'Kitchen']);
    assert.ok(!r.entities.some((e) => e.domain === 'automation'));
    assert.deepEqual(s.events.filter((e) => e.type === 'busy').map((e) => e.busy).slice(0, 2), [true, false]);
    assert.equal(s.events.filter((e) => e.type === 'busy').at(-1).busy, false);
    assert.ok(s.fake.calls.every((c) => c.auth === `Bearer ${TOKEN}`));
  } finally { await s.close(); }
});

test('a wrong token is reported plainly', async () => {
  const fake = await fakeHA();
  const s = makeService();
  try {
    await s.svc.setConnection({ url: fake.url, token: 'wrong' });
    assert.equal((await s.svc.test()).code, 'unauthorized');
  } finally { await new Promise((r) => fake.server.close(r)); }
});

test('a redirect is not followed', async () => {
  const s = await connected({ fake: { redirect: true } });
  try {
    assert.equal((await s.svc.test()).code, 'redirect');
  } finally { await s.close(); }
});

test('home_state shows only the allowlist (domains, areas, devices)', async () => {
  const s = await connected();
  try {
    let r = await s.svc.readState({});
    assert.deepEqual(r.entities.map((e) => e.id).sort(), ['climate.hall', 'light.bedroom', 'light.kitchen', 'media_player.tv', 'switch.fan_plug']);
    assert.equal(r.entities.find((e) => e.id === 'climate.hall').mode, 'read');
    assert.equal((await s.svc.readState({ entity: 'lock.front_door' })).entities.length, 0);
    r = await s.svc.readState({ query: 'kitchen' });
    assert.deepEqual(r.entities.map((e) => e.id), ['light.kitchen']);
    await s.svc.setAllow({ areas: ['bedroom'] });
    r = await s.svc.readState({});
    assert.deepEqual(r.entities.map((e) => e.id).sort(), ['light.bedroom', 'switch.fan_plug']);
    await s.svc.setAllow({ areas: [], entities: ['light.kitchen'] });
    r = await s.svc.readState({});
    assert.deepEqual(r.entities.map((e) => e.id), ['light.kitchen']);
  } finally { await s.close(); }
});

test('readState times (boards A6): Home Assistant\'s own time of each value; home_state keeps its shape', async () => {
  const s = await connected();
  try {
    const kitchen = s.fake.states.find((x) => x.entity_id === 'light.kitchen');
    kitchen.last_updated = '2026-12-20T10:00:00+00:00';
    kitchen.last_reported = '2026-12-20T10:05:00+00:00';
    const bedroom = s.fake.states.find((x) => x.entity_id === 'light.bedroom');
    bedroom.last_updated = '2026-12-20T09:00:00+00:00';
    const plain = await s.svc.readState({ entity: 'light.kitchen' });
    assert.equal('at' in plain.entities[0], false, 'home_state is unchanged');
    const timed = await s.svc.readState({ domain: 'light', times: true });
    const at = Object.fromEntries(timed.entities.map((e) => [e.id, e.at]));
    assert.equal(at['light.kitchen'], Date.parse('2026-12-20T10:05:00Z'), 'last_reported first');
    assert.equal(at['light.bedroom'], Date.parse('2026-12-20T09:00:00Z'), 'else last_updated');
    const fan = await s.svc.readState({ entity: 'switch.fan_plug', times: true });
    assert.equal(fan.entities[0].at, 0, 'no time given: 0');
  } finally { await s.close(); }
});

test('areas chosen but Home Assistant cannot name them: nothing is shown (fail closed)', async () => {
  const s = await connected({ fake: { templateWorks: false } });
  try {
    const t = await s.svc.test();
    assert.equal(t.areas, null);
    await s.svc.setAllow({ areas: ['Kitchen'] });
    const r = await s.svc.readState({});
    assert.equal(r.entities.length, 0);
    assert.equal(r.areasKnown, false);
  } finally { await s.close(); }
});

test('a light is switched with no question; the service call carries only fixed data (ERIX apply)', async () => {
  const s = await connected();
  try {
    const r = await s.svc.action({ entity: 'light.kitchen', action: 'turn_on', value: 60 });
    assert.equal(r.ok, true);
    assert.equal(r.entity.state, 'on');
    assert.equal(s.asked.length, 0);
    const post = s.fake.calls.find((c) => c.method === 'POST' && c.url.startsWith('/api/services/'));
    assert.equal(post.url, '/api/services/light/turn_on');
    assert.deepEqual(post.body, { entity_id: 'light.kitchen', brightness_pct: 60 });
  } finally { await s.close(); }
});

test('outside the allowlist, read only, unknown, or an action that does not exist: nothing is called', async () => {
  const s = await connected();
  try {
    assert.equal((await s.svc.action({ entity: 'lock.front_door', action: 'unlock' })).code, 'not_allowed');
    assert.equal((await s.svc.action({ entity: 'climate.hall', action: 'set_temperature', value: 25 })).code, 'read_only');
    assert.equal((await s.svc.action({ entity: 'automation.night', action: 'turn_off' })).code, 'not_allowed');
    assert.equal((await s.svc.action({ entity: 'light.ghost', action: 'turn_on' })).code, 'not_allowed');
    assert.equal((await s.svc.action({ entity: 'light.kitchen', action: 'unlock' })).code, 'action_invalid');
    assert.equal((await s.svc.action({ entity: 'light.kitchen; rm', action: 'turn_on' })).code, 'entity_invalid');
    await s.svc.setAllow({ areas: ['Bedroom'] });
    assert.equal((await s.svc.action({ entity: 'light.kitchen', action: 'turn_on' })).code, 'not_allowed');
    assert.ok(!s.fake.calls.some((c) => c.url.startsWith('/api/services/')));
  } finally { await s.close(); }
});

test('a lock asks on the approval banner EVERY time; declined = not done (ERIX gate)', async () => {
  let answer = false;
  const s = await connected({ askUser: async () => answer });
  try {
    await s.svc.setAllow({ domains: { lock: 'approve', cover: 'approve' } });
    let r = await s.svc.action({ entity: 'lock.front_door', action: 'unlock' });
    assert.equal(r.code, 'declined');
    assert.equal(s.asked.length, 1);
    assert.match(s.asked[0].summary, /Unlock the lock "Front door"/);
    assert.equal(s.asked[0].timeoutSecs, 40);
    assert.ok(!s.fake.calls.some((c) => c.url.startsWith('/api/services/')));
    answer = true;
    r = await s.svc.action({ entity: 'lock.front_door', action: 'unlock' });
    assert.equal(r.ok, true);
    assert.equal(r.approved, true);
    assert.equal(r.entity.state, 'unlocked');
    r = await s.svc.action({ entity: 'lock.front_door', action: 'lock' });
    assert.equal(r.ok, true);
    assert.equal(s.asked.length, 3);
    r = await s.svc.action({ entity: 'cover.garage', action: 'open_cover' });
    assert.match(s.asked[3].summary, /garage door "Garage"/);
    assert.equal(r.ok, true);
  } finally { await s.close(); }
});

test('locked: refused before, and refused again when the lock came on during the question', async () => {
  const locked = { value: true };
  const s = await (async () => {
    const fake = await fakeHA();
    const made = makeService({ locked, askUser: async () => { locked.value = true; return true; } });
    locked.value = false;
    await made.svc.setConnection({ url: fake.url, token: TOKEN });
    return { ...made, fake, close: () => new Promise((r) => fake.server.close(r)) };
  })();
  try {
    await s.svc.setAllow({ domains: { lock: 'approve' } });
    locked.value = true;
    assert.equal((await s.svc.readState({})).code, 'locked');
    assert.equal((await s.svc.test()).code, 'locked');
    assert.equal(s.svc.status().url, '');
    locked.value = false;
    const r = await s.svc.action({ entity: 'lock.front_door', action: 'unlock' });
    assert.equal(r.code, 'locked');
    assert.ok(!s.fake.calls.some((c) => c.url.startsWith('/api/services/')));
  } finally { await s.close(); }
});

test('forget deletes the saved address and token', async () => {
  const s = await connected();
  try {
    const st = await s.svc.forget();
    assert.equal(st.configured, false);
    assert.equal((await s.svc.readState({})).code, 'not_configured');
  } finally { await s.close(); }
});

test('not connected: every call says so, nothing is fetched', async () => {
  const s = makeService();
  assert.equal((await s.svc.readState({})).code, 'not_configured');
  assert.equal((await s.svc.action({ entity: 'light.kitchen', action: 'turn_on' })).code, 'not_configured');
  assert.equal((await s.svc.test()).code, 'not_configured');
  assert.equal(s.svc.status().configured, false);
});
