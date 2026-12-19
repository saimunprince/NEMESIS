'use strict';
// Plan R5: answer cards (electron/services/answer-cards.js and answer-cards-schema.js). The schema
// takes data only and refuses everything else; a card window is never focusable and only ever
// shown inactive; pin / enlarge / copy / close; off by default, and `show_card` is left out of the
// brain's tools while off. Stand-in windows, screens and clipboard only: nothing real opens.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fakeScreen } = require('./_monitors-fixtures');

const ROOT = path.join(__dirname, '..', '..');
const { validateCard, cardText, cardCsv, csvField, LIMITS } = require('../../electron/services/answer-cards-schema');
const { AnswerCards, placeCard, withCardTools, SIZE, GAP, LIVE_MS, HOLD_MS, MAX_PINNED, PREFS_FILE } = require('../../electron/services/answer-cards');

const CASES = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'features', 'cards', 'cardCases.json'), 'utf8'));

// ── Schema ───────────────────────────────────────────────────────────────────

test('schema: every accepted case gives exactly the cleaned card', () => {
  for (const c of CASES.accept) {
    const out = validateCard(c.input);
    assert.equal(out.ok, true, `${c.name}: ${out.error}`);
    assert.deepEqual(out.card, c.card, c.name);
  }
});

test('schema: every refused case is refused with a reason', () => {
  assert.ok(CASES.reject.length >= 20);
  for (const c of CASES.reject) {
    const out = validateCard(c.input);
    assert.equal(out.ok, false, c.name);
    assert.ok(typeof out.error === 'string' && out.error.length > 5, c.name);
  }
});

test('schema: direction marks (LRM, RLM, ALM, embeddings, overrides, isolates) are refused; ZWJ and ZWNJ, which Bangla needs, are kept', () => {
  const bar = (label) => validateCard({ kind: 'bar', title: 'x', data: { bars: [{ label, value: 1 }] } });
  for (const mark of ['\u200e', '\u200f', '\u061c', '\u202a', '\u202e', '\u2066', '\u2069']) assert.equal(bar(`a${mark}b`).ok, false, mark.codePointAt(0).toString(16));
  for (const joiner of ['\u200c', '\u200d']) {
    const out = bar(`ক্${joiner}ষ`);
    assert.equal(out.ok, true, joiner.codePointAt(0).toString(16));
    assert.ok(out.card.data.bars[0].label.includes(joiner), 'kept as it was');
  }
});

test('schema: a card too large as a whole is refused even when each part fits', () => {
  const row = Array.from({ length: 6 }, () => 'x'.repeat(80));
  const card = { kind: 'table', title: 't', data: { columns: ['a', 'b', 'c', 'd', 'e', 'f'], rows: Array.from({ length: 20 }, () => row) } };
  const out = validateCard(card);
  assert.equal(out.ok, false);
  assert.match(out.error, /too large/);
  assert.ok(JSON.stringify(card).length > LIMITS.json);
});

test('schema: no value that is not plain data gets through (functions, class instances, cycles)', () => {
  assert.equal(validateCard({ kind: 'bar', title: 'x', data: { bars: [{ label: 'a', value: () => 1 }] } }).ok, false);
  assert.equal(validateCard({ kind: 'bar', title: 'x', data: new Map() }).ok, false);
  const loop = { kind: 'bar', title: 'x', data: {} };
  loop.data.self = loop;
  assert.equal(validateCard(loop).ok, false);
  assert.equal(validateCard(null).ok, false);
  assert.equal(validateCard(undefined).ok, false);
});

// ── Copy as text / CSV ───────────────────────────────────────────────────────

const ok = (raw) => {
  const out = validateCard(raw);
  assert.equal(out.ok, true, out.error);
  return out.card;
};

