'use strict';
/**
 * Trusted-device protocol v1, the PC's side of the wire (docs/DEVICE_PROTOCOL.md).
 *
 * Pure functions only: shapes, canonical JSON, the 6-digit enrolment code and the signature
 * check. No state, no storage, no clock of its own: the registry (registry.js) and the enrolment
 * (enrolment.js) hold those. Every value that arrives here came from the account's channel, so
 * every one is checked for type and size before it is used.
 */
const crypto = require('crypto');

const VERSION = 1;
const PERMISSIONS = Object.freeze(['talk', 'progress', 'send_photo', 'approve', 'settings', 'computer']);
/** A new device may do this much and no more. */
const DEFAULT_PERMISSIONS = Object.freeze(['talk', 'progress']);
/** The permission each kind of request needs; null = any enrolled device (starting a session). */
const KIND_PERMISSION = Object.freeze({
  session: null,
  offer: 'talk',
  ice: 'talk',
  hangup: 'talk',
  chat: 'talk',
  character: 'settings',
  approve: 'approve',
  computer: 'computer',
  // A change to the account's to-dos or notes made on the phone (section 6): the phone asks, the PC writes.
  todo: 'talk',
  note: 'talk',
});
const KINDS = Object.freeze(Object.keys(KIND_PERMISSION));

// First values (19 Dec 2026), not measured: see docs/DEVICE_PROTOCOL.md.
const WINDOW_MS = 60_000; // |now - ts| allowed for a request
const SESSION_MS = 12 * 60 * 60_000; // a session's life
const ENROL_MS = 5 * 60_000; // how long a waiting enrolment can be confirmed
const MAX_REQUEST_CHARS = 300_000; // a call offer's SDP is at most 200 000 (remoteLink.ts)

const ID22 = /^[A-Za-z0-9_-]{22}$/; // 16 random bytes, base64url without padding
const TARGET = /^[A-Za-z0-9_-]{8,80}$/;
const PLATFORM = /^[a-z0-9_-]{1,20}$/;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const B64URL = /^[A-Za-z0-9_-]+$/;

function fail(code) {
  return { ok: false, code };
}

const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/**
 * The exact text that is signed: keys sorted (UTF-16 code units), no spaces, integers only.
 * Throws on anything that has no canonical form (fractions, NaN, functions, cycles, depth > 32).
 */
function canonicalJson(value, depth = 0) {
  if (depth > 32) throw new Error('too_deep');
  if (value === null) return 'null';
  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false';
    case 'string':
      return JSON.stringify(value);
    case 'number':
      if (!Number.isSafeInteger(value)) throw new Error('not_integer');
      return JSON.stringify(value);
    case 'object': {
      if (Array.isArray(value)) return `[${value.map((item) => (item === undefined ? 'null' : canonicalJson(item, depth + 1))).join(',')}]`;
      if (!isPlainObject(value)) throw new Error('not_plain');
      const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
      return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k], depth + 1)}`).join(',')}}`;
    }
    default:
      throw new Error('not_json');
  }
}

