'use strict';
/**
 * Development-only environment (docs/SECURITY_REVIEW_ELECTRON.md E-26).
 *
 * A `.env` file and provider keys in environment variables are a developer convenience. In a
 * packaged build they would let any `.env` in the working folder (or a variable set by another
 * program) change settings and supply API keys the user never saved, so both are ignored there.
 */

/** Loads `.env` from the working folder only when the app is not packaged. Returns true when loaded. */
function loadDevDotenv({ isPackaged, load = () => require('dotenv').config({ quiet: true }) } = {}) {
  if (isPackaged !== false) return false; // unknown counts as packaged
  try { load(); return true; } catch { return false; } // dotenv is optional
}

/** A provider key from an environment variable: development only, '' in a packaged build. */
function envKeyFallback(envName, { isPackaged, env = process.env } = {}) {
  if (isPackaged !== false || !envName) return '';
  return String(env[envName] || '').trim();
}

module.exports = { loadDevDotenv, envKeyFallback };