test('copy as text: each kind reads as plain lines', () => {
  const [table, bar, , timeline, flow, quiz] = CASES.accept.map((c) => c.card);
  assert.equal(cardText(table).split('\n')[2], 'Phone | Price | Battery');
  assert.match(cardText(table), /Galaxy S26 \| 799\.5 \| 4900 mAh/);
  assert.match(cardText(table), /Prices from the shops' own pages\.$/);
  assert.match(cardText(bar), /Oslo: -6\.5 °C/);
  assert.match(cardText(timeline), /Mar 2027: First release\. To ten users\./);
  assert.match(cardText(flow), /^2\. চা পাতা দিন: দুই মিনিট$/m);
  assert.match(cardText(quiz), /b\) Tokyo/);
  assert.match(cardText(quiz), /Answer: b\) Tokyo\. Since 1868\./);
});

test('copy as CSV: tables, bars and timelines; quoted where needed; no formula ever runs', () => {
  const table = ok({ kind: 'table', title: 't', data: { columns: ['Name', 'Note'], rows: [['A, B', 'say "hi"'], ['=HYPERLINK("x")', -3]] } });
  assert.equal(cardCsv(table), 'Name,Note\r\n"A, B","say ""hi"""\r\n"\'=HYPERLINK(""x"")",-3\r\n');
  for (const lead of ['=', '+', '-', '@']) assert.ok(csvField(`${lead}1+1`).startsWith("'"), lead);
  assert.equal(csvField(-5), '-5', 'a real negative number stays a number');
  const bar = ok({ kind: 'bar', title: 't', data: { unit: 'kg', bars: [{ label: 'x', value: 0.1 + 0.2 }] } });
  assert.equal(cardCsv(bar), 'label,value (kg)\r\nx,0.3\r\n');
  assert.equal(cardCsv(CASES.accept[3].card).split('\r\n')[0], 'when,label,detail');
  assert.equal(cardCsv(CASES.accept[4].card), null, 'a flowchart is not a grid');
  assert.equal(cardCsv(CASES.accept[5].card), null, 'a quiz is not a grid');
});

// ── Placement (pure) ─────────────────────────────────────────────────────────

const AREA = { x: 0, y: 0, width: 1920, height: 1040 };
const small = SIZE.small;
const inside = (p, area) => p.x >= area.x && p.y >= area.y && p.x + p.width <= area.x + area.width && p.y + p.height <= area.y + area.height;
const covers = (p, pt) => pt.x >= p.x && pt.x < p.x + p.width && pt.y >= p.y && pt.y < p.y + p.height;

test('placement: beside the orb, to its right, else its left, else below', () => {
  const orb = { x: 754, y: 0, width: 412, height: 590 };
  let p = placeCard({ size: small, orb, cursor: { x: 5, y: 5 }, area: AREA });
  assert.equal(p.anchor, 'orb');
  assert.equal(p.x, orb.x + orb.width + GAP);
  assert.equal(p.y, GAP);
  p = placeCard({ size: small, orb: { ...orb, x: 1920 - 412 }, cursor: null, area: AREA });
  assert.equal(p.x, 1920 - 412 - GAP - small.width, 'no room on the right: on the left');
  p = placeCard({ size: small, orb: { x: 0, y: 0, width: 1920, height: 300 }, cursor: null, area: AREA });
  assert.equal(p.y, 300 + GAP, 'no room either side: below');
  assert.ok(inside(p, AREA));
});

test('placement: beside the mouse, flipped at the screen edges, never over the pointer', () => {
  for (const cursor of [{ x: 100, y: 100 }, { x: 1900, y: 100 }, { x: 100, y: 1030 }, { x: 1900, y: 1030 }, { x: 960, y: 520 }]) {
    const p = placeCard({ size: small, orb: null, cursor, area: AREA });
    assert.equal(p.anchor, 'mouse');
    assert.ok(inside(p, AREA), JSON.stringify(cursor));
    assert.ok(!covers(p, cursor), `the card covers the pointer at ${JSON.stringify(cursor)}`);
  }
  const p = placeCard({ size: small, orb: null, cursor: { x: 100, y: 100 }, area: AREA });
  assert.deepEqual([p.x, p.y], [100 + GAP, 100 + GAP]);
});

