'use strict';
// Loaded by tools/check-native.js inside Electron (ELECTRON_RUN_AS_NODE=1).
for (const name of ['better-sqlite3', '@jitsi/robotjs']) {
  try {
    const mod = require(name);
    if (name === 'better-sqlite3') new mod(':memory:').prepare('select 1').get();
    console.log('[native] ok', name);
  } catch (err) {
    console.log('[native] FAILED', name, String(err.message).split('\n')[0]);
    process.exitCode = 1;
  }
}
