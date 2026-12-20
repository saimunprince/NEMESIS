'use strict';
// Arduino plan A2/A3/A5: the boards IPC channels (argument checks, window events), the engine bridge
// (`board` event → POST /board/result), the emergency stop target, the tool list and the rule table.
// Stand-ins only: no serial port is opened.
// Run: node --test tests/node/boards-handlers.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { handlers, invoke } = require('./_ipc-electron-stub');
const { registerBoards } = require('../../electron/main/ipc/boards-handlers');

const CHANNELS = ['boards:status', 'boards:ports', 'boards:set-enabled', 'boards:set-home', 'boards:add', 'boards:update', 'boards:forget', 'boards:read-now'];

class QuietPort extends EventEmitter {
  constructor() { super(); this.isOpen = false; this.written = []; }
  open(cb) { setImmediate(() => { this.isOpen = true; cb(null); this.emit('data', Buffer.from('{"jarvis":1,"board":"B","sensors":["temp"],"pins":["D7"]}\n')); }); }
  write(d, cb) { this.written.push(String(d)); cb?.(null); }
  close(cb) { this.isOpen = false; cb?.(null); }
}

function setup({ isLocked = () => false } = {}) {
  const sent = [];
  const opened = [];
  const win = { isDestroyed: () => false, webContents: { send: (ch, p) => sent.push({ ch, p }) } };
  const service = registerBoards({
    userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'boards-ipc-')),
    isLocked,
    askUser: async () => false,
    getWindow: () => win,
    openPort: (p) => { opened.push(p); return new QuietPort(); },
    listPorts: async () => [{ path: 'COM5', friendlyName: 'USB-SERIAL CH340 (COM5)' }],
    serialAvailable: () => true,
    log: { log() {}, warn() {} },
  });
  return { service, sent, opened };
}

test('all channels are registered, and each is in the preload allowlist and the typed IPC table', () => {
  setup();
  const preload = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'preload.js'), 'utf8');
  const types = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'types', 'ipc.ts'), 'utf8');
  for (const ch of CHANNELS) {
    assert.ok(handlers.has(ch), ch);
    assert.ok(preload.includes(`'${ch}',`), `preload: ${ch}`);
    assert.ok(types.includes(`'${ch}':`), `ipc.ts: ${ch}`);
  }
  assert.ok(types.includes("'boards:event':"));
  assert.ok(!handlers.has('boards:set-pin'), 'no channel writes a pin');
});

test('arguments are checked before the service sees them', async () => {
  setup();
  assert.equal((await invoke('boards:set-enabled', null)).code, 'bad_request');
  assert.equal((await invoke('boards:set-enabled', { enabled: 'yes' })).code, 'bad_request');
  assert.equal((await invoke('boards:add', { port: 5 })).code, 'bad_request');
  assert.equal((await invoke('boards:add', { port: 'COM5'.repeat(60) })).code, 'bad_request');
  assert.equal((await invoke('boards:update', { id: 'nope' })).code, 'bad_request');
  assert.equal((await invoke('boards:update', { id: 'b0000000a', writable: ['D7; x'] })).code, 'bad_request');
  assert.equal((await invoke('boards:update', { id: 'b0000000a', writable: 'D7' })).code, 'bad_request');
  assert.equal((await invoke('boards:forget', { id: '__proto__' })).code, 'bad_request');
  assert.equal((await invoke('boards:read-now', {})).code, 'bad_request');
});

test('the Settings flow: on, list ports, add, allow a pin, forget; the window hears each change', async () => {
  const { sent, opened } = setup();
  let s = await invoke('boards:status');
  assert.equal(s.enabled, false);
  assert.equal(s.available, true);
  const ports = await invoke('boards:ports');
  assert.deepEqual(ports.ports, [{ path: 'COM5', label: 'USB-SERIAL CH340 (COM5)', vendorId: '', productId: '', inUse: false }]);
  assert.deepEqual(opened, []);
  s = await invoke('boards:set-enabled', { enabled: true });
  assert.equal(s.enabled, true);
  s = await invoke('boards:add', { port: 'COM5', name: 'Desk' });
  assert.equal(s.ok, true);
  assert.deepEqual(opened, ['COM5']);
  const id = s.boards[0].id;
  await new Promise((r) => setImmediate(r));
  s = await invoke('boards:update', { id, writable: ['D7'] });
  assert.deepEqual(s.boards[0].writable, ['D7']);
  s = await invoke('boards:set-home', { enabled: true });
  assert.equal(s.homeAssistant, true);
  s = await invoke('boards:forget', { id });
  assert.deepEqual(s.boards, []);
  assert.ok(sent.every((e) => e.ch === 'boards:event'));
  assert.ok(sent.some((e) => e.p.type === 'changed'));
});

