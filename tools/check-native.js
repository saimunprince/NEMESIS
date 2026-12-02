'use strict';
/**
 * Native modules must load inside Electron (not plain Node). better-sqlite3 13 ships N-API
 * prebuilds and @jitsi/robotjs ships its own, so nothing is compiled here; this only checks
 * that both load under the installed Electron and says so clearly when one does not.
 */
const { spawnSync } = require('child_process');
const path = require('path');

let electron;
try { electron = require('electron'); } catch { console.log('[native] electron not installed yet, skipped'); process.exit(0); }
const probe = path.join(__dirname, 'native-probe.js');
const r = spawnSync(electron, [probe], { cwd: path.join(__dirname, '..'), env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8' });
process.stdout.write(r.stdout || '');
process.stderr.write(r.stderr || '');
process.exit(r.status || 0);
