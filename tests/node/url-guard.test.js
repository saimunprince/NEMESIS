'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { isAppUrl } = require('../../electron/services/url-guard');

const server = 'http://127.0.0.1:47821';

test('own pages count', () => {
  assert.equal(isAppUrl(`${server}/index.html`, server), true);
  assert.equal(isAppUrl(`${server}/index.html?mode=info#x`, server), true);
  assert.equal(isAppUrl('about:blank', server), true);
  assert.equal(isAppUrl(`blob:${server}/0f6c1a2e-1111-2222-3333-444455556666`, server), true);
});

test('userinfo trick is refused (the reported bypass)', () => {
  assert.equal(isAppUrl('http://127.0.0.1:47821@evil.com/', server), false);
  assert.equal(isAppUrl('http://127.0.0.1:47821@evil.com', server), false);
  assert.equal(isAppUrl('http://user:pass@127.0.0.1:47821/', server), false);
});

test('other origins are refused', () => {
  assert.equal(isAppUrl('http://127.0.0.1:47822/index.html', server), false);
  assert.equal(isAppUrl('http://127.0.0.1.evil.com:47821/', server), false);
  assert.equal(isAppUrl('https://127.0.0.1:47821/', server), false);
  assert.equal(isAppUrl('http://localhost:47821/', server), false);
  assert.equal(isAppUrl('https://evil.com/', server), false);
  assert.equal(isAppUrl('data:text/html,<script>1</script>', server), false);
  assert.equal(isAppUrl('blob:https://evil.com/uuid', server), false);
  assert.equal(isAppUrl('about:srcdoc', server), false);
  assert.equal(isAppUrl('file:///C:/Windows/win.ini', server), false);
  assert.equal(isAppUrl('javascript:alert(1)', server), false);
  assert.equal(isAppUrl('', server), false);
  assert.equal(isAppUrl('not a url', server), false);
});

test('before the page server is up, only loopback http counts', () => {
  assert.equal(isAppUrl('http://127.0.0.1:5000/', ''), true);
  assert.equal(isAppUrl('http://localhost:5000/', ''), true);
  assert.equal(isAppUrl('http://evil.com/', ''), false);
  assert.equal(isAppUrl('http://127.0.0.1:5000@evil.com/', ''), false);
});
