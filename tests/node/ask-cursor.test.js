'use strict';
// Plan R8 (docs/ROAMIES_IDEAS_PLAN.md): ask beside the mouse, and the answer box R2 shares. The
// place beside a point or a box on any screen, the shortcut comparison and its conflicts, the
// relay to the main window's page (ack, growing answer, end, a newer question, no answer, a
// foreign sender), the box's life (off by default, Esc, lock) and the channel routing by sender.
// Stand-ins only: no real window, key, mouse or network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ARRANGEMENTS, fakeScreen } = require('./_monitors-fixtures');

const ask = require('../../electron/services/cursor-ask');
const { CursorAsk, AskRelay, HotkeySlot, placeBeside, keysOf, pttAccelerator, sameShortcut, registerAskIpc } = ask;

// ── stand-ins ───────────────────────────────────────────────────────────────

function fakeWindows() {
  const made = [];
  class FakeWin {
    constructor(opts) {
      this.opts = opts;
      this.bounds = { x: opts.x, y: opts.y, width: opts.width, height: opts.height };
      this.destroyed = false;
      this.handlers = {};
      this.calls = [];
      this.sent = [];
      this.webContents = { send: (ch, p) => this.sent.push([ch, p]), setWindowOpenHandler() {}, on() {}, isDestroyed: () => this.destroyed };
      made.push(this);
    }
    setAlwaysOnTop(...a) { this.calls.push(['top', ...a]); }
    setBounds(b) { this.bounds = { ...b }; }
    isDestroyed() { return this.destroyed; }
    once(ev, fn) { (this.handlers[ev] ||= []).push(fn); }
    on(ev, fn) { (this.handlers[ev] ||= []).push(fn); }
    emit(ev) { for (const fn of this.handlers[ev] || []) fn(); }
    show() { this.calls.push('show'); }
    focus() { this.calls.push('focus'); }
    hide() { this.calls.push('hide'); }
    destroy() { if (this.destroyed) return; this.destroyed = true; this.calls.push('destroy'); this.emit('closed'); }
  }
  return { FakeWin, made };
}

function fakeMain() {
  const sent = [];
  const webContents = { send: (ch, p) => sent.push([ch, p]), isDestroyed: () => false };
  return { sent, win: { isDestroyed: () => false, webContents } };
}

function fakeTimers() {
  const due = [];
  return {
    due,
    setTimeout: (fn, ms) => { const t = { fn, ms, cleared: false }; due.push(t); return t; },
    clearTimeout: (t) => { if (t) t.cleared = true; },
    fire() { for (const t of due.splice(0)) if (!t.cleared) t.fn(); },
  };
}

function relayWith(main = fakeMain(), timers = fakeTimers()) {
  let n = 0;
  const relay = new AskRelay({ getMainWindow: () => main.win, randomId: () => `q-${++n}`, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, log: { warn() {} } });
  return { relay, main, timers };
}

function makeBox({ on = true, arrangement = 'ownerPc', locked = false, platform = { os: 'windows', sessionType: '' } } = {}) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ask-cursor-')), 'cursor-ask.json');
  if (on) fs.writeFileSync(file, JSON.stringify({ on: true }));
  const { FakeWin, made } = fakeWindows();
  const held = new Map();
  const gs = { register: (a, fn) => { held.set(a, fn); return true; }, unregister: (a) => held.delete(a) };
  const lock = { on: locked };
  const r = relayWith();
  const box = new CursorAsk({ file, loadPage: (win, q) => { win.loaded = q; }, isLocked: () => lock.on, relay: r.relay, BrowserWindow: FakeWin, screen: fakeScreen(arrangement), globalShortcut: gs, platform, preload: 'preload.js', log: { warn() {} } });
  box.start();
  return { box, made, held, lock, ...r };
}

// ── place ───────────────────────────────────────────────────────────────────

test('beside the pointer: right and a little below the tip; left near the right edge; up near the bottom', () => {
  const area = { x: 0, y: 0, width: 1920, height: 1040 };
  assert.deepEqual(placeBeside({ x: 500, y: 300 }, { width: 380, height: 120 }, area), { x: 516, y: 316, width: 380, height: 120 });
  assert.deepEqual(placeBeside({ x: 1800, y: 300 }, { width: 380, height: 120 }, area), { x: 1404, y: 316, width: 380, height: 120 });
  const low = placeBeside({ x: 500, y: 1030 }, { width: 380, height: 120 }, area);
  assert.equal(low.y, 920, 'kept on the screen');
  assert.ok(low.x > 500, 'still beside the pointer, not over it');
});

