'use strict';
/**
 * The brain's program: Anthropic's Claude Code CLI, which the Claude Agent SDK in the voice engine
 * starts for every brain run (jarvis-voice/jarvis_voice/agent_sdk.py).
 *
 * Why it is not in the installer (docs/qa/LICENSE_AND_DISTRIBUTION_AUDIT.md, Y-2 / LIC-02): the SDK
 * wheel is MIT, but the CLI binary inside it (`claude_agent_sdk/_bundled/claude.exe`) is Anthropic's
 * proprietary program. Its own licence file (npm @anthropic-ai/claude-code 2.1.318, LICENSE.md)
 * reads, in full: "© Anthropic PBC. All rights reserved. Use is subject to the Legal Agreements
 * outlined here: https://code.claude.com/docs/en/legal-and-compliance." Nothing there grants a
 * right to redistribute it, so the installer leaves `_bundled/` out (electron-builder.yml) and the
 * app fetches the same program from its official source, on the user's yes, into the data folder:
 *
 *   npm registry, package @anthropic-ai/claude-code-<os>-<cpu> at CLI_VERSION (the native binary
 *   package the official @anthropic-ai/claude-code wrapper installs), checked against the sha512
 *   integrity pinned below (the value the registry publishes and signs for that version).
 *
 * Where the engine finds it: voice-beta-manager puts the folder first on the engine's PATH; the
 * SDK looks for its bundled copy, then `claude` on PATH, then the official installer's place
 * (~/.local/bin/claude[.exe]). So a development tree (whose venv still has `_bundled/`) and a PC
 * where the user installed Claude Code themselves keep working with no download.
 *
 * CLI_VERSION must be the version the SDK in jarvis-voice/requirements.lock.txt bundles
 * (claude_agent_sdk/_cli_version.py); tests/node/addons.test.js compares them when the runtime is
 * on the machine. On an SDK upgrade, change CLI_VERSION and INTEGRITY together.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

const CLI_VERSION = '2.1.318';
const PACKAGE = '@anthropic-ai/claude-code';
const LICENCE_TEXT = '© Anthropic PBC. All rights reserved. Use is subject to the Legal Agreements outlined here: https://code.claude.com/docs/en/legal-and-compliance.';
const TERMS_URL = 'https://code.claude.com/docs/en/legal-and-compliance';
const ALLOW_HOSTS = ['registry.npmjs.org'];

/** sha512 integrity of each native package at CLI_VERSION (registry.npmjs.org, read 23 Dec 2026). */
const INTEGRITY = Object.freeze({
  'win32-x64': 'sha512-g/fa2hqcU/+Qd3NMaY/8i+AoX6HQt3zBcj+V/Ot9icr5TN4PmOmuy6YhVNFLHb2IniLIrBA+gZFqonUe0aYLxg==',
  'win32-arm64': 'sha512-+yn6RI0BeeiG+xbX8OkxSgRAiKIJZhO1foPNG8wUfjIPYaaxYsm8GL3TV7KyuBgGrjPYR1+pFzXaHY2bLsF37g==',
  'darwin-arm64': 'sha512-EBKlipLmKY+ZEY+yNft2NegA6Uz34ZMjkzYxUaLF37qitojBJbIcF71F6JwFRlpIPXmiWchftLa9XONg3KBaxQ==',
  'darwin-x64': 'sha512-fockeRy3+Yrr3PxRtGW2XRPWcShjRxIhUJDWi9Xi4svB8h+JUDn7JijHzy1vgUILOE5uIvgfMadN2siEFlt/Ug==',
  'linux-x64': 'sha512-GX+7CUng2R5f7SsA2w0LaXlH2f62fRCFD/Z2SUexoeH3B0KfulKQt5DtY9NeD2Yp3VEBz6/k/xWSbGPUi6NV2A==',
  'linux-arm64': 'sha512-FUVVH3aQbLEChjv5wQLdFbpBC7bclVIdVYO5hDzJthDyf2OQtdubIP5QqLPgEScQb3CVIAFg2IPJ5nihJa8Ndw==',
});
/** Unpacked size of the binary, for the consent text (MB, rounded up). */
const SIZE_MB = Object.freeze({ 'win32-x64': 343, 'win32-arm64': 326, 'darwin-arm64': 320, 'darwin-x64': 335, 'linux-x64': 338, 'linux-arm64': 338 });

/** npm's name for this system ("win32-x64"), or '' when Anthropic ships no native package for it. */
function platformKey(desc) {
  const osPart = { windows: 'win32', macos: 'darwin', linux: 'linux' }[desc.os];
  const cpu = desc.arch === 'x64' || desc.arch === 'arm64' ? desc.arch : '';
  const key = osPart && cpu ? `${osPart}-${cpu}` : '';
  return INTEGRITY[key] ? key : '';
}

function binaryName(desc) { return desc.os === 'windows' ? 'claude.exe' : 'claude'; }

function tarballUrl(key, version = CLI_VERSION) {
  return `https://registry.npmjs.org/${PACKAGE}-${key}/-/claude-code-${key}-${version}.tgz`;
}

function installRoot(userDataDir) { return path.join(userDataDir, 'addons', 'brain-cli'); }
function installDir(userDataDir) { return path.join(installRoot(userDataDir), CLI_VERSION); }

/** The downloaded program, or null. */
function downloaded(userDataDir, desc) {
  const file = path.join(installDir(userDataDir), binaryName(desc));
  try { return fs.statSync(file).size > 1024 * 1024 ? file : null; } catch { return null; }
}

/**
 * Where the SDK would find a CLI without our download (null = nowhere): its bundled copy
 * (development trees), then `claude` on PATH, then the official installer's place.
 * Mirrors claude_agent_sdk SubprocessCLITransport._find_cli for the cases that matter here.
 */
function systemCli({ desc, env = process.env, home = os.homedir(), sdkDirs = [] } = {}) {
  const name = binaryName(desc);
  for (const dir of sdkDirs) {
    const f = path.join(dir, '_bundled', name);
    if (fs.existsSync(f)) return { where: 'bundled', file: f };
  }
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path');
  for (const dir of String((pathKey && env[pathKey]) || '').split(path.delimiter)) {
    if (!dir) continue;
    const f = path.join(dir, name);
    try { if (fs.statSync(f).isFile()) return { where: 'path', file: f }; } catch { /* next */ }
  }
  const local = path.join(home, '.local', 'bin', name);
  if (fs.existsSync(local)) return { where: 'installed', file: local };
  return null;
}

module.exports = {
  CLI_VERSION, PACKAGE, LICENCE_TEXT, TERMS_URL, ALLOW_HOSTS, INTEGRITY, SIZE_MB,
  platformKey, binaryName, tarballUrl, installRoot, installDir, downloaded, systemCli,
};
