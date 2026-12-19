'use strict';
// S05 / T-047, wave 2 integration: the engine's screen `check` events marked risk 'high' (a window that
// runs commands is in front of typing or keys; screen.py _check_focus) are written down beside the rule
// table, log-only in every mode (electron/services/safety/index.js observeScreenCheck, wired in
// voice-beta/screen.js). Nothing here changes what the hands do.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

require('./_ipc-electron-stub');
const safety = require('../../electron/services/safety');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

function withSafety(mode, fn) {
  const entries = [];
  safety.configure({ record: (kind, fields) => entries.push({ logKind: kind, ...fields }) });
  safety.setMode(mode);
  try { return fn(entries); } finally { safety.configure({}); }
}

const shellCheck = (extra = {}) => ({
  phase: 'check', step: 2, tool: 'type', check: 'focus', ok: true, reason: '',
  window_kind: 'terminal', exe: 'WindowsTerminal.exe', risk: 'high', ...extra,
});

test('a high-risk focus check that went ahead is written down: the table asks at least confirm', () => {
  withSafety('log', (entries) => {
    safety.observeScreenCheck(shellCheck());
    assert.equal(entries.length, 1);
    const e = entries[0];
    assert.equal(e.logKind, 'risky_action');
    assert.equal(e.area, 'safety_rules');
    assert.equal(e.point, 'screen_check');
    assert.equal(e.kinds, 'control_screen');
    assert.equal(e.today, 'allow');
    assert.equal(e.risk, 'high');
    assert.ok(['confirm', 'prove', 'deny'].includes(e.table), e.table);
    assert.equal(e.mode, 'log');
    assert.equal(e.applied, false);
    assert.equal(e.tool, 'type');
    // The program name and window kind never reach the log.
    assert.ok(!JSON.stringify(e).includes('WindowsTerminal'));
  });
});

test('enforce mode does not make the screen point refuse anything (log-only point)', () => {
  withSafety('enforce', (entries) => {
    safety.observeScreenCheck(shellCheck());
    assert.equal(entries.length, 1);
    assert.equal(entries[0].mode, 'log');
    assert.equal(entries[0].applied, false);
  });
});

test('ordinary checks, refusals the table agrees with, and junk write nothing and never throw', () => {
  withSafety('log', (entries) => {
    safety.observeScreenCheck(shellCheck({ risk: '' }));
    safety.observeScreenCheck({ phase: 'target', risk: 'high' });
    safety.observeScreenCheck(shellCheck({ ok: false }));   // refused today: stricter than the table, written as such
    const refusals = entries.length;
    assert.ok(refusals <= 1);
    if (refusals === 1) assert.equal(entries[0].today, 'deny');
    for (const junk of [null, undefined, 'x', 3, [], { phase: 'check', risk: 'high', tool: { toString: null } }]) {
      assert.doesNotThrow(() => safety.observeScreenCheck(junk));
    }
  });
});

test('screen.js hands the raw check to the table and the cleaned mark to the overlay', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-safety-screen-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  withSafety('log', (entries) => {
    const mgr = new VoiceBetaManager({ userDataDir: dir });
    const hud = [];
    mgr.setOverlay({ event: (ev) => hud.push(ev) });
    mgr._sendToWindow = () => {};
    mgr._onScreen({ phase: 'start', task: 'type', max_steps: 5 });
    mgr._onScreen(shellCheck());
    assert.equal(entries.filter((e) => e.point === 'screen_check').length, 1);
    const mark = hud.find((ev) => ev.event === 'screen_mark');
    assert.ok(mark);
    assert.equal(mark.risk, undefined);
    assert.equal(mark.exe, undefined);
  });
});
