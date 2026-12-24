'use strict';
// RB-10 (production readiness): Pillow 13.0.0 has CVE-2026-137940 (GHSA-rr9w-vmjp-9cg9) with no
// fixed release (pip index versions pillow, 24 Dec 2026: 13.0.0 is the newest). The bug is only
// reachable through PIL.ImageMath (integer divide / modulo of INT32_MIN by -1). The risk is accepted
// while Jarvis's own Python never uses ImageMath; this test keeps that true.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');

function pyFiles(dir, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name === '__pycache__' || e.name === 'venv' || e.name === 'site-packages') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) pyFiles(p, out);
    else if (e.name.endsWith('.py')) out.push(p);
  }
  return out;
}

test('no Jarvis Python file uses PIL.ImageMath (the only path to CVE-2026-137940)', () => {
  const files = [...pyFiles(path.join(root, 'jarvis-voice')), ...pyFiles(path.join(root, 'jarvis-computer'))];
  assert.ok(files.length > 50);
  const users = files.filter((f) => /ImageMath/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(root, f));
  assert.deepEqual(users, []);
});
