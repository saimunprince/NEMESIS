'use strict';
/**
 * The line protocol of Jarvis's own board sketch (docs/ARDUINO_SENSORS_PLAN.md A1,
 * hardware/arduino/jarvis_board). One JSON object per line, at 115200 baud, newline at the end.
 *
 *   board → app
 *     hello    {"jarvis":1,"board":"<name>","sensors":["temp","hum"],"pins":["D7","D13"]}
 *     values   {"t":<ms since the board started>,"temp":23.4,"hum":51}   (null = sensor not read)
 *     answer   {"ok":true} | {"ok":false,"error":"<short text>"}
 *   app → board
 *     {"hello":1}             say hello again (sent once when no hello came after opening; if
 *                             still none comes, the app closes the port: state no_hello)
 *     {"read":1}              send the values now
 *     {"set":"D7","value":1}  write a pin the board declared (0 or 1)
 *
 * Everything that comes from a board is untrusted: names and error lines are clipped, stripped of
 * control characters and never treated as instructions; only the fixed shapes below are accepted,
 * anything else is dropped (and counted). Pure functions: no I/O, no clock.
 */

// First values, not measured: the sketch's own lines are well under 200 bytes.
const MAX_LINE = 512;
const MAX_SENSORS = 16;
const MAX_PINS = 16;
const MAX_NAME = 40;
const MAX_ERROR = 80;
const BAUD = 115200;

const SENSOR = /^[a-z][a-z0-9_]{0,23}$/;
const PIN = /^[AD](?:[0-9]|[1-5][0-9])$/;
// Keys in a values line that are not sensors.
const RESERVED = new Set(['t', 'ok', 'error', 'jarvis', 'board', 'sensors', 'pins', 'set', 'value', 'read', 'hello']);

/** Board text made safe to keep and show: no control characters, no markup brackets, clipped. */
function cleanText(value, max = MAX_NAME) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ')
    .replace(/[<>`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

const isSensorName = (s) => typeof s === 'string' && SENSOR.test(s) && !RESERVED.has(s);
const isPinName = (p) => typeof p === 'string' && PIN.test(p);

/** A sensor value: a finite number (rounded to 4 decimals), true/false, or null (not read). undefined = not valid. */
function cleanValue(v) {
  if (v === null) return null;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e9) return Math.round(v * 10000) / 10000;
  return undefined;
}

/**
 * One line from a board → { type: 'hello' | 'values' | 'answer', ... } or { type: 'bad', why }.
 * `line` is a string without its newline; a line over MAX_LINE is never parsed.
 */
function parseLine(line) {
  if (typeof line !== 'string') return { type: 'bad', why: 'not_text' };
  const text = line.replace(/\r$/, '').trim();
  if (!text) return { type: 'bad', why: 'empty' };
  if (Buffer.byteLength(text, 'utf8') > MAX_LINE) return { type: 'bad', why: 'too_long' };
  if (text[0] !== '{') return { type: 'bad', why: 'not_json' };
  let obj;
  try { obj = JSON.parse(text); } catch { return { type: 'bad', why: 'not_json' }; }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { type: 'bad', why: 'not_object' };

  if (Object.prototype.hasOwnProperty.call(obj, 'jarvis')) {
    if (obj.jarvis !== 1) return { type: 'bad', why: 'version' };
    if (!Array.isArray(obj.sensors) || !Array.isArray(obj.pins)) return { type: 'bad', why: 'hello_shape' };
    if (obj.sensors.length > MAX_SENSORS || obj.pins.length > MAX_PINS) return { type: 'bad', why: 'hello_too_big' };
    if (!obj.sensors.every(isSensorName) || !obj.pins.every(isPinName)) return { type: 'bad', why: 'hello_names' };
    return {
      type: 'hello',
      board: cleanText(obj.board) || 'Board',
      sensors: [...new Set(obj.sensors)],
      pins: [...new Set(obj.pins)],
    };
  }

  if (Object.prototype.hasOwnProperty.call(obj, 'ok')) {
    if (obj.ok === true) return { type: 'answer', ok: true };
    if (obj.ok === false) return { type: 'answer', ok: false, error: cleanText(obj.error, MAX_ERROR) };
    return { type: 'bad', why: 'answer_shape' };
  }

  if (Object.prototype.hasOwnProperty.call(obj, 't')) {
    const t = obj.t;
    if (typeof t !== 'number' || !Number.isFinite(t) || t < 0) return { type: 'bad', why: 'values_time' };
    const values = {};
    let count = 0;
    for (const [key, raw] of Object.entries(obj)) {
      if (key === 't') continue;
      if (!isSensorName(key)) return { type: 'bad', why: 'values_names' };
      const v = cleanValue(raw);
      if (v === undefined) return { type: 'bad', why: 'values_value' };
      count += 1;
      if (count > MAX_SENSORS) return { type: 'bad', why: 'values_too_big' };
      values[key] = v;
    }
    return { type: 'values', t, values };
  }

  return { type: 'bad', why: 'unknown_shape' };
}

/** Commands to the board: the only bytes the app ever writes. */
const encode = {
  hello: () => '{"hello":1}\n',
  read: () => '{"read":1}\n',
  /** null when the pin or value is not one the protocol allows. */
  set: (pin, value) => (isPinName(pin) && (value === 0 || value === 1) ? `${JSON.stringify({ set: pin, value })}\n` : null),
};

/**
 * Splits a byte stream into lines with a cap. A line longer than `max` bytes is dropped whole,
 * up to its newline (`onDrop('too_long')`), so a board that never sends a newline cannot grow memory.
 */
function createLineSplitter(onLine, { max = MAX_LINE, onDrop = () => {} } = {}) {
  let parts = [];
  let size = 0;
  let skipping = false;
  return function push(chunk) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk ?? ''), 'utf8');
    let start = 0;
    for (;;) {
      const nl = buf.indexOf(0x0a, start);
      const end = nl === -1 ? buf.length : nl;
      if (!skipping) {
        const piece = buf.subarray(start, end);
        if (size + piece.length > max) {
          skipping = true;
          parts = [];
          size = 0;
          try { onDrop('too_long'); } catch { /* ignore */ }
        } else if (piece.length) {
          parts.push(Buffer.from(piece));
          size += piece.length;
        }
      }
      if (nl === -1) break;
      if (!skipping) {
        const line = Buffer.concat(parts).toString('utf8');
        try { onLine(line); } catch { /* a listener never breaks the reader */ }
      }
      parts = [];
      size = 0;
      skipping = false;
      start = nl + 1;
    }
  };
}

module.exports = {
  MAX_LINE, MAX_SENSORS, MAX_PINS, BAUD,
  parseLine, encode, createLineSplitter, cleanText, cleanValue, isSensorName, isPinName,
};
