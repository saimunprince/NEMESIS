'use strict';
// The cockpit's side cards stand turned: a press has to reach the button that is seen under it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path');

test('a place on the screen leads back to the point of a turned card that is drawn there', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-math-')); const mod = path.join(dir, 'math.mjs');
  fs.writeFileSync(mod, require('node:module').stripTypeScriptTypes(fs.readFileSync(path.join(__dirname, '../../src/cockpit/page/src/engine/math.ts'), 'utf8')));
  try {
    const { mul, rotX, rotY, translation, seenAt } = await import(require('node:url').pathToFileURL(mod).href); const eye = 1900; const cx = 1012; const cy = 540;
    const m = mul(translation(-220, -94, 0), rotX(-0.15), rotY(0.28), translation(1750, 182, -12));
    for (const [x, y] of [[0, 0], [22, 22], [418, 24], [110, 155], [440, 188]]) {
      const at = (i) => x * m[i] + y * m[4 + i] + m[12 + i]; const k = eye / (eye + at(2)); const seen = [cx + (at(0) - cx) * k, cy + (at(1) - cy) * k];
      const back = seenAt(m, seen[0], seen[1], cx, cy, eye); assert.ok(Math.hypot(back.x - x, back.y - y) < 0.05, `${x},${y}`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
