'use strict';
// ═══════════════════════════════════════════════════════════════
//  Signed updates (docs/ROAMIES_IDEAS_PLAN.md, R18).
//
//  The app has no updater today (auto-update shelved, CA-06; `publish: null`). This module is the
//  gate any future update path must go through before it installs anything:
//
//    1. A release carries a manifest (JSON) and a detached Ed25519 signature of the manifest's
//       exact bytes (base64, in "<manifest>.sig").
//    2. The signature must verify against a public key built into the app (RELEASE_KEYS below).
//    3. The manifest names the installer by file name, size and SHA-512; the downloaded file must
//       match all three. The download is copied into a fresh folder of the app's own (stagingDir,
//       under userData) and hashed while it is copied: the bytes checked are the bytes of that copy,
//       and it is that copy, never the download, that install() gets. A file swapped in the
//       download folder after the check is therefore never installed.
//    4. The manifest's version must be newer than the running one (no downgrade to an old,
//       perhaps weaker build, even a signed one).
//
//  Any failure refuses the update and returns a plain message for the user; install() is never
//  called. Electron-updater's own check (SHA-512 in latest.yml, and on Windows the Authenticode
//  publisher name) does not tie the update to a key inside the app, so it is not relied on here.
//
//  No release key exists yet (there is no release; owner decision). RELEASE_KEYS is empty, so
//  every update is refused with 'no_key' until a key is made on the release machine and its
//  PUBLIC half is pasted in. The private key never enters this repository. Tests make their own
//  throw-away keys.
// ═══════════════════════════════════════════════════════════════

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');

/**
 * Public keys trusted for releases: Ed25519, SPKI DER, base64. Two at most (the current one and
 * the next, while a key is changed). Empty until the first release key is made.
 */
const RELEASE_KEYS = Object.freeze([]);

/** Manifests larger than this are refused before parsing (a real one is well under 4 KB). First value. */
const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_SIGNATURE_CHARS = 200;
const FORMAT = 'jarvis-update/1';

const MESSAGES = {
  no_key: 'This update was not installed: this version of the app has no release key to check updates against.',
  bad_key: 'This update was not installed: the app\'s release key could not be read.',
  bad_signature_file: 'This update was not installed: its signature is missing or unreadable.',
  bad_signature: 'This update was not installed: its signature does not match. It may have been changed after it was made.',
  bad_manifest: 'This update was not installed: its description file is damaged.',
  wrong_file: 'This update was not installed: the downloaded file is not the one the signed description names.',
  wrong_size: 'This update was not installed: the downloaded file has the wrong size.',
  wrong_hash: 'This update was not installed: the downloaded file does not match its signed fingerprint.',
  not_newer: 'This update was not installed: it is not newer than the version you have.',
  unreadable: 'This update was not installed: the downloaded file could not be read.',
  no_installer: 'This update was not installed: this version of the app cannot install updates.',
  no_staging: 'This update was not installed: the app could not make its own private copy of it to check.',
};

function fail(code) {
  return { ok: false, code, message: MESSAGES[code] || MESSAGES.bad_signature };
}

/** Ed25519 public key objects from base64 SPKI DER strings; anything else is dropped. */
function loadKeys(list) {
  const keys = [];
  for (const entry of Array.isArray(list) ? list : []) {
    try {
      const key = crypto.createPublicKey({ key: Buffer.from(String(entry), 'base64'), format: 'der', type: 'spki' });
      if (key.asymmetricKeyType === 'ed25519') keys.push(key);
    } catch { /* not a key */ }
  }
  return keys;
}

/**
 * Two pre-release tags in semver order: dot parts one by one; numeric parts as numbers; a numeric
 * part before an alphanumeric one; ASCII order between alphanumeric parts; with all else equal the
 * shorter list first (beta.9 < beta.10, alpha < beta < rc, rc < rc.1).
 */
