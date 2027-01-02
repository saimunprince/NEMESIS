'use strict';
// Packaging per system (electron-builder.yml): the deb's package list agrees with the one table
// (electron/platform/linux-packages.js), the Ubuntu targets are unchanged. These tests read the
// configuration; no package was built (docs/CROSS_PLATFORM_TESTING.md section 10).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const ROOT = path.join(__dirname, '..', '..');
const { NEEDS } = require('../../electron/platform/linux-packages');

const builder = yaml.load(fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8'));
const pkgJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

test('Ubuntu targets are unchanged: tar.gz and deb, x64, the same deb dependencies', () => {
  assert.deepEqual(builder.linux.target, [{ target: 'tar.gz', arch: ['x64'] }, { target: 'deb', arch: ['x64'] }]);
  assert.deepEqual(builder.deb.depends, ['libgtk-3-0', 'libnotify4', 'libnss3', 'libxss1', 'libxtst6', 'xdg-utils', 'libatspi2.0-0', 'libuuid1', 'libsecret-1-0', 'python3', 'python3-gi', 'gir1.2-atspi-2.0', 'libgbm1', 'libasound2t64 | libasound2', 'bubblewrap', 'socat']);
  const known = new Set(NEEDS.flatMap((n) => n.debian));
  // "a | b": either package is enough (Ubuntu 24.04 renamed some libraries with a t64 suffix).
  for (const name of builder.deb.depends.flatMap((d) => d.split('|').map((x) => x.trim()))) assert.ok(known.has(name), `${name} is in linux-packages.js`);
  assert.deepEqual(builder.win.target, [{ target: 'nsis', arch: ['x64'] }]);
});

test('the package scripts: diag:linux exists, and Linux has the one build', () => {
  assert.equal(pkgJson.scripts['dist:arch'], undefined);
  assert.equal(pkgJson.scripts['diag:linux'], 'node tools/linux-diagnostics.js');
  assert.match(pkgJson.scripts['dist:linux'], /build-linux\.js --linux$/, 'the Ubuntu build is unchanged');
});


// electron-builder warned "desktopName is not set": without it GNOME may not link the running window
// to the installed .desktop entry. One name everywhere: package.json desktopName, the file name
// electron-builder installs (linux.syncDesktopName), app.setDesktopName in main.js, and the dev
// launcher; the wallpaper extension still finds the window by the "jarvis" app id.
test('Linux: desktopName, the installed .desktop name and the window app id agree', () => {
  assert.equal(pkgJson.desktopName, 'jarvis.desktop');
  assert.equal(builder.linux.syncDesktopName, true);
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  assert.match(main, /app\.setDesktopName\('jarvis\.desktop'\)/);
  const launcher = fs.readFileSync(path.join(ROOT, 'tools', 'install-linux-desktop.js'), 'utf8');
  assert.match(launcher, /'StartupWMClass=jarvis'/);
  const appId = pkgJson.desktopName.replace(/\.desktop$/, '');
  const ext = fs.readFileSync(path.join(ROOT, 'extensions', 'gnome-wallpaper', 'extension.js'), 'utf8');
  const hints = JSON.parse(/const APP_HINTS = (\[[^\]]*\]);/.exec(ext)[1].replace(/'/g, '"'));
  assert.ok(hints.some((h) => appId.toLowerCase().includes(h)), `wallpaper extension matches app id "${appId}"`);
});
