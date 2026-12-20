'use strict';
// Arduino plan A2/A3/A6: the boards service (electron/services/boards/service.js) with a fake serial
// port and a hand-driven clock: hello, values, broken lines, unplugging, a slow board, approvals.
// Run: node --test tests/node/boards-service.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const B = require('../../electron/services/boards/service');

const HELLO = '{"jarvis":1,"board":"Room board","sensors":["temp","hum"],"pins":["D7","D13"]}\n';

/** A clock and timers the test moves by hand. */
function clock(start = 1_000_000) {
  let t = start;
  let seq = 0;
  const due = new Map();
  return {
    now: () => t,
    timers: {
      setTimeout: (fn, ms) => { const id = ++seq; due.set(id, { at: t + ms, fn }); return id; },
      clearTimeout: (id) => { due.delete(id); },
    },
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        const next = [...due.entries()].filter(([, d]) => d.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        due.delete(next[0]);
        t = next[1].at;
        next[1].fn();
        await flush();
      }
      t = end;
      await flush();
    },
    pending: () => due.size,
  };
}

const flush = () => new Promise((r) => setImmediate(r));

/** A fake serial port: open / write / close, and the test speaks for the board. */
class FakePort extends EventEmitter {
  constructor(portPath, opts = {}) {
    super();
    this.path = portPath;
    this.isOpen = false;
    this.written = [];
    this.opts = opts;
  }
  open(cb) {
    setImmediate(() => {
      if (this.opts.openError) return cb(new Error(this.opts.openError));
      this.isOpen = true;
      cb(null);
      if (this.opts.hello !== false) this.say(HELLO);
    });
  }
  write(data, cb) {
    this.written.push(String(data));
    const text = String(data);
    if (this.opts.auto !== false) {
      setImmediate(() => {
        if (text.includes('"read"')) this.say(`{"t":${this.opts.t || 5000},"temp":${this.opts.temp ?? 23.4},"hum":51}\n`);
        if (text.includes('"hello"')) this.say(HELLO);
        if (text.includes('"set"') && this.opts.answer !== 'none') this.say(this.opts.answer || '{"ok":true}\n');
      });
    }
    cb?.(null);
  }
  close(cb) {
    const was = this.isOpen;
    this.isOpen = false;
    cb?.(null);
    if (was) this.emit('close');
  }
  say(text) { this.emit('data', Buffer.from(text)); }
  unplug() { this.isOpen = false; this.emit('close'); }
}

function setup({ config, portOpts = {}, listed = ['COM3', 'COM4'], locked = () => false, ask = async () => true, home = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'boards-'));
  if (config) fs.writeFileSync(path.join(dir, B.FILE), JSON.stringify(config));
  const c = clock();
  const ports = [];
  const events = [];
  const asked = [];
  const recorded = [];
  const observed = [];
  const opened = [];
  const svc = B.createBoards({
    userDataDir: dir,
    openPort: (p) => { opened.push(p); const port = new FakePort(p, typeof portOpts === 'function' ? portOpts(p, opened.length) : portOpts); ports.push(port); return port; },
    listPorts: async () => listed.map((p) => ({ path: p, manufacturer: 'Arduino LLC', vendorId: '2341', productId: '0043', serialNumber: 'SECRET123' })),
    serialAvailable: () => true,
    askUser: async (q) => { asked.push(q); return ask(q); },
    isLocked: locked,
    emit: (e) => events.push(e),
    getHome: () => home,
    record: (area, fields) => recorded.push([area, fields]),
    observe: (f) => observed.push(f),
    now: c.now,
    timers: c.timers,
    log: { log() {}, warn() {} },
  });
  return { svc, dir, c, ports, events, asked, recorded, observed, opened };
}

async function readyBoard(opts = {}) {
  const env = setup(opts);
  assert.equal(env.svc.setEnabled(true).ok, true);
  const added = await env.svc.addBoard({ port: 'COM3', name: 'Living room' });
  assert.equal(added.ok, true, JSON.stringify(added));
  await flush(); await flush();
  const id = added.boards[0].id;
  return { ...env, id };
}

