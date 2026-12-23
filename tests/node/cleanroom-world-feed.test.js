'use strict';
// Clean-room pilot (docs/cleanroom/pilot.md, section "world-feed"): black-box tests of the public
// API of electron/services/world-feed.js (createWorldFeed → get / open / onUpdate). Network is a
// fake fetch that answers like the GDELT DOC API; the clock and sleep are fakes.
// Run: node --test tests/node/cleanroom-world-feed.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createWorldFeed } = require('../../electron/services/world-feed');

const H = 3_600_000;
const NOW = Date.UTC(2026, 11, 23, 12, 0, 0);
const GDELT = 'https://api.gdeltproject.org/api/v2/doc/doc';

const seendate = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

function art(url, title, agoMs = H, extra = {}) {
  return { url, title, seendate: seendate(NOW - agoMs), language: 'English', sourcecountry: 'United Kingdom', ...extra };
}

function worldArticles(n = 10) {
  const outlets = ['https://www.reuters.com/world/', 'https://apnews.com/article/', 'https://www.bbc.co.uk/news/', 'https://www.aljazeera.com/news/'];
  return Array.from({ length: n }, (_, i) => art(`${outlets[i % outlets.length]}story-${i}`, `World headline number ${i} about events`, (i + 1) * 60_000));
}

function scienceArticles(n = 10) {
  const outlets = ['https://www.nasa.gov/news/', 'https://www.space.com/', 'https://www.nature.com/articles/', 'https://arstechnica.com/science/'];
  return Array.from({ length: n }, (_, i) => art(`${outlets[i % outlets.length]}sci-${i}`, `Science headline number ${i} about discovery`, (i + 1) * 90_000));
}

function response(status, body = '', hdrs = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  const lower = Object.fromEntries(Object.entries(hdrs).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (n) => lower[n.toLowerCase()] ?? null },
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
  };
}

const topicOf = (url) => (url.includes('reuters.com') ? 'world' : url.includes('nasa.gov') ? 'science' : 'other');

/** answers: { world: () => response, science: () => response, image: (url) => response } */
function harness(answers = {}, opts = {}) {
  const calls = [];
  const sleeps = [];
  let clock = opts.start || NOW;
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url.startsWith(GDELT)) {
      const topic = topicOf(decodeURIComponent(url));
      const fn = answers[topic];
      return fn ? fn(calls.length) : response(200, { articles: [] });
    }
    if (answers.image) return answers.image(url, init);
    throw new Error(`unexpected fetch ${url}`);
  };
  const feed = createWorldFeed({
    fetchImpl,
    now: () => clock,
    sleep: async (ms) => { sleeps.push(ms); },
    logger: { warn() {}, info() {} },
    timings: { queryGapMs: 0, retryDelayMs: 0, firstLoadTimeoutMs: 2000, ...(opts.timings || {}) },
    cacheFile: opts.cacheFile || null,
    makeThumbnail: opts.makeThumbnail || null,
  });
  const gdeltCalls = () => calls.filter((c) => c.url.startsWith(GDELT));
  return { feed, calls, gdeltCalls, sleeps, advance: (ms) => { clock += ms; }, at: () => clock };
}

/** get() and also wait for the background refresh to finish (via onUpdate). */
async function getAndSettle(feed, args) {
  let off;
  const done = new Promise((resolve) => { off = feed.onUpdate(resolve); });
  const first = await feed.get(args);
  const final = await done;
  off();
  return { first, final };
}

const ok = (articles) => () => response(200, { articles });

test('createWorldFeed needs a fetch function', () => {
  assert.throws(() => createWorldFeed({}), TypeError);
  assert.throws(() => createWorldFeed(), TypeError);
});

