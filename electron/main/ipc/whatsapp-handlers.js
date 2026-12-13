const { ipcMain } = require('electron');
const { objectArg, stringArg, boolArg, guard } = require('./validate');

// 'send-whatsapp-keyboard' HATAYA (6 Nov 2026): andha keyboard tha — WhatsApp der
// se khule to message ghalat jagah ya aadha. Ab WhatsApp ka message agent_task
// bhejta hai (Claude Agent SDK, screen dekh kar). Yahan sirf do keyboard handler.

function loadRobotModule() {
  return require('../../services/wayland-robot').loadRobot();
}

// ── Input rules (B2) ─────────────────────────────────────────────────────────
// These channels drive the real keyboard, so only known keys and modifiers pass, a chord has
// at most three modifiers, and typed text is capped.
const KEY_MAX_CHARS = 64;
const TYPE_MAX_CHARS = 10000;
const MAX_MODIFIERS = 3;

const KEY_MAP = Object.freeze({
  enter: 'enter',
  return: 'enter',
  tab: 'tab',
  escape: 'escape',
  esc: 'escape',
  backspace: 'backspace',
  delete: 'delete',
  space: 'space',
  up: 'up',
  down: 'down',
  left: 'left',
  right: 'right',
  home: 'home',
  end: 'end',
  pageup: 'pageup',
  pagedown: 'pagedown',
  f1: 'f1',
  f2: 'f2',
  f3: 'f3',
  f4: 'f4',
  f5: 'f5',
  f6: 'f6',
  f7: 'f7',
  f8: 'f8',
  f9: 'f9',
  f10: 'f10',
  f11: 'f11',
  f12: 'f12',
  printscreen: 'printscreen',
  insert: 'insert',
  capslock: 'capslock',
  numlock: 'numlock',
  scrolllock: 'scrolllock',
});

// Other robotjs key names that may be pressed on their own or as the main key of a chord.
const EXTRA_ROBOT_KEYS = new Set([
  'control', 'alt', 'shift', 'command', 'right_shift',
  'audio_mute', 'audio_vol_down', 'audio_vol_up', 'audio_play', 'audio_stop', 'audio_pause',
  'audio_prev', 'audio_next', 'menu',
  'numpad_0', 'numpad_1', 'numpad_2', 'numpad_3', 'numpad_4', 'numpad_5', 'numpad_6', 'numpad_7',
  'numpad_8', 'numpad_9', 'numpad_+', 'numpad_-', 'numpad_*', 'numpad_/', 'numpad_.',
]);

const MOD_MAP = Object.freeze({
  ctrl: 'control', control: 'control', alt: 'alt', shift: 'shift', cmd: 'command', command: 'command', win: 'command',
});

/** One printable character (letters, digits, punctuation) — not a control character. */
const isPlainChar = (k) => [...k].length === 1 && !/[\u0000-\u001f\u007f]/.test(k);
const isKnownKey = (k) => Object.prototype.hasOwnProperty.call(KEY_MAP, k) || EXTRA_ROBOT_KEYS.has(k) || isPlainChar(k);

/**
 * "ctrl+shift+t" / "enter" / "a" → { mainKey, modifiers } with robotjs names, or
 * { error } when the key is not allowed.
 */
function parseKeyCombo(rawKey) {
  if (typeof rawKey !== 'string') return { error: 'key must be a string' };
  if (rawKey.length > KEY_MAX_CHARS) return { error: 'key is too long' };
  const lowerKey = rawKey.toLowerCase().trim();
  if (!lowerKey) return { error: 'key is empty' };
  if (lowerKey.includes('+') && lowerKey !== '+') {
    const parts = lowerKey.split('+').map((p) => p.trim());
    const mainKey = parts.pop();
    if (parts.length > MAX_MODIFIERS) return { error: 'too many modifier keys' };
    const modifiers = [];
    for (const m of parts) {
      if (!Object.prototype.hasOwnProperty.call(MOD_MAP, m)) return { error: `unknown modifier "${m.slice(0, 16)}"` };
      modifiers.push(MOD_MAP[m]);
    }
    if (!mainKey || !isKnownKey(mainKey)) return { error: 'unknown key' };
    return { chord: true, mainKey: KEY_MAP[mainKey] || mainKey, modifiers };
  }
  if (!isKnownKey(lowerKey)) return { error: 'unknown key' };
  return { chord: false, mainKey: KEY_MAP[lowerKey] || lowerKey, modifiers: [] };
}

