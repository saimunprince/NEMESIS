'use strict';
// Clean-room black-box tests for electron/services/push-to-talk-keys.js (docs/cleanroom/services-b.md, section 1).
const test = require('node:test');
const assert = require('node:assert/strict');
const keys = require('../../electron/services/push-to-talk-keys');

const { KEYS, DEFAULT_SHORTCUT, FALLBACK_SHORTCUT, LEGACY_DEFAULT_SHORTCUT, validateShortcut, sameShortcut, xdgTrigger, MESSAGES } = keys;

test('the key table: kinds, virtual keys, labels and the one scan code', () => {
  assert.ok(Object.isFrozen(KEYS));
  assert.deepEqual(KEYS.KeyA, { vk: 0x41, label: 'A', kind: 'type', scan: 0 });
  assert.deepEqual(KEYS.KeyZ, { vk: 0x5a, label: 'Z', kind: 'type', scan: 0 });
  assert.deepEqual(KEYS.Digit7, { vk: 0x37, label: '7', kind: 'type', scan: 0 });
  assert.deepEqual(KEYS.F1, { vk: 0x70, label: 'F1', kind: 'solo', scan: 0 });
  assert.deepEqual(KEYS.F24, { vk: 0x87, label: 'F24', kind: 'solo', scan: 0 });
  assert.deepEqual(KEYS.ScrollLock, { vk: 0x91, label: 'Scroll Lock', kind: 'solo', scan: 0 });
  assert.deepEqual(KEYS.PageDown, { vk: 0x22, label: 'Page Down', kind: 'nav', scan: 0 });
  assert.deepEqual(KEYS.ArrowLeft, { vk: 0x25, label: 'Left', kind: 'nav', scan: 0 });
  assert.deepEqual(KEYS.Numpad3, { vk: 0x63, label: 'Num 3', kind: 'type', scan: 0 });
  assert.deepEqual(KEYS.NumpadDivide, { vk: 0x6f, label: 'Num /', kind: 'type', scan: 0 });
  assert.deepEqual(KEYS.Backquote, { vk: 0xc0, label: '`', kind: 'solo', scan: 0x29 });
  assert.deepEqual(KEYS.Quote, { vk: 0xde, label: "'", kind: 'type', scan: 0 });
  for (const missing of ['CapsLock', 'Tab', 'Escape', 'Enter', 'ControlLeft', 'ShiftLeft', 'MetaLeft']) {
    assert.equal(KEYS[missing], undefined, `${missing} is not offered`);
  }
});

test('defaults and the exact refusal messages', () => {
  assert.deepEqual(DEFAULT_SHORTCUT, { code: 'Backquote', mods: [] });
  assert.deepEqual(FALLBACK_SHORTCUT, { code: 'Space', mods: ['ctrl'] });
  assert.deepEqual(LEGACY_DEFAULT_SHORTCUT, { code: 'Space', mods: ['ctrl', 'alt'] });
  assert.ok(Object.isFrozen(DEFAULT_SHORTCUT) && Object.isFrozen(FALLBACK_SHORTCUT) && Object.isFrozen(LEGACY_DEFAULT_SHORTCUT));
  assert.equal(MESSAGES.bad_key, 'That key can\u2019t be used as a shortcut. Try the key below Esc, or Ctrl + Space.');
  assert.equal(MESSAGES.needs_modifier, 'Add Ctrl or Alt to this key, so normal typing keeps working.');
  assert.equal(MESSAGES.needs_two, 'Use two keys with this one (for example Ctrl + Alt + K), so your usual shortcuts keep working.');
  assert.equal(MESSAGES.blocked, 'Windows uses this shortcut. Pick a different one.');
});

test('validateShortcut refuses what would steal typing or a Windows shortcut', () => {
  const refuse = (input, code) => {
    const r = validateShortcut(input);
    assert.equal(r.ok, false, JSON.stringify(input));
    assert.equal(r.code, code, JSON.stringify(input));
    assert.equal(r.message, MESSAGES[code]);
  };
  refuse({ code: 'CapsLock', mods: [] }, 'bad_key');
  refuse({}, 'bad_key');
  refuse(null, 'bad_key');
  refuse({ code: 'Space', mods: [] }, 'needs_modifier');
  refuse({ code: 'Space', mods: ['shift'] }, 'needs_modifier');
  refuse({ code: 'KeyK', mods: [] }, 'needs_modifier');
  refuse({ code: 'KeyK', mods: ['shift', 'shift'] }, 'needs_modifier');
  refuse({ code: 'KeyK', mods: ['ctrl'] }, 'needs_two');
  refuse({ code: 'F4', mods: ['alt'] }, 'blocked');
  refuse({ code: 'F4', mods: ['CTRL'] }, 'blocked');
  refuse({ code: 'Delete', mods: ['ctrl', 'alt'] }, 'bad_key');
  // win+KeyL alone is a type key with one modifier: the "two modifiers" rule answers first.
  refuse({ code: 'KeyL', mods: ['win'] }, 'needs_two');
  // With a second modifier the id is ctrl+win+KeyL, which is not in the blocked set.
  assert.equal(validateShortcut({ code: 'KeyL', mods: ['win', 'ctrl'] }).ok, true);
});