test('requests: two GDELT ArtList queries (world, science), English only, outlet domains, 72 h, newest first', async () => {
  const h = harness({ world: ok(worldArticles()), science: ok(scienceArticles()) });
  await getAndSettle(h.feed);
  const g = h.gdeltCalls();
  assert.equal(g.length, 2);
  for (const c of g) {
    const u = new URL(c.url);
    assert.equal(`${u.origin}${u.pathname}`, GDELT);
    assert.equal(u.searchParams.get('mode'), 'ArtList');
    assert.equal(u.searchParams.get('format'), 'json');
    assert.equal(u.searchParams.get('maxrecords'), '150');
    assert.equal(u.searchParams.get('timespan'), '72h');
    assert.equal(u.searchParams.get('sort'), 'DateDesc');
    const q = u.searchParams.get('query');
    assert.ok(q.startsWith('('), q);
    assert.ok(q.endsWith(') sourcelang:english'), q);
    assert.ok(q.length < 220, `query too long for GDELT: ${q.length}`);
    assert.equal(c.init.method, 'GET');
    assert.equal(c.init.credentials, 'omit');
    assert.equal(c.init.headers['User-Agent'], 'Jarvis-Desktop/WorldFeed');
    assert.equal(c.init.headers.Accept, 'application/json');
  }
  const [world, science] = g.map((c) => new URL(c.url).searchParams.get('query'));
  for (const d of ['reuters.com', 'bbc.co.uk', 'aljazeera.com', 'theguardian.com', 'france24.com', 'abc.net.au']) assert.ok(world.includes(`domain:${d}`), d);
  for (const d of ['dw.com', 'npr.org', 'apnews.com']) assert.ok(world.includes(`domainis:${d}`), d);
  for (const d of ['nasa.gov', 'nature.com', 'arstechnica.com', 'theverge.com', 'techcrunch.com', 'wired.com', 'livescience.com', 'phys.org']) assert.ok(science.includes(`domain:${d}`), d);
  assert.ok(science.includes('domainis:space.com'));
  assert.ok(world.includes(' OR '));
});

test('snapshot shape: items, attribution, flags; items carry only the public fields', async () => {
  const h = harness({ world: ok(worldArticles()), science: ok(scienceArticles()) });
  const { final } = await getAndSettle(h.feed);
  assert.equal(final.ok, true);
  assert.equal(final.attribution, 'GDELT Project');
  assert.equal(final.attributionUrl, 'https://www.gdeltproject.org/');
  assert.equal(final.stale, false);
  assert.equal(final.refreshing, false);
  assert.equal(final.fetchedAt, NOW);
  assert.equal(final.error, undefined);
  assert.equal(typeof final.changed, 'boolean');
  assert.equal(final.items.length, 20);
  for (const it of final.items) {
    assert.deepEqual(Object.keys(it).sort(), ['country', 'domain', 'id', 'image', 'publishedAt', 'source', 'title', 'topic', 'url']);
    assert.match(it.id, /^[0-9a-f]{16}$/);
    assert.ok(['world', 'science'].includes(it.topic));
    assert.equal(it.image, null);
  }
  const reuters = final.items.find((it) => it.domain === 'reuters.com');
  assert.equal(reuters.source, 'Reuters');
  assert.equal(reuters.country, 'United Kingdom');
  const bbc = final.items.find((it) => it.domain === 'bbc.co.uk');
  assert.equal(bbc.source, 'BBC');
  const later = await h.feed.get();
  assert.deepEqual(later.items, final.items);
});

test('first load: get() on an empty cache waits for the first query and answers with refreshing:true', async () => {
  let releaseScience;
  const gate = new Promise((resolve) => { releaseScience = resolve; });
  const h = harness({ world: ok(worldArticles(6)), science: async () => { await gate; return response(200, { articles: scienceArticles(6) }); } });
  let off;
  const done = new Promise((resolve) => { off = h.feed.onUpdate(resolve); });
  const first = await h.feed.get();
  assert.equal(first.refreshing, true);
  assert.ok(first.items.length > 0);
  assert.ok(first.items.every((it) => it.topic === 'world'));
  releaseScience();
  const final = await done;
  off();
  assert.ok(final.items.some((it) => it.topic === 'science'));
  assert.equal(final.changed, true);
});

