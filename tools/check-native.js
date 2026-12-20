'use strict';
/**
 * Native modules must load inside Electron (not plain Node). better-sqlite3 13 ships N-API
 * prebuilds, @jitsi/robotjs ships its own and serialport (@serialport/bindings-cpp) ships N-API
 * prebuilds too, so nothing is compiled here (no electron-rebuild); this only checks that all
 * three load under the installed Electron and says so clearly when one does not.
 */
const { spawnSync } = require('child_process');
const path = require('path');

let electron;
try { electron = require('electron'); } catch { console.log('[native] electron not installed yet, skipped'); process.exit(0); }
const probe = path.join(__dirname, 'native-probe.js');
const r = spawnSync(electron, [probe], { cwd: path.join(__dirname, '..'), env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8' });
process.stdout.write(r.stdout || '');
process.stderr.write(r.stderr || '');
if (r.error) {
  console.error(`[native] could not run Electron to check the native modules: ${r.error.message}`);
  process.exit(1);
}
if (r.status === null) {
  console.error(`[native] Electron crashed while loading the native modules (signal ${r.signal || 'unknown'})`);
  process.exit(1);
}
process.exit(r.status);
