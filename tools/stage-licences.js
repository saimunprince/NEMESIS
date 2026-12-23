'use strict';
/**
 * The licence part of tools/prepare-dist.js, on its own so it can run without staging Python:
 *
 *   node tools/stage-licences.js
 *
 * Writes, under release/stage/ (electron-builder.yml copies both):
 *   licenses/THIRD_PARTY_NOTICES.txt      tools/gen-notices.js; to resources/licenses
 *   voice-runtime-overlay/                to resources/voice-runtime, over the filtered copy. On
 *                                         Windows it holds a stand-in (tools/pe-stub.js) for each
 *                                         x264 / x265 DLL in PyAV's av.libs, which the voice-runtime
 *                                         filter leaves out (tools/package-rules.js). Elsewhere it is
 *                                         empty (the PyAV builds for Linux and macOS still carry the
 *                                         encoders: LIC-06 stays open there).
 *
 * Problems (returned, prepare-dist stops on them): the SBOM is older than a lock file (the notices
 * would be wrong), a GPL package would ship, a stand-in could not be written.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const STAGE = path.join(ROOT, 'release', 'stage');

function avLibs(root = ROOT) {
  const dir = path.join(root, 'voice-runtime', 'venv', 'Lib', 'site-packages', 'av.libs');
  return fs.existsSync(dir) ? dir : null;
}

function stageLicences({ win, root = ROOT, stage = STAGE } = {}) {
  const log = [];
  const problems = [];

  const sbom = require('./sbom');
  for (const s of sbom.stale()) problems.push(`${s.file} was written for a different lock file: run "node tools/sbom.js" first (the notices are made from it)`);

  const { build } = require('./gen-notices');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const result = build({ pkgVersion: pkg.version });
  const out = path.join(stage, 'licenses', 'THIRD_PARTY_NOTICES.txt');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, result.text);
  log.push(`notices: ${path.relative(root, out)} (${result.components.length} components)`);
  for (const c of result.gpl) problems.push(`GPL package would ship: ${c.group} ${c.name} ${c.version} (${c.licence})`);

  const overlay = path.join(stage, 'voice-runtime-overlay');
  fs.rmSync(overlay, { recursive: true, force: true });
  fs.mkdirSync(overlay, { recursive: true });
  const libs = win ? avLibs(root) : null;
  if (libs) {
    const { stubFor, isStub } = require('./pe-stub');
    const target = path.join(overlay, 'venv', 'Lib', 'site-packages', 'av.libs');
    fs.mkdirSync(target, { recursive: true });
    for (const name of fs.readdirSync(libs).filter((n) => /^libx26[45]-.*\.dll$/i.test(n))) {
      try {
        const real = path.join(libs, name);
        if (isStub(fs.readFileSync(real))) { problems.push(`${name} in voice-runtime is already a stand-in: rebuild the runtime (node tools/setup-runtimes.js voice)`); continue; }
        const bytes = stubFor(real);
        fs.writeFileSync(path.join(target, name), bytes);
        log.push(`stand-in: ${name} (${bytes.length} bytes, replaces the GPL encoder in the installer)`);
      } catch (err) {
        problems.push(`could not write a stand-in for ${name}: ${err.message}`);
      }
    }
  }
  return { log, problems, notices: out, overlay };
}

if (require.main === module) {
  const win = require('../electron/platform').current().os === 'windows';
  const r = stageLicences({ win });
  for (const line of r.log) console.log(line);
  for (const p of r.problems) console.error(p);
  process.exit(r.problems.length ? 1 : 0);
}

module.exports = { stageLicences, avLibs };
