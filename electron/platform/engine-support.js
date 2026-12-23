'use strict';
// Whether this system's version can run the bundled voice engine. The app itself runs on macOS 13
// (Electron 45's minimum; electron-builder.yml mac.minimumSystemVersion), but the voice runtime's
// onnxruntime and av wheels for Apple Silicon are tagged macOS 14 (MACOS_SUPPORT.md section 2,
// blocker 3), so on macOS 13 the engine is refused with that sentence instead of failing on import.
// Never run on a Mac.

const os = require('os');
const { current } = require('./index');

/** Darwin kernel major → macOS major (Darwin 22 = macOS 13, 23 = 14, 24 = 15, 25 = 26). */
function macosMajor(release) {
  const darwin = Number.parseInt(String(release || ''), 10);
  if (!Number.isFinite(darwin) || darwin < 20) return null;
  return darwin >= 25 ? darwin + 1 : darwin - 9;
}

const MIN_MACOS_FOR_VOICE = 14;

/**
 * null when the voice engine may run here, else the reason it cannot.
 * @param {{ desc?: { os: string }, release?: string }} [o] release = os.release() (the Darwin version on a Mac)
 */
function voiceEngineBlock({ desc = current(), release = os.release() } = {}) {
  if (desc.os !== 'macos') return null;
  const major = macosMajor(release);
  if (major === null || major >= MIN_MACOS_FOR_VOICE) return null;
  return `The voice engine needs macOS ${MIN_MACOS_FOR_VOICE} Sonoma or newer (its onnxruntime and av packages are built for macOS ${MIN_MACOS_FOR_VOICE} and later); this Mac runs macOS ${major}.`;
}

module.exports = { voiceEngineBlock, macosMajor, MIN_MACOS_FOR_VOICE };