function comparePre(a, b) {
  const x = a.split('.');
  const y = b.split('.');
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (i >= x.length) return -1;
    if (i >= y.length) return 1;
    const p = x[i];
    const q = y[i];
    const pNum = /^\d+$/.test(p);
    const qNum = /^\d+$/.test(q);
    if (pNum && qNum) {
      // As numbers of any length: fewer digits (leading zeros aside) is smaller, else digit by digit.
      const pn = p.replace(/^0+(?=\d)/, '');
      const qn = q.replace(/^0+(?=\d)/, '');
      if (pn.length !== qn.length) return pn.length > qn.length ? 1 : -1;
      if (pn !== qn) return pn > qn ? 1 : -1;
      continue;
    }
    if (pNum) return -1;
    if (qNum) return 1;
    if (p !== q) return p > q ? 1 : -1;
  }
  return 0;
}

/** Numeric dotted version with an optional "-pre" part. -1, 0 or 1; null when either is not a version. */
function compareVersions(a, b) {
  const parse = (v) => {
    const s = String(v || '').trim();
    const m = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/.exec(s);
    if (!m || (m[4] && m[4].length > 40)) return null;
    return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] || '' };
  };
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i] > y.nums[i] ? 1 : -1;
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1; // 1.2.0 is newer than 1.2.0-beta
  if (!y.pre) return -1;
  return comparePre(x.pre, y.pre);
}

/** The manifest, checked for shape. null when it is not one. */
function parseManifest(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > MAX_MANIFEST_BYTES) return null;
  let data;
  try { data = JSON.parse(bytes.toString('utf8')); } catch { return null; }
  if (!data || typeof data !== 'object' || data.format !== FORMAT) return null;
  if (compareVersions(data.version, '0.0.0') === null) return null;
  const file = data.file;
  if (!file || typeof file !== 'object') return null;
  const name = String(file.name || '');
  if (!name || name.length > 200 || name !== path.basename(name) || /[\\/]/.test(name) || name.startsWith('.')) return null;
  if (!Number.isSafeInteger(file.size) || file.size <= 0) return null;
  if (!/^[0-9a-f]{128}$/.test(String(file.sha512 || ''))) return null;
  return { version: String(data.version).replace(/^v/, ''), file: { name, size: file.size, sha512: file.sha512 } };
}

function decodeSignature(text) {
  const s = String(text || '').trim();
  if (!s || s.length > MAX_SIGNATURE_CHARS || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) return null;
  const sig = Buffer.from(s, 'base64');
  return sig.length === 64 ? sig : null;
}

class TooBig extends Error {}

/**
 * Copy `src` to `dest` (a new file) and return the SHA-512 (hex) and size of the bytes written.
 * One read: the bytes hashed are exactly the bytes in the copy. Stops past `limit` bytes.
 */
async function copyAndHash(src, dest, limit) {
  const hash = crypto.createHash('sha512');
  let size = 0;
  const tap = new Transform({
    transform(chunk, _encoding, done) {
      size += chunk.length;
      if (size > limit) { done(new TooBig()); return; }
      hash.update(chunk);
      done(null, chunk);
    },
  });
  await pipeline(fs.createReadStream(src), tap, fs.createWriteStream(dest, { flags: 'wx', mode: 0o600 }));
  return { sha512: hash.digest('hex'), size };
}

/** Remove a staging folder; best effort (a file still open on Windows may need a retry). */
async function discard(dir) {
  try { await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* left for the next start */ }
}

/**
 * Check a downloaded update. Never throws.
 * @param {object} o
 * @param {Buffer} o.manifest        the manifest file's exact bytes
 * @param {string} o.signature       the detached signature, base64
 * @param {string} o.installerPath   the downloaded installer (only read, once, while it is copied)
 * @param {string} o.stagingDir      a folder only the app writes (e.g. <userData>/update-staging);
 *                                   each check makes a fresh, randomly named folder inside it
 * @param {string} o.currentVersion  app.getVersion()
 * @param {string[]} [o.keys]        trusted public keys (tests); RELEASE_KEYS when left out
 * @returns {Promise<{ ok: true, version: string, file: string, staged: string } | { ok: false, code: string, message: string }>}
 *   `staged` is the checked copy: the only file that may be installed. Its folder is the caller's
 *   to remove once the install has run. On a refusal the copy is already removed.
 */
