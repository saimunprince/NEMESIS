'use strict';
/**
 * Boards on USB (docs/ARDUINO_SENSORS_PLAN.md A2, A5, A6): Jarvis's own sketch on an Arduino
 * (hardware/arduino/jarvis_board), read and switched over a serial port the user picked.
 *
 * Off by default (`enabled: false` in <userData>/boards.json; Settings > Devices > Boards).
 * Rules:
 *   - Only a port the user picked in Settings is ever opened. Ports are listed (names only, the
 *     operating system's list) for the picker; nothing probes every port.
 *   - A board is trusted with nothing until it says the Jarvis hello. Its name and error lines are
 *     untrusted text: cleaned, clipped, never instructions (protocol.js).
 *   - Every pin is read-only until the user allows it in Settings, and a pin write still waits for
 *     the user's Approve on the approval banner, every time (plan section 4 and section 7,
 *     decision 2). THIS service asks, for every `set`, whoever sent it (a spoken, typed or
 *     scheduled turn, People's "confirm", a turn that only holds the board's own text): the engine
 *     leaves that question to the app (agent_gate.py _board_gate asks first only after untrusted
 *     content, and People's "confirm" for board_set is this banner). There is no switch that turns
 *     this question off. The rule table's kind is `device_control` (safety/rules.js, default
 *     confirm everywhere), written down beside each write (log-only; its "today" is this confirm).
 *   - Lines are capped in length and in rate; a broken line is dropped and counted. Commands are
 *     rate-limited. A board that goes quiet is reported as stale, not as current.
 *   - Unplugging is noticed; the port is opened again with a backoff (1/2/5/10/30 s; it only starts
 *     again from 1 s once the board has said its hello), and the state says since when it is not
 *     connected.
 *   - A port that says no hello: after HELLO_WAIT_MS it is sent ONE `{"hello":1}` line (the port is
 *     the one the user picked); if still nothing comes after another HELLO_WAIT_MS the port is
 *     closed (state no_hello) so other software can use it, and it is not opened again until the
 *     user switches Boards off and on (or adds it again).
 *   - The emergency stop and the lock cancel a pin write that waits (approval or answer).
 *   - Home Assistant path (A6, its own switch, off by default): sensors that already report to the
 *     user's Home Assistant are read through home-assistant.js (its own allowlist), as the board
 *     `home-assistant`, with the same answers as a board on USB.
 *
 * The engine asks through one event (voice-beta/bridges.js `_onBoard`):
 *   {"event":"board","id","action":"list"|"read"|"set","args":{...}}  → POST /board/result {id,result}
 *   list → { ok:true, boards:[{ id, port, name, connected, sensors, pins, writable, lastSeen }] }
 *   read { board?, sensor? } → { ok:true, readings:{ sensor:value, ... }, at }   (at: epoch ms of the
 *        values, null before the first; old values keep their own time and the engine calls them stale)
 *   set  { board?, pin, value } → { ok:true }   (value 0 or 1)
 *   any  → { ok:false, code }   off | locked | no_board | unknown_board | board_needed | not_connected |
 *        unknown_sensor | unknown_pin | read_only | bad_value | busy | rate_limited | declined |
 *        stopped | timeout | board_error | not_supported | failed
 *   `board` may be the id, the user's name for it or its port; `home-assistant` is the A6 source.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { parseLine, encode, createLineSplitter, cleanText, isPinName, BAUD } = require('./protocol');

const FILE = 'boards.json';
const HA_ID = 'home-assistant';
const MAX_BOARDS = 4;
const MAX_PORT = 200;
/** Home Assistant entities asked for per domain (home-assistant.js caps a list at 60). */
const HA_MAX = 60;
const HA_ENTITY = /^[a-z_]{2,40}\.[a-z0-9_]{1,120}$/;

// First values, none measured on a real board yet (owner's hand test, plan section 5).
/** An Uno or Nano restarts when its port opens; its bootloader waits about 1.5 s before the sketch runs. */
const HELLO_WAIT_MS = 3000;
/** A reading older than this is stale (plan A3: 30 s). */
const STALE_MS = 30_000;
/** How long a read waits for a fresh values line after asking for one. */
const READ_WAIT_MS = 1500;
/** How long a pin write waits for the board's {"ok":...}. */
const ANSWER_WAIT_MS = 2000;
/** Reconnect backoff after unplugging or a failed open. */
const BACKOFF_MS = [1000, 2000, 5000, 10_000, 30_000];
/** Lines accepted per board per second; more are dropped and counted. */
const LINES_PER_SEC = 40;
/** A read asks the board at most this often; in between the last values are used. */
const MIN_READ_GAP_MS = 500;
/** Pin writes per board in one minute (each one is approved by the user anyway). */
const SETS_PER_MIN = 6;
/** Live values to the window at most this often per board. */
const EMIT_GAP_MS = 1000;
/** The approval banner waits this long (the engine's tool call waits 90 s in all). */
const APPROVAL_SECS = 40;


