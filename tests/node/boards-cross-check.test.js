'use strict';
// Arduino plan section 4 and section 7 decision 2: "nothing is written to a board without a yes, every time".
// The yes can be asked by the engine (jarvis-voice agent_gate.py `_board_gate`, People's "confirm" in
// `_identity_refusal`) or by the app (boards/service.js, on the approval banner). Each half has its own tests;
// a review found that each half assumed the other one asked, so nobody did. This test runs both halves
// together: the REAL engine gate and set handler (in the voice runtime's own Python) produce the `board`
// event line the app gets, and that line goes through the REAL bridge (voice-beta/bridges.js `_onBoard`) into
// the boards service built with main.js's own registerBoards options. For every kind of turn, at least one
// side must ask, and with every answer "no" nothing reaches the pin.
// Needs the voice runtime (voice-runtime/venv); skipped with a message when it is not built.
// Run: node --test tests/node/boards-cross-check.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { EventEmitter } = require('events');
require('./_ipc-electron-stub'); // before the handler file: it needs a stand-in `electron`
const { registerBoards } = require('../../electron/main/ipc/boards-handlers');
const { BridgesPart } = require('../../electron/services/voice-beta/bridges');

const ROOT = path.resolve(__dirname, '..', '..');

function voicePython() {
  const dir = path.join(ROOT, 'voice-runtime', 'venv');
  return [path.join(dir, 'Scripts', 'python.exe'), path.join(dir, 'bin', 'python3'), path.join(dir, 'bin', 'python')].find((f) => fs.existsSync(f)) || null;
}

// The engine half. For each scenario: People (when it answers), then `_board_gate`, then the board_set
// handler, whose `board` event goes to stdout exactly as the app reads it (host.emit). Every engine question
// is answered `engine_answer`. Prints one {"xcheck": ...} line per scenario.
const ENGINE = String.raw`
import asyncio, json, sys
from types import SimpleNamespace
from unittest import mock
sys.path.insert(0, sys.argv[1])
from jarvis_voice import approval, boards, identity_gate, taint
from jarvis_voice.agent_gate import ToolGateMixin

ENGINE_ANSWER = sys.argv[2] == "yes"
SCENARIOS = json.loads(sys.argv[3])
asked = []

async def ask(summary, cid="", taint=""):
    asked.append(summary)
    return ENGINE_ANSWER

class People:
    on = True
    _enforce = True
    def __init__(self, effect):
        self.effect = effect
    async def check(self, name, args, **_):
        return SimpleNamespace(asked=True, enforce=True, effect=self.effect, action="device_control", reason="", who="")

class Brain(ToolGateMixin):
    def __init__(self, sources, origin):
        self._taint = list(sources)
        self._ident_turn = (origin, None, "")
        self._config = SimpleNamespace(voice=origin == "spoken", memory_dir="", cwd="")

async def one(sc):
    asked.clear()
    boards.note_origin("")
    brain = Brain([getattr(taint, s) for s in sc["taint"]], sc["origin"])
    people = sc.get("people")
    gate = People(people) if people else SimpleNamespace(check=None)
    sent = False
    with mock.patch.object(identity_gate, "GATE", gate):
        refusal = await brain._identity_refusal(boards.SET_NAME, {"pin": "D7", "value": 1}) if people else ""
    if not refusal:
        allowed, _ = await brain._board_gate(boards.SET_NAME, {"pin": "D7", "value": 1})
        if allowed:
            handler = boards.make_handler("set", 5)
            task = asyncio.create_task(handler({"pin": "D7", "value": 1}))
            await asyncio.sleep(0.05)
            sent = boards.pending() > 0
            boards.cancel_all()
            await task
    print(json.dumps({"xcheck": {"name": sc["name"], "engine_asked": len(asked), "sent": sent}}), flush=True)

async def main():
    with mock.patch.object(approval.APPROVALS, "ask", ask):
        for sc in SCENARIOS:
            await one(sc)

asyncio.run(main())
`;

