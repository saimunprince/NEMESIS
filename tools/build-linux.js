#!/usr/bin/env node
'use strict';
/**
 * Linux packages (pnpm dist:linux): electron-builder with its temporary files on the disk.
 *
 * The deb step (fpm) copies the whole unpacked app (about 1.6 GB) into the temporary folder and
 * builds the package there. Many distributions keep /tmp in memory and small (Pop!_OS 26.04:
 * a 2.9 GB tmpfs), so the copy stopped with "Disk quota exceeded" (Errno::EDQUOT) and no .deb
 * was made (16 Dec 2026). The temporary folder is release/.tmp instead (ignored by git, removed
 * after a good build). A TMPDIR the builder set already is kept.
 *
 *   node tools/build-linux.js [electron-builder arguments]   default: --linux
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

function tempDir(env = process.env, root = ROOT) {
  if (env.TMPDIR && env.JARVIS_KEEP_TMPDIR === '1') return env.TMPDIR;
  return path.join(root, 'release', '.tmp');
}

function main() {
  const tmp = tempDir();
  fs.mkdirSync(tmp, { recursive: true });
  const args = process.argv.slice(2);
  // Builds the Linux packages, so it runs on Linux (or macOS): the POSIX launcher in node_modules/.bin.
  const builder = path.join(ROOT, 'node_modules', '.bin', 'electron-builder');
  const result = spawnSync(builder, [...(args.length ? args : ['--linux']), '--config', 'electron-builder.yml'], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp },
  });
  if (result.status === 0 && tmp === tempDir({}, ROOT)) fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(result.status === null ? 1 : result.status);
}

if (require.main === module) main();

module.exports = { tempDir };
