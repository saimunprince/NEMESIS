'use strict';
// Where the code reads which OS it runs on, outside the platform layer
// (docs/PLATFORM_ARCHITECTURE.md section 8.2). Used by tests/node/platform-guard.test.js;
// `node tools/platform-guard.js` prints today's counts in the allowlist's format.

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

// Node: electron/, src/renderer/, tools/. The platform layer itself is the one place allowed.
const NODE = {
  roots: ['electron', 'src/renderer', 'tools'],
  exts: ['.js', '.cjs', '.mjs', '.ts', '.tsx'],
  skipDirs: ['node_modules', 'electron/platform'],
  skipFiles: [/\.test\.(ts|tsx|js)$/, /^tools\/platform-guard\.js$/],
  // Direct reads, and the OS flags of platform-utils.js (an indirect read).
  pattern: /process\.platform|\bos\.platform\(\)|\bos\.type\(\)|navigator\.platform|require\([^)]*platform-utils['"]\)/,
  comment: /^\s*(\/\/|\*|\/\*)/,
};

// Python: the engine, the sidecar and the wake word. Tests and benchmarks are not scanned.
const PY = {
  roots: ['jarvis-voice/jarvis_voice', 'jarvis-computer', 'wake_word_bg.py'],
  exts: ['.py'],
  skipDirs: ['__pycache__', 'jarvis-computer/tests', 'jarvis-computer/bench', 'jarvis_platform'],
  skipFiles: [],
  // Direct reads, and hostos's OS flags (an indirect read).
  pattern: /\bsys\.platform\b|\bplatform\.system\(\)|\bos\.name\b|\bhostos\.IS_(WINDOWS|MAC|LINUX)\b|import[^\n]*\bIS_(WINDOWS|MAC|LINUX)\b/,
  comment: /^\s*#/,
};

function rel(p) { return path.relative(ROOT, p).split(path.sep).join('/'); }

function walk(abs, spec, out) {
  let st;
  try { st = fs.statSync(abs); } catch { return out; }
  const r = rel(abs);
  if (st.isDirectory()) {
    if (spec.skipDirs.some((d) => r === d || r.endsWith(`/${d}`) || path.basename(abs) === d)) return out;
    for (const name of fs.readdirSync(abs)) walk(path.join(abs, name), spec, out);
  } else if (spec.exts.includes(path.extname(abs)) && !spec.skipFiles.some((re) => re.test(r))) {
    out.push(abs);
  }
  return out;
}

/** { 'path/file.js': number of lines with an OS check } for one spec. */
function scan(spec) {
  const counts = {};
  for (const root of spec.roots) {
    for (const file of walk(path.join(ROOT, root), spec, [])) {
      let n = 0;
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        if (spec.comment.test(line)) continue;
        if (spec.pattern.test(line)) n += 1;
      }
      if (n) counts[rel(file)] = n;
    }
  }
  return counts;
}

function scanAll() {
  return { node: scan(NODE), python: scan(PY) };
}

if (require.main === module) {
  const all = scanAll();
  for (const side of ['node', 'python']) {
    const files = Object.keys(all[side]).sort();
    console.log(`${side}: ${files.length} files, ${files.reduce((s, f) => s + all[side][f], 0)} lines`);
    for (const f of files) console.log(`  ${all[side][f]}\t${f}`);
  }
}

module.exports = { scanAll, NODE, PY };
