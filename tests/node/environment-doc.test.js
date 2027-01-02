'use strict';
// Version 1: docs/ENVIRONMENT.md lists every JARVIS_* and AXE_* environment variable the code reads,
// and nothing else. A new name in the code needs a row there; a name that is gone loses its row.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const NAME = /\b(?:JARVIS|AXE)_[A-Z0-9_]+\b/g;

// Code that reads or sets the environment. Tests are left out: they set stand-in names of their own.
const PLACES = ['electron', 'src/renderer', 'src/cockpit', 'jarvis-voice/jarvis_voice', 'jarvis-voice/server.py', 'jarvis-computer',
  'tools', 'phone', 'wake_word_bg.py', 'package.json', '.github/workflows', 'packaging', 'electron-builder.yml'];
const SKIP_DIR = new Set(['node_modules', '__pycache__', 'tests', 'dist', '.venv', 'venv']);
const TEXT = /\.(js|cjs|mjs|ts|tsx|py|json|yml|yaml|ps1|sh|html|md)$/;

// Names with the same shape that are not environment variables.
const NOT_ENV = new Map([
  ['JARVIS_DATA_WHY', 'a refusal text in the engine\'s safety module'],
  ['JARVIS_GLOW', 'a table of the orb\'s look'],
  ['JARVIS_AWARENESS', 'the mark [JARVIS_AWARENESS] on an Awareness cue'],
  ['JARVIS_TOOLS', 'the {{JARVIS_TOOLS}} place in the engine\'s prompt'],
  ['JARVIS_ACTIVE_CHARACTER_ID', 'a localStorage key'],
  ['JARVIS_CHARACTERS_V1', 'a localStorage key'],
  ['JARVIS_PERSONA_V1', 'a localStorage key'],
  ['JARVIS_WORKSPACE_PLAN', 'a document name in comments'],
  ['JARVIS_WORKSPACE_AUDIT', 'a document name in comments'],
  ['JARVIS_VOICE_X', 'a comment: the variable for X is JARVIS_VOICE_X'],
  ['JARVIS_VOICE_', 'the prefix the four timer names below are built from'],
]);
// Built from a prefix and a table in electron/services/voice-beta/shared.js (TUNABLE).
const BUILT = ['JARVIS_VOICE_START_TIMEOUT_MS', 'JARVIS_VOICE_KEEP_WARM_MS', 'JARVIS_VOICE_WORK_KEEP_WARM_MS', 'JARVIS_VOICE_WORK_CLOUD_TTL_MS'];

function files(abs, out = []) {
  let st;
  try { st = fs.statSync(abs); } catch { return out; }
  if (st.isDirectory()) {
    if (SKIP_DIR.has(path.basename(abs))) return out;
    for (const name of fs.readdirSync(abs)) files(path.join(abs, name), out);
  } else if (TEXT.test(abs) && !/\.test\.(js|ts|tsx)$/.test(abs)) out.push(abs);
  return out;
}

function namesInCode() {
  const found = new Set(BUILT);
  for (const place of PLACES) {
    for (const file of files(path.join(ROOT, place))) {
      for (const name of fs.readFileSync(file, 'utf8').match(NAME) || []) if (!NOT_ENV.has(name)) found.add(name);
    }
  }
  return found;
}

const doc = fs.readFileSync(path.join(ROOT, 'docs', 'ENVIRONMENT.md'), 'utf8');
const inDoc = new Set(doc.match(NAME) || []);

test('every environment variable the code reads has a row in docs/ENVIRONMENT.md', () => {
  const missing = [...namesInCode()].filter((n) => !inDoc.has(n)).sort();
  assert.deepEqual(missing, [], 'add these to docs/ENVIRONMENT.md (or to NOT_ENV here, with the reason, when they are not environment variables)');
});

test('docs/ENVIRONMENT.md lists no name the code does not read', () => {
  const code = namesInCode();
  const stale = [...inDoc].filter((n) => !code.has(n)).sort();
  assert.deepEqual(stale, []);
});

test('the four timer names are still built the way the page says', () => {
  const shared = fs.readFileSync(path.join(ROOT, 'electron', 'services', 'voice-beta', 'shared.js'), 'utf8');
  assert.match(shared, /\[\['START_TIMEOUT_MS', 5\], \['KEEP_WARM_MS', 2\], \['WORK_KEEP_WARM_MS', 10\], \['WORK_CLOUD_TTL_MS', 5\]\]/);
  assert.match(shared, /num\(`JARVIS_VOICE_\$\{name\}`, minutes \* MINUTE\)/);
});

test('the smoke switches and the local email are read in a development build only', () => {
  const main = require('./_main-source').mainSource();
  assert.match(main, /const SMOKE = !app\.isPackaged && process\.env\.AXE_SMOKE === '1';/);
  assert.match(main, /!app\.isPackaged && process\.env\.AXE_LOCAL_EMAIL/);
  // Every other AXE_SMOKE_* read in main sits behind SMOKE (or in a file that asks for a development build itself).
  for (const line of main.split('\n')) {
    if (!/process\.env\.AXE_SMOKE_[A-Z_]+/.test(line) || /^\s*(\/\/|\*)/.test(line)) continue;
    assert.ok(/\bSMOKE\b/.test(line) || /AXE_SMOKE_(MS|VOICE|TASK|USER|STEPS|SEED)\b/.test(line), line.trim().slice(0, 140));
  }
});
