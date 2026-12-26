'use strict';
/**
 * Word-run overlap between a file and its reference version (PROV-01, engine prompts and characters).
 *
 * Measure: the share of the file's words that fall inside a run of RUN (8) or more consecutive words
 * that also occurs, in the same order, in the reference text. Words are Unicode letter/number runs,
 * lower case; any word containing "jarvis" counts as one neutral NAME word (product-name tokens were
 * renamed in the port, so they must not hide or create a match). Punctuation and markup are ignored.
 * The same measure was used for src/renderer/services/characterPresets.ts (23 Dec 2026: 87.4 % before,
 * 1.9 % after its rewrite). Under 8 % is treated as background level (common phrases).
 *
 * The reference is read from git history, never from a file on disk: the port commit 6e16a03 holds the
 * reference's prompts and character files under the same paths (docs/SOURCE_PROVENANCE.md, section 0.1,
 * tools/provenance/stand-in.js). No reference text is stored in this repository outside that history.
 *
 * Usage:
 *   node tools/provenance/overlap.js                 the engine prompt files (and the two prompt fixtures) against 6e16a03
 *   node tools/provenance/overlap.js --rev <commit>  the same files as they are in <commit>
 *   node tools/provenance/overlap.js --json          machine-readable output
 *   node tools/provenance/overlap.js --files a,b     the given files (repo-relative), each against the same path in 6e16a03
 *                                                    (used for the clean-room pilot, docs/cleanroom/pilot.md)
 * Exit code 1 when a file is above the limit, 2 when the reference cannot be read.
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const REFERENCE_COMMIT = '6e16a03';
const RUN = 8;
const LIMIT_PCT = 8;
// The engine prompts and the two character files classed reference-derived (PROV-01 / P-2).
const FILES = [
  'jarvis-voice/prompt.md',
  'jarvis-voice/agent_prompt.md',
  'jarvis-voice/work_prompt.md',
  'jarvis-voice/characters/male_jarvis.toml',
  'jarvis-voice/characters/female_soulmate.toml',
];
// Files with no same-name counterpart, compared against the reference prompts taken together: the two
// golden copies of the built prompt (tests/test_prompt_surface.py), which contain prompt.md and agent_prompt.md,
// and the short prompt for small local models (lean_prompt.md, written fresh on 26 Dec 2026: 17.8 % before, 0.0 % after).
const PROMPTS = ['jarvis-voice/prompt.md', 'jarvis-voice/agent_prompt.md', 'jarvis-voice/work_prompt.md'];
const DERIVED = {
  'jarvis-voice/lean_prompt.md': PROMPTS,
  'jarvis-voice/tests/fixtures/prompt_surface_nt.txt': PROMPTS,
  'jarvis-voice/tests/fixtures/prompt_surface_posix.txt': PROMPTS,
};
const ALL_FILES = [...FILES, ...Object.keys(DERIVED)];

function words(text) {
  return (String(text || '').toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) || []).map((w) => (w.includes('jarvis') ? '\u0000name' : w));
}

/** { words, covered, pct }: how many of `text`'s words sit in a run of `run`+ words found in `reference`. */
function overlap(text, reference, run = RUN) {
  const mine = words(text);
  const theirs = words(reference);
  const grams = new Set();
  for (let i = 0; i + run <= theirs.length; i++) grams.add(theirs.slice(i, i + run).join(' '));
  const hit = new Uint8Array(mine.length);
  for (let i = 0; i + run <= mine.length; i++) {
    if (grams.has(mine.slice(i, i + run).join(' '))) hit.fill(1, i, i + run);
  }
  const covered = hit.reduce((sum, v) => sum + v, 0);
  return { words: mine.length, covered, pct: mine.length ? (100 * covered) / mine.length : 0 };
}

function gitShow(rev, file) {
  return execFileSync('git', ['-C', REPO, 'show', `${rev}:${file}`], { stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }).toString('utf8');
}

/** The reference text of a file (for a DERIVED file: its sources joined), or null when the history does not hold it. */
function reference(file) {
  try {
    return (DERIVED[file] || [file]).map((source) => gitShow(REFERENCE_COMMIT, source)).join('\n');
  } catch {
    return null;
  }
}

function measure({ rev = null, files = ALL_FILES } = {}) {
  return files.map((file) => {
    const ref = reference(file);
    const text = rev ? gitShow(rev, file) : fs.readFileSync(path.join(REPO, file), 'utf8');
    if (ref === null) return { file, error: 'reference not in git history' };
    return { file, ...overlap(text, ref) };
  });
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--rev');
  const rev = at >= 0 ? args[at + 1] : null;
  const fi = args.indexOf('--files');
  const files = fi >= 0 ? String(args[fi + 1] || '').split(',').map((f) => f.trim()).filter(Boolean) : ALL_FILES;
  const rows = measure({ rev, files });
  if (args.includes('--json')) {
    console.log(JSON.stringify({ reference: REFERENCE_COMMIT, run: RUN, limitPct: LIMIT_PCT, rev: rev || 'working tree', rows }, null, 2));
  } else {
    console.log(`Word runs of ${RUN}+ shared with ${REFERENCE_COMMIT} (${rev || 'working tree'}; limit ${LIMIT_PCT} %)`);
    for (const r of rows) {
      console.log(r.error ? `  ${r.file}: ${r.error}` : `  ${r.file}: ${r.pct.toFixed(1)} % (${r.covered} of ${r.words} words)`);
    }
  }
  if (rows.some((r) => r.error)) process.exit(2);
  if (rows.some((r) => r.pct > LIMIT_PCT)) process.exit(1);
}

module.exports = { ALL_FILES, DERIVED, FILES, LIMIT_PCT, REFERENCE_COMMIT, RUN, measure, overlap, reference, words };
