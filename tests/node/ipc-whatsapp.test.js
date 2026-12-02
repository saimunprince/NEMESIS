'use strict';
// keyboard-press / keyboard-type (electron/main/ipc/whatsapp-handlers.js): these drive the real
// keyboard, so only known keys pass and bad payloads never reach robotjs.
const test = require('node:test');
const assert = require('node:assert');

const { invoke } = require('./_ipc-electron-stub');
const { registerWhatsAppHandlers, parseKeyCombo, TYPE_MAX_CHARS } = require('../../electron/main/ipc/whatsapp-handlers');

const robot = {
  calls: [],
  keyTap(key, mods) { this.calls.push(['keyTap', key, mods]); },
  typeString(text) { this.calls.push(['typeString', text]); },
};
let robotAvailable = true;
registerWhatsAppHandlers({
  loadRobot: () => { if (!robotAvailable) throw new Error('missing'); return robot; },
  enterDelayMs: 0,
});
const reset = () => { robot.calls = []; robotAvailable = true; };

test('parseKeyCombo: known keys, chars and chords', () => {
  assert.deepStrictEqual(parseKeyCombo('Enter'), { chord: false, mainKey: 'enter', modifiers: [] });
  assert.deepStrictEqual(parseKeyCombo('esc'), { chord: false, mainKey: 'escape', modifiers: [] });
  assert.deepStrictEqual(parseKeyCombo('a'), { chord: false, mainKey: 'a', modifiers: [] });
  assert.deepStrictEqual(parseKeyCombo('+'), { chord: false, mainKey: '+', modifiers: [] });
  assert.deepStrictEqual(parseKeyCombo('ctrl+shift+t'), { chord: true, mainKey: 't', modifiers: ['control', 'shift'] });
  assert.deepStrictEqual(parseKeyCombo('win+d'), { chord: true, mainKey: 'd', modifiers: ['command'] });
  assert.deepStrictEqual(parseKeyCombo('ctrl+esc'), { chord: true, mainKey: 'escape', modifiers: ['control'] });
});

test('parseKeyCombo: unknown keys, modifiers, long and odd input refused', () => {
  for (const bad of ['', '   ', 'rm -rf', 'hyper+a', 'ctrl+alt+shift+win+a', 'ctrl+', 'ctrl+notakey', 'x'.repeat(65), '\u0007']) {
    assert.ok(parseKeyCombo(bad).error, JSON.stringify(bad));
  }
  for (const bad of [5, null, undefined, {}, ['a']]) assert.ok(parseKeyCombo(bad).error);
});

test('keyboard-press: a valid key reaches robotjs with the same reply shape as before', async () => {
  reset();
  const r = await invoke('keyboard-press', { key: 'ctrl+s' });
  assert.strictEqual(r.success, true);
  assert.strictEqual(r.toolName, 'keyboard_press');
  assert.strictEqual(r.result, 'Pressed ctrl+s');
  assert.deepStrictEqual(robot.calls, [['keyTap', 's', ['control']]]);
  reset();
  await invoke('keyboard-press', { key: 'Tab' });
  assert.deepStrictEqual(robot.calls, [['keyTap', 'tab', undefined]]);
});

test('keyboard-press: bad payloads are refused without touching robotjs (no thrown error)', async () => {
  reset();
  for (const bad of [undefined, null, 'enter', { key: 5 }, { key: 'nope-key' }, { key: 'evil+a' },
    JSON.parse('{"__proto__":{"key":"a"}}'), { key: 'a'.repeat(100) }]) {
    const r = await invoke('keyboard-press', bad);
    assert.strictEqual(r.success, false, JSON.stringify(bad));
    assert.strictEqual(r.errorCode, 'INVALID_INPUT');
    assert.strictEqual(r.retryable, false);
  }
  assert.deepStrictEqual(robot.calls, []);
});

test('keyboard-press: missing robotjs keeps the MODULE_NOT_AVAILABLE reply', async () => {
  reset();
  robotAvailable = false;
  const r = await invoke('keyboard-press', { key: 'enter' });
  assert.strictEqual(r.errorCode, 'MODULE_NOT_AVAILABLE');
  reset();
});

test('keyboard-type: valid text and Enter work as before', async () => {
  reset();
  const r = await invoke('keyboard-type', { text: 'hello', pressEnter: true });
  assert.strictEqual(r.success, true);
  assert.deepStrictEqual(r.data, { charCount: 5, enterPressed: true });
  assert.deepStrictEqual(robot.calls, [['typeString', 'hello'], ['keyTap', 'enter', undefined]]);
  reset();
  const r2 = await invoke('keyboard-type', { text: 'x' });
  assert.strictEqual(r2.data.enterPressed, false);
});

test('keyboard-type: wrong types, too long text and forbidden keys are refused', async () => {
  reset();
  for (const bad of [undefined, 'hello', { text: 42 }, { text: 'a'.repeat(TYPE_MAX_CHARS + 1) },
    { text: 'a', pressEnter: 'yes' }, { text: 'a', constructor: {} }]) {
    const r = await invoke('keyboard-type', bad);
    assert.strictEqual(r.success, false, JSON.stringify(bad && typeof bad === 'object' ? Object.keys(bad) : bad));
    assert.strictEqual(r.errorCode, 'INVALID_INPUT');
    assert.strictEqual(r.toolName, 'simulate_keyboard_press');
  }
  assert.deepStrictEqual(robot.calls, []);
});