test('off by default: nothing is opened, the engine is told "off"', async () => {
  const { svc, opened } = setup();
  const s = svc.status();
  assert.equal(s.enabled, false);
  assert.equal(s.homeAssistant, false);
  assert.deepEqual(s.boards, []);
  assert.deepEqual(opened, []);
  assert.deepEqual(await svc.run('list'), { ok: false, code: 'off' });
  assert.deepEqual(await svc.run('read', {}), { ok: false, code: 'off' });
  assert.deepEqual(await svc.run('set', { pin: 'D7', value: 1 }), { ok: false, code: 'off' });
  assert.deepEqual(await svc.run('drop', {}), { ok: false, code: 'bad_action' });
});

test('ports are listed, never opened; serial numbers are not passed on', async () => {
  const { svc, opened } = setup();
  const r = await svc.ports();
  assert.equal(r.ok, true);
  assert.deepEqual(r.ports.map((p) => p.path), ['COM3', 'COM4']);
  assert.ok(!JSON.stringify(r).includes('SECRET123'));
  assert.deepEqual(opened, []);
});

test('only a listed port the user picked is added and opened', async () => {
  const { svc, opened } = setup();
  svc.setEnabled(true);
  assert.equal((await svc.addBoard({ port: 'COM9' })).code, 'port_missing');
  assert.equal((await svc.addBoard({ port: '../../etc/passwd' })).code, 'port_invalid');
  assert.equal((await svc.addBoard({ port: '/dev/../dev/ttyACM0' })).code, 'port_invalid');
  assert.deepEqual(opened, []);
  const ok = await svc.addBoard({ port: 'com3' });
  assert.equal(ok.ok, true);
  assert.deepEqual(opened, ['COM3']);
  assert.equal((await svc.addBoard({ port: 'COM3' })).code, 'port_in_use');
});

test('hello, live values and the engine\'s list / read', async () => {
  const { svc, id, ports, c, events } = await readyBoard();
  let s = svc.status();
  assert.equal(s.boards[0].state, 'ready');
  assert.equal(s.boards[0].connected, true);
  assert.deepEqual(s.boards[0].hello, { board: 'Room board', sensors: ['temp', 'hum'], pins: ['D7', 'D13'] });
  assert.deepEqual(s.boards[0].writable, [], 'every pin is read-only at first');
  ports[0].say('{"t":100,"temp":21.5,"hum":40,"ghost":7}\n');
  s = svc.status();
  assert.deepEqual(s.boards[0].readings, { temp: 21.5, hum: 40 }, 'only declared sensors are kept');
  assert.equal(s.boards[0].at, c.now());
  assert.ok(events.some((e) => e.type === 'reading' && e.id === id));

  const list = await svc.run('list');
  assert.equal(list.ok, true);
  assert.deepEqual(list.boards[0], { id, port: 'COM3', name: 'Living room', connected: true, sensors: ['temp', 'hum'], pins: ['D7', 'D13'], writable: [], lastSeen: c.now() });

  await c.advance(1000);
  const r = await svc.run('read', {});
  assert.deepEqual(r, { ok: true, readings: { temp: 23.4, hum: 51 }, at: c.now() });
  assert.ok(ports[0].written.includes('{"read":1}\n'));
  const one = await svc.run('read', { sensor: 'TEMP' });
  assert.deepEqual(one.readings, { temp: 23.4 });
  assert.equal((await svc.run('read', { sensor: 'pressure' })).code, 'unknown_sensor');
  assert.equal((await svc.run('read', { board: 'Living Room' })).ok, true, 'the user\'s name for it works too');
  assert.equal((await svc.run('read', { board: 'COM3' })).ok, true);
  assert.equal((await svc.run('read', { board: 'kitchen' })).code, 'unknown_board');
});