async function verifyUpdate({ manifest, signature, installerPath, stagingDir, currentVersion, keys } = {}) {
  const list = keys === undefined ? RELEASE_KEYS : keys;
  if (!Array.isArray(list) || list.length === 0) return fail('no_key');
  const trusted = loadKeys(list);
  if (trusted.length === 0) return fail('bad_key');
  const sig = decodeSignature(signature);
  if (!sig) return fail('bad_signature_file');
  if (!Buffer.isBuffer(manifest) || manifest.length === 0 || manifest.length > MAX_MANIFEST_BYTES) return fail('bad_manifest');
  // The signature first: nothing in an unsigned manifest is believed, not even its shape.
  let signed = false;
  for (const key of trusted) {
    try { if (crypto.verify(null, manifest, key, sig)) { signed = true; break; } } catch { /* next key */ }
  }
  if (!signed) return fail('bad_signature');
  const parsed = parseManifest(manifest);
  if (!parsed) return fail('bad_manifest');
  const order = compareVersions(parsed.version, currentVersion);
  if (order === null || order <= 0) return fail('not_newer');
  if (path.basename(String(installerPath || '')) !== parsed.file.name) return fail('wrong_file');
  if (typeof stagingDir !== 'string' || !stagingDir || !path.isAbsolute(stagingDir)) return fail('no_staging');
  // A private copy, hashed as it is written: what is checked is what will be installed.
  let dir;
  try {
    await fs.promises.mkdir(stagingDir, { recursive: true, mode: 0o700 });
    dir = await fs.promises.mkdtemp(path.join(stagingDir, 'update-'));
  } catch {
    return fail('no_staging');
  }
  const staged = path.join(dir, parsed.file.name);
  let actual;
  try {
    actual = await copyAndHash(installerPath, staged, parsed.file.size);
  } catch (err) {
    await discard(dir);
    return fail(err instanceof TooBig ? 'wrong_size' : 'unreadable');
  }
  const a = Buffer.from(actual.sha512, 'hex');
  const b = Buffer.from(parsed.file.sha512, 'hex');
  let code = '';
  if (actual.size !== parsed.file.size) code = 'wrong_size';
  else if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) code = 'wrong_hash';
  if (code) {
    await discard(dir);
    return fail(code);
  }
  return { ok: true, version: parsed.version, file: parsed.file.name, staged };
}

/**
 * The only way an update may be installed: verify, then install the checked copy (never the file
 * at installerPath). On any failure `install` is not called and `notify(message)` tells the user.
 * Removing the refused download is the caller's job.
 * @param {object} o  verifyUpdate's fields, plus:
 * @param {(file: string) => any} o.install  gets the staged copy's path
 * @param {(message: string, code: string) => void} [o.notify]
 * @param {(fields: object) => void} [o.record]  a security-log line (default: recordRisk)
 */
async function installVerified({ install, notify, record, ...check } = {}) {
  const result = await verifyUpdate(check);
  const write = typeof record === 'function'
    ? record
    : (fields) => require('./security-log').recordRisk('update_check', fields);
  try { write({ what: 'update_signature', ok: result.ok, code: result.ok ? 'ok' : result.code }); } catch { /* the log is not the gate */ }
  if (!result.ok) {
    try { notify?.(result.message, result.code); } catch { /* telling is best effort; refusing is not */ }
    return result;
  }
  if (typeof install !== 'function') {
    await discard(path.dirname(result.staged));
    return fail('no_installer');
  }
  await install(result.staged);
  return result;
}

module.exports = {
  RELEASE_KEYS,
  FORMAT,
  MESSAGES,
  MAX_MANIFEST_BYTES,
  verifyUpdate,
  installVerified,
  compareVersions,
  parseManifest,
  copyAndHash,
};
