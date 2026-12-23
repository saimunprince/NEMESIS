'use strict';
// QA-SEC-07, menu part (23 Dec 2026): no Toggle DevTools / Reload in the menu of an installed build.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { menuTemplate, applyAppMenu, rolesIn, FORBIDDEN_ROLES } = require('../../electron/services/app-menu');

test('a development run keeps the default menu', () => {
  assert.equal(menuTemplate({ isPackaged: false, os: 'windows' }), null);
  assert.equal(applyAppMenu({ Menu: { setApplicationMenu: () => assert.fail('must not be set') }, isPackaged: false }), 'default');
});

test('an installed build on every OS has no DevTools or reload, and keeps copy / paste, zoom, full screen and close', () => {
  for (const os of ['windows', 'linux', 'macos', 'unknown']) {
    const roles = rolesIn(menuTemplate({ isPackaged: true, os, appName: 'Friday' }));
    for (const bad of FORBIDDEN_ROLES) assert.equal(roles.includes(bad), false, `${os}: ${bad}`);
    for (const kept of ['copy', 'paste', 'selectAll', 'undo', 'zoomIn', 'togglefullscreen', 'close', 'quit']) assert.ok(roles.includes(kept), `${os}: ${kept}`);
  }
  assert.equal(menuTemplate({ isPackaged: true, os: 'macos', appName: 'Friday' })[0].label, 'Friday');
});

test('the menu is set when packaged; a failure leaves no menu rather than the default one', () => {
  const set = [];
  const Menu = { buildFromTemplate: (t) => ({ t }), setApplicationMenu: (m) => set.push(m) };
  assert.equal(applyAppMenu({ Menu, isPackaged: true, os: 'windows' }), 'packaged');
  assert.ok(set[0] && Array.isArray(set[0].t));
  const set2 = [];
  const broken = { buildFromTemplate: () => { throw new Error('x'); }, setApplicationMenu: (m) => set2.push(m) };
  assert.equal(applyAppMenu({ Menu: broken, isPackaged: true, os: 'windows', log: { warn() {} } }), 'none');
  assert.deepEqual(set2, [null]);
});

test('main.js applies it at start with app.isPackaged', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../electron/main.js'), 'utf8');
  assert.match(src, /require\('\.\/services\/app-menu'\)\.applyAppMenu\(\{ Menu: require\('electron'\)\.Menu, isPackaged: app\.isPackaged/);
});
