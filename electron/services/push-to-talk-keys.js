'use strict';
// Written from docs/cleanroom/services-b.md (clean-room, 24 Dec 2026).
//
// Which keys the push-to-talk hotkey may use, and the checks that keep a system-wide hotkey from
// swallowing normal typing or a shortcut Windows needs. Also the same hotkey written the way the
// Linux GlobalShortcuts portal wants it. Pure data and functions.

const table = {};
function put(code, vk, label, kind, scan = 0) {
  table[code] = Object.freeze({ vk, label, kind, scan });
}

// Function keys and a few rarely typed ones may be used alone.
for (let n = 1; n <= 24; n += 1) put(`F${n}`, 0x6f + n, `F${n}`, 'solo');
put('Insert', 0x2d, 'Insert', 'solo');
put('ScrollLock', 0x91, 'Scroll Lock', 'solo');
put('Pause', 0x13, 'Pause', 'solo');
put('Backquote', 0xc0, '`', 'solo', 0x29); // the key under Esc; its scan code is pinned

// Navigation keys, in virtual-key order from 0x20: they need Ctrl, Alt or Win.
'Space PageUp PageDown End Home ArrowLeft ArrowUp ArrowRight ArrowDown'.split(' ').forEach((code, i) => {
  const shown = code.replace(/^Arrow/, '').replace(/^Page(Up|Down)$/, 'Page $1');
  put(code, 0x20 + i, shown, 'nav');
});

// Keys that type something: letters, digits, the number pad and punctuation.
for (let c = 0x30; c <= 0x39; c += 1) put(`Digit${c - 0x30}`, c, String.fromCharCode(c), 'type');
for (let c = 0x41; c <= 0x5a; c += 1) put(`Key${String.fromCharCode(c)}`, c, String.fromCharCode(c), 'type');
for (let d = 0; d <= 9; d += 1) put(`Numpad${d}`, 0x60 + d, `Num ${d}`, 'type');
const PAD_SIGNS = { Multiply: [0x6a, '*'], Add: [0x6b, '+'], Subtract: [0x6d, '-'], Decimal: [0x6e, '.'], Divide: [0x6f, '/'] };
for (const [name, [vk, sign]] of Object.entries(PAD_SIGNS)) put(`Numpad${name}`, vk, `Num ${sign}`, 'type');
const PUNCTUATION = [
  [0xba, 'Semicolon', ';'], [0xbb, 'Equal', '='], [0xbc, 'Comma', ','], [0xbd, 'Minus', '-'],
  [0xbe, 'Period', '.'], [0xbf, 'Slash', '/'], [0xdb, 'BracketLeft', '['], [0xdc, 'Backslash', '\\'],
  [0xdd, 'BracketRight', ']'], [0xde, 'Quote', "'"],
];
for (const [vk, code, glyph] of PUNCTUATION) put(code, vk, glyph, 'type');

const KEYS = Object.freeze(table);

const frozenShortcut = (code, ...mods) => Object.freeze({ code, mods: Object.freeze(mods) });
const DEFAULT_SHORTCUT = frozenShortcut('Backquote');
const FALLBACK_SHORTCUT = frozenShortcut('Space', 'ctrl');
const LEGACY_DEFAULT_SHORTCUT = frozenShortcut('Space', 'ctrl', 'alt'); // before 14 Nov

// Refusal texts shown under the shortcut picker.
const stillWorks = (what, verb) => `so ${what} ${verb} working.`;
const MESSAGES = {};
[
  ['That key can\u2019t be used as a shortcut. Try the key below Esc, or Ctrl + Space.', 'bad_key'],
  [`Add Ctrl or Alt to this key, ${stillWorks('normal typing', 'keeps')}`, 'needs_modifier'],
  [`Use two keys with this one (for example Ctrl + Alt + K), ${stillWorks('your usual shortcuts', 'keep')}`, 'needs_two'],
  ['Windows uses this shortcut. Pick a different one.', 'blocked'],
].forEach(([text, id]) => { MESSAGES[id] = text; });

// Modifiers in their canonical order; the bit is what RegisterHotKey expects.
const MOD_ORDER = ['ctrl', 'alt', 'shift', 'win'];
const MOD_BIT = { alt: 1, ctrl: 2, shift: 4, win: 8 };
const modLabel = (m) => m[0].toUpperCase() + m.slice(1);

