#!/usr/bin/env node
'use strict';
/**
 * macOS package (pnpm dist:mac): electron-builder on an Apple Silicon Mac, dmg for arm64.
 *
 * Apple Silicon only: three pinned voice packages have no Intel build (PY-05), so an Intel Mac is
 * refused with that reason. The target is named on the command line ("dmg:arm64"): a bare --arm64
 * flag does not narrow the build, because electron-builder 26.18.0 keeps a target's own `arch`
 * list from the config when no target name is given (app-builder-lib targetFactory.js
 * computeArchToTargetNamesMap). The Python runtimes (voice-runtime, computer-runtime, wake-runtime,
 * python-runtime) and the native .node modules are copied into the package as they are on disk
 * (npmRebuild is false), so they must have been built on this Mac. Node running under Rosetta
 * reports x64: use the arm64 Node.
 *
 * Signing (only from environment variables; nothing secret is in the repository):
 *   - CSC_LINK (+ CSC_KEY_PASSWORD) or CSC_NAME: a Developer ID build, hardened runtime and the
 *     entitlements of electron-builder.yml; notarised when the APPLE_* variables are there too,
 *     otherwise not notarised, and this script says so.
 *   - none of them: an UNSIGNED build. electron-builder is told to sign ad hoc (identity "-": an
 *     Apple Silicon Mac refuses to start a binary with no signature at all), without the hardened
 *     runtime (an ad-hoc signature has no team, so library validation would refuse the bundled
 *     Python's own libraries) and without notarisation; keychain auto-discovery is switched off
 *     so a certificate that happens to be in the keychain is not picked up silently. Such a
 *     package opens on the Mac that built it; elsewhere Gatekeeper blocks it until the quarantine
 *     is cleared. The script prints this before it starts.
 *
 *   node tools/build-mac.js [--check] [more electron-builder arguments]
 */
const path = require('path');
const { spawnSync } = require('child_process');

const { describe } = require('../electron/platform');

const ROOT = path.join(__dirname, '..');
const MAC_ARCHS = Object.freeze(['arm64']);
const ARCH_FLAGS = Object.freeze({ '--arm64': 'arm64', '--x64': 'x64', '--universal': 'universal', '--ia32': 'ia32', '--armv7l': 'armv7l' });

const has = (env, k) => typeof env[k] === 'string' && env[k].trim() !== '';

/**
 * How this build is signed, from the environment only.
 * @returns {{ signed: boolean, notarized: boolean, args: string[], env: object, notes: string[] }}
 */
function signingPlan(env = process.env) {
  const signed = has(env, 'CSC_LINK') || has(env, 'CSC_NAME');
  const notarizable = has(env, 'APPLE_KEYCHAIN_PROFILE')
    || (has(env, 'APPLE_ID') && has(env, 'APPLE_APP_SPECIFIC_PASSWORD') && has(env, 'APPLE_TEAM_ID'))
    || (has(env, 'APPLE_API_KEY') && has(env, 'APPLE_API_KEY_ID') && has(env, 'APPLE_API_ISSUER'));
  if (!signed) {
    return {
      signed: false,
      notarized: false,
      args: ['-c.mac.identity=-', '-c.mac.hardenedRuntime=false', '-c.mac.notarize=false'],
      env: { CSC_IDENTITY_AUTO_DISCOVERY: 'false' },
      notes: [
        'UNSIGNED build: no CSC_LINK or CSC_NAME is set.',
        'It is signed ad hoc (needed to start on Apple Silicon), without the hardened runtime, and not notarised.',
        'It opens on this Mac; on another Mac Gatekeeper blocks it until the quarantine is cleared. Not for release.',
      ],
    };
  }
  if (!notarizable) {
    return {
      signed: true,
      notarized: false,
      args: ['-c.mac.notarize=false'],
      env: {},
      notes: ['Signed with the Developer ID from the environment, NOT notarised: no APPLE_ID / APPLE_API_KEY / APPLE_KEYCHAIN_PROFILE credentials are set. Gatekeeper warns on other Macs.'],
    };
  }
  return { signed: true, notarized: true, args: [], env: {}, notes: ['Signed with the Developer ID from the environment and sent for notarisation.'] };
}

/**
 * The electron-builder arguments for this machine, or { error } when it cannot build here.
 * `desc` is the platform layer's describe(); `extra` are arguments given to the script.
 */
function builderArgs(desc, extra = []) {
  if (desc.os !== 'macos') return { error: 'pnpm dist:mac builds on a Mac only: the Python runtimes and native modules in the package are built on the machine that packs them.' };
  if (desc.arch === 'x64') return { error: 'This is an Intel Mac. Jarvis for macOS is built for Apple Silicon only: three pinned voice packages (cryptography, loudness, onnxruntime) have no Intel build (PY-05). If this is Node under Rosetta on an Apple Silicon Mac, use the arm64 Node.' };
  if (!MAC_ARCHS.includes(desc.arch)) return { error: `This Mac reports the CPU "${desc.arch}"; only ${MAC_ARCHS.join(' and ')} is packaged.` };
  const rest = [];
  for (const a of extra) {
    if (a in ARCH_FLAGS) {
      if (ARCH_FLAGS[a] !== desc.arch) return { error: `${a} asks for a ${ARCH_FLAGS[a]} package. Only Apple Silicon (arm64) is packaged, on an Apple Silicon Mac: the runtimes and native modules cannot be copied across CPUs.` };
      continue; // the same CPU: already named in the target below
    }
    if (a === '--mac' || a === '-m' || /^(dmg|zip|pkg|mas)(:|$)/.test(a)) return { error: `${a}: the target is set by this script (dmg for ${desc.arch}).` };
    rest.push(a);
  }
  return { args: ['--mac', `dmg:${desc.arch}`, '--config', 'electron-builder.yml', ...rest] };
}

function main(argv = process.argv.slice(2), env = process.env) {
  // --check: only say whether this machine can build, before the slow UI build starts.
  const check = argv.includes('--check');
  const plan = builderArgs(describe(), argv.filter((a) => a !== '--check'));
  if (plan.error) {
    console.error(plan.error);
    return 1;
  }
  const signing = signingPlan(env);
  for (const n of signing.notes) console.log(`[dist:mac] ${n}`);
  if (check) return 0;
  const builder = path.join(ROOT, 'node_modules', '.bin', 'electron-builder');
  const result = spawnSync(builder, [...plan.args, ...signing.args], { cwd: ROOT, stdio: 'inherit', env: { ...env, ...signing.env } });
  return result.status === null ? 1 : result.status;
}

if (require.main === module) process.exit(main());

module.exports = { builderArgs, signingPlan, MAC_ARCHS };
