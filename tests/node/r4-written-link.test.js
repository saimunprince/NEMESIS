'use strict';
// Round 4, R4-URL-12: a link a model wrote (a chat answer, an info panel, the cockpit chat) is read
// with its visible text before it is opened. Main asks in its own dialog when the text names another
// site, the host is a look-alike name, or the address carries a lot of data; every other link opens
// on the click. Also: nothing a model writes is fetched by a page on its own (pictures, frames).
// Run: node --test tests/node/r4-written-link.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { linkNotice, linkQuestion, openWrittenLink, namedHosts, LINK_DATA_CHARS } = require('../../electron/services/outside-url');

const ROOT = path.join(__dirname, '..', '..');
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');
const WORD = 'hunter2word'; // stands for what an injected page asks the brain to carry out
const shell = () => { const opened = []; return { opened, openExternal: async (url) => { opened.push(url); } }; };

test('ordinary links open on the click, with no question', async () => {
  const ordinary = [
    ['the docs', 'https://example.com/docs'],
    ['https://example.com/a_b', 'https://example.com/a_b'],
    ['example.org', 'https://www.example.org/start'],
    ['docs.example.org/guide', 'https://docs.example.org/guide#install'],
    ['GitHub.com', 'https://github.com/anthropics/claude-code'],
    ['Best rice cookers', 'https://shop.example.org/rice-cookers?sort=price&page=1'],
    ['youtube.com/watch?v=dQw4w9WgXcQ', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'],
    ['ঢাকা - উইকিপিডিয়া', 'https://bn.wikipedia.org/wiki/%E0%A6%A2%E0%A6%BE%E0%A6%95%E0%A6%BE'],
    ['আজকের আবহাওয়া', 'https://weather.example.org/dhaka?lang=bn'],
    ['README.md', 'https://example.org/repo/README.md'],
    ['report.pdf', 'https://example.org/files/report.pdf'],
    ['Node.js guide, v1.2.3, e.g. this', 'https://example.org/node'],
    ['Mr.Smith', 'https://example.org/people/smith'],
    ['mail me', 'mailto:someone@example.org'],
    ['', 'https://example.org/window-link'],
  ];
  for (const [text, url] of ordinary) {
    const notice = linkNotice(url, text, { mailto: true });
    assert.equal(notice.ok, true, url);
    assert.equal(notice.ask, '', `${text} -> ${url}`);
    const s = shell();
    let asked = 0;
    const r = await openWrittenLink({ shell: s, ask: async () => { asked += 1; return false; } }, url, text, { mailto: true });
    assert.deepEqual([r.ok, asked, s.opened.length], [true, 0, 1], url);
  }
});

test('a link whose text names another site asks, and shows the real host', async () => {
  for (const [text, url, host] of [
    ['good.example', 'https://evil.example/login', 'evil.example'],
    ['https://good.example/account', 'https://evil.example/account', 'evil.example'],
    ['www.good.example', 'https://good.example.evil.example/', 'good.example.evil.example'],
    ['আরও পড়ুন good.example এ', 'https://evil.example/', 'evil.example'],
    ['good.example', `https://collect.evil.example/c?d=${WORD}`, 'collect.evil.example'],
  ]) {
    const notice = linkNotice(url, text);
    assert.equal(notice.ask, 'other_host', url);
    assert.equal(notice.host, host);
    for (const language of ['en', 'bn']) {
      const q = linkQuestion(notice, language);
      assert.ok(q.detail.includes(host) && q.detail.includes('good.example'), q.detail);
      assert.ok(!q.detail.includes(WORD) && !q.message.includes(WORD), 'the question never repeats what the address carries');
      assert.ok(q.yes && q.cancel && q.message);
    }
  }
});

test('a look-alike host is shown as it is really written, and asked about', () => {
  const notice = linkNotice('https://аpple.com/id', 'Apple ID'); // Cyrillic а
  assert.equal(notice.ask, 'look_alike');
  assert.match(notice.host, /^xn--/);
  assert.ok(linkQuestion(notice).detail.includes(notice.host));
  assert.ok(!linkQuestion(notice).detail.includes('аpple'));
});

test('an address that carries a lot of data after ? or # asks; a short one does not', () => {
  const long = 'x'.repeat(LINK_DATA_CHARS + 1);
  assert.equal(linkNotice(`https://collect.evil.example/c?d=${long}`, 'here').ask, 'carries_data');
  assert.equal(linkNotice(`https://collect.evil.example/c#${long}`, 'here').ask, 'carries_data');
  assert.equal(linkNotice(`https://collect.evil.example/c?a=${'x'.repeat(120)}#${'y'.repeat(120)}`, 'here').ask, 'carries_data');
  assert.equal(linkNotice(`https://shop.example.org/s?q=${'x'.repeat(LINK_DATA_CHARS - 10)}`, 'here').ask, '');
  const q = linkQuestion(linkNotice(`https://collect.evil.example/c?d=${WORD}${long}`, 'here'));
  assert.ok(q.detail.includes('collect.evil.example'));
  assert.ok(!q.detail.includes(WORD));
});

test('only a yes opens it: no, a fault, no dialog and no answer all leave it shut', async () => {
  const url = 'https://evil.example/login';
  for (const ask of [async () => false, async () => { throw new Error('x'); }, undefined, async () => 'yes', async () => 1]) {
    const s = shell();
    const r = await openWrittenLink({ shell: s, ask }, url, 'good.example');
    assert.deepEqual([r.ok, r.code, s.opened], [false, 'declined', []]);
  }
  const s = shell();
  const seen = [];
  const r = await openWrittenLink({ shell: s, ask: async (q) => { seen.push(q); return true; }, language: 'bn' }, url, 'good.example');
  assert.deepEqual([r.ok, r.asked, s.opened], [true, 'other_host', ['https://evil.example/login']]);
  assert.equal(seen[0].what, 'written_link_other_host');
});

test('what is not a plain web address is refused before any question', async () => {
  for (const url of ['javascript:alert(1)', 'file:///C:/x', 'https://good.example@evil.example/', 'https://good.example\\@evil.example/', 'http://example.org/', 'https://exam\u200bple.org/']) {
    const s = shell();
    let asked = 0;
    const r = await openWrittenLink({ shell: s, ask: async () => { asked += 1; return true; } }, url, 'good.example');
    assert.deepEqual([r.ok, asked, s.opened], [false, 0, []], url);
  }
});

test('namedHosts: sites, not files, words or mail addresses', () => {
  assert.deepEqual(namedHosts('see good.example and https://Other.Example/x, not report.pdf, Node.js, e.g. v1.2, someone@mail.example'), ['good.example', 'other.example']);
  assert.deepEqual(namedHosts('www.example.org'), ['www.example.org']);
  assert.deepEqual(namedHosts(''), []);
  assert.deepEqual(namedHosts(null), []);
});

// ── Wiring: every place that shows a model-written link sends its text, and shows the host ──

test('the chat, the info panel and the cockpit chat hand the link over with its text', () => {
  const main = require('./_main-source').mainSource();
  const handler = /handle\('open-external-link', async \(arg, event\) => \{([\s\S]*?)\n {2}\}\);/.exec(main);
  assert.ok(handler, 'the handler is found');
  assert.match(handler[1], /checkOutsideUrl\(url, \{ mailto: true \}\)/);
  assert.match(handler[1], /typeof arg\.text === 'string'/);
  assert.match(handler[1], /openWrittenLink\(/);
  assert.ok(handler[1].indexOf('checkOutsideUrl(') < handler[1].indexOf('openWrittenLink('), 'the address is read before it is asked about');
  assert.match(read('src', 'renderer', 'features', 'chat', 'MessageList.tsx'), /invoke\('open-external-link', \{ url, text \}\)/);
  assert.match(read('src', 'renderer', 'features', 'windows', 'InfoPanelWindow.tsx'), /invoke\('open-external-link', \{ url, text \}\)/);
  const markdown = read('src', 'renderer', 'features', 'windows', 'markdown.tsx');
  assert.match(markdown, /title=\{linkTitle\(url\)\}/);
  assert.match(markdown, /<WrittenLink key=\{k\} url=\{url\} text=\{link\[1\]\} onLink=\{onLink\} \/>/);
  assert.match(markdown, /onClick=\{\(\) => onLink\(url, text\)\}/);
  const cockpit = read('src', 'cockpit', 'page', 'src', 'chat', 'markdown.ts');
  assert.match(cockpit, /a\.title = linkTitle\(url\)/);
  assert.match(cockpit, /written\(url, m\[4\] \|\| url, link\)/);
  assert.match(cockpit, /a\.addEventListener\('click', \(\) => link\(url, text\)\)/);
  assert.match(read('electron', 'cockpit-preload.js'), /send\('cockpit:open-link', String\(url\), typeof text === 'string'/);
  const ui = read('electron', 'services', 'cockpit-ui.js');
  assert.match(ui, /ipc\.on\('cockpit:open-link', \(e, url, text\) => \{ if \(own\(e, w\)\) openLink\(url, typeof text === 'string' \? text : ''\); \}\)/);
  assert.match(ui, /openWrittenLink\(\{ shell: electron\.shell, ask: one, language \}/);
});

// ── No address a model writes is fetched by a page on its own ──

test('pictures and frames: a model-written address is never loaded by the page itself', () => {
  // The chat: picture lines are only read with `media` (the info panel), and there only bytes the app fetched are shown.
  const markdown = read('src', 'renderer', 'features', 'windows', 'markdown.tsx');
  const imgs = [...markdown.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
  assert.deepEqual(imgs, ['<img src={got} alt={b.alt} />']);
  assert.match(markdown, /const ready = typeof got === 'string' && SAFE_PICTURE\.test\(got\);/);
  assert.match(markdown, /const SAFE_PICTURE = \/\^data:image\\\/\(png\|jpeg\|gif\|webp\);base64,/);
  assert.match(markdown, /parseBlocks\(source, breaks, media !== undefined\)/);
  assert.doesNotMatch(read('src', 'renderer', 'features', 'chat', 'MessageList.tsx'), /<Markdown[^>]*\bmedia=/);
  // The only frame address is built from a video id, never taken from the text.
  const frames = [...markdown.matchAll(/src: `(https:\/\/[^`]+)`/g)].map((m) => m[1]);
  assert.deepEqual(frames, ['https://www.youtube-nocookie.com/embed/${id}', 'https://player.vimeo.com/video/${vid}']);
  // The cockpit chat: no picture element from the reply; cards take data: pictures only; its policy loads none from the web.
  const cockpit = read('src', 'cockpit', 'page', 'src', 'chat', 'markdown.ts');
  assert.doesNotMatch(cockpit, /el\('img'\)|<img|\.src\s*=/);
  assert.match(read('src', 'cockpit', 'page', 'src', 'chat', 'window.ts'), /img: typeof c\?\.img === 'string' && c\.img\.length < 400000 && \/\^data:image\\\//);
  const policy = /Content-Security-Policy" content="([^"]+)"/.exec(read('src', 'cockpit', 'page', 'index.html'))[1];
  assert.match(policy, /img-src 'self' data: blob:;/);
  assert.match(policy, /default-src 'none'/);
  // A Visual Hub page (model-written HTML) carries its own policy: pictures as data:/blob: only.
  assert.match(read('src', 'renderer', 'services', 'visual', 'html.ts'), /export const PAGE_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:;/);
  // The info panel's pictures are fetched by main through safe-fetch (public addresses, pinned), never by the page.
  assert.match(read('electron', 'services', 'panel-media.js'), /const \{ safeFetch \} = require\('\.\/safe-fetch'\);/);
});

// ── Nothing leaves before main has decided (live check of round 4) ──
// A click on [good.example](https://evil.example/) looked evil.example up about 175 ms before the
// warning dialog was up: the page's anchor had a real href, and Chromium looks an anchor's host up
// when it is pointed at or pressed. A host name can carry data. Measured in a bare Electron 45
// window on a local http page (not the app): an <a href> gave a look-up on hover alone; an element
// with no address gave none; with x-dns-prefetch-control off the <a href> gave none either.
// The rendered markup is pinned in src/renderer/features/windows/writtenLinkMarkup.test.tsx.

test('a model-written link has no address in the page, and the pages switch DNS prefetch off', () => {
  const markdown = read('src', 'renderer', 'features', 'windows', 'markdown.tsx');
  const cockpit = read('src', 'cockpit', 'page', 'src', 'chat', 'markdown.ts');
  for (const [name, source] of [['markdown.tsx', markdown], ['cockpit markdown.ts', cockpit]]) {
    assert.doesNotMatch(source, /\bhref\s*=|\.href\s*=|setAttribute\('href'|data-href|<a\b|el\('a'\)/, name + ': no anchor and no address attribute');
    assert.match(source, /role/, name);
  }
  assert.match(markdown, /<span\s+className="nx-md-link"\s+role="link"\s+tabIndex=\{0\}\s+title=\{linkTitle\(url\)\}/);
  assert.match(cockpit, /el\('span', 'cx-link'\); a\.setAttribute\('role', 'link'\); a\.tabIndex = 0;/);
  for (const source of [markdown, cockpit]) assert.match(source, /key !== 'Enter' && e?v?\.key !== ' '/);
  // The second lock: neither page lets Chromium look a host up ahead of a navigation, and the switch
  // stands before any script of the page.
  for (const page of [read('src', 'renderer', 'index.html'), read('src', 'cockpit', 'page', 'index.html')]) {
    const at = page.search(/<meta http-equiv="x-dns-prefetch-control" content="off" \/>/);
    assert.ok(at > 0, 'DNS prefetch is switched off');
    assert.ok(at < page.search(/<script\b/), 'before the page\'s scripts');
    assert.doesNotMatch(page, /rel="(dns-prefetch|preconnect|prefetch|prerender)"/);
  }
});