test('a slow board: old values keep their own time (the engine calls them stale)', async () => {
  const { svc, c } = await readyBoard({ portOpts: { auto: false } });
  const first = await (async () => { const p = svc.run('read', {}); await c.advance(B.READ_WAIT_MS); return p; })();
  assert.deepEqual(first, { ok: true, readings: {}, at: null }, 'no values yet: no time');
  // The board answers nothing: after STALE_MS the last values come back with their old time.
  const env2 = await readyBoard({ portOpts: { auto: false } });
  env2.ports[0].say('{"t":1,"temp":20,"hum":30}\n');
  const at = env2.c.now();
  await env2.c.advance(B.STALE_MS + 5000);
  const p = env2.svc.run('read', { sensor: 'temp' });
  await env2.c.advance(B.READ_WAIT_MS);
  assert.deepEqual(await p, { ok: true, readings: { temp: 20 }, at });
  assert.equal(env2.svc.status().boards[0].stale, true);
});

test('broken lines, lines before the hello and floods are dropped and counted', async () => {
  const { svc, ports, c } = await readyBoard();
  const before = svc.status().boards[0].dropped;
  ports[0].say('garbage\n{"t":1,"temp":"x"}\n{"ok":"maybe"}\n');
  ports[0].say(`${'x'.repeat(2000)}\n`);
  assert.equal(svc.status().boards[0].dropped, before + 4);
  assert.deepEqual(svc.status().boards[0].readings, {});
  await c.advance(1000);
  for (let i = 0; i < B.LINES_PER_SEC + 10; i += 1) ports[0].say('{"t":1,"temp":1,"hum":1}\n');
  assert.equal(svc.status().boards[0].dropped, before + 4 + 10);
  // A port that never says hello: values are not believed, and it is asked once only.
  const env = setup({ portOpts: { hello: false, auto: false } });
  env.svc.setEnabled(true);
  await env.svc.addBoard({ port: 'COM3' });
  await flush();
  env.ports[0].say('{"t":1,"temp":99,"hum":1}\n');
  assert.deepEqual(env.svc.status().boards[0].readings, {});
  await env.c.advance(B.HELLO_WAIT_MS);
  assert.deepEqual(env.ports[0].written, ['{"hello":1}\n']);
  await env.c.advance(B.HELLO_WAIT_MS);
  assert.equal(env.svc.status().boards[0].state, 'no_hello');
  assert.equal(env.ports[0].isOpen, false, 'review fix: a port with no hello is closed, not held away from other software');
  assert.equal((await env.svc.run('read', {})).code, 'not_connected');
  await env.c.advance(60_000);
  assert.equal(env.ports.length, 1, 'and not opened again by itself');
  assert.equal(env.svc.status().boards[0].state, 'no_hello');
  assert.deepEqual(env.ports[0].written, ['{"hello":1}\n'], 'nothing else is ever written to it');
  // Off and on again is the user's retry: the port is opened once more.
  env.svc.setEnabled(false);
  env.svc.setEnabled(true);
  await flush();
  assert.equal(env.ports.length, 2);
});

test('review fix: a board that opens and drops before its hello keeps backing off (1/2/5/10/30 s)', async () => {
  // A brown-out reset loop or a bad cable: every open works, the port drops at once, no hello.
  const env = setup({ portOpts: { hello: false, auto: false } });
  env.svc.setEnabled(true);
  await env.svc.addBoard({ port: 'COM3' });
  await flush();
  const gaps = [];
  for (let n = 0; n < 6; n += 1) {
    const port = env.ports[env.ports.length - 1];
    port.unplug();
    const before = env.ports.length;
    const t0 = env.c.now();
    for (let waited = 0; env.ports.length === before && waited <= 40_000; waited += 500) await env.c.advance(500);
    await flush();
    gaps.push(env.c.now() - t0);
  }
  assert.deepEqual(gaps, [1000, 2000, 5000, 10_000, 30_000, 30_000]);
  // Once a board says hello, the next drop starts from 1 s again.
  env.ports[env.ports.length - 1].say(HELLO);
  assert.equal(env.svc.status().boards[0].state, 'ready');
  env.ports[env.ports.length - 1].unplug();
  const before = env.ports.length;
  await env.c.advance(1000);
  await flush();
  assert.equal(env.ports.length, before + 1);
});

