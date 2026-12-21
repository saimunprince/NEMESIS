'use strict';
// Packaging per system (electron-builder.yml, packaging/arch): the Arch package lists agree with
// the one table (electron/platform/linux-packages.js), the Ubuntu targets are unchanged, the macOS
// targets exist for both CPUs and signing reads only environment variables. These tests read the
// configuration; no package was built (docs/CROSS_PLATFORM_TESTING.md section 10).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const ROOT = path.join(__dirname, '..', '..');
const { NEEDS, archDepends, archOptdepends } = require('../../electron/platform/linux-packages');

const builder = yaml.load(fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8'));
const pkgbuildText = fs.readFileSync(path.join(ROOT, 'packaging', 'arch', 'PKGBUILD'), 'utf8');
const pkgJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

/** A bash array from the PKGBUILD: name=( 'a' 'b: c' ). */
function bashArray(name) {
  // Quoted items may hold ")" (an optdepends text); only an unquoted ")" ends the array.
  const m = new RegExp(`^${name}=\\(((?:'[^']*'|[^')])*)\\)`, 'm').exec(pkgbuildText);
  assert.ok(m, `${name}=() in PKGBUILD`);
  return [...m[1].matchAll(/'([^']*)'/g)].map((x) => x[1]);
}
function bashVar(name) {
  const m = new RegExp(`^${name}=(.*)$`, 'm').exec(pkgbuildText);
  return m ? m[1].trim().replace(/^'|'$/g, '') : '';
}

test('Ubuntu targets are unchanged: tar.gz and deb, x64, the same deb dependencies', () => {
  assert.deepEqual(builder.linux.target, [{ target: 'tar.gz', arch: ['x64'] }, { target: 'deb', arch: ['x64'] }]);
  assert.deepEqual(builder.deb.depends, ['libgtk-3-0', 'libnotify4', 'libnss3', 'libxss1', 'libxtst6', 'xdg-utils', 'libatspi2.0-0', 'libuuid1', 'libsecret-1-0', 'python3', 'python3-gi', 'gir1.2-atspi-2.0', 'libgbm1', 'libasound2t64 | libasound2', 'bubblewrap', 'socat']);
  const known = new Set(NEEDS.flatMap((n) => n.debian));
  // "a | b": either package is enough (Ubuntu 24.04 renamed some libraries with a t64 suffix).
  for (const name of builder.deb.depends.flatMap((d) => d.split('|').map((x) => x.trim()))) assert.ok(known.has(name), `${name} is in linux-packages.js`);
  assert.deepEqual(builder.win.target, [{ target: 'nsis', arch: ['x64'] }]);
});

test('Arch: electron-builder pacman.depends and the PKGBUILD both come from linux-packages.js', () => {
  assert.deepEqual(builder.pacman.depends, archDepends());
  assert.deepEqual(bashArray('depends'), archDepends());
  assert.deepEqual(bashArray('optdepends'), archOptdepends());
  for (const line of archOptdepends()) assert.ok(!line.includes("'"), 'an optdepends text needs no quote escaping');
});

test('Arch PKGBUILD: version follows package.json, LF only, nothing stripped, sandbox helper setuid, no root build', () => {
  assert.equal(bashVar('pkgver'), pkgJson.version);
  assert.equal(pkgbuildText.includes('\r'), false, 'makepkg reads it with bash: LF line endings only (PKG-11)');
  assert.match(fs.readFileSync(path.join(ROOT, 'packaging', 'arch', '.gitattributes'), 'utf8'), /eol=lf/);
  assert.deepEqual(bashArray('options'), ['!strip', '!debug']);
  assert.match(pkgbuildText, /chmod 4755 "\$\{pkgdir\}\/opt\/Jarvis\/chrome-sandbox"/);
  assert.match(pkgbuildText, /release\/linux-unpacked/);
  assert.doesNotMatch(pkgbuildText, /\bsudo\b|curl|wget|https?:\/\//, 'the package is made from local files only');
  assert.match(pkgbuildText, /not published/i);
});

// Repair R-02 (independent check, 19 Dec 2026): the two Arch routes made two packages ("jarvis" in
// /opt/Jarvis from electron-builder, "jarvis-desktop" in /opt/jarvis from makepkg) that both own
// /usr/bin/jarvis. They now make one.
test('Arch: both routes make the same package, jarvis-desktop in /opt/Jarvis', () => {
  assert.equal(builder.pacman.packageName, bashVar('pkgname'));
  assert.equal(bashVar('pkgname'), 'jarvis-desktop');
  // electron-builder's FpmTarget installs at /opt/${sanitizedProductName}; productName is Jarvis.
  assert.equal(builder.productName, 'Jarvis');
  assert.match(pkgbuildText, /install -dm755 "\$\{pkgdir\}\/opt\/Jarvis"/);
  assert.match(pkgbuildText, /ln -s \/opt\/Jarvis\/jarvis "\$\{pkgdir\}\/usr\/bin\/jarvis"/);
  assert.doesNotMatch(pkgbuildText, /\/opt\/jarvis\b/, 'no second install folder');
  const diag = require('../../tools/linux-diagnostics');
  assert.equal(diag.ARCH_PACKAGES[0], bashVar('pkgname'), 'the diagnostics ask for the name the package has');
  assert.equal(diag.ARCH_HELPERS[0], '/opt/Jarvis/chrome-sandbox');
});

test('Arch desktop entry matches the packaged window class', () => {
  const entry = fs.readFileSync(path.join(ROOT, 'packaging', 'arch', 'jarvis.desktop'), 'utf8');
  assert.match(entry, /^StartupWMClass=Jarvis$/m, 'packaged X11 class is Jarvis (LINUX_SUPPORT.md section 10)');
  assert.match(entry, /^Exec=\/usr\/bin\/jarvis %U$/m);
  assert.match(entry, /^Icon=jarvis$/m);
});

test('macOS: dmg and zip for arm64 and x64, hardened runtime, usage strings for every prompt', () => {
  const targets = builder.mac.target.map((t) => `${t.target}:${t.arch.join(',')}`);
  assert.deepEqual(targets, ['dmg:arm64,x64', 'zip:arm64,x64']);
  assert.equal(builder.mac.hardenedRuntime, true);
  // Repair R-03: the bundled voice runtime has only macOS 14 wheels on Apple Silicon (av, onnxruntime).
  assert.equal(builder.mac.minimumSystemVersion, '14.0');
  for (const k of ['NSMicrophoneUsageDescription', 'NSCameraUsageDescription', 'NSAppleEventsUsageDescription', 'NSAudioCaptureUsageDescription']) {
    assert.ok(String(builder.mac.extendInfo[k] || '').length > 20, k);
  }
});

test('macOS signing and notarisation: settings only, every credential from the environment', () => {
  assert.equal(builder.mac.notarize, true);
  const forbidden = ['identity', 'provisioningProfile', 'appleId', 'appleIdPassword', 'teamId', 'cscLink', 'cscKeyPassword', 'password'];
  for (const k of forbidden) assert.ok(!(k in builder.mac), `mac.${k} must not be in the repository`);
  const raw = fs.readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf8');
  for (const env of ['CSC_LINK', 'CSC_KEY_PASSWORD', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID', 'APPLE_API_KEY']) {
    assert.match(raw, new RegExp(`#.*\\b${env}\\b`), `${env} is named in a comment, as an environment variable`);
    assert.doesNotMatch(raw, new RegExp(`^\\s*${env}\\s*[:=]`, 'm'), `${env} is never given a value`);
  }
});

test('macOS entitlements: the plist exists, library validation stays on', () => {
  for (const key of ['entitlements', 'entitlementsInherit']) {
    const file = path.join(ROOT, builder.mac[key]);
    const text = fs.readFileSync(file, 'utf8');
    assert.match(text, /^<\?xml version="1\.0"/);
    assert.equal((text.match(/<key>/g) || []).length, (text.match(/<true\/>/g) || []).length, 'every key has a value');
    assert.doesNotMatch(text, /disable-library-validation/, 'every Mach-O is signed instead (PKG-12)');
    for (const k of ['com.apple.security.cs.allow-jit', 'com.apple.security.device.audio-input', 'com.apple.security.device.camera', 'com.apple.security.automation.apple-events']) {
      assert.ok(text.includes(`<key>${k}</key>`), k);
    }
  }
});

test('the package scripts: dist:arch builds the pacman target, dist:mac the mac targets, diag:linux exists', () => {
  assert.match(pkgJson.scripts['dist:arch'], /build-linux\.js --linux pacman/);
  assert.match(pkgJson.scripts['dist:mac'], /^node tools\/build-mac\.js --check && .*&& node tools\/build-mac\.js$/);
  assert.doesNotMatch(pkgJson.scripts['dist:mac'], /electron-builder --mac/, 'a bare --mac builds both CPUs');
  assert.equal(pkgJson.scripts['diag:linux'], 'node tools/linux-diagnostics.js');
  assert.match(pkgJson.scripts['dist:linux'], /build-linux\.js --linux$/, 'the Ubuntu build is unchanged');
});

// Repair R-01 (independent check, 19 Dec 2026): `electron-builder --mac` built both CPUs from one
// Mac, putting this Mac's Python runtimes and native modules into the other CPU's package.
const { builderArgs } = require('../../tools/build-mac');
const { describe: describePc } = require('../../electron/platform');

test('dist:mac builds only this Mac\'s CPU, and refuses the other one', () => {
  const arm = describePc({ platform: 'darwin', arch: 'arm64', env: {} });
  const intel = describePc({ platform: 'darwin', arch: 'x64', env: {} });
  assert.deepEqual(builderArgs(arm).args, ['--mac', 'dmg:arm64', 'zip:arm64', '--config', 'electron-builder.yml']);
  assert.deepEqual(builderArgs(intel).args, ['--mac', 'dmg:x64', 'zip:x64', '--config', 'electron-builder.yml']);
  assert.deepEqual(builderArgs(arm, ['--arm64', '--publish', 'never']).args.slice(3), ['--config', 'electron-builder.yml', '--publish', 'never'], 'the same CPU flag is dropped, the rest passed on');
  for (const flag of ['--x64', '--universal']) assert.match(builderArgs(arm, [flag]).error, /Mac of that CPU/, flag);
  assert.match(builderArgs(intel, ['--arm64']).error, /Mac of that CPU/);
  assert.match(builderArgs(arm, ['dmg:x64']).error, /set by this script/);
  assert.match(builderArgs(describePc({ platform: 'linux', arch: 'x64', env: {} })).error, /on a Mac only/);
  assert.match(builderArgs(describePc({ platform: 'win32', arch: 'x64', env: {} })).error, /on a Mac only/);
  assert.match(builderArgs(describePc({ platform: 'darwin', arch: 'ia32', env: {} })).error, /only arm64 and x64/);
});

test('electron-builder 26.18.0 itself: named targets build one CPU, a bare --arm64 still builds both', () => {
  // Runs electron-builder's own CLI parsing and target selection with this repository's mac.target;
  // nothing is built. If an upgrade changes this, the reason for tools/build-mac.js is to be checked again.
  const eb = path.dirname(require.resolve('electron-builder/package.json'));
  const abl = path.dirname(require.resolve('app-builder-lib/package.json', { paths: [eb] }));
  const { normalizeOptions } = require(path.join(eb, 'out', 'builder.js'));
  const { computeArchToTargetNamesMap } = require(path.join(abl, 'out', 'targets', 'targetFactory.js'));
  const { Platform, Arch } = require(abl);
  const archsFor = (cli) => {
    const raw = normalizeOptions(cli).targets.get(Platform.MAC);
    const map = computeArchToTargetNamesMap(raw, { platformSpecificBuildOptions: { target: builder.mac.target } }, Platform.MAC);
    return [...map.keys()].map((a) => Arch[a]).sort();
  };
  assert.deepEqual(archsFor({ mac: [], arm64: true }), ['arm64', 'x64'], 'why a bare arch flag is not enough');
  const arm = builderArgs(describePc({ platform: 'darwin', arch: 'arm64', env: {} })).args;
  assert.deepEqual(archsFor({ mac: arm.slice(1, 3) }), ['arm64']);
  const intel = builderArgs(describePc({ platform: 'darwin', arch: 'x64', env: {} })).args;
  assert.deepEqual(archsFor({ mac: intel.slice(1, 3) }), ['x64']);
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
