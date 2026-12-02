'use strict';
/**
 * Literal, case-insensitive text search for `search-files-content` (E-14).
 *
 * The query is plain text, never a RegExp, so input like "(a+)+$" cannot hang the main process.
 * Hard caps on query length, depth, files scanned, file size, results and wall time. Symlinks and
 * junctions are not followed. Every file is checked against the read policy before it is opened,
 * so secret files (.env, keys) are skipped even when they sit in a searched folder.
 */
const fs = require('fs');
const path = require('path');

const LIMITS = {
  maxQueryLength: 200,
  maxResults: 50,
  maxDepth: 5,
  maxFileSize: 5 * 1024 * 1024,
  maxFilesScanned: 5000,
  maxMillis: 5000,
  maxMatchesPerFile: 5,
};

const DEFAULT_EXTS = ['.txt', '.md', '.json', '.js', '.ts', '.tsx', '.jsx', '.css', '.html', '.py', '.java', '.cpp', '.c', '.h', '.xml', '.yaml', '.yml', '.csv', '.log', '.ini', '.cfg', '.sh', '.bat', '.ps1'];

function parseExts(fileTypes) {
  if (!fileTypes) return DEFAULT_EXTS;
  const list = String(fileTypes).split(',').map((e) => e.trim().toLowerCase()).filter(Boolean)
    .map((e) => (e.startsWith('.') ? e : `.${e}`))
    .filter((e) => /^\.[a-z0-9_-]{1,10}$/.test(e));
  return list.length ? list.slice(0, 30) : DEFAULT_EXTS;
}

/**
 * @param {{ query: string, basePath: string, fileTypes?: string, isReadable?: (p: string) => boolean }} args
 */
function searchFilesLiteral({ query, basePath, fileTypes, isReadable = () => true }, limits = LIMITS) {
  const q = String(query ?? '');
  if (!q.trim()) return { success: false, error: 'A search text is required.' };
  if (q.length > limits.maxQueryLength) return { success: false, error: `The search text is longer than ${limits.maxQueryLength} characters.` };
  const needle = q.toLowerCase();
  const exts = parseExts(fileTypes);
  const results = [];
  const started = Date.now();
  let scanned = 0;
  let truncated = false;

  const stop = () => {
    if (results.length >= limits.maxResults || scanned >= limits.maxFilesScanned || Date.now() - started > limits.maxMillis) {
      truncated = true;
      return true;
    }
    return false;
  };

  function walk(dir, depth) {
    if (depth > limits.maxDepth || stop()) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (stop()) return;
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === '__pycache__') continue;
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile() || !exts.includes(path.extname(entry.name).toLowerCase())) continue;
      if (!isReadable(full)) continue;
      scanned += 1;
      try {
        const st = fs.lstatSync(full);
        if (!st.isFile() || st.size > limits.maxFileSize) continue;
        const lines = fs.readFileSync(full, 'utf8').split('\n');
        const matches = [];
        for (let i = 0; i < lines.length && matches.length < limits.maxMatchesPerFile; i += 1) {
          if (lines[i].toLowerCase().includes(needle)) matches.push({ line: i + 1, content: lines[i].trim().substring(0, 200) });
        }
        if (matches.length) results.push({ file: full, fileName: entry.name, matchCount: matches.length, matches });
      } catch { /* unreadable file */ }
    }
  }

  walk(basePath, 0);
  return { success: true, query: q, searchPath: basePath, totalMatches: results.length, results, truncated };
}

module.exports = { searchFilesLiteral, parseExts, LIMITS, DEFAULT_EXTS };
