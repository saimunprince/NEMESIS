'use strict';
/**
 * The preload allowlist is the contract. This script lists every allowlisted channel that has
 * no `ipcMain.handle`/`ipcMain.on` in electron/ (i.e. what main.js still owes) and every handler
 * that is NOT in the allowlist (dead or unreachable). Exit 1 when something is owed.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const preload = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
const allowed = new Set([...preload.matchAll(/^\s+'([a-zA-Z0-9:_-]+)',$/gm)].map((m) => m[1]));

const handled = new Set();
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.js') && e.name !== 'preload.js') {
      const src = fs.readFileSync(p, 'utf8');
      for (const m of src.matchAll(/ipcMain\.(?:handle|on)\(\s*['"`]([a-zA-Z0-9:_-]+)['"`]/g)) handled.add(m[1]);
      for (const m of src.matchAll(/(?<!protocol\.)\bhandle\(\s*['"]([a-zA-Z0-9:_-]+)['"]/g)) handled.add(m[1]);
      // jsonPair('load-x', 'save-x', …) registers both channels (electron/main.js).
      for (const m of src.matchAll(/\bjsonPair\(\s*['"]([a-zA-Z0-9:_-]+)['"]\s*,\s*['"]([a-zA-Z0-9:_-]+)['"]/g)) { handled.add(m[1]); handled.add(m[2]); }
    }
  }
})(path.join(ROOT, 'electron'));

// The cockpit window (services/cockpit-ui.js) has channels of its own on that one window; its bridge is cockpit-preload.js.
const cockpit = new Set([...fs.readFileSync(path.join(ROOT, 'electron', 'cockpit-preload.js'), 'utf8').matchAll(/ipcRenderer\.invoke\('(cockpit:[a-z-]+)'/g)].map((m) => m[1]));
for (const c of cockpit) { if (handled.has(c)) handled.delete(c); else { console.log(`OWED (cockpit-preload.js, no handler): ${c}`); process.exitCode = 1; } }

const owed = [...allowed].filter((c) => !handled.has(c)).sort();
const extra = [...handled].filter((c) => !allowed.has(c)).sort();
console.log(`allowlist ${allowed.size} · handled ${handled.size} · owed ${owed.length} · unreachable ${extra.length}`);
if (owed.length) console.log('\nOWED (allowlisted, no handler):\n  ' + owed.join('\n  '));
if (extra.length) console.log('\nUNREACHABLE (handler, not allowlisted):\n  ' + extra.join('\n  '));
process.exit(owed.length ? 1 : process.exitCode || 0);
