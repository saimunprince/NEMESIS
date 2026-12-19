'use strict';
/**
 * Linux, development copy: adds Jarvis to the desktop's app launcher.
 *
 *   node tools/install-linux-desktop.js            write ~/.local/share/applications/jarvis.desktop
 *   node tools/install-linux-desktop.js --remove   take it away again
 *
 * Without this file a dev run shows up in the dock and in Alt+Tab as "electron" with a generic
 * icon: the desktop finds an app's name and icon through a .desktop file whose name matches the
 * window's app id (main.js sets that id to "jarvis"). A packaged build brings its own entry.
 * Nothing outside the user's own folder is touched and no root rights are needed.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

/** A value for an Exec line: quoted, with the characters the Desktop Entry spec asks to escape. */
function execQuote(value) {
  return `"${String(value).replace(/(["\\`$])/g, '\\$1')}"`;
}

function desktopEntry({ electron, appDir, icon }) {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Jarvis',
    'GenericName=Voice Assistant',
    'Comment=Jarvis desktop assistant',
    `Exec=${execQuote(electron)} ${execQuote(appDir)} %U`,
    `Path=${appDir}`,
    `Icon=${icon}`,
    'Terminal=false',
    'Categories=Utility;',
    'StartupWMClass=jarvis',
    'StartupNotify=true',
    '',
  ].join('\n');
}

function targetFile(env = process.env, home = os.homedir()) {
  return path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'applications', 'jarvis.desktop');
}

function main(argv) {
  if (require('../electron/platform').current().os !== 'linux') { console.error('This is for Linux.'); return 1; }
  const file = targetFile();
  if (argv.includes('--remove')) {
    fs.rmSync(file, { force: true });
    console.log('removed', file);
  } else {
    let electron;
    try { electron = require('electron'); } catch { console.error('electron is not installed: run "pnpm install" first'); return 1; }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, desktopEntry({ electron, appDir: ROOT, icon: path.join(ROOT, 'build', 'icon.png') }), { mode: 0o644 });
    console.log('wrote', file);
  }
  // Tell the desktop its app list changed (harmless if the tool is not there).
  spawnSync('update-desktop-database', [path.dirname(file)], { stdio: 'ignore' });
  return 0;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { desktopEntry, execQuote, targetFile };
