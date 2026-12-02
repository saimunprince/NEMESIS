'use strict';
/**
 * Shared input checks for the IPC handlers (B2 validation sweep).
 *
 * Everything that arrives on an IPC channel comes from a renderer that a prompt-injected model
 * can drive, so each argument is checked for type, size and shape before a service sees it.
 *
 * The helpers throw `ValidationError` (code + field, never a stack for the renderer). A handler
 * wraps its body with `guard(fn, onInvalid)` and turns the error into its own reply shape, so
 * every file keeps the error format its renderer already understands.
 *
 * Pure: no Electron, no disk (the path helper only checks syntax through fs-policy.checkSyntax).
 */
const path = require('path');
const { checkSyntax, PolicyError } = require('../../services/fs-policy');

class ValidationError extends Error {
  constructor(code, field, message) {
    super(message || `${field || 'argument'}: ${code}`);
    this.name = 'ValidationError';
    this.code = code;
    this.field = field || '';
  }
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_WALK_NODES = 20000;

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * True when an object (or anything nested inside it, up to `depth` levels) has an own key named
 * __proto__, constructor or prototype. Very large payloads count as unsafe instead of being
 * walked forever.
 */
function hasForbiddenKey(value, depth = 4) {
  let seen = 0;
  const walk = (node, level) => {
    if (!node || typeof node !== 'object') return false;
    if (ArrayBuffer.isView(node)) return false;
    seen += 1;
    if (seen > MAX_WALK_NODES) return true;
    if (Array.isArray(node)) {
      if (level >= depth) return false;
      for (const item of node) if (item && typeof item === 'object' && walk(item, level + 1)) return true;
      return false;
    }
    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_KEYS.has(key)) return true;
    }
    if (level >= depth) return false;
    for (const key of Object.keys(node)) {
      const child = node[key];
      if (child && typeof child === 'object' && walk(child, level + 1)) return true;
    }
    return false;
  };
  return walk(value, 0);
}

/**
 * The argument object of a channel. undefined / null become {} (most channels allow "no
 * arguments"); anything else must be a plain object without forbidden keys.
 */
function objectArg(raw, { field = 'args', depth = 4, optional = true } = {}) {
  if (raw === undefined || raw === null) {
    if (optional) return {};
    throw new ValidationError('required', field);
  }
  if (!isPlainObject(raw)) throw new ValidationError('not_object', field);
  if (hasForbiddenKey(raw, depth)) throw new ValidationError('forbidden_key', field);
  return raw;
}

/** A string within [min, max] characters. `optional`: undefined / null give undefined. */
function stringArg(value, { field = 'value', max = 4096, min = 0, optional = false, pattern = null } = {}) {
  if (value === undefined || value === null) {
    if (optional) return undefined;
    throw new ValidationError('required', field);
  }
  if (typeof value !== 'string') throw new ValidationError('not_string', field);
  if (value.length > max) throw new ValidationError('too_long', field);
  if (value.length < min) throw new ValidationError('too_short', field);
  if (pattern && !pattern.test(value)) throw new ValidationError('bad_format', field);
  return value;
}

/** Old behaviour of the handlers: a string cut to `max`, anything else ''. Never throws. */
function clip(value, max = 4096) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

/** A finite number in [min, max]; numeric strings are accepted when `allowString`. */
function numberArg(value, {
  field = 'value', min = -Infinity, max = Infinity, integer = false, optional = false, allowString = false,
} = {}) {
  if (value === undefined || value === null || value === '') {
    if (optional) return undefined;
    throw new ValidationError('required', field);
  }
  let n = value;
  if (typeof n === 'string' && allowString && n.length <= 32) n = Number(n.trim());
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new ValidationError('not_number', field);
  if (integer && !Number.isInteger(n)) throw new ValidationError('not_integer', field);
  if (n < min || n > max) throw new ValidationError('out_of_range', field);
  return n;
}

function boolArg(value, { field = 'value', optional = true } = {}) {
  if (value === undefined || value === null) {
    if (optional) return undefined;
    throw new ValidationError('required', field);
  }
  if (typeof value !== 'boolean') throw new ValidationError('not_boolean', field);
  return value;
}

function enumArg(value, allowed, { field = 'value', optional = false } = {}) {
  if (value === undefined || value === null) {
    if (optional) return undefined;
    throw new ValidationError('required', field);
  }
  if (!allowed.includes(value)) throw new ValidationError('not_allowed', field);
  return value;
}

function arrayArg(value, { field = 'value', max = 100, min = 0, optional = false } = {}) {
  if (value === undefined || value === null) {
    if (optional) return undefined;
    throw new ValidationError('required', field);
  }
  if (!Array.isArray(value)) throw new ValidationError('not_array', field);
  if (value.length > max) throw new ValidationError('too_many', field);
  if (value.length < min) throw new ValidationError('too_few', field);
  return value;
}

/**
 * A face vector: an array (or Float32/Float64Array) of exactly `dim` finite numbers. Returned
 * as given; the services normalise it themselves.
 */