test('locked: changes are refused', async () => {
  setup({ isLocked: () => true });
  assert.equal((await invoke('boards:set-enabled', { enabled: true })).code, 'locked');
  assert.equal((await invoke('boards:ports')).code, 'locked');
});

test('voice-beta-manager: the engine\'s board event goes to the service and the result back to /board/result', async () => {
  const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');
  const calls = [];
  const seen = [];
  const boards = { run: async (action, args, ctx) => { seen.push([action, args, ctx]); return { ok: true, boards: [] }; }, isEnabled: () => true };
  const mgr = new VoiceBetaManager({ userDataDir: os.tmpdir() });
  mgr.setBoards(boards);
  mgr._request = async (method, route, body) => { calls.push([method, route, body]); return { status: 200, data: { ok: true } }; };
  await mgr._onBoard({ event: 'board', id: 'abc123', action: 'list', args: {} });
  assert.deepEqual(calls[0], ['POST', '/board/result', { id: 'abc123', result: { ok: true, boards: [] } }]);
  await mgr._onBoard({ event: 'board', id: 'abc124', action: 'set', args: { pin: 'D7', value: 1, origin: 'spoken' } });
  assert.deepEqual(seen[1], ['set', { pin: 'D7', value: 1, origin: 'spoken' }, { origin: 'spoken' }]);
  await mgr._onBoard({ event: 'board', id: 'abc125', action: 'flash', args: {} });
  assert.deepEqual(calls[2][2].result, { ok: false, code: 'bad_action' });
  await mgr._onBoard({ event: 'board', id: '../bad', action: 'list', args: {} });
  assert.equal(calls.length, 3, 'bad ids are dropped');
  const bare = new VoiceBetaManager({ userDataDir: os.tmpdir() });
  const bareCalls = [];
  bare._request = async (m, r, b) => { bareCalls.push(b); return { status: 200, data: {} }; };
  await bare._onBoard({ id: 'x1', action: 'read', args: {} });
  assert.deepEqual(bareCalls[0].result, { ok: false, code: 'unavailable' });
  const broken = new VoiceBetaManager({ userDataDir: os.tmpdir() });
  broken.setBoards({ run: async () => { throw new Error('boom'); } });
  const brokenCalls = [];
  broken._request = async (m, r, b) => { brokenCalls.push(b); return { status: 200, data: {} }; };
  await broken._onBoard({ id: 'x2', action: 'read', args: {} });
  assert.deepEqual(brokenCalls[0].result, { ok: false, code: 'failed' });
});

test('the board tools are offered only while Boards is on', () => {
  const { unavailableTools, BOARD_TOOLS } = require('../../electron/services/tool-availability');
  assert.deepEqual(BOARD_TOOLS, ['board_list', 'board_read', 'board_set']);
  const off = unavailableTools({ boards: { isEnabled: () => false } });
  for (const name of BOARD_TOOLS) assert.ok(off.has(name), name);
  const on = unavailableTools({ boards: { isEnabled: () => true } });
  for (const name of BOARD_TOOLS) assert.ok(!on.has(name), name);
  assert.equal(unavailableTools({}).size, 0, 'no service: nothing left out');
});

test('the emergency stop reaches the boards', async () => {
  const { createEmergencyStop, TARGETS } = require('../../electron/services/emergency-stop');
  assert.ok(TARGETS.includes('boards'));
  let reached = 0;
  const stop = createEmergencyStop({ targets: { boards: () => { reached += 1; return { ok: true, cancelled: 0 }; } }, record: () => {}, log: { log() {}, warn() {} } });
  const r = await stop.stopAll('app');
  assert.equal(reached, 1);
  assert.deepEqual(r.results.boards, { ok: true, cancelled: 0 });
});

test('rule table: device_control asks everywhere; a pin write is written down only when the table disagrees', () => {
  const safety = require('../../electron/services/safety');
  for (const origin of [...safety.rules.ORIGINS, undefined]) assert.equal(safety.decide('device_control', origin ? { origin } : {}).effect, 'confirm', String(origin));
  assert.equal(safety.decide('device_control', { origin: 'local_voice' }).risk, 'high');
  const written = [];
  safety.configure({ record: (kind, fields) => written.push([kind, fields]) });
  safety.observeBoardSet({ origin: 'spoken' });
  safety.observeBoardSet({ origin: 'scheduled' });
  safety.observeBoardSet({ origin: 'martian' });
  assert.deepEqual(written, [], 'today asks, the table asks: nothing to write down');
  assert.doesNotThrow(() => safety.observeBoardSet(null));
  safety.configure({});
});

