'use strict';
/**
 * The Node unit tests as CI runs them:  node tools/run-node-tests.js
 * Same command as `pnpm test`. On GitHub a job's log needs a sign-in to read but its annotations do
 * not, so a failing run also names each failing test, with the start of its error, as an annotation.
 */
const { spawnSync } = require('child_process');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function annotationText(text) {
  return String(text).replace(/\x1b\[[0-9;]*m/g, '').replace(/%/g, '%25').replace(/\r/g, '').replace(/\n/g, '%0A').slice(0, 1800);
}

/** node:test's spec report -> at most 9 '::error' lines from its "failing tests" section. */
function failureAnnotations(output) {
  const text = String(output).replace(/\x1b\[[0-9;]*m/g, '');
  const at = text.lastIndexOf('✖ failing tests:');
  const out = [];
  if (at >= 0) {
    for (const block of text.slice(at).split(/\r?\n\r?\n(?=test at )/).slice(1)) {
      const lines = block.split(/\r?\n/);
      const title = `${(lines[1] || '').replace(/^✖\s*/, '').replace(/\s*\([\d.]+ms\)\s*$/, '')} (${(lines[0] || '').replace(/^test at /, '')})`;
      out.push(`::error title=${annotationText(title).slice(0, 200)}::${annotationText(lines.slice(2, 16).join('\n'))}`);
      if (out.length === 9) break;
    }
  }
  if (!out.length) out.push(`::error title=Node tests failed::${annotationText(text.split(/\r?\n/).filter((l) => l.trim()).slice(-12).join('\n'))}`);
  return out;
}

if (require.main === module) {
  const result = spawnSync(process.execPath, ['--test', 'tests/node/*.test.js'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
  process.stdout.write(result.stdout || '');
  process.stderr.write(result.stderr || '');
  const status = result.status ?? 1;
  if (status !== 0 && process.env.GITHUB_ACTIONS === 'true') for (const line of failureAnnotations(result.stdout)) console.log(line);
  process.exitCode = status;
}

module.exports = { failureAnnotations };