test('beside a box: right of it, else left, else below, else above, else inside; on a screen left of the main one', () => {
  const area = { x: -1872, y: -48, width: 1872, height: 1080 }; // the owner's left screen's work area
  assert.deepEqual(placeBeside({ x: -1800, y: 0, width: 300, height: 200 }, { width: 380, height: 220 }, area), { x: -1484, y: 0, width: 380, height: 220 });
  assert.deepEqual(placeBeside({ x: -500, y: 0, width: 480, height: 200 }, { width: 380, height: 220 }, area), { x: -896, y: 0, width: 380, height: 220 });
  const wide = placeBeside({ x: -1860, y: 100, width: 1850, height: 300 }, { width: 380, height: 220 }, area);
  assert.deepEqual(wide, { x: -1860, y: 416, width: 380, height: 220 });
  const full = placeBeside({ x: -1872, y: -48, width: 1872, height: 1080 }, { width: 380, height: 220 }, area);
  assert.deepEqual(full, { x: -1872, y: -48, width: 380, height: 220 });
});

// ── shortcuts ───────────────────────────────────────────────────────────────

test('shortcuts compare by keys, not by spelling; push-to-talk keys read as accelerators', () => {
  assert.equal(keysOf('Control+Shift+A'), 'ctrl+shift+a');
  assert.equal(keysOf('Shift+Ctrl+a'), 'ctrl+shift+a');
  assert.equal(keysOf('CommandOrControl+Alt+G', 'windows'), 'alt+ctrl+g');
  assert.equal(keysOf('CommandOrControl+Alt+G', 'macos'), 'alt+cmd+g');
  assert.equal(pttAccelerator({ code: 'Space', mods: ['ctrl'] }), 'Control+Space');
  assert.equal(pttAccelerator({ code: 'Backquote', mods: [] }), '`');
  assert.equal(sameShortcut({ code: 'Space', mods: ['ctrl', 'shift'] }, 'Control+Shift+Space'), true);
  assert.equal(sameShortcut({ code: 'Space', mods: ['ctrl'] }, 'Control+Shift+Space'), false, 'push-to-talk\'s Ctrl+Space is not this');
  assert.equal(sameShortcut('Control+Alt+Escape', ask.ACCELERATOR), false);
  assert.equal(sameShortcut('', ''), false);
});

test('the hotkey slot: held only when wanted; Jarvis clash, taken, Wayland', () => {
  const held = new Set();
  const gs = { register: (a) => { if (a === 'Control+Shift+K') return false; held.add(a); return true; }, unregister: (a) => held.delete(a) };
  const slot = new HotkeySlot({ globalShortcut: gs, accelerator: 'Control+Shift+Space', onPress() {}, platform: { os: 'windows' } });
  assert.equal(slot.sync(false).registered, false);
  assert.equal(slot.sync(true).registered, true);
  assert.ok(held.has('Control+Shift+Space'));
  slot.sync(false);
  assert.equal(held.size, 0);
  const clash = new HotkeySlot({ globalShortcut: gs, accelerator: 'Control+Shift+Space', onPress() {}, platform: { os: 'windows' }, others: () => [{ code: 'Space', mods: ['shift', 'ctrl'] }] });
  assert.equal(clash.sync(true).conflict, 'jarvis');
  const taken = new HotkeySlot({ globalShortcut: gs, accelerator: 'Control+Shift+K', onPress() {}, platform: { os: 'windows' } });
  assert.equal(taken.sync(true).conflict, 'taken');
  const wayland = new HotkeySlot({ globalShortcut: gs, accelerator: 'Control+Shift+Space', onPress() {}, platform: { os: 'linux', sessionType: 'wayland' } });
  assert.equal(wayland.sync(true).conflict, 'unsupported');
  const x11 = new HotkeySlot({ globalShortcut: gs, accelerator: 'Control+Shift+Space', onPress() {}, platform: { os: 'linux', sessionType: 'x11' } });
  assert.equal(x11.sync(true).registered, true);
});

// ── the relay ───────────────────────────────────────────────────────────────