const fail = (code) => ({ ok: false, code });

function defaultConfig() { return { enabled: false, homeAssistant: false, boards: [] }; }

/** A stored config, cleaned: unknown fields dropped, bad boards dropped. */
function cleanConfig(raw) {
  const out = defaultConfig();
  if (!raw || typeof raw !== 'object') return out;
  out.enabled = raw.enabled === true;
  out.homeAssistant = raw.homeAssistant === true;
  const seenPorts = new Set();
  for (const b of Array.isArray(raw.boards) ? raw.boards : []) {
    if (out.boards.length >= MAX_BOARDS) break;
    if (!b || typeof b !== 'object') continue;
    const id = typeof b.id === 'string' && /^b[0-9a-f]{8}$/.test(b.id) ? b.id : '';
    const port = checkPortPath(b.port);
    if (!id || !port || seenPorts.has(port)) continue;
    seenPorts.add(port);
    const writable = Array.isArray(b.writable) ? [...new Set(b.writable.filter(isPinName))].slice(0, 16) : [];
    out.boards.push({ id, port, name: cleanText(b.name) || port, writable });
  }
  return out;
}

/** A serial port name as the operating system gives it (COM3, /dev/ttyACM0, /dev/cu.usbmodem1101). '' = not one. */
function checkPortPath(raw) {
  if (typeof raw !== 'string') return '';
  const p = raw.trim();
  if (!p || p.length > MAX_PORT || /[\u0000-\u001f]/.test(p)) return '';
  if (/^COM[0-9]{1,3}$/i.test(p)) return p.toUpperCase();
  if (/^\\\\\.\\COM[0-9]{1,3}$/i.test(p)) return p;
  if (/^\/dev\/[A-Za-z0-9._\-/]+$/.test(p) && !p.includes('..')) return p;
  return '';
}

/** What the operating system's port list says, kept to plain names (no serial numbers). */
function cleanPortInfo(p) {
  const portPath = checkPortPath(p && p.path);
  if (!portPath) return null;
  const words = [p.friendlyName, p.manufacturer].map((w) => cleanText(typeof w === 'string' ? w : '', 60)).filter(Boolean);
  const hex = (v) => (typeof v === 'string' && /^[0-9a-fA-F]{1,4}$/.test(v) ? v.toLowerCase() : '');
  return { path: portPath, label: words[0] && words[0].includes(portPath) ? words[0] : [portPath, ...words.slice(0, 1)].join(' · '), vendorId: hex(p.vendorId), productId: hex(p.productId) };
}

let serialModule;
/** The serialport package, loaded once on first use; null when it cannot load (status says so). */
function loadSerial() {
  if (serialModule !== undefined) return serialModule;
  try { serialModule = require('serialport'); } catch { serialModule = null; }
  return serialModule;
}

function defaultOpenPort(portPath) {
  const mod = loadSerial();
  if (!mod) throw Object.assign(new Error('serialport is not available'), { code: 'serial_unavailable' });
  return new mod.SerialPort({ path: portPath, baudRate: BAUD, autoOpen: false });
}

async function defaultListPorts() {
  const mod = loadSerial();
  if (!mod) throw Object.assign(new Error('serialport is not available'), { code: 'serial_unavailable' });
  return mod.SerialPort.list();
}

/**
 * @param {object} o
 * @param {string} o.userDataDir
 * @param {(path:string) => object} [o.openPort]       a port: open(cb), write(data, cb), close(cb), on(event, fn), isOpen
 * @param {() => Promise<object[]>} [o.listPorts]      the operating system's port list
 * @param {(q:{summary:string,detail:string,timeoutSecs:number}) => Promise<boolean>} [o.askUser]  the approval banner
 * @param {() => boolean} [o.isLocked]                 Face Lock or signed out
 * @param {(event:object) => any} [o.emit]             → the window ('boards:event')
 * @param {() => object|null} [o.getHome]              home-assistant.js (A6)
 * @param {(area:string, fields:object) => any} [o.record]  the security log (recordRisk)
 * @param {(fields:object) => any} [o.observe]         the rule table, log-only (safety observeBoardSet)
 *
 * Every pin write asks `askUser` first (APPROVAL_SECS; the engine's call waits SET_TIMEOUT_SECS = 90 s,
 * which covers it). There is deliberately no option to skip that question.
 */