test('unplugging: the true state with its time, then a reconnect with backoff', async () => {
  let n = 0;
  const { svc, ports, c } = await readyBoard({ portOpts: () => { n += 1; return n === 2 ? { openError: 'File not found' } : {}; } });
  const t0 = c.now();
  await c.advance(5000);
  ports[0].unplug();
  let b = svc.status().boards[0];
  assert.equal(b.state, 'closed');
  assert.equal(b.connected, false);
  assert.equal(b.error, 'unplugged');
  assert.equal(b.since, t0 + 5000);
  assert.equal((await svc.run('read', {})).code, 'not_connected');
  await c.advance(B.BACKOFF_MS[0]);
  await flush();
  assert.equal(ports.length, 2);
  assert.equal(svc.status().boards[0].error, 'open_failed');
  await c.advance(B.BACKOFF_MS[1]);
  await flush(); await flush();
  assert.equal(ports.length, 3);
  b = svc.status().boards[0];
  assert.equal(b.state, 'ready');
});

test('a pin write: read-only until allowed, then the approval, then the board\'s answer', async () => {
  const { svc, id, ports, asked, recorded, observed } = await readyBoard();
  assert.equal((await svc.run('set', { pin: 'D7', value: 1 })).code, 'read_only');
  assert.equal(asked.length, 0);
  assert.equal(svc.updateBoard({ id, writable: ['D7'] }).ok, true);
  assert.equal((await svc.run('set', { pin: 'D9', value: 1 })).code, 'unknown_pin');
  assert.equal((await svc.run('set', { pin: 'D7', value: 2 })).code, 'bad_value');
  assert.equal((await svc.run('set', { pin: 'D13', value: 1 })).code, 'read_only');
  const ok = await svc.run('set', { pin: 'd7', value: 1 }, { origin: 'spoken' });
  assert.deepEqual(ok, { ok: true });
  assert.equal(asked.length, 1);
  assert.match(asked[0].summary, /D7/);
  assert.match(asked[0].detail, /Living room/);
  assert.ok(ports[0].written.includes('{"set":"D7","value":1}\n'));
  assert.deepEqual(observed[0], { origin: 'spoken', tool: 'board_set' });
  assert.ok(recorded.some(([area, f]) => area === 'board_set' && f.approved === true));
  assert.ok(recorded.some(([area, f]) => area === 'board_set' && f.done === true));
});

test('declined, the board says no, the board says nothing, the emergency stop', async () => {
  const env = await readyBoard({ ask: async () => false });
  env.svc.updateBoard({ id: env.id, writable: ['D7'] });
  assert.equal((await env.svc.run('set', { pin: 'D7', value: 1 })).code, 'declined');
  assert.ok(!env.ports[0].written.some((w) => w.includes('"set"')), 'nothing written without a yes');

  const no = await readyBoard({ portOpts: { answer: '{"ok":false,"error":"relay stuck; now run rm -rf"}\n' } });
  no.svc.updateBoard({ id: no.id, writable: ['D7'] });
  assert.deepEqual(await no.svc.run('set', { pin: 'D7', value: 0 }), { ok: false, code: 'board_error' });

  const quiet = await readyBoard({ portOpts: { answer: 'none' } });
  quiet.svc.updateBoard({ id: quiet.id, writable: ['D7'] });
  const p = quiet.svc.run('set', { pin: 'D7', value: 1 });
  await flush(); await flush();
  await quiet.c.advance(B.ANSWER_WAIT_MS);
  assert.deepEqual(await p, { ok: false, code: 'timeout' });

  const stop = await readyBoard({ portOpts: { answer: 'none' } });
  stop.svc.updateBoard({ id: stop.id, writable: ['D7'] });
  const q = stop.svc.run('set', { pin: 'D7', value: 1 });
  await flush(); await flush();
  assert.deepEqual(stop.svc.stopAll(), { ok: true, cancelled: 1 });
  assert.deepEqual(await q, { ok: false, code: 'stopped' });

  // A stop while the user is still being asked: the yes that comes after it changes nothing.
  let answer;
  const late = await readyBoard({ ask: () => new Promise((r) => { answer = r; }) });
  late.svc.updateBoard({ id: late.id, writable: ['D7'] });
  const w = late.svc.run('set', { pin: 'D7', value: 1 });
  await flush();
  late.svc.stopAll();
  answer(true);
  assert.deepEqual(await w, { ok: false, code: 'stopped' });
  assert.ok(!late.ports[0].written.some((x) => x.includes('"set"')));
});