test('placement: pinned cards push a new one down; always inside the work area', () => {
  const a = placeCard({ size: small, orb: null, cursor: { x: 100, y: 100 }, area: AREA, stack: 0 });
  const b = placeCard({ size: small, orb: null, cursor: { x: 100, y: 100 }, area: AREA, stack: 2 });
  assert.ok(b.y > a.y);
  const c = placeCard({ size: SIZE.large, orb: null, cursor: { x: 0, y: 0 }, area: { x: 0, y: 0, width: 500, height: 400 } });
  assert.deepEqual([c.x, c.y], [0, 0], 'a screen smaller than the card: its top-left corner');
});

test('placement: on the owner\'s left monitor (negative coordinates) it stays on that screen', () => {
  const left = { x: -1872, y: -48, width: 1872, height: 1080 };
  const p = placeCard({ size: small, orb: null, cursor: { x: -10, y: 1000 }, area: left });
  assert.ok(inside(p, left));
  assert.ok(!covers(p, { x: -10, y: 1000 }));
});

// ── The service, with stand-ins ─────────────────────────────────────────────

function fakeWindows() {
  const made = [];
  class FakeWindow {
    constructor(opts) {
      this.opts = opts;
      this.calls = [];
      this.destroyed = false;
      this.bounds = { x: opts.x, y: opts.y, width: opts.width, height: opts.height };
      this.handlers = {};
      this.webContents = { id: made.length + 1, setWindowOpenHandler: (fn) => { this.openHandler = fn; }, on: (ev, fn) => { this.navHandler = fn; } };
      made.push(this);
    }
    setAlwaysOnTop(v, level) { this.calls.push(['onTop', v, level]); }
    setBounds(b) { this.calls.push(['setBounds', b]); this.bounds = b; }
    getBounds() { return this.bounds; }
    once(ev, fn) { this.handlers[ev] = fn; }
    on(ev, fn) { this.handlers[`on:${ev}`] = fn; }
    showInactive() { this.calls.push(['showInactive']); }
    show() { this.calls.push(['show']); }
    focus() { this.calls.push(['focus']); }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; this.handlers['on:closed']?.(); }
  }
  return { FakeWindow, made };
}

function clock() {
  const timers = [];
  return {
    timers,
    setTimeout: (fn, ms) => { const t = { fn, ms, done: false }; timers.push(t); return t; },
    clearTimeout: (t) => { if (t) t.done = true; },
    fire: (ms) => { for (const t of timers.splice(0)) if (!t.done && t.ms === ms) t.fn(); else if (!t.done) timers.push(t); },
  };
}

const dirs = [];
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

function make({ enabled = true, locked = false, orb = null, screenName = 'single', dir } = {}) {
  const userDataDir = dir || fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-cards-'));
  if (!dir) dirs.push(userDataDir);
  if (enabled) fs.writeFileSync(path.join(userDataDir, PREFS_FILE), JSON.stringify({ enabled: true }));
  const { FakeWindow, made } = fakeWindows();
  const c = clock();
  const copied = [];
  const handlers = new Map();
  const loaded = [];
  const state = { locked };
  const main = { webContents: { id: 'main' } };
  const cards = new AnswerCards({
    userDataDir,
    loadPage: (win, query, label) => loaded.push({ win, query, label }),
    isLocked: () => state.locked,
    orbBounds: () => orb,
    isMainSender: (event) => event?.sender === main.webContents,
    deps: {
      BrowserWindow: FakeWindow,
      screen: fakeScreen(screenName),
      clipboard: { writeText: (text) => copied.push(text) },
      setTimeout: c.setTimeout,
      clearTimeout: c.clearTimeout,
    },
  });
  cards.registerIpc({ handle: (channel, fn) => handlers.set(channel, fn) });
  const call = (channel, sender, arg) => handlers.get(channel)({ sender }, arg);
  return { cards, made, c, copied, handlers, call, loaded, state, main, userDataDir };
}

const TABLE = CASES.accept[0].input;
const BAR = CASES.accept[1].input;

