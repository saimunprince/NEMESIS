'use strict';
// SA-01 (security audit 9 Dec 2026): high-risk channels that nothing calls must not be on the page's allowlist.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'preload.js'), 'utf8');
const allowed = new Set([...src.matchAll(/^\s+'([a-zA-Z0-9:_-]+)',\r?$/gm)].map((m) => m[1]));
const NEVER = ['system-exec-command', 'system-cancel-command', 'system-fs-op', 'kill-process', 'http-fetch', 'keyboard-press', 'keyboard-type', 'desktop-mouse-move', 'desktop-mouse-click', 'desktop-mouse-drag', 'desktop-mouse-toggle', 'desktop-scroll', 'desktop-open-application'];

test('the allowlist parse is not empty', () => {
  assert.ok(allowed.size > 100, `parsed ${allowed.size}`);
});

test('high-risk channels with no caller are not exposed to the page', () => {
  const present = NEVER.filter((ch) => allowed.has(ch));
  assert.deepStrictEqual(present, []);
});