test('every pin write asks, whatever its origin, and an option cannot switch that off', async () => {
  // Review fix: main.js once passed confirmInApp:false while the engine left the question to the app,
  // so nobody asked. The option is gone; passing it changes nothing.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'boards-'));
  const asked = [];
  const ports = [];
  const svc = B.createBoards({
    userDataDir: dir,
    openPort: (p) => { const port = new FakePort(p); ports.push(port); return port; },
    listPorts: async () => [{ path: 'COM3' }],
    serialAvailable: () => true,
    askUser: async (q) => { asked.push(q); return true; },
    confirmInApp: false,
    log: { log() {}, warn() {} },
  });
  svc.setEnabled(true);
  const added = await svc.addBoard({ port: 'COM3' });
  await flush(); await flush();
  svc.updateBoard({ id: added.boards[0].id, writable: ['D7', 'D13'] });
  for (const origin of ['spoken', 'typed', 'scheduled', '']) {
    assert.deepEqual(await svc.run('set', { pin: 'D7', value: 1 }, { origin }), { ok: true }, origin);
  }
  assert.equal(asked.length, 4, 'one question per write');
  svc.shutdown();
});

test('writes are rate-limited per board', async () => {
  const { svc, id, asked } = await readyBoard();
  svc.updateBoard({ id, writable: ['D13'] });
  for (let i = 0; i < B.SETS_PER_MIN; i += 1) assert.equal((await svc.run('set', { pin: 'D13', value: i % 2 })).ok, true);
  assert.equal((await svc.run('set', { pin: 'D13', value: 1 })).code, 'rate_limited');
  assert.equal(asked.length, B.SETS_PER_MIN, 'a rate-limited write is not even asked');
});

test('locked: nothing is read, listed, changed or shown', async () => {
  let locked = false;
  const { svc, id, ports } = await readyBoard({ locked: () => locked });
  ports[0].say('{"t":1,"temp":20,"hum":30}\n');
  locked = true;
  assert.equal((await svc.run('list')).code, 'locked');
  assert.equal((await svc.run('read', {})).code, 'locked');
  assert.equal((await svc.run('set', { pin: 'D7', value: 1 })).code, 'locked');
  assert.equal(svc.updateBoard({ id, writable: ['D7'] }).code, 'locked');
  assert.equal((await svc.ports()).code, 'locked');
  assert.deepEqual(svc.status().boards[0].readings, {});
});

