#!/usr/bin/env node
'use strict';
/**
 * Times each stage of one screen step of the engine's screen hands (tools/perf/screen_loop.py), with
 * the voice runtime's own Python, found relative to the repo as tools/run-py-tests.js does.
 *
 *   node tools/perf/screen-loop.js [--runs 15] [--no-real] [--no-ocr] [--no-uia] [--no-steps] [--json out.json]
 *
 * No input is sent (stand-in mouse and keyboard); the real screen is only read, and only with
 * sizes, counts and times printed. No model is called. See the Python file's header.
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const dir = path.join(ROOT, 'voice-runtime', 'venv');
const python = [path.join(dir, 'Scripts', 'python.exe'), path.join(dir, 'bin', 'python3'), path.join(dir, 'bin', 'python')]
  .find((file) => fs.existsSync(file));
if (!python) {
  console.error('The voice-runtime Python is not built yet. Run: pnpm engines:setup');
  process.exit(2);
}
const result = spawnSync(python, [path.join(__dirname, 'screen_loop.py'), ...process.argv.slice(2)], { cwd: ROOT, stdio: 'inherit' });
process.exit(result.status ?? 1);