test('filtering: only https links of the listed outlets, no index/audio pages, English, ≤72 h old, title ≥12 chars', async () => {
  const good = art('https://www.reuters.com/world/kept-story', 'This headline is kept for sure');
  const articles = [
    good,
    art('http://www.reuters.com/world/plain-http', 'Plain http link is dropped'),
    art('https://www.example.com/world/x', 'Unknown outlet is dropped now'),
    art('https://knpr.org/news/x', 'Lookalike domain must be dropped'),
    art('https://www.bbc.co.uk/sounds/play/x', 'BBC Sounds audio page dropped'),
    art('https://apnews.com/hub/politics', 'AP hub index page is dropped'),
    art('https://www.reuters.com/authors/someone', 'Author page should be dropped'),
    art('https://www.reuters.com/world/fr', 'French language article dropped', H, { language: 'French' }),
    art('https://www.reuters.com/world/old', 'Very old article will be dropped', 80 * H),
    art('https://www.reuters.com/world/short', 'Too short'),
    art('https://user:pw@www.reuters.com/world/creds', 'Credentials in url are dropped'),
    art('https://www.reuters.com:8443/world/port', 'A custom port is dropped here'),
    art('https://www.reuters.com/world/baddate', 'Bad seen date is dropped too', H, { seendate: '2026-12-23' }),
    { title: 'missing url field entirely' },
  ];
  const h = harness({ world: ok(articles) });
  const { final } = await getAndSettle(h.feed);
  assert.deepEqual(final.items.map((it) => it.url), [good.url]);
});

test('titles: HTML/entities removed, GDELT spacing fixed, outlet suffix stripped, long titles clipped at a word', async () => {
  const long = `Breaking ${'word '.repeat(60)}end`;
  const articles = [
    art('https://www.reuters.com/world/a', 'Markets &amp; <b>stocks</b> rise , traders say - Reuters'),
    art('https://www.bbc.co.uk/news/b', 'Talks in the united kingdom resume at 10 : 30 | BBC News', 2 * H),
    art('https://www.aljazeera.com/news/c', 'A high - speed rail line opens', 3 * H),
    art('https://www.theguardian.com/world/d', long, 4 * H),
    art('https://www.npr.org/e', 'Double &amp;#39;encoded&amp;#39; quote here', 5 * H),
  ];
  const h = harness({ world: ok(articles) });
  const { final } = await getAndSettle(h.feed);
  const byDomain = Object.fromEntries(final.items.map((it) => [it.domain, it.title]));
  assert.equal(byDomain['reuters.com'], 'Markets & stocks rise, traders say');
  assert.equal(byDomain['bbc.co.uk'], 'Talks in the UK resume at 10:30');
  assert.equal(byDomain['aljazeera.com'], 'A high-speed rail line opens');
  assert.ok(byDomain['theguardian.com'].length <= 160);
  assert.ok(byDomain['theguardian.com'].endsWith('…'));
  assert.ok(!/\s…$/.test(byDomain['theguardian.com']));
  assert.equal(byDomain['npr.org'], "Double 'encoded' quote here");
});

test('dedupe: same title or same URL (ignoring www/m., trailing slash, tracking params) appears once', async () => {
  const articles = [
    art('https://www.reuters.com/world/one', 'Identical headline text for test', 1 * H),
    art('https://apnews.com/article/two', 'Identical  headline text, for test!', 2 * H),
    art('https://www.reuters.com/world/three/', 'Another distinct headline here', 3 * H),
    art('https://m.reuters.com/world/three?utm_source=x&fbclid=y', 'Third url duplicate other title', 4 * H),
  ];
  const h = harness({ world: ok(articles) });
  const { final } = await getAndSettle(h.feed);
  assert.equal(final.items.length, 2);
  assert.equal(final.items[0].url, 'https://www.reuters.com/world/one');
});

test('selection: at most 20 items, at most 5 per outlet while others are available, newest first after a mixed top 3', async () => {
  const world = [];
  for (let i = 0; i < 30; i += 1) world.push(art(`https://www.reuters.com/world/r${i}`, `Reuters headline number ${i} today`, (i + 1) * 60_000));
  for (let i = 0; i < 10; i += 1) world.push(art(`https://www.npr.org/n${i}`, `NPR headline number ${i} today here`, (i + 31) * 60_000));
  const sci = [];
  for (let i = 0; i < 10; i += 1) sci.push(art(`https://www.nasa.gov/news/s${i}`, `NASA headline number ${i} today here`, (i + 50) * 60_000));
  for (let i = 0; i < 10; i += 1) sci.push(art(`https://www.wired.com/story/w${i}`, `WIRED headline number ${i} today here`, (i + 70) * 60_000));
  const h = harness({ world: ok(world), science: ok(sci) });
  const { final } = await getAndSettle(h.feed);
  assert.equal(final.items.length, 20);
  const per = {};
  for (const it of final.items) per[it.source] = (per[it.source] || 0) + 1;
  for (const n of Object.values(per)) assert.ok(n <= 5, JSON.stringify(per));
  const [a, b, c] = final.items;
  assert.notEqual(b.source, a.source);
  assert.notEqual(b.topic, a.topic);
  assert.notEqual(c.source, a.source);
  assert.notEqual(c.source, b.source);
  const rest = final.items.slice(3).map((it) => it.publishedAt);
  assert.deepEqual(rest, rest.slice().sort((x, y) => y - x));
});