function vectorArg(value, { field = 'vector', dim = 128 } = {}) {
  const typed = value instanceof Float32Array || value instanceof Float64Array;
  if (!Array.isArray(value) && !typed) throw new ValidationError('not_vector', field);
  if (value.length !== dim) throw new ValidationError('bad_length', field);
  for (let i = 0; i < dim; i += 1) {
    const v = value[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new ValidationError('not_number', field);
  }
  return value;
}

/** A list of face vectors with a length cap. */
function vectorListArg(value, { field = 'vectors', max = 12, min = 0, dim = 128 } = {}) {
  const list = arrayArg(value, { field, max, min });
  list.forEach((v, i) => vectorArg(v, { field: `${field}[${i}]`, dim }));
  return list;
}

/**
 * An absolute local path with safe syntax (fs-policy rules): no NUL, no UNC / device namespace,
 * no alternate data stream, no drive-relative path, no reserved device name, no segment ending
 * in a dot or space. Returns the path as given.
 */
function localPathArg(value, { field = 'path', max = 1024 } = {}) {
  const p = stringArg(value, { field, max, min: 1 });
  try {
    checkSyntax(p);
  } catch (err) {
    throw new ValidationError(err instanceof PolicyError ? err.code : 'invalid_path', field);
  }
  if (!path.isAbsolute(p)) throw new ValidationError('not_absolute', field);
  if (/(^|[\\/])\.\.([\\/]|$)/.test(p)) throw new ValidationError('traversal', field);
  return p;
}

/**
 * An http(s) URL (or https only). No credentials, a real host, length capped. Same rules as
 * safe-fetch / checkOpenTarget for the parts that do not need DNS. Returns the string as given.
 */
function urlArg(value, { field = 'url', max = 2048, httpsOnly = false } = {}) {
  const raw = stringArg(value, { field, max, min: 1 });
  if (/[\s\0]/.test(raw)) throw new ValidationError('invalid_url', field);
  let u;
  try { u = new URL(raw); } catch { throw new ValidationError('invalid_url', field); }
  const allowed = httpsOnly ? ['https:'] : ['https:', 'http:'];
  if (!allowed.includes(u.protocol)) throw new ValidationError('protocol_refused', field);
  if (u.username || u.password) throw new ValidationError('credentials_refused', field);
  if (!u.hostname) throw new ValidationError('invalid_url', field);
  return raw;
}

/** A base64 / data: URL string no longer than `maxChars`. */
function base64Arg(value, { field = 'data', maxChars, optional = false } = {}) {
  const s = stringArg(value, { field, max: maxChars, optional });
  return s;
}

/** One line for a log file: control characters (incl. CR/LF) become spaces, then cut. */
function logLine(value, max = 300) {
  if (value === undefined || value === null) return '';
  return String(value).slice(0, max * 2).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').slice(0, max);
}

/**
 * Cheap guard against catastrophic backtracking in a user / model supplied regular expression:
 * true when a group that already repeats something is itself repeated, e.g. (a+)+, (\w*)*,
 * (x+y){2,}. Escapes and character classes are skipped. Not a full ReDoS proof, but it refuses
 * the classic shapes before they run on the main process.
 */
function looksCatastrophic(pattern) {
  if (typeof pattern !== 'string') return false;
  const stack = [];
  let inClass = false;
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '\\') { i += 1; continue; }
    if (inClass) { if (ch === ']') inClass = false; continue; }
    if (ch === '[') { inClass = true; continue; }
    if (ch === '(') { stack.push(false); continue; }
    const repeats = ch === '+' || ch === '*' || (ch === '{' && /^\{\d+,\d*\}/.test(pattern.slice(i)));
    if (ch === ')') {
      const inner = stack.length ? stack.pop() : false;
      const next = pattern[i + 1];
      const outer = next === '+' || next === '*' || (next === '{' && /^\{\d+,\d*\}/.test(pattern.slice(i + 1)));
      if (inner && outer) return true;
      // The group itself repeated counts as "repeats" for an enclosing group.
      if ((inner || outer) && stack.length) stack[stack.length - 1] = true;
      continue;
    }
    if (repeats && stack.length) stack[stack.length - 1] = true;
  }
  return false;
}

/**
 * Wrap a handler body: a ValidationError becomes `onInvalid(err)`; any other error becomes
 * `onError(err)` when given (no stack ever reaches the renderer), otherwise it is rethrown.
 */
function guard(fn, onInvalid, onError) {
  return async (...args) => {
    try {
      return await fn(...args);
    } catch (err) {
      if (err instanceof ValidationError) return onInvalid(err);
      if (onError) return onError(err);
      throw err;
    }
  };
}

module.exports = {
  ValidationError,
  FORBIDDEN_KEYS,
  isPlainObject,
  hasForbiddenKey,
  objectArg,
  stringArg,
  clip,
  numberArg,
  boolArg,
  enumArg,
  arrayArg,
  vectorArg,
  vectorListArg,
  localPathArg,
  urlArg,
  base64Arg,
  logLine,
  looksCatastrophic,
  guard,
};
