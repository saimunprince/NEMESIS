'use strict';
/**
 * Provenance comparison against a stand-in for the reference (remediation S06, 19 Dec 2026).
 *
 * The extracted reference tree is not on the owner's PC, so the reference is stood in for by the
 * repository's own history (docs/SOURCE_PROVENANCE.md, section 0.1):
 *   - hash test: the 3 Dec audit's per-file table ("Appendix B", originally "Appendix") with the
 *     SHA-256 prefix of every file it classed REFERENCE_UNCHANGED, GENERATED, THIRD_PARTY or UNKNOWN;
 *   - token test: every text file that table classes as reference-derived, read as it was in the
 *     port commit 6e16a03 (e64eab8 where the path did not exist there), cut into 8-token runs.
 * Only the 3 Dec table is read. Appendix A of the same document (the 19 Dec result) uses the same
 * row format and is deliberately skipped, so a re-run never feeds its own output back in.
 *
 * Usage (reads git objects only, never the working tree; needs a large heap):
 *   node --max-old-space-size=8192 tools/provenance/stand-in.js <commit> <outdir> [--appendix-rev <rev>]
 *   <commit>          the commit to classify, e.g. HEAD
 *   <outdir>          where prov-<commit>.tsv is written (one row per tracked file); keep it outside the repo
 *   --appendix-rev    the revision whose docs/SOURCE_PROVENANCE.md holds the 3 Dec table (default HEAD)
 *   --appendix-file   read that document from a file instead (e.g. the working tree's copy)
 * Prints a JSON summary; appendixRows must be 218 (the 3 Dec table) or the input is wrong.
 *
 * Thresholds are those of the 3 Dec audit (section 7): 15 % found / 50 % retained; flags at 8.5-15 %.
 * The method stops working if the history holding 6e16a03 and e64eab8 is rewritten (a release
 * blocker asks for that): run it, and keep its output, before any such rewrite.
 */
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const opts = {}; const positional = [];
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a === '--appendix-rev' || a === '--appendix-file') opts[a.slice(2)] = process.argv[++i];
  else positional.push(a);
}
const appendixRev = opts['appendix-rev'] || 'HEAD';
const [commit, outdir] = positional;
if (!commit || !outdir) {
  console.error('usage: node --max-old-space-size=8192 tools/provenance/stand-in.js <commit> <outdir> [--appendix-rev <rev> | --appendix-file <path>]');
  process.exit(2);
}
const git = (a, input) => execFileSync('git', ['-C', REPO, ...a], { input, maxBuffer: 2 ** 31 - 1 });

