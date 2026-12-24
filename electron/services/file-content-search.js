'use strict';
// Written from docs/cleanroom/extras.md (clean-room, 24 Dec 2026).
//
// Folder walk for the document index (doc-index.js): finds candidate files by extension and returns
// their path, size and modified time. It never opens a file. The name is historical: the text search
// that once lived here is gone (14 Dec 2026), only the walk is left.
//
// Safety: links and junctions are never entered (one pointing at a drive root must not widen the
// index), and every file returned has passed the caller's read policy, which keeps secrets out.

const fs = require('fs');
const path = require('path');

const LIMITS = { maxDepth: 5, maxFilesScanned: 5000 };

const SKIP_PREFIXES = ['.', 'node_modules', '__pycache__'];

function skippedName(name) {
  return SKIP_PREFIXES.some((prefix) => name.startsWith(prefix));
}

function readFolder(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
}

function fileFacts(fullPath) {
  try {
    const st = fs.lstatSync(fullPath);
    return st.isFile() ? { size: st.size, mtimeMs: st.mtimeMs } : null;
  } catch {
    return null;
  }
}

function listFiles({
  basePath,
  exts,
  isReadable = () => true,
  maxDepth = LIMITS.maxDepth,
  maxFiles = LIMITS.maxFilesScanned,
  shouldStop = () => false,
}) {
  const wanted = new Set((Array.isArray(exts) ? exts : []).map((e) => String(e).toLowerCase()));
  const files = [];
  let truncated = false;
  if (wanted.size === 0 || !basePath) return { files, truncated };

  // Depth-first with an explicit stack: [folder, depth].
  const pending = [[basePath, 0]];
  while (pending.length && !truncated) {
    const [dir, depth] = pending.pop();
    const entries = readFolder(dir);
    if (!entries) continue;
    for (const entry of entries) {
      if (files.length >= maxFiles || shouldStop()) {
        truncated = true;
        break;
      }
      const name = entry.name;
      if (skippedName(name) || entry.isSymbolicLink()) continue;
      const full = path.join(dir, name);
      if (entry.isDirectory()) {
        if (depth + 1 <= maxDepth) pending.push([full, depth + 1]);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!wanted.has(path.extname(name).toLowerCase())) continue;
      if (!isReadable(full)) continue;
      const facts = fileFacts(full);
      if (facts) files.push({ path: full, size: facts.size, mtimeMs: facts.mtimeMs });
    }
  }
  return { files, truncated };
}

module.exports = { listFiles, LIMITS };
