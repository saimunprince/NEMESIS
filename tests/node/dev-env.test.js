'use strict';
// E-26 (docs/SECURITY_REVIEW_ELECTRON.md): `.env` and env-var provider keys only in development.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { loadDevDotenv, envKeyFallback } = require('../../electron/services/dev-env');

test('loadDevDotenv: loads only when the app is not packaged', () => {
  let loads = 0;
  const load = () => { loads += 1; };
  assert.strictEqual(loadDevDotenv({ isPackaged: true, load }), false);
  assert.strictEqual(loadDevDotenv({ load }), false); // unknown counts as packaged
  assert.strictEqual(loads, 0);
  assert.strictEqual(loadDevDotenv({ isPackaged: false, load }), true);
  assert.strictEqual(loads, 1);
  // dotenv missing or broken: never fatal.
  assert.strictEqual(loadDevDotenv({ isPackaged: false, load: () => { throw new Error('no dotenv'); } }), false);
});

test('envKeyFallback: env keys are ignored in a packaged build', () => {
  const env = { GEMINI_API_KEY: '  AIza-from-env  ' };
  assert.strictEqual(envKeyFallback('GEMINI_API_KEY', { isPackaged: true, env }), '');
  assert.strictEqual(envKeyFallback('GEMINI_API_KEY', { env }), '');
  assert.strictEqual(envKeyFallback('GEMINI_API_KEY', { isPackaged: false, env }), 'AIza-from-env');
  assert.strictEqual(envKeyFallback('OPENAI_API_KEY', { isPackaged: false, env }), '');
  assert.strictEqual(envKeyFallback('', { isPackaged: false, env }), '');
});

test('main.js: no unconditional dotenv load, and readKeyValue uses the packaged-aware fallback', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  assert.doesNotMatch(src, /require\('dotenv'\)/);
  assert.match(src, /devEnv\.loadDevDotenv\(\{ isPackaged: app\.isPackaged \}\)/);
  const body = src.slice(src.indexOf('function readKeyValue'), src.indexOf('const keys = {'));
  assert.match(body, /devEnv\.envKeyFallback\(envName, \{ isPackaged: app\.isPackaged \}\)/);
  assert.doesNotMatch(body, /process\.env/);
});
