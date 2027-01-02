'use strict';
// Jarvis's own window lent to the cockpit for one page (electron/services/cockpit-pages.js), and given back as it was.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const { createCockpitPages, PAGES } = require('../../electron/services/cockpit-pages');

function rig({ maximized = false, later = (f) => { f(); }, area = () => null } = {}) {
  const home = { x: 50, y: 60, width: 1280, height: 820 };
  const s = { bounds: { ...home }, max: maximized, min: [1100, 640], shown: true, minimized: true, top: false, zoom: 1, sent: [], buttons: true };
  const w = Object.assign(new EventEmitter(), {
    isDestroyed: () => false, getMinimumSize: () => s.min, setMinimumSize: (a, b) => { s.min = [a, b]; }, getNormalBounds: () => ({ ...s.bounds }), getBounds: () => ({ ...s.bounds }), setBounds: (b) => { s.bounds = { ...b }; }, isMaximized: () => s.max, maximize: () => { s.max = true; }, unmaximize: () => { s.max = false; },
    hide: () => { s.shown = false; }, show: () => { s.shown = true; }, showInactive: () => { s.shown = true; }, isVisible: () => Boolean(s.shown), minimize: () => { s.minimized = true; }, restore: () => { s.minimized = false; }, isMinimized: () => s.minimized, focus() {}, moveTop() {}, setShape: (l) => { s.shape = l; }, setAlwaysOnTop: (v) => { s.top = v; },
    webContents: { send: (c, d) => s.sent.push([c, d]), setZoomFactor: (z) => { s.zoom = z; } },
  });
  return { s, w, home, pages: createCockpitPages({ main: () => w, origin: () => ({ x: 1000, y: 0 }), buttons: (_w, on) => { s.buttons = on; }, later, area, os: 'windows' }) };
}

test('a page stands exactly in its place, and everything goes back afterwards', () => {
  const { s, home, pages } = rig({ maximized: true }); pages.open('notes'); assert.equal(s.shown, false); assert.equal(pages.lent(), true); assert.equal(s.buttons, false);
  pages.place('notes', { x: 400, y: 200, width: 896, height: 600 }); assert.deepEqual(s.bounds, { x: 1400, y: 200, width: 896, height: 600 }); assert.deepEqual([s.shown, s.top, s.max, s.zoom], [true, true, false, 0.8]);
  pages.place('notes', null); assert.equal(s.shown, false); pages.place('memory', { x: 0, y: 0, width: 900, height: 600 }); assert.equal(s.shown, false, 'a page that is not the one shown moves nothing');
  pages.close('notes'); assert.deepEqual(s.bounds, home); assert.equal(s.buttons, true); assert.deepEqual([s.min, s.top, s.max, s.zoom, s.minimized, pages.lent()], [[1100, 640], false, true, 1, true, false]); assert.deepEqual(s.sent.at(-1), ['cockpit:page', { page: null }]);
});

test('from one page to the next the first place is remembered, not the lent one', () => {
  const { s, home, pages } = rig(); pages.open('notes'); pages.place('notes', { x: 0, y: 0, width: 900, height: 600 }); pages.open('settings', 'voice'); pages.release(); assert.deepEqual(s.bounds, home); assert.throws(() => pages.open('evil'), /no such page/);
});

test('one page closed for the next: the window does not go home in between', async () => {
  const { s, home, pages } = rig({ later: setTimeout }); pages.open('notes'); const at = { x: 0, y: 0, width: 900, height: 600 }; pages.place('notes', at); pages.close('notes'); assert.equal(s.shown, false); pages.open('memory'); pages.place('memory', at);
  await new Promise((r) => setTimeout(r, 220)); assert.equal(pages.lent(), true); assert.equal(s.bounds.width, 900); pages.close('memory'); await new Promise((r) => setTimeout(r, 220)); assert.deepEqual(s.bounds, home);
});

test('a question for this window: in front of the cockpit at its own size, until the owner turns away', () => {
  const { s, w, home, pages } = rig(); pages.open('notes'); pages.place('notes', { x: 0, y: 0, width: 900, height: 600 }); pages.front(); assert.deepEqual([s.bounds, s.top, s.shown], [home, true, true]); w.emit('blur'); assert.equal(s.top, false);
});

test('a question answered: a window that came only for it goes again; one that was there, or that the owner left, stays', () => {
  const { s, w, pages } = rig(); pages.answered(); assert.equal(s.shown, true, 'nobody asked'); pages.front(); assert.equal(s.minimized, false); pages.answered(); assert.deepEqual([s.minimized, s.top], [true, false]);
  s.minimized = false; pages.front(); pages.answered(); assert.equal(s.minimized, false, 'it was open before');
  s.minimized = true; pages.front(); w.emit('blur'); pages.answered(); assert.equal(s.minimized, false);
});

