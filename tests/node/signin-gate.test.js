'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { smokeSkipsSignIn, statusForPage } = require('../../electron/services/signin-gate');

const OUT = { configured: true, signedIn: false, email: '', userId: '', phoneUrl: '' };

test('outside a smoke run the sign-in screen is never skipped, whatever the env says', () => {
  assert.equal(smokeSkipsSignIn({ smoke: false, env: { AXE_SMOKE_SKIP_SIGNIN: '1', AXE_SMOKE_SKIP_ONBOARDING: '1' } }), false);
  assert.equal(smokeSkipsSignIn({ smoke: 'true', env: { AXE_SMOKE_SKIP_SIGNIN: '1' } }), false);
  assert.equal(smokeSkipsSignIn(), false);
  assert.deepEqual(statusForPage(OUT, { smoke: false, env: { AXE_SMOKE_SKIP_SIGNIN: '1' } }), OUT);
});

test('smoke: AXE_SMOKE_SKIP_SIGNIN decides; unset, it follows AXE_SMOKE_SKIP_ONBOARDING', () => {
  assert.equal(smokeSkipsSignIn({ smoke: true, env: { AXE_SMOKE_SKIP_SIGNIN: '1' } }), true);
  assert.equal(smokeSkipsSignIn({ smoke: true, env: { AXE_SMOKE_SKIP_SIGNIN: '0', AXE_SMOKE_SKIP_ONBOARDING: '1' } }), false);
  assert.equal(smokeSkipsSignIn({ smoke: true, env: { AXE_SMOKE_SKIP_ONBOARDING: '1' } }), true);
  assert.equal(smokeSkipsSignIn({ smoke: true, env: {} }), false);
});

test('statusForPage adds smoke:true only, and leaves the account state as it is', () => {
  const out = statusForPage(OUT, { smoke: true, env: { AXE_SMOKE_SKIP_ONBOARDING: '1' } });
  assert.deepEqual(out, { ...OUT, smoke: true });
  assert.equal(out.signedIn, false);
  assert.notEqual(out, OUT, 'the service object is not changed');
  assert.equal(OUT.smoke, undefined);
  assert.equal(statusForPage(null, { smoke: true, env: { AXE_SMOKE_SKIP_SIGNIN: '1' } }), null);
});

test('background jobs wait while signed out, only when accounts exist in this build', () => {
  const { heldWhileSignedOut } = require('../../electron/services/signin-gate');
  assert.equal(heldWhileSignedOut({ configured: true, signedIn: false }), true);
  assert.equal(heldWhileSignedOut({ configured: true, signedIn: true }), false);
  assert.equal(heldWhileSignedOut({ configured: false, signedIn: false }), false);
  assert.equal(heldWhileSignedOut(null), false);
});

test('main.js holds routines, situation reminders, follow-ups and mail checks while signed out', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../../electron/main.js'), 'utf8');
  for (const anchor of ['createContextReminders({', "require('./main/ipc/proactive-handlers')", "require('./main/ipc/routines-handlers')", "require('./main/ipc/mail-calendar-handlers')"]) {
    const at = src.indexOf(anchor);
    assert.ok(at > 0, anchor);
    assert.match(src.slice(at, at + 900), /isLocked: heldOrLocked,/, anchor);
  }
});
