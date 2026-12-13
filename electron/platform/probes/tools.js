'use strict';
// "Is this program on PATH?", without starting it. Pure over injected { env, exists, os }.

const path = require('path');
const fs = require('fs');

function which(name, { env = process.env, exists = fs.existsSync, os = 'linux' } = {}) {
  const raw = String(name || '').trim();
  if (!raw || /[\\/]/.test(raw)) return '';
  const sep = os === 'windows' ? ';' : ':';
  const exts = os === 'windows'
    ? ['', ...String(env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)]
    : [''];
  const join = os === 'windows' ? path.win32.join : path.posix.join;
  for (const dir of String(env.PATH || env.Path || '').split(sep)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = join(dir, raw + ext);
      try { if (exists(candidate)) return candidate; } catch { /* unreadable folder */ }
    }
  }
  return '';
}

module.exports = { which };