const SCENARIOS = [
  { name: 'clean typed turn', origin: 'typed', taint: [] },
  { name: 'clean spoken turn', origin: 'spoken', taint: [] },
  { name: 'scheduled clean turn', origin: 'scheduled', taint: [] },
  { name: 'only board text (typed)', origin: 'typed', taint: ['BOARD'] },
  { name: 'only board text (scheduled)', origin: 'scheduled', taint: ['BOARD'] },
  { name: 'web page and board text', origin: 'spoken', taint: ['WEB_PAGE', 'BOARD'] },
  { name: 'People says confirm (spoken)', origin: 'spoken', taint: [], people: 'confirm' },
  { name: 'People says confirm (scheduled)', origin: 'scheduled', taint: [], people: 'confirm' },
  { name: 'People says allow (typed)', origin: 'typed', taint: [], people: 'allow' },
];

/** Runs the engine half; returns { results: Map(name -> {engine_asked, sent}), events: [board event lines] }. */
function runEngine(python, engineAnswer) {
  const out = spawnSync(python, ['-I', '-c', ENGINE, path.join(ROOT, 'jarvis-voice'), engineAnswer, JSON.stringify(SCENARIOS)], {
    cwd: ROOT, encoding: 'utf8', timeout: 60_000, env: { ...process.env, JARVIS_VOICE_BOARDS: '1' },
  });
  assert.equal(out.status, 0, `engine half failed: ${String(out.stderr).slice(-2000)}`);
  const results = new Map();
  const events = [];
  let current = [];
  for (const line of String(out.stdout).split(/\r?\n/)) {
    if (!line.trim().startsWith('{')) continue;
    const msg = JSON.parse(line);
    if (msg.event === 'board') current.push(msg);
    if (msg.xcheck) { results.set(msg.xcheck.name, { ...msg.xcheck, events: current }); current = []; }
  }
  assert.equal(results.size, SCENARIOS.length, 'every scenario reported');
  return { results, events };
}

// ── The app half, built from main.js's own registerBoards options ──

/** The options object main.js passes to registerBoards, evaluated from main.js's own text with stand-ins. */
function mainJsBoardOptions({ askUser, userDataDir }) {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  const head = "services.boards = require('./main/ipc/boards-handlers').registerBoards(";
  const at = src.indexOf(head);
  assert.ok(at > 0, 'main.js registers the boards service');
  const start = at + head.length;
  assert.equal(src[start], '{');
  let depth = 0;
  let end = -1;
  for (let j = start; j < src.length; j += 1) {
    if (src[j] === '{') depth += 1;
    else if (src[j] === '}') { depth -= 1; if (depth === 0) { end = j + 1; break; } }
  }
  const services = { voiceBeta: { askUser } };
  const fakeRequire = (p) => {
    if (p === './services/security-log') return { recordRisk: () => {} };
    if (p === './services/safety') return { observeBoardSet: () => {} };
    throw new Error(`unexpected require in the boards wiring: ${p}`);
  };
  // eslint-disable-next-line no-new-func
  const build = new Function('services', 'userDataDir', 'heldOrLocked', 'mainWindow', 'console', 'require', `return (${src.slice(start, end)});`);
  return build(services, userDataDir, () => false, null, { log() {}, warn() {} }, fakeRequire);
}

class AnsweringPort extends EventEmitter {
  constructor() { super(); this.isOpen = false; this.written = []; }
  open(cb) { setImmediate(() => { this.isOpen = true; cb(null); this.emit('data', Buffer.from('{"jarvis":1,"board":"B","sensors":["temp"],"pins":["D7"]}\n')); }); }
  write(d, cb) { this.written.push(String(d)); if (String(d).includes('"set"')) setImmediate(() => this.emit('data', Buffer.from('{"ok":true}\n'))); cb?.(null); }
  close(cb) { this.isOpen = false; cb?.(null); }
}

/** The real app: main.js's options, the real service, D7 allowed for writing. */
async function realApp(appAnswer) {
  const asked = [];
  const ports = [];
  const options = mainJsBoardOptions({ askUser: async (q) => { asked.push(q); return appAnswer; }, userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'boards-xcheck-')) });
  const service = registerBoards({
    ...options,
    openPort: () => { const p = new AnsweringPort(); ports.push(p); return p; },
    listPorts: async () => [{ path: 'COM3' }],
    serialAvailable: () => true,
  });
  service.setEnabled(true);
  const added = await service.addBoard({ port: 'COM3' });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(service.updateBoard({ id: added.boards[0].id, writable: ['D7'] }).ok, true);
  return { service, asked, written: () => ports.flatMap((p) => p.written.filter((w) => w.includes('"set"'))), close: () => service.shutdown() };
}