test('off by default: nothing opens, and the setting is kept in answer-cards.json', () => {
  const t = make({ enabled: false });
  assert.equal(t.cards.enabled(), false);
  assert.deepEqual(t.cards.show(TABLE), { ok: false, code: 'off', message: 'Answer cards are turned off in Settings.' });
  assert.equal(t.made.length, 0);
  assert.deepEqual(t.call('cards:set-settings', t.main.webContents, { enabled: true }), { ok: true, enabled: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(t.userDataDir, PREFS_FILE), 'utf8')), { enabled: true });
  const again = make({ enabled: false, dir: t.userDataDir });
  assert.equal(again.cards.enabled(), true, 'read back at the next start');
  assert.equal(t.call('cards:set-settings', t.main.webContents, { enabled: 'yes' }).ok, false);
});

test('show_card is left out of the brain\'s tools while cards are off or the service is missing', () => {
  assert.ok(withCardTools(new Set(), null).has('show_card'));
  assert.ok(withCardTools(new Set(['send_mail']), make({ enabled: false }).cards).has('show_card'));
  const on = withCardTools(new Set(['send_mail']), make().cards);
  assert.deepEqual([...on], ['send_mail']);
  assert.ok(withCardTools(new Set(), { enabled: () => { throw new Error('x'); } }).has('show_card'));
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  assert.match(main, /withCardTools\(require\('\.\/services\/tool-availability'\)\.unavailableTools\(/);
});

test('invalid data opens nothing and says why (the tool then answers in words)', () => {
  const t = make();
  for (const c of CASES.reject) {
    const out = t.cards.show(c.input);
    assert.equal(out.ok, false, c.name);
    assert.equal(out.code, 'invalid', c.name);
  }
  assert.equal(t.made.length, 0);
});

test('the card window never takes the focus: not focusable, shown inactive only, no taskbar button', () => {
  const t = make();
  const res = t.call('cards:show', t.main.webContents, TABLE);
  assert.equal(res.ok, true);
  assert.equal(res.anchor, 'mouse');
  assert.equal(t.made.length, 1);
  const win = t.made[0];
  assert.equal(win.opts.focusable, false);
  assert.equal(win.opts.show, false);
  assert.equal(win.opts.skipTaskbar, true);
  assert.equal(win.opts.alwaysOnTop, true);
  assert.equal(win.opts.frame, false);
  assert.equal(win.opts.webPreferences.nodeIntegration, false);
  assert.equal(win.opts.webPreferences.contextIsolation, true);
  assert.equal(win.opts.webPreferences.sandbox, true);
  win.handlers['ready-to-show']();
  assert.deepEqual(win.calls.filter((c) => c[0] === 'showInactive').length, 1);
  // Every action a user can take on it: none shows or focuses the window.
  for (const action of ['hover', 'pin', 'enlarge', 'shrink', 'copy-text', 'copy-csv', 'unpin']) t.call('cards:action', win.webContents, { id: res.id, action });
  assert.equal(win.calls.filter((c) => c[0] === 'show' || c[0] === 'focus').length, 0);
  // The page cannot navigate away or open windows.
  assert.deepEqual(win.openHandler(), { action: 'deny' });
  let stopped = false;
  win.navHandler({ preventDefault: () => { stopped = true; } });
  assert.ok(stopped);
  assert.equal(t.loaded[0].query, `?mode=card&id=${res.id}`);
  // The service never calls focus() or show() anywhere.
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'services', 'answer-cards.js'), 'utf8');
  assert.doesNotMatch(src, /\.focus\(|\.show\(\)|focusable:\s*true/);
});

test('beside the orb while the floating window is on screen', () => {
  const t = make({ orb: { x: 754, y: 0, width: 412, height: 590 } });
  const res = t.cards.show(BAR);
  assert.equal(res.anchor, 'orb');
  assert.equal(t.made[0].opts.x, 754 + 412 + GAP);
});

test('only the main window may show cards or change the setting; only a card\'s own window may act on it', () => {
  const t = make();
  const stranger = { id: 'other' };
  assert.equal(t.call('cards:show', stranger, TABLE).code, 'not_allowed');
  assert.equal(t.call('cards:set-settings', stranger, { enabled: false }).code, 'not_allowed');
  const { id } = t.call('cards:show', t.main.webContents, TABLE);
  assert.equal(t.call('cards:get', t.main.webContents, { id }).code, 'not_allowed');
  assert.equal(t.call('cards:action', stranger, { id, action: 'close' }).code, 'not_allowed');
  const got = t.call('cards:get', t.made[0].webContents, { id });
  assert.equal(got.ok, true);
  assert.deepEqual(got.card, CASES.accept[0].card, 'the card window gets the cleaned card only');
  assert.equal(got.csv, true);
  assert.equal(t.call('cards:action', t.made[0].webContents, { id, action: 'explode' }).code, 'bad_request');
  assert.equal(t.call('cards:get-settings', stranger).enabled, true, 'reading the setting is harmless');
});

test('pin keeps a card; the next card replaces only the unpinned one; at most three pinned', () => {
  const t = make();
  const first = t.cards.show(TABLE);
  assert.equal(t.cards.action(first.id, 'pin').pinned, true);
  const second = t.cards.show(BAR);
  const third = t.cards.show(BAR);
  assert.equal(t.made[0].destroyed, false, 'the pinned card stays');
  assert.equal(t.made[1].destroyed, true, 'the unpinned card gave its place to the next one');
  assert.ok(t.made[2].opts.y > t.made[0].opts.y - 1, 'a new card is moved down past the pinned one');
  t.cards.action(third.id, 'pin');
  const fourth = t.cards.show(BAR);
  t.cards.action(fourth.id, 'pin');
  const fifth = t.cards.show(BAR);
  assert.equal(t.cards._pinnedCount(), MAX_PINNED);
  assert.equal(t.cards.get(fifth.id).pinFull, true);
  assert.equal(t.cards.action(fifth.id, 'pin').code, 'pin_limit');
  assert.ok(second.id);
});

test('an unpinned card closes by itself after a while; a pinned one does not; hover holds it with one timer only', () => {
  const t = make();
  const a = t.cards.show(TABLE);
  t.c.fire(LIVE_MS);
  assert.equal(t.made[0].destroyed, true);
  assert.equal(t.cards.get(a.id).code, 'not_found');
  const b = t.cards.show(TABLE);
  t.cards.action(b.id, 'pin');
  t.c.fire(LIVE_MS);
  assert.equal(t.made[1].destroyed, false);
  t.cards.action(b.id, 'unpin');
  assert.equal(t.c.timers.filter((x) => !x.done && x.ms === LIVE_MS).length, 1);
  t.cards.action(b.id, 'hover');
  t.cards.action(b.id, 'hover');
  assert.deepEqual(t.c.timers.filter((x) => !x.done).map((x) => x.ms), [HOLD_MS], 'hover swaps the timer, it does not add a second one');
});

test('the pointer inside an unpinned card holds it open; leaving starts the full wait again', () => {
  const t = make();
  const { id } = t.cards.show(TABLE);
  const live = () => t.c.timers.filter((x) => !x.done);
  t.cards.action(id, 'hover');
  assert.deepEqual(live().map((x) => x.ms), [HOLD_MS], 'only the outer limit runs while the pointer is in');
  t.c.fire(LIVE_MS);
  assert.equal(t.made[0].destroyed, false, 'a user reading the card does not lose it at 90 s');
  // A quiz answer or a toolbar button while inside: still held.
  t.cards.action(id, 'copy-text');
  assert.deepEqual(live().map((x) => x.ms), [HOLD_MS]);
  t.cards.action(id, 'leave');
  assert.deepEqual(live().map((x) => x.ms), [LIVE_MS]);
  t.c.fire(LIVE_MS);
  assert.equal(t.made[0].destroyed, true, 'gone 90 s after the pointer left');
  // A lost "leave" cannot keep an unpinned card for ever.
  const b = t.cards.show(TABLE);
  t.cards.action(b.id, 'hover');
  t.c.fire(HOLD_MS);
  assert.equal(t.made[1].destroyed, true);
  assert.ok(HOLD_MS > LIVE_MS);
});

test('sign-out closes every card, pinned ones too, and nothing opens while signed out', () => {
  const t = make();
  const a = t.cards.show(TABLE);
  t.cards.action(a.id, 'pin');
  t.cards.show(BAR);
  assert.equal(t.cards.cards.size, 2);
  // main.js: the sign-out handler closes the cards once the account is signed out.
  t.state.locked = true; // heldOrLocked() is true once signed out
  t.cards.closeAll();
  assert.equal(t.cards.cards.size, 0);
  assert.ok(t.made.every((w) => w.destroyed));
  assert.equal(t.cards.show(TABLE).code, 'locked');
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  const signOut = main.split(/\r?\n/).find((line) => line.includes("handle('cloud-account:sign-out'"));
  assert.ok(signOut, 'the sign-out handler is in main.js');
  assert.match(signOut, /await services\.account\.signOut\(\);\s*try \{ services\.answerCards\?\.closeAll\(\); \}/, 'cards close after the account is signed out');
});

test('enlarge and shrink keep the card on its screen', () => {
  const t = make();
  const { id } = t.cards.show(TABLE);
  t.made[0].bounds = { x: 1800, y: 900, width: SIZE.small.width, height: SIZE.small.height };
  const big = t.cards.action(id, 'enlarge');
  assert.equal(big.large, true);
  const b = t.made[0].bounds;
  assert.deepEqual([b.width, b.height], [SIZE.large.width, SIZE.large.height]);
  assert.ok(b.x + b.width <= 1920 && b.y + b.height <= 1040, JSON.stringify(b));
  assert.equal(t.cards.action(id, 'shrink').large, false);
  assert.deepEqual([t.made[0].bounds.width, t.made[0].bounds.height], [SIZE.small.width, SIZE.small.height]);
});

test('copy as text and as CSV go to the clipboard; a flowchart has no CSV', () => {
  const t = make();
  const { id } = t.cards.show(TABLE);
  t.cards.action(id, 'copy-text');
  t.cards.action(id, 'copy-csv');
  assert.match(t.copied[0], /^Phones compared\n\nPhone \| Price \| Battery/);
  assert.match(t.copied[1], /^Phone,Price,Battery\r\nPixel 10,699,4700 mAh\r\n/);
  const flow = t.cards.show(CASES.accept[4].input);
  assert.equal(t.cards.get(flow.id).csv, false);
  assert.equal(t.cards.action(flow.id, 'copy-csv').code, 'no_csv');
});

test('close, setting off, lock: the cards are gone', () => {
  const t = make();
  const a = t.cards.show(TABLE);
  assert.deepEqual(t.cards.action(a.id, 'close'), { ok: true, id: a.id, closed: true });
  assert.equal(t.made[0].destroyed, true);

  const b = t.cards.show(TABLE);
  t.cards.action(b.id, 'pin');
  t.cards.setSettings({ enabled: false });
  assert.equal(t.made[1].destroyed, true, 'turning cards off closes even pinned ones');

  t.cards.setSettings({ enabled: true });
  const listeners = [];
  const pm = { on: (ev, fn) => listeners.push([ev, fn]) };
  const face = { onChange: (fn) => listeners.push(['face', fn]) };
  t.cards.watchLock({ faceLock: face, powerMonitor: pm });
  t.cards.show(TABLE);
  listeners.find(([ev]) => ev === 'face')[1]({ type: 'locked' });
  assert.equal(t.cards.cards.size, 0);
  t.cards.show(TABLE);
  listeners.find(([ev]) => ev === 'lock-screen')[1]();
  assert.equal(t.cards.cards.size, 0);

  t.state.locked = true;
  assert.equal(t.cards.show(TABLE).code, 'locked');
});

test('the wiring is in place: IPC allowlisted, route, settings switch, shutdown', () => {
  const preload = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
  for (const ch of ['cards:show', 'cards:get', 'cards:action', 'cards:get-settings', 'cards:set-settings']) assert.ok(preload.includes(`'${ch}',`), ch);
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  assert.match(main, /services\.answerCards\.registerIpc\(\)/);
  assert.match(main, /\['answerCards', \(\) => services\.answerCards\?\.shutdown\(\)\]/);
});
