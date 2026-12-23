'use strict';
// Clean-room black-box tests for electron/services/login-result-page.js (docs/cleanroom/services-a.md, section 4).
const test = require('node:test');
const assert = require('node:assert/strict');
const { loginResultPage, escapeHtml } = require('../../electron/services/login-result-page');

test('escapeHtml: the five HTML characters, everything else untouched', () => {
  assert.equal(escapeHtml(`<a href="x">Tom & 'Jerry'</a>`), '&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;Jerry&#39;&lt;/a&gt;');
  assert.equal(escapeHtml(5), '5');
  assert.equal(escapeHtml('naïve ü'), 'naïve ü');
});

test('ok: title, heading, the email (escaped), no button without a nonce', () => {
  const html = loginResultPage({ kind: 'ok', email: 'a<b>@x.com' });
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /<title>Signed in · Jarvis<\/title>/);
  assert.match(html, /<h1>You're signed in<\/h1>/);
  assert.ok(html.includes('a&lt;b&gt;@x.com'));
  assert.ok(!html.includes('a<b>@x.com'));
  assert.ok(!html.includes('id="back"'));
  assert.ok(!html.includes('<script'));
  assert.ok(html.includes('Go back to the Jarvis app. You can close this tab after that.'));
  assert.ok(loginResultPage({ kind: 'ok' }).includes('Your account is connected.'));
});

test('fail: its own title and heading, the message escaped, a default message', () => {
  const html = loginResultPage({ kind: 'fail', message: '<img src=x onerror=alert(1)>' });
  assert.match(html, /<title>Sign-in failed · Jarvis<\/title>/);
  assert.match(html, /<h1>Sign-in didn't work<\/h1>/);
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(!html.includes('<img src=x'));
  assert.ok(loginResultPage({ kind: 'fail' }).includes('Something went wrong.'));
});

test('done, and any unknown kind, show the finished page', () => {
  for (const kind of ['done', 'weird', undefined]) {
    const html = loginResultPage({ kind });
    assert.match(html, /<title>Jarvis<\/title>/);
    assert.match(html, /<h1>This page is finished<\/h1>/);
    assert.ok(html.includes('Go back to the Jarvis app to continue.'));
    assert.ok(html.includes('Go back to the Jarvis app. You can close this tab.'));
  }
});

test('with a nonce: the "Back to Jarvis app" button posts to /return with the nonce URL-encoded', () => {
  const html = loginResultPage({ kind: 'ok', email: 'a@x.com', nonce: 'a b/"c' });
  assert.ok(html.includes('id="back"'));
  assert.ok(html.includes('Back to Jarvis app'));
  assert.ok(html.includes("fetch('/return?n=' + \"a%20b%2F%22c\", { method: 'POST' })"));
  assert.ok(html.includes('Jarvis is open. You can close this tab now.'));
  assert.ok(html.includes('Please open the Jarvis app from your taskbar or Dock.'));
  assert.ok(html.includes('<p class="note" id="note">You can close this tab after that.</p>'));
});

test('the page loads nothing from the network (assets inline only)', () => {
  const html = loginResultPage({ kind: 'ok', nonce: 'n' });
  assert.ok(!/(src|href)=["']https?:/i.test(html));
  assert.ok(!/url\(\s*["']?https?:/i.test(html));
});