/** A stand-in for the old wiring (confirmInApp:false): writes the pin without asking. Used to show the check has teeth. */
function silentApp() {
  const asked = [];
  const writes = [];
  return { service: { run: async (action, args) => { if (action === 'set') writes.push(args); return { ok: true }; } }, asked, written: () => writes, close() {} };
}

/** Feeds each engine event through the real bridge into the app; returns the scenarios where nobody asked, and every pin write. */
async function crossCheck(engine, makeApp) {
  const nobodyAsked = [];
  const writes = [];
  for (const sc of SCENARIOS) {
    const r = engine.results.get(sc.name);
    const app = await makeApp();
    const posted = [];
    const bridge = { _boards: app.service, _request: async (method, route, body) => { posted.push({ method, route, body }); } };
    for (const ev of r.events) await BridgesPart.prototype._onBoard.call(bridge, ev);
    if (r.events.length) assert.equal(posted.length, r.events.length, `${sc.name}: the app answered the engine`);
    const appAsked = app.asked.length;
    if (r.sent && r.engine_asked + appAsked === 0) nobodyAsked.push(sc.name);
    for (const w of app.written()) writes.push({ scenario: sc.name, w });
    app.close();
  }
  return { nobodyAsked, writes };
}

const python = voicePython();

test('cross-check: every pin write is asked by the engine or the app, and every "no" writes nothing', { skip: python ? false : 'voice runtime not built (pnpm engines:setup)' }, async () => {
  // Engine says no to its own questions: a write reaches the app only where the engine did not ask.
  const engineNo = runEngine(python, 'no');
  const sentWithoutEngine = SCENARIOS.filter((s) => engineNo.results.get(s.name).sent).map((s) => s.name);
  assert.ok(sentWithoutEngine.includes('clean typed turn') && sentWithoutEngine.includes('only board text (typed)'),
    'the engine leaves clean and board-text-only turns to the app (if this changes, the app question may become a second one)');
  assert.ok(!engineNo.results.get('web page and board text').sent, 'after a web page the engine asks first; its no sends nothing');
  for (const sc of SCENARIOS) {
    const r = engineNo.results.get(sc.name);
    if (r.sent) assert.equal(r.events.length, 1, `${sc.name}: one board event`);
    if (r.sent) assert.equal(r.events[0].action, 'set');
  }
  const real = await crossCheck(engineNo, () => realApp(false));
  assert.deepEqual(real.nobodyAsked, [], 'a pin write that nobody asked about');
  assert.deepEqual(real.writes, [], 'nothing is written without a yes');

  // Engine says yes: every turn reaches the app, and the app still asks before the pin changes.
  const engineYes = runEngine(python, 'yes');
  for (const sc of SCENARIOS) assert.equal(engineYes.results.get(sc.name).sent, true, `${sc.name}: reaches the app after the engine's yes`);
  const realYesNo = await crossCheck(engineYes, () => realApp(false));
  assert.deepEqual(realYesNo.nobodyAsked, []);
  assert.deepEqual(realYesNo.writes, [], "the app's no stops the write even after the engine's yes");

  // Both say yes: the write happens (the chain is not simply broken).
  const both = await crossCheck(engineYes, () => realApp(true));
  assert.equal(both.writes.length, SCENARIOS.length);
  assert.ok(both.writes.every((x) => x.w === '{"set":"D7","value":1}\n'));

  // The check itself: with an app that writes without asking (the old confirmInApp:false wiring), it fails.
  const broken = await crossCheck(engineNo, () => silentApp());
  assert.ok(broken.nobodyAsked.includes('clean typed turn'), 'the old wiring is caught');
  assert.ok(broken.nobodyAsked.includes('only board text (typed)'), 'the board-text injection path is caught');
  assert.ok(broken.nobodyAsked.includes('People says confirm (spoken)'), "People's confirm path is caught");
  assert.ok(!broken.nobodyAsked.includes('web page and board text'), 'the engine asked there');
});