// ── review fix: main.js's own wiring must make every pin write ask (plan section 4, decision 2) ──

/** The options object main.js passes to registerBoards, evaluated from main.js's own text with stand-ins. */
function mainJsBoardOptions({ askUser, userDataDir }) {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  const head = "services.boards = require('./main/ipc/boards-handlers').registerBoards(";
  const at = src.indexOf(head);
  assert.ok(at > 0, 'main.js registers the boards service');
  // The object literal: from its "{" to the matching "}".
  let i = at + head.length;
  assert.equal(src[i], '{');
  let depth = 0;
  let end = -1;
  for (let j = i; j < src.length; j += 1) {
    if (src[j] === '{') depth += 1;
    else if (src[j] === '}') { depth -= 1; if (depth === 0) { end = j + 1; break; } }
  }
  const literal = src.slice(i, end);
  const services = { voiceBeta: { askUser } };
  const fakeRequire = (p) => {
    if (p === './services/security-log') return { recordRisk: () => {} };
    if (p === './services/safety') return { observeBoardSet: () => {} };
    throw new Error(`unexpected require in the boards wiring: ${p}`);
  };
  // eslint-disable-next-line no-new-func
  const build = new Function('services', 'userDataDir', 'heldOrLocked', 'mainWindow', 'console', 'require', `return (${literal});`);
  return { literal, options: build(services, userDataDir, () => false, null, { log() {}, warn() {} }, fakeRequire) };
}

class AnsweringPort extends QuietPort {
  write(d, cb) { super.write(d, cb); if (String(d).includes('"set"')) setImmediate(() => this.emit('data', Buffer.from('{"ok":true}\n'))); }
}

async function wiredFromMainJs(answer) {
  const asked = [];
  const askUser = async (q) => { asked.push(q); return answer; };
  const { literal, options } = mainJsBoardOptions({ askUser, userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'boards-main-')) });
  let port;
  const service = registerBoards({
    ...options,
    openPort: () => (port = new AnsweringPort()),
    listPorts: async () => [{ path: 'COM3' }],
    serialAvailable: () => true,
  });
  service.setEnabled(true);
  const added = await service.addBoard({ port: 'COM3' });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(service.updateBoard({ id: added.boards[0].id, writable: ['D7'] }).ok, true);
  return { service, asked, literal, written: () => port.written.filter((w) => w.includes('"set"')) };
}

test('main.js wiring: a pin write asks the user on the banner (a no writes nothing)', async () => {
  const no = await wiredFromMainJs(false);
  assert.ok(!/confirmInApp/.test(no.literal), 'main.js does not switch the question off');
  const r = await no.service.run('set', { pin: 'D7', value: 1, origin: 'scheduled' }, { origin: 'scheduled' });
  assert.deepEqual(r, { ok: false, code: 'declined' });
  assert.equal(no.asked.length, 1, 'askUser was called');
  assert.match(no.asked[0].summary, /D7/);
  assert.deepEqual(no.written(), [], 'nothing written without a yes');
  no.service.shutdown();

  const yes = await wiredFromMainJs(true);
  assert.deepEqual(await yes.service.run('set', { pin: 'D7', value: 1 }, { origin: 'spoken' }), { ok: true });
  assert.equal(yes.asked.length, 1);
  assert.deepEqual(yes.written(), ['{"set":"D7","value":1}\n']);
  yes.service.shutdown();
});

test('the question cannot be switched off: a confirmInApp:false option is ignored', async () => {
  const asked = [];
  let port;
  const service = registerBoards({
    userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'boards-noskip-')),
    isLocked: () => false,
    askUser: async (q) => { asked.push(q); return false; },
    getWindow: () => null,
    confirmInApp: false,
    openPort: () => (port = new AnsweringPort()),
    listPorts: async () => [{ path: 'COM3' }],
    serialAvailable: () => true,
    log: { log() {}, warn() {} },
  });
  service.setEnabled(true);
  const added = await service.addBoard({ port: 'COM3' });
  await new Promise((r) => setTimeout(r, 30));
  service.updateBoard({ id: added.boards[0].id, writable: ['D7'] });
  assert.deepEqual(await service.run('set', { pin: 'D7', value: 1 }, { origin: 'scheduled' }), { ok: false, code: 'declined' });
  assert.equal(asked.length, 1);
  assert.ok(!port.written.some((w) => w.includes('"set"')));
  service.shutdown();
});
