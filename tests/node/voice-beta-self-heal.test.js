'use strict';
// VoiceBetaManager self-healing: an engine that dies is restarted with backoff and recorded in
// Status → Problems; a crash loop that is given up is recorded too; the engine's "screen sharing was
// stopped" (linux_hands.py, event screen_share) becomes one Problems entry and one notice.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const problemsMod = require('../../electron/services/problems');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-self-heal-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const problems = problemsMod.createProblems({ dir });
  problemsMod.setCurrent(problems);
  t.after(() => problemsMod.setCurrent(null));
  const mgr = new VoiceBetaManager({ userDataDir: dir });
  t.after(() => { mgr._supervisor.stop(); mgr._cancelIdleStop(); });
  const warn = t.mock.method(console, 'warn', () => {});
  void warn;
  return { mgr, problems };
}

test('an engine that dies is restarted with backoff and the restart is in Problems', (t) => {
  const { mgr, problems } = setup(t);
  let restarts = 0;
  mgr._restartEngine = async () => { restarts += 1; };
  mgr._supervisor.started();
  const decision = mgr._engineDied(1);
  assert.equal(decision.action, 'restart');
  assert.equal(decision.delayMs, 1000, 'the first restart waits 1 s');
  const items = problems.items();
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, 'failed');
  assert.equal(items[0].source, 'engine');
  assert.match(items[0].title, /stopped unexpectedly and is being restarted/);
  assert.match(items[0].why, /ended on its own/);
  assert.equal(restarts, 0, 'not at once: after the backoff');
});

test('a crash loop that is given up is in Problems as well', (t) => {
  const { mgr, problems } = setup(t);
  mgr._restartEngine = async () => {};
  mgr._supervisor.started();
  let decision;
  for (let i = 0; i < 5; i += 1) decision = mgr._engineDied(1);
  assert.equal(decision.action, 'give_up');
  const titles = problems.items().map((p) => p.title);
  assert.ok(titles.some((title) => /kept stopping, so it was not restarted again/.test(title)), titles.join(' | '));
});

test('screen sharing stopped: one Problems entry and one notice with the reason', (t) => {
  const { mgr, problems } = setup(t);
  const notices = [];
  mgr.onNotice = (notice) => notices.push(notice);
  const message = { event: 'screen_share', state: 'stopped', reason: 'revoked', message: 'Screen sharing was stopped. To let Jarvis use the screen, ask again and allow it when the desktop asks.', detail: 'the user did not allow screen control' };
  mgr._onScreenShare(message);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].title, 'Screen sharing stopped');
  assert.match(notices[0].body, /allow it when the desktop asks/);
  const items = problems.items();
  assert.equal(items.length, 1);
  assert.equal(items[0].source, 'tool');
  assert.match(items[0].detail, /revoked/);
  assert.match(items[0].why, /screen sharing was stopped or not allowed/);
  // The same stop again soon after is the same entry, counted (the engine already sends it once per stop).
  mgr._onScreenShare(message);
  assert.equal(problems.items().length, 1);
  assert.equal(problems.items()[0].count, 2);
});