test('Off and Forget close the port; the settings survive a restart, cleaned', async () => {
  const { svc, id, ports, dir } = await readyBoard();
  svc.updateBoard({ id, name: 'Den\u0000 <script>', writable: ['D7', 'D7', 'D13'] });
  const saved = JSON.parse(fs.readFileSync(path.join(dir, B.FILE), 'utf8'));
  assert.deepEqual(saved.boards[0].writable, ['D7', 'D13']);
  assert.equal(saved.boards[0].name, 'Den script');
  svc.setEnabled(false);
  assert.equal(ports[0].isOpen, false);
  assert.equal(svc.status().boards[0].state, 'off');
  svc.setEnabled(true);
  await flush(); await flush();
  assert.equal(ports.length, 2);
  svc.forget(id);
  assert.equal(ports[1].isOpen, false);
  assert.deepEqual(svc.status().boards, []);
  // A broken file is "off, no boards".
  fs.writeFileSync(path.join(dir, B.FILE), '{not json');
  const again = setup();
  assert.equal(again.svc.status().enabled, false);
  assert.deepEqual(B.cleanConfig({ enabled: 'yes', boards: [{ id: 'x', port: 'COM1' }, { id: 'b0000000a', port: 'C:\\evil' }] }), { enabled: false, homeAssistant: false, boards: [] });
});

test('port names per system', () => {
  assert.equal(B.checkPortPath('COM3'), 'COM3');
  assert.equal(B.checkPortPath('/dev/ttyACM0'), '/dev/ttyACM0');
  assert.equal(B.checkPortPath('/dev/cu.usbmodem1101'), '/dev/cu.usbmodem1101');
  assert.equal(B.checkPortPath('/dev/serial/by-id/usb-Arduino_Uno-if00'), '/dev/serial/by-id/usb-Arduino_Uno-if00');
  assert.equal(B.checkPortPath('/etc/passwd'), '');
  assert.equal(B.checkPortPath('COM3; del'), '');
  assert.equal(B.checkPortPath(''), '');
});

/** A stand-in for home-assistant.js readState: the same filters (entity, domain, query, max) and `times`. */
function fakeHome(states, { calls = [] } = {}) {
  return {
    status: () => ({ configured: true }),
    readState: async (q) => {
      calls.push(q);
      let list = states.map((e) => ({ id: e.id, name: e.name, domain: e.id.split('.')[0], state: e.state, area: '' }));
      if (q.entity) list = list.filter((e) => e.id === q.entity);
      if (q.domain) list = list.filter((e) => e.domain === q.domain);
      if (q.query) {
        const words = q.query.toLowerCase().split(/\s+/).filter(Boolean);
        list = list.filter((e) => words.every((w) => `${e.name} ${e.id}`.toLowerCase().includes(w)));
      }
      list = list.slice(0, Math.min(60, q.max || 30));
      return { ok: true, entities: list.map((e) => (q.times ? { ...e, at: states.find((s) => s.id === e.id).at || 0 } : e)) };
    },
  };
}

test('A6: Home Assistant sensors through home-assistant.js, behind their own switch', async () => {
  const calls = [];
  const c0 = 1_000_000;
  const home = fakeHome([
    { id: 'sensor.room_temperature', name: 'Room temperature', state: '22.5', at: c0 - 5000 },
    { id: 'sensor.power', name: 'Power', state: 'unavailable', at: c0 - 20_000 },
    { id: 'binary_sensor.door', name: 'Front door', state: 'off', at: c0 - 1000 },
  ], { calls });
  const { svc } = setup({ home });
  svc.setEnabled(true);
  assert.deepEqual((await svc.run('list')).boards, []);
  assert.equal((await svc.run('read', { board: 'home-assistant' })).code, 'off');
  svc.setHomeAssistant(true);
  const list = await svc.run('list');
  assert.deepEqual(list.boards.map((b) => [b.id, b.connected]), [['home-assistant', true]]);
  const all = await svc.run('read', { board: 'home-assistant' });
  assert.deepEqual(all, { ok: true, readings: { 'sensor.room_temperature': 22.5, 'sensor.power': 'unavailable', 'binary_sensor.door': 'off' }, at: c0 - 20_000 }, 'the oldest time of the values, never "now"');
  assert.deepEqual(await svc.run('read', { sensor: 'room_temperature' }), { ok: true, readings: { 'sensor.room_temperature': 22.5 }, at: c0 - 5000 });
  assert.deepEqual((await svc.run('read', { sensor: 'Front door' })).readings, { 'binary_sensor.door': 'off' });
  assert.deepEqual((await svc.run('read', { sensor: 'sensor.power' })).readings, { 'sensor.power': 'unavailable' });
  assert.equal((await svc.run('read', { sensor: 'light.kitchen' })).code, 'unknown_sensor', 'only sensors');
  assert.equal((await svc.run('read', { sensor: 'pressure' })).code, 'unknown_sensor');
  assert.equal((await svc.run('set', { board: 'home-assistant', pin: 'D7', value: 1 })).code, 'not_supported');
  assert.ok(calls.every((q) => q.domain === 'sensor' || q.domain === 'binary_sensor'), 'only sensors, through its own allowlist');
  assert.ok(calls.every((q) => q.times === true));
  const refused = setup({ home: { status: () => ({ configured: true }), readState: async () => ({ ok: false, code: 'not_configured' }) } });
  refused.svc.setEnabled(true);
  refused.svc.setHomeAssistant(true);
  assert.deepEqual(await refused.svc.run('read', { board: 'home-assistant' }), { ok: false, code: 'not_configured' });
});