test('selection: a thin feed still fills up past the per-outlet cap', async () => {
  const world = [];
  for (let i = 0; i < 12; i += 1) world.push(art(`https://www.reuters.com/world/r${i}`, `Reuters only headline ${i} today`, (i + 1) * 60_000));
  const h = harness({ world: ok(world) });
  const { final } = await getAndSettle(h.feed);
  assert.equal(final.items.length, 12);
});

test('freshness: when ≥8 items are from the last 24 h, older ones are left out; otherwise older fill in', async () => {
  const many = [];
  for (let i = 0; i < 8; i += 1) many.push(art(`https://www.reuters.com/world/f${i}`, `Fresh headline number ${i} today`, (i + 1) * H));
  many.push(art('https://www.reuters.com/world/old', 'An older headline from yesterday', 30 * H));
  const h = harness({ world: ok(many) });
  const { final } = await getAndSettle(h.feed);
  assert.ok(!final.items.some((it) => it.url.endsWith('/old')));
  const few = many.slice(0, 3).concat(many[8]);
  const h2 = harness({ world: ok(few) });
  const r2 = await getAndSettle(h2.feed);
  assert.ok(r2.final.items.some((it) => it.url.endsWith('/old')));
});

test('cache: within 4 h no new request; after 4 h the old items come back immediately with a background refresh', async () => {
  const h = harness({ world: ok(worldArticles()), science: ok(scienceArticles()) });
  await getAndSettle(h.feed);
  h.advance(3 * H);
  await h.feed.get();
  assert.equal(h.gdeltCalls().length, 2);
  h.advance(1 * H + 1);
  const { first } = await getAndSettle(h.feed);
  assert.equal(first.refreshing, true);
  assert.equal(first.stale, true);
  assert.equal(first.items.length, 20);
  assert.equal(h.gdeltCalls().length, 4);
});

test('force: refreshes, but not within 60 s of the last attempt', async () => {
  const h = harness({ world: ok(worldArticles()), science: ok(scienceArticles()) });
  await getAndSettle(h.feed);
  h.advance(30_000);
  await h.feed.get({ force: true });
  assert.equal(h.gdeltCalls().length, 2);
  h.advance(31_000);
  await getAndSettle(h.feed, { force: true });
  assert.equal(h.gdeltCalls().length, 4);
});

test('one refresh at a time: concurrent gets share one set of requests', async () => {
  const h = harness({ world: ok(worldArticles()), science: ok(scienceArticles()) });
  let off;
  const done = new Promise((resolve) => { off = h.feed.onUpdate(resolve); });
  await Promise.all([h.feed.get(), h.feed.get(), h.feed.get({ force: true })]);
  await done;
  off();
  assert.equal(h.gdeltCalls().length, 2);
});

test('rate limit: 429 is retried twice with growing waits, then reported as "rate-limited" and stale', async () => {
  const h = harness({ world: () => response(429, 'slow down'), science: () => response(429, 'slow down') }, { timings: { retryDelayMs: 10 } });
  const { final } = await getAndSettle(h.feed);
  assert.equal(h.gdeltCalls().length, 6);
  assert.deepEqual(h.sleeps.filter((ms) => ms > 0), [10, 20, 10, 20]);
  assert.equal(final.items.length, 0);
  assert.equal(final.error, 'rate-limited');
  assert.equal(final.stale, true);
});

