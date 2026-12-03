'use strict';
// Round 9 idle-cost helpers (dist/jv-home.js) and their bundle patch rules (tools/patch-bundle.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const H = require('../../dist/jv-home.js');
const { PERF } = require('../../tools/patch-bundle.js');

test('idleFrameMs: full rate on hover, 30 fps focused, 20 fps unfocused', () => {
  assert.strictEqual(H.idleFrameMs({ hovered: true, focused: false }), 0);
  assert.ok(Math.abs(H.idleFrameMs({ hovered: false, focused: true }) - 1000 / 30) < 1e-9);
  assert.strictEqual(H.idleFrameMs({ hovered: false, focused: false }), 50);
});

test('boxCovered: only when every probe point is under another layer', () => {
  const host = { contains: (n) => n === 'inside' };
  const rect = { left: 0, top: 0, width: 100, height: 100 };
  const other = { contains: () => false };
  assert.strictEqual(H.probePoints(rect).length, 5);
  assert.strictEqual(H.boxCovered(rect, host, () => other), true);
  assert.strictEqual(H.boxCovered(rect, host, () => other, () => false), false);
  let i = 0;
  assert.strictEqual(H.boxCovered(rect, host, () => (i++ === 2 ? 'inside' : other)), false);
  assert.strictEqual(H.boxCovered(rect, host, () => null), false);
  assert.strictEqual(H.boxCovered({ left: 0, top: 0, width: 0, height: 0 }, host, () => other), false);
});

test('layoutGate: full rate while the layout moves, else every 250 ms', () => {
  assert.deepStrictEqual(H.layoutGate(1000, 500, 990), { skip: false, at: 1000 });
  assert.deepStrictEqual(H.layoutGate(5000, 0, 4900), { skip: true, at: 4900 });
  assert.deepStrictEqual(H.layoutGate(5000, 0, 4700), { skip: false, at: 5000 });
});

test('bgPose follows the old keyframes', () => {
  assert.ok(Math.abs(H.easeInOut(0)) < 1e-6 && Math.abs(H.easeInOut(1) - 1) < 1e-6 && Math.abs(H.easeInOut(0.5) - 0.5) < 1e-6);
  const p0 = H.bgPose(0);
  [[p0.a1.x, 0], [p0.a1.s, 1], [p0.a2.s, 1.1], [p0.grid.x, 0]].forEach(([a, b]) => assert.ok(Math.abs(a - b) < 1e-6));
  const p46 = H.bgPose(46);
  assert.ok(Math.abs(p46.a1.x - 14) < 1e-6 && Math.abs(p46.a1.s - 1.15) < 1e-6);
  assert.ok(Math.abs(H.bgPose(92).a1.x) < 1e-6);
  assert.ok(Math.abs(H.bgPose(12).grid.x - 24) < 1e-9);
});

test('round 9 patch rules are applied once each and keep a fallback without jv-home', () => {
  const bundle = fs.readFileSync(path.join(__dirname, '../../dist/assets/index-jctDx1f9.js'), 'utf8');
  assert.strictEqual(PERF.length, 6);
  for (const rule of PERF) {
    assert.strictEqual(bundle.split(rule.done).length - 1, 1, rule.name);
    assert.ok(rule.replace.includes('globalThis.__jv'), rule.name);
  }
});
