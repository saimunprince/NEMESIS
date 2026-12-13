'use strict';
// Path comparison rules of the file system the app runs on. Part of the platform layer, so callers
// compare paths through pathKey() and never ask which OS this is.

const { osName } = require('./index');

/**
 * Whether file names differ only by case are the same file. True on Windows. macOS volumes are
 * usually case-insensitive too, but the code has always compared them exactly; that is kept until
 * a real macOS run decides it (docs/MACOS_SUPPORT.md).
 */
function foldsCase(platform = process.platform) {
  return osName(platform) === 'windows';
}

/** The form of a path to compare with: lower case where the file system ignores case. */
function pathKey(p, platform = process.platform) {
  const text = String(p);
  return foldsCase(platform) ? text.toLowerCase() : text;
}

/**
 * Where a Python virtual environment keeps its interpreter, relative to the folder that holds the
 * environment: `<venv>/Scripts/python.exe` on Windows, `<venv>/bin/python` elsewhere.
 */
function venvPython(venvName = '.venv', platform = process.platform) {
  const sep = osName(platform) === 'windows' ? '\\' : '/';
  return osName(platform) === 'windows' ? [venvName, 'Scripts', 'python.exe'].join(sep) : [venvName, 'bin', 'python'].join(sep);
}

module.exports = { foldsCase, pathKey, venvPython };
