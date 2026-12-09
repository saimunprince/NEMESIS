'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkPage, cleanUrl, readableText, diffSummary, hashOf } = require('../../electron/services/page-watch');

const page = (body, title = 'Shop') => `<!doctype html><html><head><title>${title}</title><style>.x{}</style><script>var a=1</script></head><body><nav>Home | About</nav><main><h1>Item</h1><p>Price: 100 Tk</p><p>Updated 5 minutes ago</p>${body}</main><footer>(c) 2026</footer></body></html>`;
const fake = (reply) => async (req, opts) => { fake.last = { req, opts }; return typeof reply === 'function' ? reply(req) : reply; };
const html = (text) => ({ success: true, status: 200, data: text, headers: { 'content-type': 'text/html; charset=utf-8' } });

test('cleanUrl: http(s) only, no credentials', () => {
  assert.equal(cleanUrl('https://example.com/a#x'), 'https://example.com/a');
  assert.equal(cleanUrl('http://example.com'), 'http://example.com/');
  assert.equal(cleanUrl('ftp://example.com'), null);
  assert.equal(cleanUrl('javascript:alert(1)'), null);
  assert.equal(cleanUrl('https://u:p@example.com'), null);
  assert.equal(cleanUrl(''), null);
});

test('readableText keeps the main text, drops scripts, nav and footer', () => {
  const text = readableText(page('<p>In stock &amp; ready</p>'));
  assert.match(text, /Price: 100 Tk/);
  assert.match(text, /In stock & ready/);
  assert.doesNotMatch(text, /var a=1|Home \| About|\(c\) 2026/);
});

test('readableText survives unclosed tags quickly', () => {
  const evil = '<script>'.repeat(20000) + 'x';
  const t0 = Date.now();
  readableText(evil);
  assert.ok(Date.now() - t0 < 1000);
});

test('a "x minutes ago" line is not a change; a price is', () => {
  assert.equal(hashOf('Price 100\nUpdated 5 minutes ago'), hashOf('Price 100\nUpdated 7 minutes ago'));
  assert.notEqual(hashOf('Price 100'), hashOf('Price 90'));
  const d = diffSummary('Price 100\nIn stock', 'Price 90\nIn stock');
  assert.equal(d.added, 1);
  assert.equal(d.removed, 1);
  assert.match(d.text, /New or changed: Price 90/);
  assert.match(d.text, /Gone: Price 100/);
});

test('checkPage: first look, same, changed', async () => {
  const first = await checkPage('https://shop.example.com/item', null, { fetchImpl: fake(html(page(''))) });
  assert.equal(first.ok, true);
  assert.equal(first.first, true);
  assert.equal(first.title, 'Shop');
  assert.equal(fake.last.opts.allowHttp, true);
  assert.ok(fake.last.opts.maxBytes <= 2 * 1024 * 1024);
  assert.ok(fake.last.opts.timeoutMs <= 20000);
  const same = await checkPage('https://shop.example.com/item', first, { fetchImpl: fake(html(page('').replace('5 minutes', '9 minutes'))) });
  assert.equal(same.changed, false);
  const changed = await checkPage('https://shop.example.com/item', first, { fetchImpl: fake(html(page('<p>Now 20% off</p>'))) });
  assert.equal(changed.changed, true);
  assert.match(changed.summary, /Now 20% off/);
});

test('checkPage refuses sign-in pages, files and bad addresses', async () => {
  const login = await checkPage('https://x.example.com', null, { fetchImpl: fake(html('<form><input type="password" name="p"></form>')) });
  assert.equal(login.code, 'sign_in');
  const denied = await checkPage('https://x.example.com', null, { fetchImpl: fake({ error: 'Request failed with status code 401', status: 401 }) });
  assert.equal(denied.code, 'sign_in');
  const pdf = await checkPage('https://x.example.com/a.pdf', null, { fetchImpl: fake({ success: true, status: 200, data: '%PDF', headers: { 'content-type': 'application/pdf' } }) });
  assert.equal(pdf.code, 'not_a_page');
  const priv = await checkPage('https://x.example.com', null, { fetchImpl: fake({ error: 'Address not allowed', code: 'private_address' }) });
  assert.equal(priv.code, 'private_address');
  assert.equal((await checkPage('file:///etc/passwd')).code, 'bad_url');
  const empty = await checkPage('https://x.example.com', null, { fetchImpl: fake(html('<html><body><script>app()</script></body></html>')) });
  assert.equal(empty.code, 'no_text');
});
