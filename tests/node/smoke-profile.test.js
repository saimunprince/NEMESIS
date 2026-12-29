'use strict';
// Which profile folder a start uses (electron/main/bootstrap/jarvis-bootstrap.js profileName).
// A smoke run (AXE_SMOKE=1, development build) never uses the real profile "jarvis", also when no
// profile name was given.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { profileName, SMOKE_PROFILE } = require('../../electron/main/bootstrap/jarvis-bootstrap');

test('a normal start uses the real profile', () => {
  assert.equal(profileName({ isPackaged: false, env: {} }), 'jarvis');
  assert.equal(profileName({ isPackaged: true, env: {} }), 'jarvis');
});

test('an installed build ignores both switches', () => {
  assert.equal(profileName({ isPackaged: true, env: { AXE_SMOKE: '1', AXE_PROFILE: 'other' } }), 'jarvis');
});

test('a development start with a profile name uses it, cleaned', () => {
  assert.equal(profileName({ isPackaged: false, env: { AXE_PROFILE: 'jarvis-dev' } }), 'jarvis-dev');
  assert.equal(profileName({ isPackaged: false, env: { AXE_PROFILE: '../../x y' } }), '....xy');
  assert.equal(profileName({ isPackaged: false, env: { AXE_PROFILE: '///' } }), 'jarvis');
  assert.equal(profileName({ isPackaged: false, env: { AXE_PROFILE: '..' } }), 'jarvis', 'never the folder above');
  assert.equal(profileName({ isPackaged: false, env: { AXE_SMOKE: '1', AXE_PROFILE: '..' } }), 'jarvis-smoke');
  assert.equal(profileName({ isPackaged: false, env: { AXE_PROFILE: 'JARVIS' } }), 'jarvis', 'the same folder on Windows and macOS: treated as the real one');
});

test('a smoke run without a profile name uses the smoke profile, never the real one', () => {
  assert.equal(SMOKE_PROFILE, 'jarvis-smoke');
  assert.equal(profileName({ isPackaged: false, env: { AXE_SMOKE: '1' } }), 'jarvis-smoke');
  assert.equal(profileName({ isPackaged: false, env: { AXE_SMOKE: '1', AXE_PROFILE: '' } }), 'jarvis-smoke');
  assert.equal(profileName({ isPackaged: false, env: { AXE_SMOKE: '1', AXE_PROFILE: 'jarvis' } }), 'jarvis-smoke');
  assert.equal(profileName({ isPackaged: false, env: { AXE_SMOKE: '1', AXE_PROFILE: 'Jarvis' } }), 'jarvis-smoke');
  assert.equal(profileName({ isPackaged: false, env: { AXE_SMOKE: '1', AXE_PROFILE: '!!' } }), 'jarvis-smoke');
  assert.equal(profileName({ isPackaged: false, env: { AXE_SMOKE: '1', AXE_PROFILE: 'jarvis-smoke-2' } }), 'jarvis-smoke-2');
  assert.equal(profileName({ isPackaged: false, env: { AXE_SMOKE: '0' } }), 'jarvis', 'only AXE_SMOKE=1 is a smoke run');
});

test('main.js takes the profile name from that function', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  assert.match(main, /const USER_DATA_NAME = require\('\.\/main\/bootstrap\/jarvis-bootstrap'\)\.profileName\(\{ isPackaged: app\.isPackaged, env: process\.env \}\);/);
  assert.doesNotMatch(main, /process\.env\.AXE_PROFILE\) \|\| 'jarvis'/);
});