function fromB64url(text) {
  return Buffer.from(String(text).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}
function toB64url(bytes) {
  return Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** An EC P-256 public key from SPKI DER in base64, or null when it is anything else. */
function importPublicKey(spkiBase64) {
  if (typeof spkiBase64 !== 'string' || spkiBase64.length < 80 || spkiBase64.length > 400 || !B64.test(spkiBase64)) return null;
  try {
    const key = crypto.createPublicKey({ key: Buffer.from(spkiBase64, 'base64'), format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return null;
    return key;
  } catch {
    return null;
  }
}

/** The 6-digit code both screens show: SHA-256(SPKI || phone nonce || PC nonce), first 4 bytes BE mod 10^6. */
function pairingCode(publicKeyB64, phoneNonce, pcNonce) {
  const digest = crypto.createHash('sha256')
    .update(Buffer.from(publicKeyB64, 'base64'))
    .update(fromB64url(phoneNonce))
    .update(fromB64url(pcNonce))
    .digest();
  return String(digest.readUInt32BE(0) % 1_000_000).padStart(6, '0');
}

const randomId = () => toB64url(crypto.randomBytes(16));

const shortText = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '');

/** The phone's enrolment message, checked. */
function parseEnrol(raw) {
  if (!isPlainObject(raw)) return fail('bad_request');
  if (raw.type !== 'enrol' || raw.v !== VERSION) return fail('bad_request');
  const { deviceId, publicKey, nonce, target } = raw;
  if (typeof deviceId !== 'string' || !ID22.test(deviceId)) return fail('bad_request');
  if (typeof nonce !== 'string' || !ID22.test(nonce)) return fail('bad_request');
  if (typeof target !== 'string' || !TARGET.test(target)) return fail('bad_request');
  const name = shortText(raw.name, 60);
  const platform = typeof raw.platform === 'string' && PLATFORM.test(raw.platform) ? raw.platform : '';
  if (!name || !platform) return fail('bad_request');
  if (!importPublicKey(publicKey)) return fail('bad_request');
  return { ok: true, value: { deviceId, name, platform, publicKey, nonce, target } };
}

/** A signed request's shape (not its signature). */
function parseEnvelope(raw) {
  if (!isPlainObject(raw)) return fail('bad_request');
  let size = 0;
  try {
    size = JSON.stringify(raw).length;
  } catch {
    return fail('bad_request');
  }
  if (size > MAX_REQUEST_CHARS) return fail('bad_request');
  const { v, deviceId, sessionId, counter, ts, kind, body, sig } = raw;
  const allowed = new Set(['v', 'deviceId', 'sessionId', 'counter', 'ts', 'kind', 'body', 'sig']);
  if (Object.keys(raw).some((k) => !allowed.has(k))) return fail('bad_request');
  if (v !== VERSION) return fail('bad_request');
  if (typeof deviceId !== 'string' || !ID22.test(deviceId)) return fail('bad_request');
  if (typeof sessionId !== 'string' || !ID22.test(sessionId)) return fail('bad_request');
  if (!Number.isSafeInteger(counter) || counter < 1) return fail('bad_request');
  if (!Number.isSafeInteger(ts) || ts < 1) return fail('bad_request');
  if (typeof kind !== 'string' || !KINDS.includes(kind)) return fail('bad_request');
  if (!isPlainObject(body) || typeof body.target !== 'string' || !TARGET.test(body.target)) return fail('bad_request');
  if (typeof sig !== 'string' || sig.length < 80 || sig.length > 120 || !B64URL.test(sig)) return fail('bad_request');
  const unsigned = { v, deviceId, sessionId, counter, ts, kind, body };
  let text;
  try {
    text = canonicalJson(unsigned);
  } catch {
    return fail('bad_request');
  }
  return { ok: true, value: { ...unsigned, sig, signed: text } };
}

/** True when `envelope.sig` is the device key's signature over `envelope.signed`. */
function verifySignature(publicKeyB64, envelope) {
  const key = importPublicKey(publicKeyB64);
  if (!key || typeof envelope?.signed !== 'string') return false;
  const sig = fromB64url(envelope.sig);
  // 64 bytes: IEEE P1363 r||s (WebCrypto). Otherwise DER (Android Keystore).
  const dsaEncoding = sig.length === 64 ? 'ieee-p1363' : 'der';
  if (dsaEncoding === 'der' && (sig.length < 8 || sig.length > 72 || sig[0] !== 0x30)) return false;
  try {
    return crypto.verify('sha256', Buffer.from(envelope.signed, 'utf8'), { key, dsaEncoding }, sig);
  } catch {
    return false;
  }
}

// ── phone to-dos and notes (kinds `todo`, `note`) ──────────────────────────────────────────────

const ROW_ID = /^[A-Za-z0-9_-]{1,80}$/;
const MAX_TODO_TITLE = 500;
const MAX_NOTE_TITLE = 200;
const MAX_NOTE_BODY = 20000;

/**
 * A checked `todo` or `note` request's body as the one change it asks for, or null when it is
 * anything else. `reqId` (the phone's own id for the request) comes back with the PC's answer.
 *   todo  { reqId, op: 'add', title } | { reqId, op: 'done', id, done }
 *   note  { reqId, op: 'save', id?, title, body } | { reqId, op: 'delete', id }
 */
function parseDataChange(kind, body) {
  if (!isPlainObject(body) || typeof body.reqId !== 'string' || !ROW_ID.test(body.reqId)) return null;
  const { reqId, op } = body;
  const id = typeof body.id === 'string' && ROW_ID.test(body.id) ? body.id : '';
  const text = (v, max) => (typeof v === 'string' && v.length <= max ? v : null);
  if (kind === 'todo') {
    const title = text(body.title, MAX_TODO_TITLE);
    if (op === 'add' && title !== null && title.trim()) return { kind, reqId, op, title: title.trim() };
    if (op === 'done' && id && typeof body.done === 'boolean') return { kind, reqId, op, id, done: body.done };
    return null;
  }
  if (kind === 'note') {
    const title = text(body.title, MAX_NOTE_TITLE);
    const words = text(body.body, MAX_NOTE_BODY);
    if (op === 'save' && title !== null && words !== null && (title.trim() || words.trim()) && (body.id === undefined || id)) {
      return { kind, reqId, op, ...(id ? { id } : {}), title: title.trim(), body: words };
    }
    if (op === 'delete' && id) return { kind, reqId, op, id };
  }
  return null;
}

// ── PC → phone: signed with this PC's own key (section 9) ───────────────────────────────────────

/** The messages a PC sends a phone. Only these are signed. */
const PC_EVENTS = Object.freeze([
  'earbud-answer', 'earbud-ice', 'earbud-state', 'earbud-hangup', 'agent-tasks',
  'device-enrol-reply', 'device-enrolled', 'device-enrol-refused', 'device-session', 'device-refused',
  'device-revoked', 'device-permissions', 'device-approve-result', 'device-data-result',
]);
/** The messages that also carry the PC's public key, for a phone that does not hold it yet. */
const PC_KEY_EVENTS = Object.freeze(['device-enrolled', 'device-session']);

/** The exact text a PC signs: canonical JSON of the message without its `pcSig`, with who, which and when. */
function pcSignedText(event, payload, { pc, n, ts }) {
  return canonicalJson({ v: VERSION, event, pc, n, ts, payload });
}

/**
 * `payload` with the PC's signature added as `pcSig: { v, pc, n, ts, sig }` (and `pcKey` on the
 * messages of PC_KEY_EVENTS). `sig`: ECDSA P-256 / SHA-256, 64-byte r||s, base64url, as WebCrypto
 * checks it. Throws when the payload has no canonical form.
 */
function signPcMessage(privateKey, publicKeyB64, event, payload, { pc, n, ts }) {
  const body = { ...payload };
  delete body.pcSig;
  if (PC_KEY_EVENTS.includes(event)) body.pcKey = publicKeyB64;
  else delete body.pcKey;
  const sig = crypto.sign('sha256', Buffer.from(pcSignedText(event, body, { pc, n, ts }), 'utf8'), { key: privateKey, dsaEncoding: 'ieee-p1363' });
  return { ...body, pcSig: { v: VERSION, pc, n, ts, sig: toB64url(sig) } };
}

/** True when `signed.pcSig` is this key's signature over the rest of `signed` (the phone's check, for tests). */
function verifyPcMessage(publicKeyB64, event, signed) {
  const key = importPublicKey(publicKeyB64);
  const s = signed && signed.pcSig;
  if (!key || !isPlainObject(s) || s.v !== VERSION || typeof s.sig !== 'string' || !B64URL.test(s.sig)) return false;
  const body = { ...signed };
  delete body.pcSig;
  try {
    return crypto.verify('sha256', Buffer.from(pcSignedText(event, body, s), 'utf8'), { key, dsaEncoding: 'ieee-p1363' }, fromB64url(s.sig));
  } catch {
    return false;
  }
}

/** A permission list, cleaned: known names only, each once, in the fixed order. */
function cleanPermissions(list) {
  const wanted = new Set(Array.isArray(list) ? list.filter((p) => typeof p === 'string') : []);
  return PERMISSIONS.filter((p) => wanted.has(p));
}

module.exports = {
  VERSION,
  PERMISSIONS,
  DEFAULT_PERMISSIONS,
  KIND_PERMISSION,
  KINDS,
  WINDOW_MS,
  SESSION_MS,
  ENROL_MS,
  MAX_REQUEST_CHARS,
  canonicalJson,
  pairingCode,
  importPublicKey,
  parseEnrol,
  parseEnvelope,
  verifySignature,
  parseDataChange,
  PC_EVENTS,
  PC_KEY_EVENTS,
  TARGET,
  pcSignedText,
  signPcMessage,
  verifyPcMessage,
  isPlainObject,
  cleanPermissions,
  randomId,
  toB64url,
  fromB64url,
};
