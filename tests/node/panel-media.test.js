'use strict';
// Pictures in an info panel: which lines are pictures, which bytes are pictures, and the fetch
// (electron/services/panel-media.js), plus safe-fetch's `raw` option that it rides on.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const { fetchPanelImages, imageUrls, sniffImage, MAX_IMAGES } = require('../../electron/services/panel-media');
const { safeFetch, isPublicAddress } = require('../../electron/services/safe-fetch');

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(24, 1)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(24, 2)]);
const GIF = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.alloc(24, 3)]);
const WEBP = Buffer.concat([Buffer.from('RIFF', 'latin1'), Buffer.alloc(4), Buffer.from('WEBPVP8 ', 'latin1'), Buffer.alloc(16)]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const HTML = Buffer.from('<!doctype html><html><body>not a picture</body></html>');

test('imageUrls: only whole lines that are one https picture, each once, at most MAX_IMAGES', () => {
  const md = [
    '# News',
    '![Rocket on the pad](https://example.com/a.png)',
    '  ![](https://example.com/b.jpg)  ',
    'Text with ![inline](https://example.com/inline.png) is not a picture line',
    '![plain http](http://example.com/c.png)',
    '![local](file:///etc/passwd)',
    '![data](data:image/png;base64,AAAA)',
    '![again](https://example.com/a.png)',
    '[a link](https://example.com/d.png)',
  ].join('\n');
  assert.deepEqual(imageUrls(md), ['https://example.com/a.png', 'https://example.com/b.jpg']);
  assert.deepEqual(imageUrls(''), []);
  assert.deepEqual(imageUrls(undefined), []);

  const many = Array.from({ length: 20 }, (_, i) => `![${i}](https://example.com/${i}.png)`).join('\r\n');
  assert.equal(imageUrls(many).length, MAX_IMAGES);
  assert.equal(imageUrls(`![x](https://example.com/${'a'.repeat(2100)}.png)`).length, 0, 'an absurdly long address is skipped');
});

test('sniffImage: trusts the first bytes, never the name or the server', () => {
  assert.equal(sniffImage(PNG), 'image/png');
  assert.equal(sniffImage(JPEG), 'image/jpeg');
  assert.equal(sniffImage(GIF), 'image/gif');
  assert.equal(sniffImage(WEBP), 'image/webp');
  assert.equal(sniffImage(SVG), '');
  assert.equal(sniffImage(HTML), '');
  assert.equal(sniffImage(Buffer.alloc(4)), '');
  assert.equal(sniffImage('not a buffer'), '');
});

test('fetchPanelImages: data URIs for real pictures, empty for the rest, totals capped', async () => {
  const bodies = {
    'https://img.test/png': PNG,
    'https://img.test/jpg': JPEG,
    'https://img.test/svg': SVG,
    'https://img.test/html': HTML,
  };
  const asked = [];
  const fetch = async (req, opts) => {
    asked.push({ req, opts });
    if (req.url === 'https://img.test/throws') throw new Error('boom');
    if (req.url === 'https://img.test/404') return { error: 'Request failed with status code 404', status: 404 };
    return { success: true, status: 200, data: bodies[req.url] };
  };
  const md = ['png', 'jpg', 'svg', 'html', 'throws', '404'].map((n) => `![${n}](https://img.test/${n})`).join('\n');
  const out = await fetchPanelImages(md, { fetch });

  assert.equal(out['https://img.test/png'], `data:image/png;base64,${PNG.toString('base64')}`);
  assert.equal(out['https://img.test/jpg'], `data:image/jpeg;base64,${JPEG.toString('base64')}`);
  for (const n of ['svg', 'html', 'throws', '404']) assert.equal(out[`https://img.test/${n}`], '', n);

  // Every request goes through safe-fetch as a raw GET with a size and time cap.
  assert.equal(asked.length, 6);
  for (const { req, opts } of asked) {
    assert.equal(req.method, 'GET');
    assert.equal(opts.raw, true);
    assert.ok(opts.maxBytes > 0 && opts.timeoutMs > 0);
  }

  // The total cap: the second picture would go over, so it is left out.
  const capped = await fetchPanelImages('![a](https://img.test/png)\n![b](https://img.test/jpg)', { fetch, maxTotal: PNG.length + 4 });
  assert.notEqual(capped['https://img.test/png'], '');
  assert.equal(capped['https://img.test/jpg'], '');

  assert.deepEqual(await fetchPanelImages('no pictures here', { fetch }), {});
});

test('safe-fetch raw: the bytes as they came, not text or JSON', async (t) => {
  const server = http.createServer((req, res) => {
    if (req.url === '/pic') { res.writeHead(200, { 'content-type': 'image/png' }); res.end(PNG); return; }
    if (req.url === '/json') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"a":1}'); return; }
    res.writeHead(404); res.end('nope');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const base = `http://public.test:${server.address().port}`;
  const options = {
    allowHttp: true,
    timeoutMs: 2000,
    isAllowedAddress: (ip, host) => host === 'public.test' || isPublicAddress(ip),
    lookup: (host, _o, cb) => (host === 'public.test'
      ? cb(null, [{ address: '127.0.0.1', family: 4 }])
      : cb(Object.assign(new Error('not found'), { code: 'ENOTFOUND' }))),
  };

  const pic = await safeFetch({ url: `${base}/pic` }, { ...options, raw: true });
  assert.equal(pic.success, true);
  assert.ok(Buffer.isBuffer(pic.data));
  assert.ok(pic.data.equals(PNG));

  const json = await safeFetch({ url: `${base}/json` }, options);
  assert.deepEqual(json.data, { a: 1 }, 'without raw the body is parsed as before');

  // The panel fetch end to end through the real safe-fetch (policy and all).
  const out = await fetchPanelImages(`![p](https://public.test/pic)`, {
    fetch: (req, opts) => safeFetch({ ...req, url: `${base}/pic` }, { ...options, ...opts }),
  });
  assert.equal(out['https://public.test/pic'], `data:image/png;base64,${PNG.toString('base64')}`);

  // Without the test override the same server is a local address and is refused.
  const strict = await safeFetch({ url: `${base}/pic` }, { ...options, raw: true, isAllowedAddress: (ip) => isPublicAddress(ip) });
  assert.equal(strict.code, 'address_refused');
});

test('main.js: the info panel shows at once, then gets its pictures, only if it is still the same panel', () => {
  const main = fs.readFileSync(path.join(__dirname, '../../electron/main.js'), 'utf8');
  const at = main.indexOf("'open-info-panel'");
  assert.ok(at > 0);
  const handler = main.slice(at, at + 4000);
  assert.match(handler, /delete entry\.data\.media/, 'a panel never keeps pictures from older text');
  assert.match(handler, /fetchPanelImages\(/);
  assert.match(handler, /entry\.data !== shown/, 'a stale fetch must not overwrite a newer panel');
  assert.match(handler, /isDestroyed\(\)/);
});
