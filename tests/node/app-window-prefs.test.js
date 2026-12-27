'use strict';
// QA-SEC-07: every side window that loads the app's preload has DevTools only in a development run.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { appWebPreferences, devToolsAllowed, PRELOAD } = require('../../electron/services/app-window-prefs');

const ELECTRON = path.join(__dirname, '..', '..', 'electron');

function jsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (entry.name !== 'node_modules') out.push(...jsFiles(full)); } else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

test('DevTools follow the main window rule: only an unpackaged development run', () => {
  assert.equal(devToolsAllowed({ app: { isPackaged: true }, env: { NODE_ENV: 'development' } }), false);
  assert.equal(devToolsAllowed({ app: { isPackaged: false }, env: {} }), false);
  assert.equal(devToolsAllowed({ app: { isPackaged: false }, env: { NODE_ENV: 'development' } }), true);
  assert.equal(devToolsAllowed({ app: null, env: { NODE_ENV: 'development' } }), false, 'outside Electron: off');
  // Under node --test there is no Electron app object: off.
  assert.equal(appWebPreferences().devTools, false);
});

test('the safety settings cannot be weakened by a caller', () => {
  const prefs = appWebPreferences({ contextIsolation: false, nodeIntegration: true, sandbox: false, webviewTag: true, devTools: true, spellcheck: true, backgroundThrottling: false });
  assert.equal(prefs.contextIsolation, true);
  assert.equal(prefs.nodeIntegration, false);
  assert.equal(prefs.sandbox, true);
  assert.equal(prefs.webviewTag, false);
  assert.equal(prefs.devTools, false);
  assert.equal(prefs.spellcheck, true, 'window-specific settings are kept');
  assert.equal(prefs.backgroundThrottling, false);
  assert.equal(prefs.preload, PRELOAD);
  assert.equal(appWebPreferences({ preload: 'x.js' }).preload, 'x.js');
});

test('no window in electron/ loads the preload without the DevTools rule', () => {
  const offenders = [];
  for (const file of jsFiles(ELECTRON)) {
    const src = fs.readFileSync(file, 'utf8');
    // An inline webPreferences object that names a preload (the shared helper and main.js's
    // baseWebPreferences, which sets devTools: IS_DEV, are the two allowed ways).
    for (const m of src.matchAll(/webPreferences:\s*\{([^}]*)\}/g)) {
      if (/\bpreload\b/.test(m[1]) && !/devTools\s*:/.test(m[1])) offenders.push(path.relative(ELECTRON, file));
    }
  }
  assert.deepEqual(offenders, []);
  const main = fs.readFileSync(path.join(ELECTRON, 'main.js'), 'utf8');
  assert.match(/function baseWebPreferences[\s\S]*?\n\}/.exec(main)?.[0] || '', /appWebPreferences\(\{\}, \{ devTools: IS_DEV \}\)/);
});

test('the side windows named in QA-SEC-07 use the shared settings', () => {
  for (const name of ['cursor-ask.js', 'area-select.js', 'answer-cards.js', 'desktop-presence.js', 'gesture-control.js']) {
    const src = fs.readFileSync(path.join(ELECTRON, 'services', name), 'utf8');
    assert.match(src, /webPreferences: require\('\.\/app-window-prefs'\)\.appWebPreferences\(/, name);
  }
});
