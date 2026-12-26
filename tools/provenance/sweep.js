'use strict';
/**
 * Full provenance sweep (PROV-01 / PROV-08): every tracked text file of the working tree against every
 * reference-derived text file of the port commit, with the measure of tools/provenance/overlap.js
 * (share of a file's words inside a run of 8+ words found in the same order in the reference).
 *
 * Reference corpus: the files the 3 Dec audit classed REFERENCE_UNCHANGED, REFERENCE_MODIFIED or
 * GENERATED (docs/SOURCE_PROVENANCE.md, Appendix B), text files only, read from git history at
 * 6e16a03 (e64eab8 where the path did not exist there). Nothing is read from disk outside the repo.
 *
 * Per file it reports, as numbers only (never reference text):
 *   same  overlap with the same path in the corpus (null when the path is not in it)
 *   pair  for the two split groups (PROV-08), overlap with the parent files taken together
 *   best  overlap with the single corpus file that covers most of it (bestFile)
 *   any   overlap with all corpus files taken together
 *
 * Usage:
 *   node --max-old-space-size=8192 tools/provenance/sweep.js [--min 8] [--json <file>]
 * Prints the files whose max(same, pair, best) is at or over --min. Development tool only; takes a few
 * minutes. Needs the commits 6e16a03 and e64eab8 (a history rewrite ends the method).
 * First used for docs/production/LICENSING_AND_PROVENANCE_FINAL.md (26 Dec 2026).
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { overlap, words, RUN, REFERENCE_COMMIT } = require('./overlap.js');

const REPO = path.resolve(__dirname, '..', '..');
const AUDIT_COMMIT = 'e64eab8';
const TEXT = /\.(js|mjs|cjs|ts|tsx|jsx|py|json|toml|md|txt|html|css|yml|yaml|ps1|sh|bat|cfg|ini)$/i;
const PAIRS = {
  'electron/services/voice-beta/': ['electron/services/voice-beta-manager.js', 'electron/main/ipc/voice-beta-handlers.js'],
  'jarvis-voice/jarvis_voice/agent_': ['jarvis-voice/jarvis_voice/agent.py', 'jarvis-voice/jarvis_voice/agent_service.py'],
};

const git = (args) => execFileSync('git', ['-C', REPO, ...args], { maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }).toString('utf8');
const show = (rev, f) => { try { return git(['show', `${rev}:${f}`]); } catch { return null; } };

function corpusPaths() {
  const doc = fs.readFileSync(path.join(REPO, 'docs', 'SOURCE_PROVENANCE.md'), 'utf8');
  const ROW = /^\| `([^`]+)` \| (REFERENCE_UNCHANGED|REFERENCE_MODIFIED|GENERATED|THIRD_PARTY|ORIGINAL|UNKNOWN) \|/;
  let inside = false;
  const out = [];
  for (const l of doc.split(/\r?\n/)) {
    if (/^## /.test(l)) { inside = /^## Appendix B:/.test(l); continue; }
    const m = inside && ROW.exec(l);
    if (m && ['REFERENCE_UNCHANGED', 'REFERENCE_MODIFIED', 'GENERATED'].includes(m[2]) && TEXT.test(m[1])) out.push(m[1]);
  }
  return out;
}

function sweep() {
  const refs = [];
  for (const p of corpusPaths()) {
    const t = show(REFERENCE_COMMIT, p) ?? show(AUDIT_COMMIT, p);
    if (t != null) refs.push({ p, w: words(t) });
  }
  const grams = new Map(); // 8-word run -> corpus file ids
  refs.forEach((r, id) => {
    const seen = new Set();
    for (let i = 0; i + RUN <= r.w.length; i++) {
      const g = r.w.slice(i, i + RUN).join(' ');
      if (seen.has(g)) continue;
      seen.add(g);
      const a = grams.get(g);
      if (a) a.push(id); else grams.set(g, [id]);
    }
  });
  const byPath = new Map(refs.map((r, id) => [r.p, id]));
  const sum = (a) => a.reduce((s, v) => s + v, 0);
  const files = git(['ls-files']).split('\n').filter((f) => f && TEXT.test(f) && !f.startsWith('docs/') && !f.startsWith('.claude/'));
  const rows = [];
  for (const f of files) {
    let text;
    try { text = fs.readFileSync(path.join(REPO, f), 'utf8'); } catch { continue; }
    if (text.length > 4e6) continue;
    const mine = words(text);
    if (mine.length < 20) continue;
    const any = new Uint8Array(mine.length);
    const per = new Map();
    for (let i = 0; i + RUN <= mine.length; i++) {
      const ids = grams.get(mine.slice(i, i + RUN).join(' '));
      if (!ids) continue;
      any.fill(1, i, i + RUN);
      for (const id of ids) {
        let h = per.get(id);
        if (!h) { h = new Uint8Array(mine.length); per.set(id, h); }
        h.fill(1, i, i + RUN);
      }
    }
    let best = null;
    let bestC = 0;
    for (const [id, h] of per) { const c = sum(h); if (c > bestC) { bestC = c; best = refs[id].p; } }
    let same = null;
    if (byPath.has(f)) { const h = per.get(byPath.get(f)); same = h ? sum(h) : 0; }
    let pair = null;
    for (const [prefix, parents] of Object.entries(PAIRS)) {
      if (f.startsWith(prefix) && !parents.includes(f)) pair = overlap(text, parents.map((p) => show(REFERENCE_COMMIT, p) || '').join('\n')).covered;
    }
    const pct = (c) => (c == null ? null : Math.round((1000 * c) / mine.length) / 10);
    rows.push({ file: f, words: mine.length, same: pct(same), pair: pct(pair), best: pct(bestC), bestFile: best, any: pct(sum(any)) });
  }
  return { reference: REFERENCE_COMMIT, run: RUN, corpusFiles: refs.length, measured: rows.length, rows };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const mi = args.indexOf('--min');
  const min = mi >= 0 ? Number(args[mi + 1]) : 8;
  const ji = args.indexOf('--json');
  const result = sweep();
  if (ji >= 0) fs.writeFileSync(args[ji + 1], JSON.stringify(result, null, 1));
  const over = result.rows
    .map((r) => ({ ...r, max: Math.max(r.same ?? 0, r.pair ?? 0, r.best ?? 0) }))
    .filter((r) => r.max >= min)
    .sort((a, b) => b.max - a.max);
  console.log(`corpus ${result.corpusFiles} files at ${REFERENCE_COMMIT}; measured ${result.measured} tracked files; ${over.length} at or over ${min} %`);
  for (const r of over) console.log(`  ${r.max.toFixed(1).padStart(5)} %  ${r.file}  (best: ${r.bestFile})`);
}

module.exports = { sweep };