// Shortcuts Windows itself owns (written as normalised modifiers + code). Only ones the earlier rules
// let through are listed: Tab and Delete are not in the key table, and a letter with only Win is
// already refused as needs_two, so listing them here would never be reached.
const BLOCKED_SHORTCUTS = Object.freeze(['ctrl+F4', 'alt+F4']);
const RESERVED = new Set(BLOCKED_SHORTCUTS);

// Lower-case, drop unknown names and repeats, and sort into MOD_ORDER.
function cleanMods(mods) {
  const lowered = (Array.isArray(mods) ? mods : []).map((m) => String(m).toLowerCase());
  return MOD_ORDER.filter((name) => lowered.includes(name));
}

const refuse = (why) => ({ ok: false, code: why, message: MESSAGES[why] });

// Which rule a key breaks with these (already cleaned) modifiers, or null when none.
function ruleBroken(key, code, mods) {
  const nonShift = mods.some((m) => m !== 'shift');
  switch (key.kind) {
    case 'nav':
      if (!nonShift) return 'needs_modifier';
      break;
    case 'type':
      if (!nonShift) return 'needs_modifier';
      if (mods.length < 2) return 'needs_two';
      break;
    default:
      break;
  }
  return RESERVED.has(mods.concat(code).join('+')) ? 'blocked' : null;
}

function validateShortcut(input) {
  const code = typeof input?.code === 'string' ? input.code : '';
  if (!Object.hasOwn(KEYS, code)) return refuse('bad_key');
  const key = KEYS[code];
  const mods = cleanMods(input.mods);
  const broken = ruleBroken(key, code, mods);
  if (broken) return refuse(broken);

  const modBits = mods.reduce((bits, m) => bits | MOD_BIT[m], 0);
  const label = mods.map(modLabel).concat(key.label).join(' + ');
  const { vk, scan } = key;
  return { ok: true, shortcut: { code, mods, vk, scan, modBits, label } };
}

function sameShortcut(x, y) {
  return Boolean(x && y) && x.code === y.code
    && String(cleanMods(x.mods)) === String(cleanMods(y.mods));
}

// ---- Linux portal spelling ----

const PORTAL_MOD = { super: 'LOGO', meta: 'LOGO', win: 'LOGO', shift: 'SHIFT', alt: 'ALT', ctrl: 'CTRL' };

// Portal (xkb keysym) names. Most are the code itself or the code in lower case; the rest differ.
const KEYSYM_AS_CODE = new Set(['End', 'Home', 'Insert', 'Delete', 'Escape', 'Tab', 'Pause']);
const KEYSYM_LOWER = new Set(['Space', 'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Backslash',
  'Semicolon', 'Comma', 'Period', 'Slash']);
const KEYSYM_OTHER = {
  Backquote: 'grave', Quote: 'apostrophe', Enter: 'Return', Backspace: 'BackSpace',
  CapsLock: 'Caps_Lock', ScrollLock: 'Scroll_Lock', PageUp: 'Page_Up', PageDown: 'Page_Down',
};

function portalKeyName(code) {
  if (KEYSYM_AS_CODE.has(code)) return code;
  if (KEYSYM_LOWER.has(code)) return code.toLowerCase();
  if (Object.hasOwn(KEYSYM_OTHER, code)) return KEYSYM_OTHER[code];
  const arrow = /^Arrow(Up|Down|Left|Right)$/.exec(code);
  if (arrow) return arrow[1];
  let m = /^Key([A-Z])$/.exec(code);
  if (m) return m[1].toLowerCase();
  m = /^Digit([0-9])$/.exec(code);
  if (m) return m[1];
  m = /^F([0-9]{1,2})$/.exec(code);
  if (m && Number(m[1]) >= 1 && Number(m[1]) <= 24) return code;
  m = /^Numpad([0-9])$/.exec(code);
  if (m) return `KP_${m[1]}`;
  return '';
}

function xdgTrigger(shortcut) {
  const keysym = typeof shortcut?.code === 'string' ? portalKeyName(shortcut.code) : '';
  if (!keysym) return '';
  const given = Array.isArray(shortcut.mods) ? shortcut.mods : [];
  const prefix = given
    .map((m) => (typeof m === 'string' ? PORTAL_MOD[m.toLowerCase()] : null))
    .filter(Boolean);
  return [...prefix, keysym].join('+');
}

module.exports = {
  MESSAGES,
  KEYS,
  BLOCKED_SHORTCUTS,
  validateShortcut,
  sameShortcut,
  xdgTrigger,
  DEFAULT_SHORTCUT,
  LEGACY_DEFAULT_SHORTCUT,
  FALLBACK_SHORTCUT,
};
