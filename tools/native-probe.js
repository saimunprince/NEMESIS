'use strict';
// Loaded by tools/check-native.js inside Electron (ELECTRON_RUN_AS_NODE=1).
for (const name of ['better-sqlite3', '@jitsi/robotjs', 'serialport']) {
  try {
    const mod = require(name);
    if (name === 'better-sqlite3') new mod(':memory:').prepare('select 1').get();
    // Boards on USB (electron/services/boards): its N-API prebuild loads with the package; nothing is opened or listed here.
    if (name === 'serialport' && (typeof mod.SerialPort?.list !== 'function' || !mod.SerialPort.binding)) throw new Error('no native binding');
    console.log('[native] ok', name);
  } catch (err) {
    console.log('[native] FAILED', name, String(err.message).split('\n')[0]);
    process.exitCode = 1;
  }
}
