'use strict';
// Clean-room black-box tests for electron/services/awareness-focus-watch.js (docs/cleanroom/services-a.md, section 9).
const test = require('node:test');
const assert = require('node:assert/strict');
const { FOCUS_WATCH_PS1 } = require('../../electron/services/awareness-focus-watch');

test('one PowerShell script string with the two parameters the manager passes', () => {
  assert.equal(typeof FOCUS_WATCH_PS1, 'string');
  assert.match(FOCUS_WATCH_PS1, /^param\(\[int\]\$ParentPid = 0, \[int\]\$IntervalMs = 2000\)/);
  assert.ok(FOCUS_WATCH_PS1.includes('Add-Type'));
});

test('the script holds no backslash, backtick or dollar-brace (template-literal safety)', () => {
  assert.ok(!FOCUS_WATCH_PS1.includes('\\'));
  assert.ok(!FOCUS_WATCH_PS1.includes('`'));
  assert.ok(!FOCUS_WATCH_PS1.includes('${'));
});

test('the line it writes names the five fields the manager reads', () => {
  for (const key of ['app', 'title', 'pid', 'mic', 'display']) assert.ok(FOCUS_WATCH_PS1.includes(`"${key}"`) || FOCUS_WATCH_PS1.includes(`Str("${key}"`) || FOCUS_WATCH_PS1.includes(`+ "${key}" +`), key);
  assert.ok(FOCUS_WATCH_PS1.includes('CapabilityAccessManager'));
  assert.ok(FOCUS_WATCH_PS1.includes('LastUsedTimeStop'));
});
