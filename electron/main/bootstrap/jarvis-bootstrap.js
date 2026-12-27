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

const dataFolderFor = (app) => path.join(app.getPath('documents'), FOLDER_NAME);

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

module.exports = { ensureJarvisDirectories, dataFolderFor };
