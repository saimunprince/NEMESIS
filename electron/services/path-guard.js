'use strict';
/**
 * Is `target` inside `root` (or root itself)? A plain `target.startsWith(root)` is not enough:
 * "C:\app\dist-src\x" starts with "C:\app\dist". This compares resolved paths by their relative
 * path, case-insensitively on Windows.
 */
const path = require('path');

function isInside(root, target) {
  if (typeof root !== 'string' || typeof target !== 'string' || !root || !target) return false;
  if (target.includes('\0')) return false;
  const base = path.resolve(root);
  const full = path.resolve(target);
  const rel = process.platform === 'win32'
    ? path.relative(base.toLowerCase(), full.toLowerCase())
    : path.relative(base, full);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

module.exports = { isInside };
