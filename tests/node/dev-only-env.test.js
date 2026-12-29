'use strict';
// Mission 3 (security): environment variables that change identity or test behaviour are read only in
// a development build (app.isPackaged false). Source checks: main.js runs only inside Electron.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const main = fs.readFileSync(path.join(__dirname, '../../electron/main.js'), 'utf8');

test('AXE_LOCAL_EMAIL is ignored in an installed build', () => {
  const line = main.split('\n').find((l) => l.includes('process.env.AXE_LOCAL_EMAIL'));
  assert.ok(line, 'still read somewhere');
  assert.match(line, /!app\.isPackaged && process\.env\.AXE_LOCAL_EMAIL/);
});

test('the smoke switch and the test profile need a development build', () => {
  assert.match(main, /const SMOKE = !app\.isPackaged && process\.env\.AXE_SMOKE === '1';/);
  // The profile name is decided in main/bootstrap/jarvis-bootstrap.js, which is told whether the build is installed.
  assert.match(main, /profileName\(\{ isPackaged: app\.isPackaged, env: process\.env \}\)/);
  const { profileName } = require('../../electron/main/bootstrap/jarvis-bootstrap');
  assert.equal(profileName({ isPackaged: true, env: { AXE_PROFILE: 'other', AXE_SMOKE: '1' } }), 'jarvis', 'an installed build never takes another profile');
  assert.equal(profileName({ isPackaged: false, env: { AXE_PROFILE: 'other' } }), 'other');
});
