'use strict';
/**
 * The folder walk of the document index (doc-index.js). The text search that used to live here
 * (`search-files-content`, E-14) was removed with its channel on 14 Dec 2026.
 *
 * Hard caps on depth and files listed. Symlinks and junctions are not followed. Every file is
 * checked against the read policy, so secret files (.env, keys) are skipped even when they sit
 * in an indexed folder.
 */
const fs = require('fs');
const path = require('path');

const LIMITS = {
  maxDepth: 5,
  maxFilesScanned: 5000,
};

/**
 * The walk (no dot folders, node_modules, __pycache__, symlinks or
 * junctions; every file through the read policy), listing files without reading them. Used by
 * the document index (doc-index.js).
 * @param {{ basePath: string, exts: string[], isReadable?: (p: string) => boolean, maxDepth?: number, maxFiles?: number, shouldStop?: () => boolean }} args
 * @returns {{ files: Array<{ path: string, size: number, mtimeMs: number }>, truncated: boolean }}
 */
function listFiles({ basePath, exts, isReadable = () => true, maxDepth = LIMITS.maxDepth, maxFiles = LIMITS.maxFilesScanned, shouldStop = () => false }) {
  const wanted = new Set((exts || []).map((e) => String(e).toLowerCase()));
  const files = [];
  let truncated = false;
  function walk(dir, depth) {
    if (depth > maxDepth || truncated) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (files.length >= maxFiles || shouldStop()) { truncated = true; return; }
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === '__pycache__') continue;
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(full, depth + 1); continue; }
      if (!entry.isFile() || !wanted.has(path.extname(entry.name).toLowerCase())) continue;
      if (!isReadable(full)) continue;
      try {
        const st = fs.lstatSync(full);
        if (st.isFile()) files.push({ path: full, size: st.size, mtimeMs: st.mtimeMs });
      } catch { /* raced away */ }
    }
  }
  walk(basePath, 0);
  return { files, truncated };
}

module.exports = { listFiles, LIMITS };