test('relay: the question goes to the main window; the page takes it, the answer grows, then ends', () => {
  const { relay, main, timers } = relayWith();
  const updates = [];
  const id = relay.submit({ kind: 'cursor', text: 'what time is it in Dhaka?' }, (u) => updates.push(u));
  assert.equal(id, 'q-1');
  assert.deepEqual(main.sent, [['ask-relay:submit', { id: 'q-1', kind: 'cursor', text: 'what time is it in Dhaka?', voice: false }]]);
  const from = { sender: main.win.webContents };
  assert.deepEqual(relay.answer(from, { id: 'q-1', text: '', done: false }), { ok: true });
  relay.answer(from, { id: 'q-1', text: 'It is', done: false });
  relay.answer(from, { id: 'q-1', text: 'It is 9 pm.', done: true });
  assert.deepEqual(updates, [{ text: '', done: false }, { text: 'It is', done: false }, { text: 'It is 9 pm.', done: true }]);
  assert.equal(relay.pending, null);
  timers.fire();
  assert.equal(updates.length, 3, 'the page took it in time: no "no answer"');
});

test('relay: only the main window may answer, only for the question waiting; a newer question drops the older', () => {
  const { relay, main } = relayWith();
  const first = [];
  const second = [];
  relay.submit({ kind: 'area', text: 'q1', areaId: 'area-xyz-1', voice: true }, (u) => first.push(u));
  assert.deepEqual(main.sent[0][1], { id: 'q-1', kind: 'area', text: 'q1', areaId: 'area-xyz-1', voice: true });
  assert.equal(relay.answer({ sender: {} }, { id: 'q-1', text: 'x', done: true }).code, 'not_main');
  relay.submit({ kind: 'cursor', text: 'q2' }, (u) => second.push(u));
  assert.equal(relay.answer({ sender: main.win.webContents }, { id: 'q-1', text: 'late', done: true }).code, 'not_waiting');
  assert.deepEqual(first, []);
  relay.answer({ sender: main.win.webContents }, { id: 'q-2', text: 'ok', done: true });
  assert.deepEqual(second, [{ text: 'ok', done: true }]);
});

test('relay: no main window, or no word from its page in time, ends the question with the reason', () => {
  const none = new AskRelay({ getMainWindow: () => null });
  const got = [];
  assert.equal(none.submit({ kind: 'cursor', text: 'hi' }, (u) => got.push(u)), null);
  assert.deepEqual(got, [{ text: '', done: true, error: 'no_window' }]);
  const { relay, timers } = relayWith();
  const late = [];
  relay.submit({ kind: 'cursor', text: 'hi' }, (u) => late.push(u));
  assert.equal(timers.due[0].ms, ask.ACK_MS);
  timers.fire();
  assert.deepEqual(late, [{ text: '', done: true, error: 'no_answer' }]);
});

// ── the box ─────────────────────────────────────────────────────────────────

test('off by default: no hotkey held, nothing opens', () => {
  const { box, made, held } = makeBox({ on: false });
  assert.equal(box.status().on, false);
  assert.equal(held.size, 0);
  assert.deepEqual(box.openAtPointer(), { ok: false, code: 'off' });
  assert.equal(made.length, 0);
});

test('the hotkey opens a box beside the pointer on its screen; Enter sends through the relay; the answer shows', () => {
  const { box, made, held, main } = makeBox();
  assert.ok(held.has(ask.ACCELERATOR));
  held.get(ask.ACCELERATOR)();
  assert.equal(made.length, 1);
  const win = made[0];
  // fakeScreen's pointer: 100,100 inside the owner's first screen (-1920,-48): its work area starts at -1872.
  assert.deepEqual({ x: win.bounds.x, y: win.bounds.y }, { x: -1820 + ask.GAP, y: 52 + ask.GAP });
  assert.equal(win.loaded, '?mode=ask');
  assert.equal(win.opts.skipTaskbar, true);
  win.emit('ready-to-show');
  assert.deepEqual(win.calls.filter((c) => c === 'show' || c === 'focus'), ['show', 'focus']);

  const ready = box.fromPage({ type: 'ready' });
  assert.equal(ready.kind, 'bubble');
  assert.equal(ready.state.status, 'idle');
  assert.deepEqual(box.fromPage({ type: 'ask', text: '   ' }), { ok: false, code: 'empty' });
  assert.deepEqual(box.fromPage({ type: 'ask', text: ' kal ki meeting ache? ' }), { ok: true });
  assert.deepEqual(main.sent.at(-1), ['ask-relay:submit', { id: 'q-1', kind: 'cursor', text: 'kal ki meeting ache?', voice: false }]);
  box.relay.answer({ sender: main.win.webContents }, { id: 'q-1', text: 'Yes, at 10.', done: true });
  const shown = win.sent.filter(([ch]) => ch === 'ask-overlay:update').map(([, s]) => s);
  assert.equal(shown.at(-1).answer, 'Yes, at 10.');
  assert.equal(shown.at(-1).status, 'done');
  assert.equal(shown.at(-1).question, 'kal ki meeting ache?');
});