function tree(c) {
  return git(['ls-tree', '-r', '-l', c]).toString('utf8').split('\n').filter(Boolean).map((l) => {
    const [meta, p] = l.split('\t'); const parts = meta.trim().split(/\s+/);
    return { p, type: parts[1], id: parts[2], size: +parts[3] };
  }).filter((e) => e.type === 'blob');
}
function readBlobs(ids) {
  const out = new Map(); const uniq = [...new Set(ids)];
  for (let i = 0; i < uniq.length; i += 200) {
    const chunk = uniq.slice(i, i + 200);
    const buf = git(['cat-file', '--batch'], chunk.join('\n') + '\n');
    let off = 0;
    for (const id of chunk) {
      const nl = buf.indexOf(10, off); const size = +buf.slice(off, nl).toString().split(' ')[2];
      out.set(id, buf.subarray(nl + 1, nl + 1 + size)); off = nl + 1 + size + 1;
    }
  }
  return out;
}
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const isBinary = (b) => b.subarray(0, 8000).includes(0);
const TEXT_EXT = /\.(js|mjs|cjs|ts|tsx|mts|py|md|toml|txt|json|html|css|yml|yaml|sql|sh|ps1|cmd|bat|svg|xml|ini|cfg|webmanifest)$/i;
const ROW = /^\| `([^`]+)` \| (REFERENCE_UNCHANGED|REFERENCE_MODIFIED|GENERATED|THIRD_PARTY|ORIGINAL|UNKNOWN) \| (\d+) \| (?:`([0-9a-f]{12})`)?/;

// ---- the 3 Dec table only: the section "## Appendix: ..." (before 19 Dec) or "## Appendix B: ..." ----
function appendixRows(docText) {
  const rows = []; let inside = false;
  for (const raw of docText.split('\n')) {
    const l = raw.replace(/\r$/, '');
    if (/^## /.test(l)) { inside = /^## Appendix(?: B)?:/.test(l); continue; }
    if (!inside) continue;
    const m = l.match(ROW);
    if (m) rows.push({ p: m[1], cls: m[2], size: +m[3], h12: m[4] || '' });
  }
  return rows;
}
const appendixSource = opts['appendix-file'] || `${appendixRev}:docs/SOURCE_PROVENANCE.md`;
const appendix = appendixRows(opts['appendix-file']
  ? fs.readFileSync(opts['appendix-file'], 'utf8')
  : git(['show', `${appendixRev}:docs/SOURCE_PROVENANCE.md`]).toString('utf8'));
const byHash = new Map(); for (const a of appendix) if (a.h12 && !byHash.has(a.h12)) byHash.set(a.h12, a);
const appendixByPath = new Map(appendix.map((a) => [a.p, a]));

// ---- tokens and 8-token runs (product names neutralised) ----
const TOK = /[A-Za-z_$][A-Za-z0-9_$]*|\d+(?:\.\d+)?|[^\sA-Za-z0-9_$]/g;
function fnv(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return h >>> 0; }
function runs(text) {
  const toks = (text.match(TOK) || []).map((t) => fnv(/jarvis/.test(t.toLowerCase()) ? '\u0000NAME' : t));
  const out = new Set();
  for (let i = 0; i + 8 <= toks.length; i++) {
    let a = 0x9e3779b1, b = 0x85ebca6b;
    for (let k = 0; k < 8; k++) { a = Math.imul(a ^ toks[i + k], 0x01000193) >>> 0; b = Math.imul((b + toks[i + k]) | 0, 0xcc9e2d51) >>> 0; b = ((b << 13) | (b >>> 19)) >>> 0; }
    out.add(a * 1048576 + (b >>> 12));
  }
  return out;
}

// ---- corpus: reference-derived files as they were at the port commit ----
const PORT = '6e16a03', AUDIT = 'e64eab8';
const portTree = new Map(tree(PORT).map((e) => [e.p, e]));
const auditTree = new Map(tree(AUDIT).map((e) => [e.p, e]));
const corpusEnts = [];
for (const a of appendix) {
  if (!['REFERENCE_UNCHANGED', 'REFERENCE_MODIFIED', 'GENERATED'].includes(a.cls)) continue;
  if (!TEXT_EXT.test(a.p)) continue;
  const e = portTree.get(a.p) || auditTree.get(a.p);
  if (e) corpusEnts.push({ p: a.p, id: e.id });
}
const corpusBlobs = readBlobs(corpusEnts.map((e) => e.id));
const owner = new Map(); // run -> corpus group, or -1 when found in several groups
const corpusRuns = [];
// The minified renderer bundle and its de-obfuscated copy are one reference work: one group.
const groupOf = (p) => { const m = p.match(/^(?:dist-src|dist\/assets)\/([a-z]+-[A-Za-z0-9]+)(?:\.deob)?\.js$/); return m ? 'bundle:' + m[1] : p; };
const gid = new Map(); corpusEnts.forEach((e, i) => { const g = groupOf(e.p); if (!gid.has(g)) gid.set(g, i); e.g = gid.get(g); });
corpusEnts.forEach((e) => {
  const r = runs(corpusBlobs.get(e.id).toString('utf8'));
  corpusRuns.push(r.size);
  for (const k of r) { const o = owner.get(k); if (o === undefined) owner.set(k, e.g); else if (o !== e.g) owner.set(k, -1); }
});
const corpusIndex = new Map(corpusEnts.map((e, i) => [e.p, i]));

// ---- the commit under audit ----
const head = tree(commit);
const headBlobs = readBlobs(head.map((e) => e.id));
const auditIds = new Map([...auditTree].map(([p, e]) => [p, e.id]));
const rows = [];
for (const e of head) {
  const b = headBlobs.get(e.id);
  const h = sha(b); const hn = isBinary(b) ? h : sha(Buffer.from(b.toString('utf8').replace(/\r\n/g, '\n')));
  const row = { path: e.p, size: e.size, sha12: h.slice(0, 12), cls: '', basis: '', samePct: '', retained: '', anyPct: '', best: '', bestPct: '' };
  const hit = byHash.get(h.slice(0, 12)) || byHash.get(hn.slice(0, 12));
  const sameAsAudit = auditIds.get(e.p) === e.id;
  const narr = /^dist\/(onboarding|tour)\/voice\/.*\.mp3$/.test(e.p);
  if (hit && ['REFERENCE_UNCHANGED', 'THIRD_PARTY', 'GENERATED', 'UNKNOWN'].includes(hit.cls)) {
    row.cls = hit.cls; row.basis = `same bytes as ${hit.p} at the 3 Dec audit (${hit.cls})`;
  } else if (narr) {
    row.cls = 'REFERENCE_MODIFIED'; row.basis = sameAsAudit ? 'narration recording, unchanged since e64eab8 (content-level, section 2 F)' : 'narration recording under a reference file name, changed or new since e64eab8';
  } else if (isBinary(b) || /\.(png|jpe?g|webp|gif|ico|icns|mp3|mp4|wav|woff2?|ttf|otf|onnx|task|wasm|bin|zip|gz|pdf|exe|dll)$/i.test(e.p)) {
    const a = appendixByPath.get(e.p);
    if (a && sameAsAudit) { row.cls = a.cls; row.basis = `binary unchanged since e64eab8 (${a.cls} there)`; }
    else { row.cls = 'BINARY_NEW'; row.basis = a ? `binary changed since e64eab8 (${a.cls} there)` : 'binary, not in the 3 Dec audit'; }
  } else {
    const r = runs(b.toString('utf8'));
    const n = r.size || 1;
    let any = 0; const per = new Map();
    for (const k of r) { const o = owner.get(k); if (o === undefined) continue; any++; if (o >= 0) per.set(o, (per.get(o) || 0) + 1); }
    let best = -1, bestN = 0; for (const [i, c] of per) if (c > bestN) { best = i; bestN = c; }
    row.anyPct = Math.round((100 * any) / n);
    if (best >= 0) { row.best = corpusEnts[best].p; row.bestPct = Math.round((100 * bestN) / n); }
    const ci = corpusIndex.get(e.p);
    let same = 0, retained = 0;
    if (ci !== undefined) {
      const cr = runs(corpusBlobs.get(corpusEnts[ci].id).toString('utf8'));
      for (const k of r) if (cr.has(k)) same++;
      for (const k of cr) if (r.has(k)) retained++;
      row.samePct = Math.round((100 * same) / n); row.retained = Math.round((100 * retained) / (cr.size || 1));
    }
    const derived = (ci !== undefined && (100 * same / n >= 15 || 100 * retained / (corpusRuns[ci] || 1) >= 50)) || 100 * bestN / n >= 15;
    const isCss = /\.css$/i.test(e.p);
    if (r.size === 0) { row.cls = 'ORIGINAL'; row.basis = 'no 8-token run (tiny or empty file)'; }
    else if (derived && isCss) { row.cls = 'CSS_FLAG'; row.basis = 'CSS at 15 % or more: common CSS idioms likely (judgement call, as for jv-polish.css on 3 Dec)'; }
    else if (derived) { row.cls = 'REFERENCE_MODIFIED'; row.basis = ci !== undefined ? 'same path as a reference-derived file' : `content found in ${row.best || 'several reference-derived files'}`; }
    else { row.cls = 'ORIGINAL'; row.basis = (row.anyPct >= 15 || (row.bestPct || 0) >= 8.5) ? 'FLAG: ' + (row.anyPct >= 15 ? 'union of reference-derived files >= 15 %, no single file >= 15 %' : 'single file 8.5-15 %') : ''; }
    if (row.cls === 'REFERENCE_MODIFIED' && sameAsAudit) row.basis += '; unchanged since e64eab8';
  }
  rows.push(row);
}
fs.mkdirSync(outdir, { recursive: true });
const cols = ['path', 'cls', 'size', 'sha12', 'samePct', 'retained', 'anyPct', 'bestPct', 'best', 'basis'];
fs.writeFileSync(path.join(outdir, `prov-${commit}.tsv`), [cols.join('\t'), ...rows.map((r) => cols.map((c) => r[c]).join('\t'))].join('\n'));
const sum = {};
for (const r of rows) { sum[r.cls] = sum[r.cls] || { files: 0, bytes: 0 }; sum[r.cls].files++; sum[r.cls].bytes += r.size; }
console.log(JSON.stringify({ commit, appendixSource, files: rows.length, bytes: rows.reduce((s, r) => s + r.size, 0), appendixRows: appendix.length, corpusFiles: corpusEnts.length, corpusRuns: owner.size, sum }, null, 1));
