'use strict';
// Linux adapter for the drive list of the file policy (capability files.localDrives): the local and
// removable drives the user can see, so Visual Hub may read from them as it reads D:\ or a USB stick
// on Windows (fs-policy.js `localMounts`).
//
// Source: /proc/mounts (the kernel's own table; no lsblk, no root). A mount counts when
//   - it sits below one of the places a desktop mounts the user's drives: /media/<user>/...,
//     /run/media/<user>/... (udisks2) or /mnt/... (by hand), never one of those folders itself, and
//   - its file system is a local disk one (ext4, btrfs, xfs, vfat, exfat, ntfs ...). Network
//     (nfs, cifs, sshfs), optical (iso9660, udf), virtual and WSL mounts are left out, as Windows
//     leaves out network and CD drives.
// Everything else the policy refuses (deny roots, secret files) still applies inside a mount.

const fs = require('fs');
const os = require('os');

const LOCAL_FS = new Set([
  'ext2', 'ext3', 'ext4', 'btrfs', 'xfs', 'f2fs', 'jfs', 'reiserfs', 'bcachefs', 'zfs',
  'vfat', 'msdos', 'exfat', 'ntfs', 'ntfs3', 'fuseblk', 'hfs', 'hfsplus', 'apfs',
]);
const MOUNTS_FILE = '/proc/mounts';
const MAX_MOUNTS = 64;

/** /proc/mounts writes a space as \040, a tab as \011, a newline as \012 and a backslash as \134. */
function unescapeMount(s) {
  return String(s).replace(/\\([0-7]{3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)));
}

/** A user name that can be put into a path as it is; '' otherwise. */
function safeUser(name) {
  const s = String(name || '');
  return /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(s) ? s : '';
}

/** The folders below which a mount is the user's drive, each ending in '/'. */
function userMountRoots(user) {
  const u = safeUser(user);
  return [...(u ? [`/media/${u}/`, `/run/media/${u}/`] : []), '/mnt/'];
}

/**
 * /proc/mounts text -> [{ mount, fsType, device }] of the user's local drives, in table order, no
 * duplicates. Pure.
 */
function parseMounts(text, user) {
  const roots = userMountRoots(user);
  const out = [];
  const seen = new Set();
  for (const line of String(text || '').split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 3) continue;
    const device = unescapeMount(parts[0]);
    const mount = unescapeMount(parts[1]);
    const fsType = parts[2].toLowerCase();
    if (!LOCAL_FS.has(fsType)) continue;
    if (!mount.startsWith('/') || /(^|\/)\.\.?(\/|$)/.test(mount) || mount.includes('\0')) continue;
    const root = roots.find((r) => mount.startsWith(r) && mount.length > r.length);
    if (!root) continue;
    // WSL's own mounts of the Windows drives and its system folders are not this user's drives.
    if (root === '/mnt/' && /^\/mnt\/(wsl|wslg)(\/|$)/.test(mount)) continue;
    const clean = mount.replace(/\/+$/, '');
    if (seen.has(clean)) continue;
    seen.add(clean);
    out.push({ mount: clean, fsType, device });
    if (out.length >= MAX_MOUNTS) break;
  }
  return out;
}

/**
 * @param {object} [o]
 * @param {Function} [o.readFile]  reads /proc/mounts (tests pass a fake)
 * @param {string} [o.user]        this user's name
 */
function createAdapter({ readFile = (p) => fs.readFileSync(p, 'utf8'), user = null } = {}) {
  const name = user ?? (() => { try { return os.userInfo().username; } catch { return ''; } })();
  return {
    method: 'proc-mounts',
    /** [{ mount, fsType, device }]; throws "unavailable: ..." when /proc/mounts cannot be read. */
    list() {
      let text;
      try { text = readFile(MOUNTS_FILE); } catch (err) { throw new Error(`unavailable: ${MOUNTS_FILE} cannot be read (${err?.code || 'error'})`); }
      return parseMounts(text, name);
    },
  };
}

module.exports = { createAdapter, parseMounts, unescapeMount, userMountRoots, LOCAL_FS };