test('the box grows with the answer within its limits and stays beside the pointer', () => {
  const { box, made } = makeBox();
  box.openAtPointer();
  const r = box.fromPage({ type: 'size', height: 5000 });
  assert.equal(r.height, ask.HEIGHT_MAX);
  assert.equal(made[0].bounds.height, ask.HEIGHT_MAX);
  assert.equal(box.fromPage({ type: 'size', height: 3 }).height, ask.HEIGHT_MIN);
});

test('Esc closes: hidden first (the keyboard goes back to the app in front), then gone; the waiting question is dropped', () => {
  const { box, made } = makeBox();
  box.openAtPointer();
  box.fromPage({ type: 'ready' });
  box.fromPage({ type: 'ask', text: 'hello' });
  assert.ok(box.relay.pending);
  assert.deepEqual(box.fromPage({ type: 'close' }), { ok: true });
  const { calls } = made[0];
  assert.ok(calls.indexOf('hide') >= 0 && calls.indexOf('hide') < calls.indexOf('destroy'));
  assert.equal(box.win, null);
  assert.equal(box.relay.pending, null);
});

test('locked: nothing opens, a question is not sent, and a lock closes the box', () => {
  const shut = makeBox({ locked: true });
  assert.deepEqual(shut.box.openAtPointer(), { ok: false, code: 'locked' });
  const { box, made, lock, main } = makeBox();
  box.openAtPointer();
  lock.on = true;
  assert.deepEqual(box.fromPage({ type: 'ask', text: 'hi' }), { ok: false, code: 'locked' });
  assert.equal(main.sent.length, 0);
  lock.on = false;
  box.openAtPointer();
  box.handleLock();
  assert.equal(made.at(-1).destroyed, true);
});

test('R2 hand-over: the box opens beside the selected area and the question goes as an area question', () => {
  const { box, made, main } = makeBox({ on: false });
  const r = box.openForArea({ anchor: { x: 100, y: 50, width: 200, height: 100 }, area: ARRANGEMENTS.ownerPc.displays[1].workArea, question: 'eta ki?', voice: false, areaId: 'area-id-0001' });
  assert.deepEqual(r, { ok: true }, 'R2 has its own switch; R8 being off does not stop it');
  assert.deepEqual({ x: made[0].bounds.x, y: made[0].bounds.y }, { x: 316, y: 50 });
  assert.deepEqual(main.sent[0][1], { id: 'q-1', kind: 'area', text: 'eta ki?', areaId: 'area-id-0001', voice: false });
  assert.equal(box.fromPage({ type: 'ready' }).state.mode, 'area');
});

test('channels: the page channel answers only the two windows, each to its own handler', async () => {
  const handlers = new Map();
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
  const { box, relay, main } = makeBox();
  const areaWin = { isDestroyed: () => false, webContents: {} };
  const areaSelect = { win: areaWin, fromPage: (m) => ({ ok: true, from: 'area', m }) };
  registerAskIpc({ ipcMain, relay, cursorAsk: box, areaSelect });
  assert.deepEqual([...handlers.keys()].sort(), ['ask-cursor:get', 'ask-cursor:set', 'ask-overlay:page', 'ask-relay:answer']);
  assert.equal(handlers.get('ask-overlay:page')({ sender: areaWin.webContents }, { type: 'ready' }).from, 'area');
  box.openAtPointer();
  assert.equal(handlers.get('ask-overlay:page')({ sender: box.win.webContents }, { type: 'ready' }).kind, 'bubble');
  assert.equal(handlers.get('ask-overlay:page')({ sender: main.win.webContents }, { type: 'ready' }).code, 'not_overlay');
  assert.equal(handlers.get('ask-cursor:set')({}, { on: 'x' }).code, 'bad_request');
  assert.equal(handlers.get('ask-cursor:set')({}, { on: false }).on, false);
});