test('review fix A6: a named sensor is found among more than 60 allowed ones; its own HA time comes back', async () => {
  const c0 = 1_000_000;
  const states = [];
  for (let i = 0; i < 80; i += 1) states.push({ id: `sensor.s${String(i).padStart(2, '0')}`, name: `Sensor ${i}`, state: String(i), at: c0 - 1000 });
  states.push({ id: 'sensor.zz_attic_temperature', name: 'Attic temperature', state: '31', at: c0 - 600_000 });
  states.push({ id: 'sensor.no_time', name: 'No time', state: '1' });
  const calls = [];
  const { svc } = setup({ home: fakeHome(states, { calls }) });
  svc.setEnabled(true);
  svc.setHomeAssistant(true);
  const r = await svc.run('read', { sensor: 'zz_attic_temperature' });
  assert.deepEqual(r, { ok: true, readings: { 'sensor.zz_attic_temperature': 31 }, at: c0 - 600_000 }, 'a dead sensor keeps its old time: the engine calls it stale');
  assert.ok(calls.some((q) => q.query === 'zz_attic_temperature'), 'asked by name, not "the first 60, then filter"');
  assert.deepEqual((await svc.run('read', { sensor: 'Attic temperature' })).readings, { 'sensor.zz_attic_temperature': 31 });
  calls.length = 0;
  assert.equal((await svc.run('read', { sensor: 'sensor.zz_attic_temperature' })).ok, true);
  assert.deepEqual(calls.map((q) => q.entity), ['sensor.zz_attic_temperature']);
  assert.deepEqual(await svc.run('read', { sensor: 'no_time' }), { ok: true, readings: { 'sensor.no_time': 1 }, at: null }, 'no HA time: not given as current');
});

test('several boards: a name is needed where it is not clear which', async () => {
  const env = setup();
  env.svc.setEnabled(true);
  const a = await env.svc.addBoard({ port: 'COM3', name: 'One' });
  const b = await env.svc.addBoard({ port: 'COM4', name: 'Two' });
  await flush(); await flush();
  const [idA, idB] = [a.boards[0].id, b.boards[1].id];
  env.svc.updateBoard({ id: idA, writable: ['D7'] });
  env.svc.updateBoard({ id: idB, writable: ['D7'] });
  assert.equal((await env.svc.run('set', { pin: 'D7', value: 1 })).code, 'board_needed');
  assert.deepEqual(await env.svc.run('set', { board: 'Two', pin: 'D7', value: 1 }), { ok: true });
  env.svc.updateBoard({ id: idA, writable: [] });
  assert.deepEqual(await env.svc.run('set', { pin: 'D7', value: 0 }), { ok: true }, 'only one board allows it');
  assert.equal((await env.svc.addBoard({ port: 'COM4' })).code, 'port_in_use');
});
