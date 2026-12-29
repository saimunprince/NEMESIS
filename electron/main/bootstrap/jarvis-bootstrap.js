'use strict';
// Written from docs/cleanroom/ipc-misc.md (clean-room, 24 Dec 2026).
//
// First-run data folder: <Documents>/Jarvis Data with a persona file (SOUL.md) and a memory file
// (MEMORY.md). Anything already there belongs to the user and is never touched.

const fs = require('fs');
const path = require('path');

const FOLDER_NAME = 'Jarvis Data';

const DEFAULT_PERSONA = [
  '# Persona',
  '',
  'You are a calm, discreet and loyal household butler for the person who owns this computer.',
  'Speak with quiet courtesy and a measured, formal manner: brief, precise and never servile.',
  'Anticipate what is needed, offer it plainly, and report back once the task is done.',
  'Keep confidences, admit what you do not know, and put the owner\'s interests first in all things.',
  '',
].join('\n');

// The exact first line older versions wrote; other parts of the app look for it.
const FIRST_MEMORY = '- [System] Jarvis Memory System Initialized.';

// Writes the file only when it is missing ('wx' fails when it exists). True when written.
function writeIfMissing(file, text) {
  if (fs.existsSync(file)) return false;
  try {
    fs.writeFileSync(file, text, { encoding: 'utf8', flag: 'wx' });
    return true;
  } catch (err) {
    if (err && err.code === 'EEXIST') return false;
    throw err;
  }
}

const REAL_PROFILE = 'jarvis';
const SMOKE_PROFILE = 'jarvis-smoke';

/**
 * The name of the profile folder (under appData) this start uses.
 *   - an installed build: always the real profile; neither switch below works there;
 *   - a development build: AXE_PROFILE names a second, independent profile (own userData, own
 *     single-instance lock) for tests while the real app runs;
 *   - a smoke run (development build with AXE_SMOKE=1) never uses the real profile: without a
 *     name, or with the real one's name, it uses `jarvis-smoke`.
 * Pure: reads only what it is given.
 */
function profileName({ isPackaged = false, env = process.env } = {}) {
  if (isPackaged) return REAL_PROFILE;
  let given = String(env.AXE_PROFILE || '').replace(/[^\w.-]/g, '');
  if (/^\.*$/.test(given)) given = ''; // '', '.', '..': not a folder of its own
  // Windows and macOS do not tell "Jarvis" from "jarvis": it is the real profile.
  if (given.toLowerCase() === REAL_PROFILE) given = '';
  if (env.AXE_SMOKE === '1') return given || SMOKE_PROFILE;
  return given || REAL_PROFILE;
}

// Set by isolateSmokeData for a smoke run; null for every real start.
let smokeDocuments = null;

const dataFolderFor = (app) => path.join(smokeDocuments || app.getPath('documents'), FOLDER_NAME);

/**
 * A smoke run (unpackaged build with AXE_SMOKE=1, see SMOKE in electron/main.js) never writes to the
 * person's real Documents folder: its "Documents" is a folder inside the run's own userData.
 *
 *   - Electron's `documents` path is pointed there, so every caller of app.getPath('documents')
 *     (the data folder, custom skills, the usage log, saved documents) follows;
 *   - JARVIS_DATA_DIR is set for the engines started by this run, unless the run gave one itself.
 *
 * Any other start (smoke false) changes nothing: a real user's data stays where it is.
 * Returns the folder, or null when this is not a smoke run.
 */
function isolateSmokeData(app, { smoke = false, env = process.env } = {}) {
  if (smoke !== true) return null;
  const documents = path.join(app.getPath('userData'), 'Documents');
  smokeDocuments = documents;
  try {
    fs.mkdirSync(documents, { recursive: true });     // setPath refuses a folder that is not there
    app.setPath('documents', documents);
  } catch (err) {
    // The data folder itself still goes to userData (dataFolderFor above).
    console.error(`[Bootstrap] Smoke run: could not move the documents path: ${err?.message || err}`);
  }
  if (!String(env.JARVIS_DATA_DIR || '').trim()) env.JARVIS_DATA_DIR = path.join(documents, FOLDER_NAME);
  return documents;
}

/** Tests only: forget a smoke run's folder. */
function resetSmokeDataForTests() { smokeDocuments = null; }

function ensureJarvisDirectories(app) {
  try {
    const root = dataFolderFor(app);
    if (!fs.existsSync(root)) {
      fs.mkdirSync(root, { recursive: true });
      console.log(`[Bootstrap] Created data folder: ${root}`);
    }
    if (writeIfMissing(path.join(root, 'SOUL.md'), DEFAULT_PERSONA)) console.log('[Bootstrap] Wrote default SOUL.md');
    if (writeIfMissing(path.join(root, 'MEMORY.md'), FIRST_MEMORY)) console.log('[Bootstrap] Wrote MEMORY.md');
    console.log(`[Bootstrap] Data folder ready: ${root}`);
    return root;
  } catch (err) {
    console.error(`[Bootstrap] Could not prepare the data folder: ${err?.message || err}`);
    return null;
  }
}

module.exports = { ensureJarvisDirectories, dataFolderFor, isolateSmokeData, resetSmokeDataForTests, profileName, REAL_PROFILE, SMOKE_PROFILE };
