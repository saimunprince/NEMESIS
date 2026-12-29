'use strict';
/**
 * One-time move of the pre-rename profile (`<appData>/axe`) to the current one (INS-04).
 *
 * Before: the old folder was copied and then left on the PC for ever (a second copy of the
 * settings and of the encrypted keys). Now:
 *   1. copy it (only when the new profile does not exist yet, as before) into `<new>.incoming`;
 *   2. verify the copy: every file of the old folder is in it with the same size;
 *   3. give the copy the new profile's name in one step, so a start that died half way through the
 *      copy never leaves a half profile that later starts would take for the whole one;
 *   4. only then rename the old folder to `axe.migrated-<yyyymmdd>` and delete that.
 * Any failure keeps the old folder exactly where it was (and logs why): nothing is removed unless
 * the copy is proven complete. A rename that works followed by a delete that fails leaves the
 * renamed folder, which the next start deletes (the copy was already verified when it was named).
 */

const fs = require('fs');
const path = require('path');

const pad = (n) => String(n).padStart(2, '0');
const day = (t) => { const d = new Date(t); return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`; };
const MIGRATED = /^axe\.migrated-\d{8}(?:-\d+)?$/;

/** Every file under `dir` as [relative path, size]. Links are listed, not followed. */
function listFiles(dir) {
  const out = [];
  (function walk(rel) {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const r = path.join(rel, e.name);
      if (e.isDirectory()) walk(r);
      else out.push([r, fs.lstatSync(path.join(dir, r)).size]);
    }
  })('');
  return out;
}

/** True when every file of `from` is in `to` with the same size. */
function copyVerified(from, to) {
  for (const [rel, size] of listFiles(from)) {
    let st;
    try { st = fs.lstatSync(path.join(to, rel)); } catch { return false; }
    if (st.size !== size) return false;
  }
  return true;
}

/** Leftover `axe.migrated-*` folders from a start whose delete failed: their copy was verified. */
function removeLeftovers(appDataDir, log) {
  let names = [];
  try { names = fs.readdirSync(appDataDir); } catch { return; }
  for (const name of names.filter((n) => MIGRATED.test(n))) {
    try { fs.rmSync(path.join(appDataDir, name), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch (err) { log?.warn?.(`[Main] old profile ${name} not removed yet: ${err?.message || err}`); }
  }
}

/**
 * @param {{ appDataDir: string, targetName: string, legacyName?: string, now?: number, log?: Console }} o
 * @returns {{ action: 'none'|'copied'|'moved'|'copy_failed'|'unverified', removed?: boolean }}
 */
function migrateLegacyProfile({ appDataDir, targetName, legacyName = 'axe', now = Date.now(), log = console }) {
  const target = path.join(appDataDir, targetName);
  const legacy = path.join(appDataDir, legacyName);
  removeLeftovers(appDataDir, log);
  if (fs.existsSync(target) || !fs.existsSync(legacy)) return { action: 'none' };
  // The copy is made beside the new profile's place: one left by a start that died in the middle is ours and is made anew.
  const incoming = `${target}.incoming`;
  const drop = () => { try { fs.rmSync(incoming, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch { /* the next start makes it anew */ } };
  try {
    fs.rmSync(incoming, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    fs.cpSync(legacy, incoming, { recursive: true });
  } catch (err) {
    log?.warn?.('[Main] profile copy failed:', err?.message || err);
    drop();
    return { action: 'copy_failed' };
  }
  let verified = false;
  try { verified = copyVerified(legacy, incoming); } catch { verified = false; }
  if (!verified) {
    log?.warn?.('[Main] the copied profile does not match the old one; the old folder is kept.');
    drop();
    return { action: 'unverified' };
  }
  try {
    fs.renameSync(incoming, target);
  } catch (err) {
    log?.warn?.('[Main] the copied profile could not be put in place; the old folder is kept:', err?.message || err);
    drop();
    return { action: 'copy_failed' };
  }
  let aside = path.join(appDataDir, `${legacyName}.migrated-${day(now)}`);
  if (fs.existsSync(aside)) aside = `${aside}-${process.pid}`;
  try {
    fs.renameSync(legacy, aside);
  } catch (err) {
    log?.warn?.('[Main] old profile copied and verified, but it could not be renamed; it is kept:', err?.message || err);
    return { action: 'copied', removed: false };
  }
  try {
    fs.rmSync(aside, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    return { action: 'moved', removed: true };
  } catch (err) {
    log?.warn?.('[Main] old profile renamed but not deleted yet (next start retries):', err?.message || err);
    return { action: 'moved', removed: false };
  }
}

module.exports = { migrateLegacyProfile, copyVerified, listFiles };