function createBoards({
  userDataDir,
  openPort = defaultOpenPort,
  listPorts = defaultListPorts,
  serialAvailable = () => Boolean(loadSerial()),
  askUser = async () => false,
  isLocked = () => false,
  emit = () => {},
  getHome = () => null,
  record = () => {},
  observe = () => {},
  now = () => Date.now(),
  timers = { setTimeout, clearTimeout },
  log = console,
} = {}) {
  if (!userDataDir) throw new Error('boards: userDataDir is required');
  const file = path.join(userDataDir, FILE);
  let damaged = false; // boards.json was there but could not be read at the start
  let config = load();
  /** id → the live connection of a configured board */
  const conns = new Map();
  let generation = 0; // goes up on the emergency stop, the lock, Off, Forget: a write that waited is dropped
  let closed = false;

  const locked = () => { try { return Boolean(isLocked()); } catch { return true; } };
  const safeEmit = (event) => { try { emit(event); } catch { /* no window */ } };
  const warn = (msg) => { try { (log.warn || log.log).call(log, `[Boards] ${msg}`); } catch { /* ignore */ } };
  const later = (fn, ms) => { const t = timers.setTimeout(fn, ms); t?.unref?.(); return t; };
  const cancel = (t) => { if (t) timers.clearTimeout(t); };

  function load() {
    try { return cleanConfig(JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))); } catch (err) {
      // There but unreadable: the first save keeps it aside, it is never written over.
      damaged = !(err && err.code === 'ENOENT');
      return defaultConfig();
    }
  }

  function save(next) {
    const clean = cleanConfig(next);
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(userDataDir, { recursive: true });
      if (damaged) { require('../set-aside').setAsideDamaged(file, { log, label: 'Boards', now }); damaged = false; }
      fs.writeFileSync(tmp, JSON.stringify(clean, null, 2));
      fs.renameSync(tmp, file);
    } catch (err) {
      try { fs.rmSync(tmp, { force: true }); } catch { /* gone */ }
      warn(`could not save ${FILE}: ${err?.code || err?.message || err}`);
      return false;
    }
    config = clean;
    return true;
  }

  // ── one connection per configured board ────────────────────────────────

  function newConn(board) {
    return {
      id: board.id, port: null, state: 'off', since: now(), hello: null, readings: {}, at: 0, boardT: 0,
      error: '', attempt: 0, retry: null, helloTimer: null, helloAsked: false,
      lineWindow: { at: 0, count: 0 }, dropped: 0, lastAsk: 0, lastEmit: 0,
      waiters: [], answer: null, sets: [], token: 0,
    };
  }

  function boardOf(id) { return config.boards.find((b) => b.id === id) || null; }

  function setState(conn, state, error = '') {
    if (conn.state !== state) conn.since = now();
    conn.state = state;
    conn.error = error;
    safeEmit({ type: 'changed' });
  }

  function connect(id) {
    if (closed || !config.enabled) return;
    const board = boardOf(id);
    if (!board) return;
    let conn = conns.get(id);
    if (!conn) { conn = newConn(board); conns.set(id, conn); }
    if (conn.port) return;
    cancel(conn.retry);
    conn.retry = null;
    let port;
    try {
      port = openPort(board.port);
    } catch (err) {
      setState(conn, 'closed', err?.code === 'serial_unavailable' ? 'serial_unavailable' : 'open_failed');
      if (err?.code !== 'serial_unavailable') scheduleRetry(conn);
      return;
    }
    const token = ++conn.token;
    conn.port = port;
    conn.hello = null;
    conn.helloAsked = false;
    setState(conn, 'opening');
    const mine = () => conns.get(id) === conn && conn.token === token && conn.port === port;
    const split = createLineSplitter((line) => { if (mine()) onLine(conn, line); }, { onDrop: () => { if (mine()) conn.dropped += 1; } });
    port.on('data', (chunk) => { if (mine()) split(chunk); });
    const lost = (why) => {
      if (!mine()) return;
      conn.port = null;
      cancel(conn.helloTimer);
      conn.helloTimer = null;
      failWaiters(conn, 'not_connected');
      setState(conn, 'closed', why);
      scheduleRetry(conn);
    };
    port.on('close', () => lost('unplugged'));
    port.on('error', (err) => {
      warn(`${board.port}: ${String(err?.message || err).slice(0, 120)}`);
      if (!mine()) return;
      try { if (port.isOpen) port.close(() => {}); } catch { /* closing anyway */ }
      lost('port_error');
    });
    try {
      port.open((err) => {
        if (!mine()) { try { if (!err) port.close(() => {}); } catch { /* gone */ } return; }
        if (err) {
          conn.port = null;
          setState(conn, 'closed', /access|denied|busy|in use/i.test(String(err.message)) ? 'port_busy' : 'open_failed');
          scheduleRetry(conn);
          return;
        }
        // conn.attempt is NOT reset here: a board that opens and drops at once (a brown-out reset
        // loop, a bad cable) keeps backing off. It starts again from 1 s at the hello (onLine).
        setState(conn, 'hello');
        // The sketch says hello when it starts (opening the port restarts an Uno). If it does
        // not, ask once; a port that still says nothing is closed and left alone (never written
        // to again, not held open away from other software).
        conn.helloTimer = later(() => {
          if (!mine() || conn.hello) return;
          conn.helloAsked = true;
          write(conn, encode.hello());
          conn.helloTimer = later(() => {
            if (!mine() || conn.hello) return;
            conn.helloTimer = null;
            conn.token += 1; // its 'close' event is ours, not an unplug: no reconnect
            conn.port = null;
            try { if (port.isOpen !== false) port.close(() => {}); } catch { /* closing anyway */ }
            setState(conn, 'no_hello', 'no_hello');
          }, HELLO_WAIT_MS);
        }, HELLO_WAIT_MS);
      });
    } catch (err) {
      lost('open_failed');
    }
  }

  function scheduleRetry(conn) {
    if (closed || !config.enabled || !boardOf(conn.id)) return;
    cancel(conn.retry);
    const wait = BACKOFF_MS[Math.min(conn.attempt, BACKOFF_MS.length - 1)];
    conn.attempt += 1;
    conn.retry = later(() => { conn.retry = null; connect(conn.id); }, wait);
  }

  function disconnect(id) {
    const conn = conns.get(id);
    if (!conn) return;
    conns.delete(id);
    conn.token += 1;
    cancel(conn.retry);
    cancel(conn.helloTimer);
    failWaiters(conn, 'not_connected');
    const port = conn.port;
    conn.port = null;
    if (port) { try { port.close(() => {}); } catch { /* already closed */ } }
  }

  function write(conn, text) {
    if (!conn.port || !text) return false;
    try { conn.port.write(text, () => {}); return true; } catch { return false; }
  }

  function onLine(conn, line) {
    const t = now();
    if (t - conn.lineWindow.at >= 1000) conn.lineWindow = { at: t, count: 0 };
    conn.lineWindow.count += 1;
    if (conn.lineWindow.count > LINES_PER_SEC) { conn.dropped += 1; return; }
    const msg = parseLine(line);
    if (msg.type === 'bad') { if (msg.why !== 'empty') conn.dropped += 1; return; }
    if (msg.type === 'hello') {
      cancel(conn.helloTimer);
      conn.helloTimer = null;
      conn.hello = { board: msg.board, sensors: msg.sensors, pins: msg.pins };
      conn.attempt = 0; // a board that speaks: the next drop starts the backoff from 1 s again
      // A new hello is a restarted board: its old values are not its current ones.
      conn.readings = {};
      conn.at = 0;
      setState(conn, 'ready');
      return;
    }
    if (!conn.hello) { conn.dropped += 1; return; } // nothing counts before the hello
    if (msg.type === 'values') {
      const known = {};
      for (const [k, v] of Object.entries(msg.values)) if (conn.hello.sensors.includes(k)) known[k] = v;
      conn.readings = { ...conn.readings, ...known };
      conn.at = t;
      conn.boardT = msg.t;
      const waiters = conn.waiters.splice(0);
      for (const w of waiters) { cancel(w.timer); w.resolve(true); }
      if (!locked() && t - conn.lastEmit >= EMIT_GAP_MS) {
        conn.lastEmit = t;
        safeEmit({ type: 'reading', id: conn.id, readings: { ...conn.readings }, at: conn.at });
      }
      return;
    }
    if (msg.type === 'answer' && conn.answer) {
      const a = conn.answer;
      conn.answer = null;
      cancel(a.timer);
      a.resolve(msg.ok ? { ok: true } : { ok: false, error: msg.error });
    }
  }

  function failWaiters(conn, code) {
    for (const w of conn.waiters.splice(0)) { cancel(w.timer); w.resolve(false); }
    if (conn.answer) {
      const a = conn.answer;
      conn.answer = null;
      cancel(a.timer);
      a.resolve({ ok: false, code });
    }
  }

  /** Ask for fresh values and wait a little for them. true = a new values line came. */
  function freshValues(conn) {
    // Asked a moment ago and already answered: those values are fresh enough.
    if (conn.lastAsk && now() - conn.lastAsk < MIN_READ_GAP_MS && conn.at >= conn.lastAsk) return Promise.resolve(true);
    if (now() - conn.lastAsk >= MIN_READ_GAP_MS) {
      conn.lastAsk = now();
      write(conn, encode.read());
    }
    return new Promise((resolve) => {
      const w = { resolve, timer: null };
      w.timer = later(() => { const i = conn.waiters.indexOf(w); if (i >= 0) conn.waiters.splice(i, 1); resolve(false); }, READ_WAIT_MS);
      conn.waiters.push(w);
    });
  }

  function startAll() { for (const b of config.boards) connect(b.id); }
  function stopAllConns() { for (const id of [...conns.keys()]) disconnect(id); }

  // ── what the window sees ───────────────────────────────────────────────

  function boardView(board, hideValues) {
    const conn = conns.get(board.id);
    const connected = Boolean(conn && conn.state === 'ready');
    return {
      id: board.id,
      port: board.port,
      name: board.name,
      writable: [...board.writable],
      state: conn ? conn.state : 'off',
      connected,
      since: conn ? conn.since : 0,
      error: conn ? conn.error : '',
      hello: conn && conn.hello ? { board: conn.hello.board, sensors: [...conn.hello.sensors], pins: [...conn.hello.pins] } : null,
      readings: hideValues || !conn ? {} : { ...conn.readings },
      at: hideValues || !conn ? 0 : conn.at,
      stale: Boolean(conn && conn.at && now() - conn.at > STALE_MS),
      dropped: conn ? conn.dropped : 0,
    };
  }

  function status() {
    const isLocked = locked();
    return {
      ok: true,
      available: (() => { try { return Boolean(serialAvailable()); } catch { return false; } })(),
      enabled: config.enabled,
      homeAssistant: config.homeAssistant,
      locked: isLocked,
      maxBoards: MAX_BOARDS,
      staleMs: STALE_MS,
      boards: config.boards.map((b) => boardView(b, isLocked)),
    };
  }

  /** The operating system's list of serial ports, for the picker. Nothing is opened. */
  async function ports() {
    if (locked()) return fail('locked');
    let list;
    try { list = await listPorts(); } catch (err) { return fail(err?.code === 'serial_unavailable' ? 'serial_unavailable' : 'list_failed'); }
    const used = new Set(config.boards.map((b) => b.port));
    const out = [];
    for (const p of Array.isArray(list) ? list : []) {
      const info = cleanPortInfo(p);
      if (info && !out.some((o) => o.path === info.path)) out.push({ ...info, inUse: used.has(info.path) });
      if (out.length >= 64) break;
    }
    return { ok: true, ports: out };
  }

  function changed() { safeEmit({ type: 'changed' }); return status(); }

  function setEnabled(on) {
    if (locked()) return fail('locked');
    if (!save({ ...config, enabled: on === true })) return fail('write_failed');
    generation += 1;
    if (config.enabled) startAll(); else stopAllConns();
    return changed();
  }

  function setHomeAssistant(on) {
    if (locked()) return fail('locked');
    if (!save({ ...config, homeAssistant: on === true })) return fail('write_failed');
    return changed();
  }

  /** Add the port the user picked. It must be in the operating system's list right now. */
  async function addBoard({ port, name } = {}) {
    if (locked()) return fail('locked');
    const portPath = checkPortPath(port);
    if (!portPath) return fail('port_invalid');
    if (config.boards.length >= MAX_BOARDS) return fail('too_many');
    if (config.boards.some((b) => b.port === portPath)) return fail('port_in_use');
    const listed = await ports();
    if (!listed.ok) return listed;
    if (!listed.ports.some((p) => p.path === portPath)) return fail('port_missing');
    if (locked()) return fail('locked');
    const id = `b${crypto.randomBytes(4).toString('hex')}`;
    const board = { id, port: portPath, name: cleanText(name) || portPath, writable: [] };
    if (!save({ ...config, boards: [...config.boards, board] })) return fail('write_failed');
    if (config.enabled) connect(id);
    return changed();
  }

  /** Rename a board, or choose which pins may be written (all read-only until chosen). */
  function updateBoard({ id, name, writable } = {}) {
    if (locked()) return fail('locked');
    const board = boardOf(id);
    if (!board) return fail('unknown_board');
    const next = { ...board };
    if (name !== undefined) next.name = cleanText(name) || board.port;
    if (writable !== undefined) {
      if (!Array.isArray(writable) || writable.length > 16 || !writable.every(isPinName)) return fail('pins_invalid');
      next.writable = [...new Set(writable)];
    }
    if (!save({ ...config, boards: config.boards.map((b) => (b.id === id ? next : b)) })) return fail('write_failed');
    // Fewer writable pins: a write that waits for its approval is checked again before it goes.
    generation += 1;
    return changed();
  }

  function forget(id) {
    if (locked()) return fail('locked');
    if (!boardOf(id)) return fail('unknown_board');
    if (!save({ ...config, boards: config.boards.filter((b) => b.id !== id) })) return fail('write_failed');
    generation += 1;
    disconnect(id);
    return changed();
  }

  /** Settings' "Read now". */
  async function readNow(id) {
    if (locked()) return fail('locked');
    const conn = conns.get(id);
    if (!boardOf(id) || !conn) return fail('unknown_board');
    if (conn.state !== 'ready') return fail('not_connected');
    await freshValues(conn);
    return { ok: true, board: boardView(boardOf(id), locked()) };
  }

  // ── what the engine asks ───────────────────────────────────────────────

  /** A board the engine named: its id, the user's name for it, or its port (any case). */
  function findBoard(word) {
    const w = String(word || '').trim().toLowerCase();
    if (!w) return null;
    return config.boards.find((b) => b.id === w) || config.boards.find((b) => b.name.toLowerCase() === w) || config.boards.find((b) => b.port.toLowerCase() === w) || null;
  }

  const isReady = (b) => conns.get(b.id)?.state === 'ready';

  function list() {
    if (!config.enabled) return fail('off');
    if (locked()) return fail('locked');
    const boards = config.boards.map((b) => {
      const conn = conns.get(b.id);
      return {
        id: b.id,
        port: b.port,
        name: b.name,
        connected: Boolean(conn && conn.state === 'ready'),
        sensors: conn && conn.hello ? [...conn.hello.sensors] : [],
        pins: conn && conn.hello ? [...conn.hello.pins] : [],
        writable: [...b.writable],
        lastSeen: conn && conn.at ? conn.at : null,
      };
    });
    if (config.homeAssistant) {
      let configured = false;
      try { configured = Boolean(getHome()?.status?.()?.configured); } catch { configured = false; }
      boards.push({ id: HA_ID, port: '', name: 'Home Assistant', connected: configured, sensors: [], pins: [], writable: [], lastSeen: null });
    }
    return { ok: true, boards };
  }

  /**
   * A6: sensors that report to the user's Home Assistant, through home-assistant.js (its allowlist).
   * A named sensor is asked for by name (`entity` for an entity id, else `query` per domain), so a
   * user with many allowed sensors still finds it; then only an exact id / object id / name counts.
   * `at` is Home Assistant's own time for the values (last_reported, else last_updated; the oldest
   * when several are given), never "now": a sensor that stopped reporting is stale like a quiet board.
   */
  async function readHome(sensor) {
    const home = getHome();
    if (!home || typeof home.readState !== 'function') return fail('not_connected');
    const want = typeof sensor === 'string' ? sensor.trim().toLowerCase() : '';
    const domains = ['sensor', 'binary_sensor'];
    const asks = [];
    if (!want) {
      for (const domain of domains) asks.push({ domain, max: HA_MAX, times: true });
    } else if (HA_ENTITY.test(want)) {
      const domain = want.split('.')[0];
      if (!domains.includes(domain)) return fail('unknown_sensor');
      asks.push({ domain, entity: want, max: HA_MAX, times: true });
    } else {
      for (const domain of domains) asks.push({ domain, query: want, max: HA_MAX, times: true });
    }
    const parts = [];
    for (const q of asks) {
      // eslint-disable-next-line no-await-in-loop
      const res = await home.readState(q);
      if (!res || res.ok !== true) return fail(typeof res?.code === 'string' ? res.code.slice(0, 40) : 'failed');
      parts.push(...(Array.isArray(res.entities) ? res.entities : []));
    }
    if (locked()) return fail('locked');
    const readings = {};
    let at = null;
    let timeKnown = true;
    for (const e of parts) {
      if (!e || typeof e.id !== 'string') continue;
      if (want && e.id !== want && e.id.split('.')[1] !== want && String(e.name || '').toLowerCase() !== want) continue;
      const n = Number(e.state);
      readings[e.id] = e.state !== '' && Number.isFinite(n) ? n : cleanText(String(e.state ?? ''), 40);
      const t = Number(e.at);
      if (Number.isFinite(t) && t > 0) at = at === null ? t : Math.min(at, t);
      else timeKnown = false;
    }
    if (want && !Object.keys(readings).length) return fail('unknown_sensor');
    // A value without Home Assistant's time has no known age: the engine calls it stale (at null).
    return { ok: true, readings, at: timeKnown ? at : null };
  }

  /**
   * read { board?, sensor? }: the board's latest values with the time they came (`at`, epoch ms).
   * The board is asked for fresh values first and waited for a little. Old values are still given
   * with their own time: the engine says plainly that they are stale (older than STALE_MS).
   */
  async function read({ board: boardWord, sensor } = {}) {
    if (!config.enabled) return fail('off');
    if (locked()) return fail('locked');
    const word = typeof boardWord === 'string' ? boardWord.trim().slice(0, 60) : '';
    const name = typeof sensor === 'string' && sensor.trim() ? sensor.trim().slice(0, 120) : '';
    const key = name.toLowerCase();
    if (word.toLowerCase() === HA_ID) return config.homeAssistant ? readHome(name) : fail('off');
    let board = null;
    if (word) {
      board = findBoard(word);
      if (!board) return fail('unknown_board');
    } else {
      const ready = config.boards.filter(isReady);
      board = (key && ready.find((b) => conns.get(b.id).hello.sensors.includes(key))) || (!key ? ready[0] || config.boards[0] : null) || null;
      if (!board) {
        if (key && config.homeAssistant) return readHome(name);
        return fail(!config.boards.length ? (config.homeAssistant ? 'unknown_sensor' : 'no_board') : key ? 'unknown_sensor' : 'not_connected');
      }
    }
    const conn = conns.get(board.id);
    if (!conn || conn.state !== 'ready') return fail('not_connected');
    if (key && !conn.hello.sensors.includes(key)) return fail('unknown_sensor');
    await freshValues(conn);
    if (locked()) return fail('locked');
    if (conns.get(board.id) !== conn || conn.state !== 'ready') return fail('not_connected');
    const readings = key ? (Object.prototype.hasOwnProperty.call(conn.readings, key) ? { [key]: conn.readings[key] } : {}) : { ...conn.readings };
    return { ok: true, readings, at: conn.at || null };
  }

  /**
   * set { board?, pin, value }: one pin write. The user is asked here on the approval banner (board,
   * pin, value) every time, whoever sent it; the engine leaves this question to the app (after
   * untrusted content it has asked its own taint question first). The pin must be one the board
   * declared and the user allowed for writing, checked again after the wait.
   */
  async function set({ board: boardWord, pin, value } = {}, { origin = '' } = {}) {
    if (!config.enabled) return fail('off');
    if (locked()) return fail('locked');
    const word = typeof boardWord === 'string' ? boardWord.trim().slice(0, 60) : '';
    if (word.toLowerCase() === HA_ID) return fail('not_supported');
    const pinName = typeof pin === 'string' || typeof pin === 'number' ? String(pin).trim().toUpperCase() : '';
    if (!isPinName(pinName)) return fail('unknown_pin');
    const v = value === true || value === 1 || value === '1' || value === 'on' ? 1 : value === false || value === 0 || value === '0' || value === 'off' ? 0 : null;
    if (v === null) return fail('bad_value');
    let board = null;
    if (word) {
      board = findBoard(word);
      if (!board) return fail('unknown_board');
    } else if (!config.boards.length) {
      return fail('no_board');
    } else if (config.boards.length === 1) {
      board = config.boards[0];
    } else {
      // Several boards and none named: only the one board that allows this pin for writing.
      const allowing = config.boards.filter((b) => b.writable.includes(pinName));
      if (allowing.length !== 1) return fail(allowing.length ? 'board_needed' : 'read_only');
      board = allowing[0];
    }
    const conn = conns.get(board.id);
    if (!conn || conn.state !== 'ready') return fail('not_connected');
    if (!conn.hello.pins.includes(pinName)) return fail('unknown_pin');
    if (!board.writable.includes(pinName)) return fail('read_only');
    if (conn.answer) return fail('busy');
    const t = now();
    conn.sets = conn.sets.filter((at) => t - at < 60_000);
    if (conn.sets.length >= SETS_PER_MIN) return fail('rate_limited');
    conn.sets.push(t);

    // The rule table beside the gate that decides (an Approve, every time): log-only.
    try { observe({ origin, tool: 'board_set' }); } catch { /* never part of the decision */ }
    const gen = generation;
    const word2 = v === 1 ? 'on (1)' : 'off (0)';
    let approved = false;
    try {
      approved = (await askUser({
        summary: `Board "${board.name}": switch pin ${pinName} ${word2}?`,
        detail: [`Board: ${board.name} (${board.port})`, `It calls itself: ${conn.hello.board}`, `Pin: ${pinName}`, `Value: ${v}`].join('\n'),
        timeoutSecs: APPROVAL_SECS,
      })) === true;
    } catch { approved = false; }
    try { record('board_set', { board: board.id, pin: pinName, value: v, approved }); } catch { /* the log is optional */ }
    if (!approved) return fail('declined');
    // The wait was long: check everything again before the pin changes.
    if (gen !== generation) return fail('stopped');
    if (!config.enabled) return fail('off');
    if (locked()) return fail('locked');
    const nowBoard = boardOf(board.id);
    if (!nowBoard || !nowBoard.writable.includes(pinName)) return fail('read_only');
    if (conns.get(board.id) !== conn || conn.state !== 'ready' || !conn.hello.pins.includes(pinName)) return fail('not_connected');
    if (conn.answer) return fail('busy');

    const answer = await new Promise((resolve) => {
      conn.answer = { resolve, timer: later(() => { if (conn.answer?.resolve === resolve) { conn.answer = null; resolve({ ok: false, code: 'timeout' }); } }, ANSWER_WAIT_MS) };
      if (!write(conn, encode.set(pinName, v))) {
        cancel(conn.answer.timer);
        conn.answer = null;
        resolve({ ok: false, code: 'not_connected' });
      }
    });
    const code = answer.ok ? '' : answer.code || 'board_error';
    try { record('board_set', { board: board.id, pin: pinName, value: v, done: answer.ok === true, ...(code ? { code } : null) }); } catch { /* optional */ }
    return answer.ok ? { ok: true } : fail(code);
  }

  /** The engine's one entry: list | read | set. Never throws. */
  async function run(action, args = {}, ctx = {}) {
    try {
      const a = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
      if (action === 'list') return list();
      if (action === 'read') return await read(a);
      if (action === 'set') return await set(a, ctx);
      return fail('bad_action');
    } catch (err) {
      warn(`${String(action).slice(0, 10)}: ${String(err?.message || err).slice(0, 120)}`);
      return fail('failed');
    }
  }

  /** Emergency stop and the lock: a pin write that waits (approval or answer) is dropped. */
  function stopAll() {
    generation += 1;
    let cancelled = 0;
    for (const conn of conns.values()) {
      if (conn.answer) { cancelled += 1; failWaiters(conn, 'stopped'); }
    }
    return { ok: true, cancelled };
  }

  function shutdown() {
    closed = true;
    generation += 1;
    stopAllConns();
  }

  if (config.enabled) startAll();

  return {
    status, ports, setEnabled, setHomeAssistant, addBoard, updateBoard, forget, readNow,
    list, read, set, run, stopAll, shutdown,
    // for tools/availability and tests
    isEnabled: () => config.enabled,
    homeAssistantOn: () => config.homeAssistant,
  };
}

module.exports = {
  createBoards, cleanConfig, checkPortPath, cleanPortInfo,
  FILE, HA_ID, MAX_BOARDS, HELLO_WAIT_MS, STALE_MS, READ_WAIT_MS, ANSWER_WAIT_MS, BACKOFF_MS,
  LINES_PER_SEC, MIN_READ_GAP_MS, SETS_PER_MIN, EMIT_GAP_MS, APPROVAL_SECS,
};