test('errors: 4xx is not retried ("http-error"); 5xx and network errors are retried; non-JSON body is "bad-response"', async () => {
  const h = harness({ world: () => response(404, 'nope'), science: () => response(404, 'nope') });
  const r = await getAndSettle(h.feed);
  assert.equal(h.gdeltCalls().length, 2);
  assert.equal(r.final.error, 'http-error');

  const h5 = harness({ world: () => response(503, ''), science: () => response(503, '') });
  await getAndSettle(h5.feed);
  assert.equal(h5.gdeltCalls().length, 6);

  let n = 0;
  const hn = harness({ world: () => { n += 1; throw new Error('ECONNRESET'); }, science: () => { throw new Error('ECONNRESET'); } });
  const rn = await getAndSettle(hn.feed);
  assert.equal(n, 3);
  assert.equal(rn.final.error, 'network');

  const hb = harness({ world: () => response(200, 'Your query was too short or too long.'), science: () => response(200, 'Your query was too short or too long.') });
  const rb = await getAndSettle(hb.feed);
  assert.equal(rb.final.error, 'bad-response');
});

test('GDELT quirks: "{}" means no articles ("no-headlines"); a raw backslash in a title is repaired', async () => {
  const h = harness({ world: () => response(200, '{}'), science: () => response(200, '{}') });
  const r = await getAndSettle(h.feed);
  assert.equal(r.final.items.length, 0);
  assert.equal(r.final.error, 'no-headlines');

  const raw = `{"articles":[{"url":"https://www.reuters.com/world/x","title":"Back\\slash in this headline","seendate":"${seendate(NOW - H)}","language":"English"}]}`;
  const h2 = harness({ world: () => response(200, raw) });
  const r2 = await getAndSettle(h2.feed);
  assert.equal(r2.final.items.length, 1);
});

test('a body over 2 MB is refused', async () => {
  const big = Buffer.alloc(2 * 1024 * 1024 + 10, 0x20);
  big[0] = 0x7b; // "{"
  const h = harness({ world: () => response(200, big), science: () => response(200, big) });
  const r = await getAndSettle(h.feed);
  assert.equal(r.final.items.length, 0);
  assert.equal(r.final.error, 'too-large');
});

test('after a failure: old items stay (stale) and the next try waits 15 minutes', async () => {
  let fail = false;
  const h = harness({
    world: () => (fail ? response(500, '') : response(200, { articles: worldArticles() })),
    science: () => (fail ? response(500, '') : response(200, { articles: scienceArticles() })),
  });
  await getAndSettle(h.feed);
  fail = true;
  h.advance(4 * H);
  const { final } = await getAndSettle(h.feed);
  assert.equal(final.items.length, 20);
  assert.equal(final.stale, true);
  assert.equal(final.error, 'http-error');
  const count = h.gdeltCalls().length;
  h.advance(14 * 60_000);
  await h.feed.get();
  assert.equal(h.gdeltCalls().length, count);
  h.advance(2 * 60_000);
  await getAndSettle(h.feed);
  assert.ok(h.gdeltCalls().length > count);
});

test('partial failure: the failed topic keeps its recent old items; retry after 15 minutes', async () => {
  let sciFail = false;
  const h = harness({
    world: () => response(200, { articles: worldArticles() }),
    science: () => (sciFail ? response(404, '') : response(200, { articles: scienceArticles() })),
  });
  await getAndSettle(h.feed);
  sciFail = true;
  h.advance(4 * H);
  const { final } = await getAndSettle(h.feed);
  assert.equal(final.error, undefined);
  assert.ok(final.items.some((it) => it.topic === 'science'));
  const count = h.gdeltCalls().length;
  h.advance(15 * 60_000);
  await getAndSettle(h.feed);
  assert.ok(h.gdeltCalls().length > count);
});

test('open(url): true only for an exact https URL currently in the feed', async () => {
  const h = harness({ world: ok(worldArticles()) });
  const { final } = await getAndSettle(h.feed);
  const url = final.items[0].url;
  assert.equal(h.feed.open(url), true);
  assert.equal(h.feed.open(`${url}?x=1`), false);
  assert.equal(h.feed.open('https://evil.example/'), false);
  assert.equal(h.feed.open(url.replace('https:', 'http:')), false);
  assert.equal(h.feed.open(''), false);
  assert.equal(h.feed.open(null), false);
  assert.equal(h.feed.open(`https://www.reuters.com/${'a'.repeat(2100)}`), false);
});

