'use strict';
// ── The undo store's signing key (intelligence plan I8) ──────────────────────
//
// The engine keeps what a file change overwrote so it can be undone (jarvis-voice/jarvis_voice/undo.py).
// Each record is signed, so a record the brain forged with its own file tools is never used
// (security review E-11). The key used to be random for each engine process, so every restart lost
// the whole undo history.
//
// Now the app makes the key once and keeps it the way it keeps every other secret: in the key
// store (key-store.js), encrypted by the operating system's secret store. The engine gets it in
// JARVIS_VOICE_UNDO_KEY at start, removes it from its environment at once (so the brain's commands
// never inherit it) and never writes it anywhere.
//
// Fail closed: with no protected secret store the key store refuses the write (the field is named
// `key`), nothing is written in plain text, and '' is returned. The engine then uses a random key
// for that run, exactly as before: undo works, its history does not outlive the engine.
//
// Only a file this app encrypted is trusted (review of I8). The key store reads an old plain-text
// file as valid and encrypts it in place, which is right for the files it migrates and wrong here:
// this file was never written in plain text, so a readable one was put there by something else
// (the brain's own Write tool, in a development profile). It is not read at all; a new key replaces
// it, and records signed with any other key are simply not used by the engine.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const keyStore = require('./key-store');

const FILE = 'undo_key.json';
const ENV = 'JARVIS_VOICE_UNDO_KEY';
const KEY = /^[0-9a-f]{64}$/;

/**
 * The key (64 hex characters), made and saved on first use. '' when it cannot be kept safely.
 * Never throws and never logs the key.
 */
/** Is the file on disk one the key store encrypted? A missing, unreadable or plain-text file is not. */
function encryptedOnDisk(file, mark) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Boolean(parsed) && typeof parsed === 'object' && parsed.enc === mark && typeof parsed.data === 'string'
      && Object.keys(parsed).every((name) => name === 'enc' || name === 'data');
  } catch {
    return false;
  }
}

function undoKey(userDataDir, { store = keyStore, log = console } = {}) {
  if (!userDataDir) return '';
  const file = path.join(userDataDir, FILE);
  const warn = (line) => { try { log.warn(line); } catch { /* no log */ } };
  try {
    // An injected store (tests) is asked as before; the real one is asked only about a file it encrypted.
    const foreign = store === keyStore && fs.existsSync(file) && !encryptedOnDisk(file, keyStore.ENC_MARK);
    if (foreign) warn('[Undo] the undo key file was not written by this app; it is replaced by a new key');
    const kept = foreign ? null : store.readObject(file);
    if (kept && typeof kept.key === 'string' && KEY.test(kept.key)) return kept.key;
    const key = crypto.randomBytes(32).toString('hex');
    store.writeObject(file, { key });   // throws without a protected secret store: never plain text
    // The key store may finish the write in the background: say so when it did not reach the disk
    // (this run still signs with the key; the history then does not outlive the engine).
    if (typeof store.flush === 'function') {
      Promise.resolve().then(() => store.flush(file)).then((saved) => {
        if (saved === false) warn('[Undo] the undo key was not saved, so the undo history will not outlive this run');
      }).catch(() => {});
    }
    return key;
  } catch (err) {
    try { log.warn(`[Undo] the undo key is not kept across restarts (${err?.code || 'error'})`); } catch { /* no log */ }
    return '';
  }
}

module.exports = { undoKey, FILE, ENV };