const invalidReply = (toolName, message, startTime) => ({
  success: false,
  toolName,
  error: `Invalid input: ${message}`,
  errorCode: 'INVALID_INPUT',
  errorCategory: 'validation',
  retryable: false,
  debugInfo: { executionTimeMs: Date.now() - startTime },
});

const moduleMissingReply = (toolName, startTime) => ({
  success: false,
  toolName,
  error: 'RobotJS module not available. Keyboard control requires @jitsi/robotjs.',
  errorCode: 'MODULE_NOT_AVAILABLE',
  errorCategory: 'config',
  retryable: false,
  debugInfo: { executionTimeMs: Date.now() - startTime },
});

/**
 * @param {{ loadRobot?: () => any, enterDelayMs?: number }} [deps] — tests pass a fake robot.
 */
function registerWhatsAppHandlers({ loadRobot = loadRobotModule, enterDelayMs = 300 } = {}) {

  ipcMain.handle('keyboard-press', async (_event, rawArgs) => {
    const startTime = Date.now();
    let key;
    let combo;
    try {
      key = objectArg(rawArgs, { optional: false, depth: 1 }).key;
      combo = parseKeyCombo(key);
    } catch (_error) {
      return invalidReply('keyboard_press', 'expected { key }', startTime);
    }
    if (combo.error) return invalidReply('keyboard_press', combo.error, startTime);
    try {
      let robot;
      try {
        robot = loadRobot();
      } catch (_error) {
        return moduleMissingReply('keyboard_press', startTime);
      }
      await robot.whenReady?.(); // Wayland: the portal session (asks once); a refusal is caught below

      if (combo.chord) {
        robot.keyTap(combo.mainKey, combo.modifiers);
        console.log(`[Keyboard] Pressed: ${combo.modifiers.join('+')}+${combo.mainKey}`);
      } else {
        robot.keyTap(combo.mainKey);
        console.log(`[Keyboard] Pressed: ${combo.mainKey}`);
      }
      return {
        success: true,
        toolName: 'keyboard_press',
        result: `Pressed ${key}`,
        debugInfo: { executionTimeMs: Date.now() - startTime },
      };
    } catch (error) {
      console.error('[Keyboard] Press failed:', error.message);
      return {
        success: false,
        toolName: 'keyboard_press',
        error: `Key press failed: ${error.message}`,
        errorCode: 'UNKNOWN_ERROR',
        errorCategory: 'transient',
        retryable: true,
        retrySuggestion: 'Make sure the target window is focused and try again.',
        debugInfo: { executionTimeMs: Date.now() - startTime, key },
      };
    }
  });

  ipcMain.handle('keyboard-type', guard(async (_event, rawArgs) => {
    const startTime = Date.now();
    const args = objectArg(rawArgs, { optional: false, depth: 1 });
    const text = stringArg(args.text, { field: 'text', max: TYPE_MAX_CHARS, optional: true });
    const pressEnter = boolArg(args.pressEnter, { field: 'pressEnter' });
    try {
      let robot;
      try {
        robot = loadRobot();
      } catch (_error) {
        return moduleMissingReply('simulate_keyboard_press', startTime);
      }
      await robot.whenReady?.(); // Wayland: the portal session (asks once); a refusal is caught below

      if (text && text.length > 0) {
        robot.typeString(text);
        // Only the length: typed text can be a password or an OTP (security review E-23).
        console.log(`[Keyboard] Typed ${text.length} chars`);
      }

      if (pressEnter) {
        await new Promise((resolve) => setTimeout(resolve, enterDelayMs));
        robot.keyTap('enter');
        console.log('[Keyboard] Pressed Enter after typing');
      }

      return {
        success: true,
        toolName: 'simulate_keyboard_press',
        result: `Typed "${text}"${pressEnter ? ' and pressed Enter' : ''}`,
        data: { charCount: text?.length || 0, enterPressed: !!pressEnter },
        debugInfo: { executionTimeMs: Date.now() - startTime },
      };
    } catch (error) {
      console.error('[Keyboard] Type failed:', error.message);
      return {
        success: false,
        toolName: 'simulate_keyboard_press',
        error: `Typing failed: ${error.message}`,
        errorCode: 'UNKNOWN_ERROR',
        errorCategory: 'transient',
        retryable: true,
        retrySuggestion: 'Make sure the target input is focused. Try clicking on it first, then type.',
        debugInfo: { executionTimeMs: Date.now() - startTime, textLength: text?.length },
      };
    }
  }, (err) => invalidReply('simulate_keyboard_press', `${err.field}: ${err.code}`, Date.now())));
}

module.exports = { registerWhatsAppHandlers, parseKeyCombo, TYPE_MAX_CHARS };
