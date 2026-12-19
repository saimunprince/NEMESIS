#!/usr/bin/env node
'use strict';
/**
 * macOS packages (pnpm dist:mac): electron-builder for this Mac's CPU only.
 *
 * electron-builder.yml lists dmg and zip for arm64 and x64, and a plain `electron-builder --mac`
 * builds both. The Python runtimes (voice-runtime, computer-runtime, wake-runtime, python-runtime)
 * and the native .node modules are copied into the package as they are on disk (npmRebuild is
 * false), so the package for the other CPU would hold this Mac's binaries next to that CPU's
 * Electron and fail on start. This script names the targets with this CPU ("dmg:arm64 zip:arm64"):
 * a bare --arm64 / --x64 flag does not narrow the build, because electron-builder 26.18.0 keeps a
 * target's own `arch` list from the config when no target name is given on the command line
 * (app-builder-lib targetFactory.js computeArchToTargetNamesMap; checked by running it with the
 * repository's config, 19 Dec 2026, Windows, no package built).
 *
 * Build the other CPU's package on a Mac of that CPU. Node running under Rosetta reports x64:
 * use the Node of the CPU the runtimes were built for.
 *
 *   node tools/build-mac.js [more electron-builder arguments]
 */
const path = require('path');
const { spawnSync } = require('child_process');

const { describe } = require('../electron/platform');

const ROOT = path.join(__dirname, '..');
const MAC_ARCHS = Object.freeze(['arm64', 'x64']);
const ARCH_FLAGS = Object.freeze({ '--arm64': 'arm64', '--x64': 'x64', '--universal': 'universal', '--ia32': 'ia32', '--armv7l': 'armv7l' });

/**
 * The electron-builder arguments for this machine, or { error } when it cannot build here.
 * `desc` is the platform layer's describe(); `extra` are arguments given to the script.
 */
function builderArgs(desc, extra = []) {
  if (desc.os !== 'macos') return { error: 'pnpm dist:mac builds on a Mac only: the Python runtimes and native modules in the package are built on the machine that packs them.' };
  if (!MAC_ARCHS.includes(desc.arch)) return { error: `This Mac reports the CPU "${desc.arch}"; only ${MAC_ARCHS.join(' and ')} are packaged.` };
  const rest = [];
  for (const a of extra) {
    if (a in ARCH_FLAGS) {
      if (ARCH_FLAGS[a] !== desc.arch) return { error: `${a} asks for a ${ARCH_FLAGS[a]} package on a ${desc.arch} Mac. Build it on a Mac of that CPU: the runtimes and native modules cannot be copied across CPUs.` };
      continue; // the same CPU: already named in the targets below
    }
    if (a === '--mac' || a === '-m' || /^(dmg|zip)(:|$)/.test(a)) return { error: `${a}: the targets are set by this script (dmg and zip for ${desc.arch}).` };
    rest.push(a);
  }
  return { args: ['--mac', `dmg:${desc.arch}`, `zip:${desc.arch}`, '--config', 'electron-builder.yml', ...rest] };
}

function main(argv = process.argv.slice(2)) {
  // --check: only say whether this machine can build, before the slow UI build starts.
  const check = argv.includes('--check');
  const plan = builderArgs(describe(), argv.filter((a) => a !== '--check'));
  if (plan.error) {
    console.error(plan.error);
    return 1;
  }
  if (check) return 0;
  const builder = path.join(ROOT, 'node_modules', '.bin', 'electron-builder');
  const result = spawnSync(builder, plan.args, { cwd: ROOT, stdio: 'inherit' });
  return result.status === null ? 1 : result.status;
}

if (require.main === module) process.exit(main());

module.exports = { builderArgs, MAC_ARCHS };