test('validateShortcut accepts and normalises: order ctrl, alt, shift, win; bits; label', () => {
  const r = validateShortcut({ code: 'KeyK', mods: ['Shift', 'alt', 'CTRL', 'bogus', 'alt'] });
  assert.equal(r.ok, true);
  assert.deepEqual(r.shortcut, { code: 'KeyK', mods: ['ctrl', 'alt', 'shift'], vk: 0x4b, scan: 0, modBits: 0x2 | 0x1 | 0x4, label: 'Ctrl + Alt + Shift + K' });
  const solo = validateShortcut(DEFAULT_SHORTCUT);
  assert.deepEqual(solo, { ok: true, shortcut: { code: 'Backquote', mods: [], vk: 0xc0, scan: 0x29, modBits: 0, label: '`' } });
  const nav = validateShortcut({ code: 'Space', mods: ['win'] });
  assert.deepEqual(nav.shortcut, { code: 'Space', mods: ['win'], vk: 0x20, scan: 0, modBits: 0x8, label: 'Win + Space' });
  assert.equal(validateShortcut({ code: 'F9', mods: 'ctrl' }).shortcut.label, 'F9', 'mods that are not a list count as none');
});

test('sameShortcut compares code and normalised modifiers', () => {
  assert.equal(sameShortcut({ code: 'Space', mods: ['alt', 'ctrl'] }, LEGACY_DEFAULT_SHORTCUT), true);
  assert.equal(sameShortcut({ code: 'Space', mods: ['ctrl'] }, LEGACY_DEFAULT_SHORTCUT), false);
  assert.equal(sameShortcut({ code: 'Space', mods: ['CTRL', 'junk'] }, FALLBACK_SHORTCUT), true);
  assert.equal(sameShortcut(null, FALLBACK_SHORTCUT), false);
  assert.equal(sameShortcut(FALLBACK_SHORTCUT, undefined), false);
});

test('xdgTrigger spells the portal form, or gives nothing for an unknown key', () => {
  assert.equal(xdgTrigger({ code: 'Space', mods: ['ctrl', 'alt'] }), 'CTRL+ALT+space');
  assert.equal(xdgTrigger(DEFAULT_SHORTCUT), 'grave');
  assert.equal(xdgTrigger({ code: 'KeyK', mods: ['super', 'shift'] }), 'LOGO+SHIFT+k');
  assert.equal(xdgTrigger({ code: 'Digit4', mods: ['meta'] }), 'LOGO+4');
  assert.equal(xdgTrigger({ code: 'F12', mods: [] }), 'F12');
  assert.equal(xdgTrigger({ code: 'Numpad5', mods: ['win'] }), 'LOGO+KP_5');
  assert.equal(xdgTrigger({ code: 'PageUp', mods: ['nope'] }), 'Page_Up');
  assert.equal(xdgTrigger({ code: 'Quote' }), 'apostrophe');
  assert.equal(xdgTrigger({ code: 'CapsLock', mods: ['shift'] }), 'SHIFT+Caps_Lock');
  assert.equal(xdgTrigger({ code: 'F25', mods: ['ctrl'] }), '');
  assert.equal(xdgTrigger({ code: 'IntlRo' }), '');
  assert.equal(xdgTrigger(null), '');
});

test('every shortcut on the blocked list really answers blocked (owner finding 7)', () => {
  const { BLOCKED_SHORTCUTS } = keys;
  assert.ok(Array.isArray(BLOCKED_SHORTCUTS) && BLOCKED_SHORTCUTS.length > 0);
  for (const id of BLOCKED_SHORTCUTS) {
    const parts = id.split('+');
    const r = validateShortcut({ code: parts.pop(), mods: parts });
    assert.equal(r.code, 'blocked', id);
  }
  // Each kind of shortcut that used to be listed but never matched keeps its earlier answer.
  assert.equal(validateShortcut({ code: 'Tab', mods: ['alt'] }).code, 'bad_key'); // key not in the table
  assert.equal(validateShortcut({ code: 'Delete', mods: ['ctrl', 'alt'] }).code, 'bad_key');
  assert.equal(validateShortcut({ code: 'KeyD', mods: ['win'] }).code, 'needs_two'); // letter with one modifier
});