test('onUpdate: every listener gets the final snapshot + changed; a throwing listener does not stop others; unsubscribe works', async () => {
  const h = harness({ world: ok(worldArticles()) });
  const got = [];
  h.feed.onUpdate(() => { throw new Error('bad listener'); });
  const off = h.feed.onUpdate((p) => got.push(p));
  assert.equal(typeof h.feed.onUpdate('not a function'), 'function');
  await getAndSettle(h.feed);
  assert.equal(got.length, 1);
  assert.equal(got[0].changed, true);
  assert.equal(got[0].attribution, 'GDELT Project');
  off();
  h.advance(4 * H + 1);
  await getAndSettle(h.feed);
  assert.equal(got.length, 1);
});

test('cache file: written after a refresh, read by a new instance without a request, items re-checked', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanroom-world-feed-'));
  const cacheFile = path.join(dir, 'sub', 'world-feed.json');
  try {
    const h = harness({ world: ok(worldArticles()), science: ok(scienceArticles()) }, { cacheFile });
    const { final } = await getAndSettle(h.feed);
    await new Promise((r) => setTimeout(r, 50));
    const saved = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    assert.equal(saved.version, 1);
    assert.equal(saved.items.length, 20);
    assert.equal(saved.fetchedAt, NOW);
    assert.ok(!('imageUrl' in saved.items[0]));
    assert.deepEqual(fs.readdirSync(path.dirname(cacheFile)), ['world-feed.json']);

    // Hand-edited file: a foreign link and a tampered image are not trusted.
    saved.items.push({ ...saved.items[0], id: 'x', url: 'https://evil.example/a', title: 'Evil injected headline here' });
    saved.items[1].image = 'javascript:alert(1)';
    saved.items[2].topic = 'bogus';
    fs.writeFileSync(cacheFile, JSON.stringify(saved));

    const h2 = harness({}, { cacheFile, start: NOW + H });
    const r = await h2.feed.get();
    assert.equal(h2.gdeltCalls().length, 0);
    assert.equal(r.items.length, 20);
    assert.ok(!r.items.some((it) => it.url.includes('evil')));
    assert.equal(r.items.find((it) => it.url === final.items[1].url || it.url === saved.items[1].url).image, null);
    assert.equal(r.items.find((it) => it.url === saved.items[2].url).topic, 'world');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cache file: corrupt or wrong version is ignored (a fresh fetch happens)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanroom-world-feed-'));
  const cacheFile = path.join(dir, 'world-feed.json');
  try {
    fs.writeFileSync(cacheFile, '{not json');
    const h = harness({ world: ok(worldArticles()) }, { cacheFile });
    const r = await getAndSettle(h.feed);
    assert.ok(r.final.items.length > 0);
    await new Promise((res) => setTimeout(res, 50));
    fs.writeFileSync(cacheFile, JSON.stringify({ version: 99, items: [] }));
    const h2 = harness({ world: ok(worldArticles()) }, { cacheFile });
    await getAndSettle(h2.feed);
    assert.equal(h2.gdeltCalls().length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── thumbnails ──────────────────────────────────────────────────────

function png(width, height) {
  const b = Buffer.alloc(33);
  b.writeUInt32BE(0x89504e47, 0);
  b.writeUInt32BE(0x0d0a1a0a, 4);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

test('thumbnails: image fetched without credentials, passed to makeThumbnail, data URL kept; up to 8 items', async () => {
  const articles = worldArticles(10).map((a, i) => ({ ...a, socialimage: `https://img.example.com/p${i}.png` }));
  const seen = [];
  const h = harness({
    world: ok(articles),
    image: (url, init) => { seen.push({ url, init }); return response(200, png(400, 300), { 'content-type': 'image/png' }); },
  }, { makeThumbnail: async (buf) => (buf.length ? 'data:image/jpeg;base64,QUJD' : null) });
  const { final } = await getAndSettle(h.feed);
  assert.equal(seen.length, 8);
  for (const s of seen) {
    assert.equal(s.init.credentials, 'omit');
    assert.equal(s.init.redirect, 'manual');
    assert.equal(s.init.headers['User-Agent'], 'Jarvis-Desktop/WorldFeed');
  }
  assert.equal(final.items.filter((it) => it.image === 'data:image/jpeg;base64,QUJD').length, 8);
});

test('thumbnails: unsafe image hosts are never fetched; tiny, non-image, non-PNG/JPEG or bad thumbnail output → image null', async () => {
  const hosts = ['https://192.168.1.1/a.png', 'https://localhost/a.png', 'https://printer.local/a.png', 'http://img.example.com/a.png', 'https://[::1]/a.png'];
  const articles = hosts.map((img, i) => art(`https://www.reuters.com/world/u${i}`, `Unsafe image headline ${i} today`, (i + 1) * 60_000, { socialimage: img }));
  articles.push(art('https://www.reuters.com/world/tiny', 'Tiny image headline goes here', 10 * 60_000, { socialimage: 'https://img.example.com/tiny.png' }));
  articles.push(art('https://www.reuters.com/world/html', 'Html not image headline here', 11 * 60_000, { socialimage: 'https://img.example.com/page.png' }));
  articles.push(art('https://www.reuters.com/world/gif', 'Gif image headline goes here', 12 * 60_000, { socialimage: 'https://img.example.com/a.gif' }));
  articles.push(art('https://apnews.com/article/badout', 'Bad thumbnail output headline', 13 * 60_000, { socialimage: 'https://img.example.com/ok.png' }));
  const fetched = [];
  const h = harness({
    world: ok(articles),
    image: (url) => {
      fetched.push(url);
      if (url.endsWith('tiny.png')) return response(200, png(10, 10), { 'content-type': 'image/png' });
      if (url.endsWith('page.png')) return response(200, '<html></html>', { 'content-type': 'text/html' });
      if (url.endsWith('a.gif')) return response(200, Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(30)]), { 'content-type': 'image/gif' });
      return response(200, png(400, 300), { 'content-type': 'image/png' });
    },
  }, { makeThumbnail: () => 'not a data url' });
  const { final } = await getAndSettle(h.feed);
  assert.ok(fetched.every((u) => u.startsWith('https://img.example.com/')), fetched.join(','));
  assert.ok(final.items.every((it) => it.image === null));
});

test('thumbnails: redirects are followed by hand (max 3) and each hop is re-checked', async () => {
  const fetched = [];
  const h = harness({
    world: ok([
      art('https://www.reuters.com/world/r1', 'Redirect to private address here', 60_000, { socialimage: 'https://img.example.com/r1.png' }),
      art('https://www.reuters.com/world/r2', 'Redirect to good image host here', 120_000, { socialimage: 'https://img.example.com/r2.png' }),
    ]),
    image: (url) => {
      fetched.push(url);
      if (url.endsWith('r1.png')) return response(302, '', { location: 'https://10.0.0.1/x.png' });
      if (url.endsWith('r2.png')) return response(301, '', { location: '/final.png' });
      return response(200, png(200, 200), { 'content-type': 'image/png' });
    },
  }, { makeThumbnail: () => 'data:image/jpeg;base64,QQ==' });
  const { final } = await getAndSettle(h.feed);
  assert.ok(!fetched.some((u) => u.includes('10.0.0.1')));
  assert.ok(fetched.includes('https://img.example.com/final.png'));
  const r1 = final.items.find((it) => it.url.endsWith('/r1'));
  const r2 = final.items.find((it) => it.url.endsWith('/r2'));
  assert.equal(r1.image, null);
  assert.equal(r2.image, 'data:image/jpeg;base64,QQ==');
});

test('thumbnails: an image declared larger than 3 MB is not downloaded into a thumbnail', async () => {
  let called = 0;
  const h = harness({
    world: ok([art('https://www.reuters.com/world/big', 'A headline with a huge picture', 60_000, { socialimage: 'https://img.example.com/big.png' })]),
    image: () => response(200, png(400, 300), { 'content-type': 'image/png', 'content-length': String(4 * 1024 * 1024) }),
  }, { makeThumbnail: () => { called += 1; return 'data:image/jpeg;base64,QQ=='; } });
  const { final } = await getAndSettle(h.feed);
  assert.equal(called, 0);
  assert.equal(final.items[0].image, null);
});