test('the page list is the same in the main window', () => {
  const app = fs.readFileSync(path.join(__dirname, '../../src/renderer/app/App.tsx'), 'utf8'); const list = [.../COCKPIT_PAGES = \[([^\]]+)\]/.exec(app)[1].matchAll(/'(\w+)'/g)].map((m) => m[1]);
  for (const p of list) assert.ok(PAGES.includes(p), p); const parts = [.../COCKPIT_PARTS = \[([^\]]+)\]/.exec(app)[1].matchAll(/'([\w.]+)'/g)].map((m) => m[1]); const desk = ['chat', 'system', 'work', 'console'];
  const sections = [...fs.readFileSync(path.join(__dirname, '../../src/renderer/features/settings/SettingsView.tsx'), 'utf8').matchAll(/\{ id: '(\w+)', group: '/g)].map((m) => m[1]);
  assert.deepEqual(PAGES.filter((p) => p.startsWith('settings.')).map((p) => p.slice(9)), sections);
  for (const p of PAGES) { const [a, b] = p.split('.'); assert.ok(b === undefined ? list.includes(a) || a === 'settings' : a === 'settings' || a === 'visual' || (a === 'desk' ? desk.includes(b) : parts.includes(p)), p); }
  for (const p of parts) assert.ok(PAGES.includes(p), p); const { EN, BN } = require('../../electron/services/cockpit-link/strings'); for (const p of PAGES) assert.ok(EN.pages[p] && BN.pages[p], p);
});
test('every place has a group, a sign and a name in both languages', () => {
  const { PLACES } = require('../../electron/services/cockpit-pages'); const { EN, BN } = require('../../electron/services/cockpit-link/strings');
  assert.equal(new Set(PLACES.map((p) => p.id)).size, PLACES.length); const names = PLACES.map((p) => EN.pages[p.id]); assert.equal(new Set(names).size, names.length);
  for (const p of PLACES) assert.ok(p.icon && EN.groups[p.group] && BN.groups[p.group], p.id);
});
test('lent, the window has no edge of the system\'s; given back, it has it again', () => {
  const { s, pages } = rig(); pages.open('notes'); pages.place('notes', { x: 0, y: 0, width: 900, height: 600 }); assert.deepEqual(s.shape, [{ x: 0, y: 0, width: 900, height: 600 }]);
  pages.release(); assert.deepEqual(s.shape, []);
});

test('a Yes is asked for on the monitor the cockpit is on', () => {
  const { s, pages } = rig({ area: () => ({ x: -1920, y: 0, width: 1920, height: 1040 }) }); pages.open('notes'); pages.front();
  assert.ok(s.bounds.x >= -1920 && s.bounds.x + s.bounds.width <= 0, JSON.stringify(s.bounds)); assert.equal(s.shown, true);
});

test('COSMIC: put over the cockpit when it is shown, its size put right, and hidden (not minimised) when it goes', async () => {
  const s = { bounds: { x: 0, y: 0, width: 1280, height: 682 }, shown: false, calls: [] }; let wide = 0;
  const w = Object.assign(new EventEmitter(), { isDestroyed: () => false, getMinimumSize: () => [1100, 640], setMinimumSize() {}, getNormalBounds: () => ({ ...s.bounds }), getBounds: () => ({ ...s.bounds, width: s.bounds.width + wide, height: s.bounds.height + wide }), setBounds: (b) => { s.bounds = { ...b }; }, isMaximized: () => false, isMinimized: () => s.small === true, restore: () => { s.small = false; s.shown = true; }, isVisible: () => s.shown, hide: () => { s.shown = false; }, show: () => { s.shown = true; }, showInactive: () => { s.shown = true; }, minimize: () => s.calls.push('minimize'), moveTop() {}, setAlwaysOnTop() {}, webContents: { send() {}, setZoomFactor() {} } });
  const pages = createCockpitPages({ main: () => w, buttons: () => {}, later: (f) => setTimeout(f, 1), os: 'linux', over: async () => { s.calls.push('over'); return w.getBounds(); }, gone: (_w, home) => { s.calls.push(home ? 'home' : 'gone'); return true; } });
  const wait = () => new Promise((r) => setTimeout(r, 200)); /* 200 ms: two 1 ms timers and an async step must have run; 20 ms was too short when the whole suite loads the PC */ pages.open('notes'); pages.place('notes', { x: 10, y: 10, width: 900, height: 600 }); await wait(); assert.deepEqual([s.calls, s.bounds.width], [['over'], 900]);
  wide = 20; pages.place('notes', { x: 10, y: 10, width: 900, height: 610 }); await wait(); assert.deepEqual([s.calls.length, w.getBounds().width, w.getBounds().height], [1, 900, 610], 'shown already: only its size');
  pages.place('notes', null); pages.place('notes', { x: 10, y: 10, width: 900, height: 610 }); assert.deepEqual(s.calls, ['over', 'gone', 'over']); pages.close('notes'); await wait(); assert.deepEqual([s.calls.slice(3), s.shown], [['gone', 'home'], false]);
  // Minimised: it comes back first, and only then is it hidden and put in its place.
  s.calls.length = 0; s.small = true; pages.open('notes'); assert.equal(s.shown, true); pages.place('notes', { x: 10, y: 10, width: 900, height: 600 }); assert.deepEqual(s.calls, []); await wait(); assert.deepEqual([s.calls, s.shown], [['over'], true]);
  pages.close('notes'); await wait(); s.small = true; pages.open('notes'); pages.release(); await wait(); assert.equal(s.shown, false, 'closed meanwhile: it does not come up');
});
