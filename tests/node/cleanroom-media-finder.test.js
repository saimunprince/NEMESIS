'use strict';
// Clean-room pilot (docs/cleanroom/pilot.md, section "media-finder"): black-box tests of the public
// API of electron/services/media-finder.js. Network is a fake fetch serving YouTube-like pages,
// DuckDuckGo HTML and oEmbed JSON.
// Run: node --test tests/node/cleanroom-media-finder.test.js
const test = require('node:test');
const assert = require('node:assert/strict');

const mf = require('../../electron/services/media-finder');

// ── page builders ───────────────────────────────────────────────────

const runs = (t) => ({ runs: [{ text: t }] });
const simple = (t) => ({ simpleText: t });
let idSeq = 0;
const vid = () => `V${String((idSeq += 1)).padStart(10, '0')}`;

function video({ id = vid(), title, channel = 'Some Channel', duration = '3:45', views = '1.2M views', published = '2 years ago', artist = false, verified = false, live = false } = {}) {
  const v = {
    videoId: id,
    title: runs(title),
    ownerText: runs(channel),
    shortViewCountText: simple(views),
    publishedTimeText: published ? simple(published) : undefined,
  };
  if (duration) v.lengthText = simple(duration);
  if (artist) v.ownerBadges = [{ metadataBadgeRenderer: { style: 'BADGE_STYLE_TYPE_VERIFIED_ARTIST' } }];
  else if (verified) v.ownerBadges = [{ metadataBadgeRenderer: { style: 'BADGE_STYLE_TYPE_VERIFIED' } }];
  if (live) v.badges = [{ metadataBadgeRenderer: { style: 'BADGE_STYLE_TYPE_LIVE_NOW' } }];
  return { videoRenderer: v };
}

function searchData(entries) {
  return { contents: { twoColumnSearchResultsRenderer: { primaryContents: { sectionListRenderer: { contents: [{ itemSectionRenderer: { contents: entries } }] } } } } };
}

function watchData(entries) {
  return { contents: { twoColumnWatchNextResults: { secondaryResults: { secondaryResults: { results: entries } } } } };
}

const page = (data, marker = 'var ytInitialData = ') => `<html><script>${marker}${JSON.stringify(data)};</script></html>`;

function res(status, body) {
  return { status, ok: status >= 200 && status < 300, text: async () => body };
}

function fakeFetch(route) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    const out = await route(url, init, calls.length);
    if (out === undefined) throw new Error(`no route for ${url}`);
    return out;
  };
  fn.calls = calls;
  return fn;
}

// ── exports / pure helpers ──────────────────────────────────────────

test('exports: MAX_ITEMS and platform display names', () => {
  assert.equal(mf.MAX_ITEMS, 10);
  assert.deepEqual(mf.PLATFORM_NAMES, { youtube: 'YouTube', tiktok: 'TikTok', instagram: 'Instagram', facebook: 'Facebook', vimeo: 'Vimeo', dailymotion: 'Dailymotion' });
});

test('durationSeconds: m:ss and h:mm:ss; anything else 0', () => {
  assert.equal(mf.durationSeconds('4:58'), 298);
  assert.equal(mf.durationSeconds('1:02:03'), 3723);
  assert.equal(mf.durationSeconds(' 12:00 '), 720);
  assert.equal(mf.durationSeconds('LIVE'), 0);
  assert.equal(mf.durationSeconds(''), 0);
  assert.equal(mf.durationSeconds(undefined), 0);
  assert.equal(mf.durationSeconds('123:00'), 0);
});

test('parseLink: YouTube forms → canonical watch URL', () => {
  const id = 'dQw4w9WgXcQ';
  const forms = [
    `https://www.youtube.com/watch?v=${id}&t=10`,
    `https://youtu.be/${id}`,
    `https://m.youtube.com/watch?v=${id}`,
    `https://music.youtube.com/watch?v=${id}`,
    `https://www.youtube.com/shorts/${id}`,
    `https://www.youtube.com/embed/${id}`,
    `https://www.youtube.com/live/${id}`,
    `https://www.youtube-nocookie.com/embed/${id}`,
    `http://youtube.com/watch?v=${id}`,
  ];
  for (const f of forms) assert.deepEqual(mf.parseLink(f), { platform: 'youtube', id, pageUrl: `https://www.youtube.com/watch?v=${id}` }, f);
  assert.equal(mf.parseLink('https://www.youtube.com/watch?v=short'), null);
  assert.equal(mf.parseLink('https://www.youtube.com/channel/abc'), null);
});

test('parseLink: TikTok, Instagram, Facebook, Vimeo, Dailymotion → page + official embed URL', () => {
  assert.deepEqual(mf.parseLink('https://www.tiktok.com/@some.user/video/7311111111111111111?lang=en'), {
    platform: 'tiktok',
    id: '7311111111111111111',
    pageUrl: 'https://www.tiktok.com/@some.user/video/7311111111111111111',
    embedUrl: 'https://www.tiktok.com/player/v1/7311111111111111111?autoplay=1&rel=0&music_info=1&description=1',
  });
  assert.equal(mf.parseLink('https://www.tiktok.com/embed/v2/7311111111111111111').id, '7311111111111111111');
  assert.equal(mf.parseLink('https://www.tiktok.com/@user'), null);

  assert.deepEqual(mf.parseLink('https://www.instagram.com/reels/AbC_123-x/?igsh=1'), {
    platform: 'instagram', id: 'AbC_123-x', pageUrl: 'https://www.instagram.com/reel/AbC_123-x/', embedUrl: 'https://www.instagram.com/reel/AbC_123-x/embed/',
  });
  assert.equal(mf.parseLink('https://instagram.com/p/XYZ12/').embedUrl, 'https://www.instagram.com/p/XYZ12/embed/');
  assert.equal(mf.parseLink('https://www.instagram.com/someone/'), null);

  const fb = mf.parseLink('https://www.facebook.com/watch/?v=123456');
  assert.equal(fb.platform, 'facebook');
  assert.equal(fb.pageUrl, 'https://www.facebook.com/watch/?v=123456');
  assert.equal(fb.id, fb.pageUrl);
  assert.equal(fb.embedUrl, `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(fb.pageUrl)}&show_text=false&autoplay=true&width=1280`);
  assert.equal(mf.parseLink('https://fb.watch/abcDEF/').platform, 'facebook');
  assert.equal(mf.parseLink('https://www.facebook.com/somepage/videos/987654321/').platform, 'facebook');
  assert.equal(mf.parseLink('https://www.facebook.com/somepage'), null);

  assert.deepEqual(mf.parseLink('https://vimeo.com/76979871'), { platform: 'vimeo', id: '76979871', pageUrl: 'https://vimeo.com/76979871', embedUrl: 'https://player.vimeo.com/video/76979871?autoplay=1' });
  assert.equal(mf.parseLink('https://player.vimeo.com/video/76979871').id, '76979871');
  assert.equal(mf.parseLink('https://vimeo.com/about'), null);

  assert.deepEqual(mf.parseLink('https://www.dailymotion.com/video/x8abcde'), {
    platform: 'dailymotion', id: 'x8abcde', pageUrl: 'https://www.dailymotion.com/video/x8abcde', embedUrl: 'https://www.dailymotion.com/embed/video/x8abcde?autoplay=1',
  });
  assert.equal(mf.parseLink('https://dai.ly/x8abcde').id, 'x8abcde');
});

test('parseLink: other hosts, other schemes and garbage → null', () => {
  for (const bad of ['https://example.com/watch?v=dQw4w9WgXcQ', 'ftp://youtube.com/watch?v=dQw4w9WgXcQ', 'javascript:alert(1)', 'not a url', '', null, undefined, 'https://notyoutube.com/watch?v=dQw4w9WgXcQ']) {
    assert.equal(mf.parseLink(bad), null, String(bad));
  }
});

test('isAllowedExternal: https links on the six platforms only', () => {
  assert.equal(mf.isAllowedExternal('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), true);
  assert.equal(mf.isAllowedExternal('https://music.youtube.com/'), true);
  assert.equal(mf.isAllowedExternal('https://www.tiktok.com/@a/video/1'), true);
  assert.equal(mf.isAllowedExternal('https://player.vimeo.com/video/1'), true);
  assert.equal(mf.isAllowedExternal('https://dai.ly/x'), true);
  assert.equal(mf.isAllowedExternal('http://www.youtube.com/watch?v=dQw4w9WgXcQ'), false);
  assert.equal(mf.isAllowedExternal('https://evil.example/youtube.com'), false);
  assert.equal(mf.isAllowedExternal('https://youtube.com.evil.example/'), false);
  assert.equal(mf.isAllowedExternal('garbage'), false);
  assert.equal(mf.isAllowedExternal(null), false);
});

test('decodeHtml: numeric and the common named entities; invalid code points dropped', () => {
  assert.equal(mf.decodeHtml('Tom &amp; Jerry &lt;3 &quot;hi&quot; &#39;x&#39; &#x41;&nbsp;&apos;'), 'Tom & Jerry <3 "hi" \'x\' A \'');
  assert.equal(mf.decodeHtml('&#0;&#x110000;ok'), 'ok');
  assert.equal(mf.decodeHtml('&unknown;'), '&unknown;');
  assert.equal(mf.decodeHtml(null), '');
});

test('socialTitle: strips "<name> on TikTok:" prefix, "| TikTok" suffix and wrapping quotes; capped at 140', () => {
  assert.equal(mf.socialTitle('Arham on TikTok: "Funny cat compilation" | TikTok'), 'Funny cat compilation');
  assert.equal(mf.socialTitle('Someone on Instagram: “Sunset reel”'), 'Sunset reel');
  assert.equal(mf.socialTitle('  plain   caption - TikTok '), 'plain caption');
  assert.equal(mf.socialTitle('x'.repeat(400)).length, 140);
});

test('parseInitialData: finds the data after any known marker, copes with braces inside strings, else null', () => {
  const data = { a: { title: 'has }; and { inside "quoted" text' } };
  assert.deepEqual(mf.parseInitialData(page(data)), data);
  assert.deepEqual(mf.parseInitialData(page(data, 'window["ytInitialData"] = ')), data);
  assert.deepEqual(mf.parseInitialData(page(data, 'ytInitialData =  ')), data);
  assert.equal(mf.parseInitialData('<html>nothing</html>'), null);
  assert.equal(mf.parseInitialData("var ytInitialData = '{\\x22a\\x22:1}';"), null);
  assert.equal(mf.parseInitialData('var ytInitialData = {"broken": ;'), null);
  assert.equal(mf.parseInitialData(undefined), null);
});

test('collectVideos: item shape from videoRenderer', () => {
  const [item] = mf.collectVideos(searchData([video({ id: 'AAAAAAAAAAA', title: '  Song   Title ', channel: 'Artist', duration: '4:05', artist: true })]));
  assert.deepEqual(item, {
    key: 'youtube:AAAAAAAAAAA',
    platform: 'youtube',
    id: 'AAAAAAAAAAA',
    title: 'Song Title',
    channel: 'Artist',
    duration: '4:05',
    durationSec: 245,
    views: '1.2M views',
    published: '2 years ago',
    live: false,
    verified: true,
    artist: true,
    thumbnail: 'https://i.ytimg.com/vi/AAAAAAAAAAA/mqdefault.jpg',
    pageUrl: 'https://www.youtube.com/watch?v=AAAAAAAAAAA',
  });
  const [untitled] = mf.collectVideos(searchData([{ videoRenderer: { videoId: 'BBBBBBBBBBB' } }]));
  assert.equal(untitled.title, 'YouTube video');
  assert.equal(untitled.channel, '');
});

test('collectVideos: skips ads, Shorts shelves, playlists, channels, bad ids and duplicates; honours the limit', () => {
  const root = searchData([
    { adSlotRenderer: { content: video({ id: 'ADADADADADA', title: 'ad' }) } },
    { promotedSparklesWebRenderer: video({ id: 'PRPRPRPRPRP', title: 'promo' }) },
    { reelShelfRenderer: { items: [video({ id: 'SHSHSHSHSHS', title: 'short' })] } },
    { playlistRenderer: { videos: [video({ id: 'PLPLPLPLPLP', title: 'pl' })] } },
    { channelRenderer: { x: video({ id: 'CHCHCHCHCHC', title: 'ch' }) } },
    { videoRenderer: { videoId: 'bad id!' } },
    video({ id: 'GOODGOOD001', title: 'one' }),
    video({ id: 'GOODGOOD001', title: 'dup' }),
    video({ id: 'GOODGOOD002', title: 'two' }),
    video({ id: 'GOODGOOD003', title: 'three' }),
  ]);
  assert.deepEqual(mf.collectVideos(root).map((v) => v.id), ['GOODGOOD001', 'GOODGOOD002', 'GOODGOOD003']);
  assert.deepEqual(mf.collectVideos(root, 2).map((v) => v.id), ['GOODGOOD001', 'GOODGOOD002']);
});

test('collectVideos: live detection (badge, overlay, "watching" with no duration)', () => {
  const items = mf.collectVideos(searchData([
    video({ id: 'LIVE0000001', title: 'a', live: true }),
    { videoRenderer: { videoId: 'LIVE0000002', title: runs('b'), thumbnailOverlays: [{ thumbnailOverlayTimeStatusRenderer: { style: 'LIVE' } }] } },
    { videoRenderer: { videoId: 'LIVE0000003', title: runs('c'), viewCountText: simple('1,234 watching') } },
    video({ id: 'NOTLIVE0001', title: 'd' }),
  ]));
  assert.deepEqual(items.map((i) => i.live), [true, true, true, false]);
});

test('collectVideos: the newer lockup shape (related list) and compactVideoRenderer', () => {
  const lockup = {
    lockupViewModel: {
      contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
      contentId: 'LOCKUP00001',
      contentImage: { thumbnailViewModel: { overlays: [{ thumbnailBadgeViewModel: { text: '4:12' } }] } },
      metadata: {
        lockupMetadataViewModel: {
          title: { content: 'Lockup title' },
          metadata: { contentMetadataViewModel: { metadataRows: [
            { metadataParts: [{ text: { content: 'Lockup Channel' } }] },
            { metadataParts: [{ text: { content: '3.4M views' } }, { text: { content: '5 years ago' } }] },
          ] } },
        },
      },
    },
  };
  const playlistLockup = { lockupViewModel: { contentType: 'LOCKUP_CONTENT_TYPE_PLAYLIST', contentId: 'PLAYLIST001' } };
  const compact = { compactVideoRenderer: { videoId: 'COMPACT0001', title: simple('Compact'), longBylineText: runs('Byline'), lengthText: simple('2:00') } };
  const items = mf.collectVideos(watchData([lockup, playlistLockup, compact]));
  assert.equal(items.length, 2);
  assert.deepEqual(
    { id: items[0].id, title: items[0].title, channel: items[0].channel, duration: items[0].duration, views: items[0].views, published: items[0].published, live: items[0].live },
    { id: 'LOCKUP00001', title: 'Lockup title', channel: 'Lockup Channel', duration: '4:12', views: '3.4M views', published: '5 years ago', live: false },
  );
  assert.equal(items[1].channel, 'Byline');
});

// ── ranking / ordering ──────────────────────────────────────────────

const item = (over) => ({ id: over.id, title: over.title || over.id, channel: over.channel || '', durationSec: over.durationSec ?? 240, live: Boolean(over.live), artist: Boolean(over.artist), verified: Boolean(over.verified) });

test('rankForPlay: demotes covers/remixes, live streams, very long and very short videos unless asked for', () => {
  const list = [
    item({ id: 'cover', title: 'Kesariya cover' }),
    item({ id: 'live', title: 'Kesariya live', live: true }),
    item({ id: 'long', title: 'Kesariya', durationSec: 3600 }),
    item({ id: 'short', title: 'Kesariya', durationSec: 30 }),
    item({ id: 'real', title: 'Kesariya Official Video', channel: 'Sony Music' }),
  ];
  assert.equal(mf.rankForPlay('kesariya song', list)[0].id, 'real');
  assert.equal(mf.rankForPlay('kesariya cover', list)[0].id, 'cover');
  assert.equal(mf.rankForPlay('kesariya live', list.filter((i) => i.id !== 'cover'))[0].id, 'live');
  assert.equal(mf.rankForPlay('kesariya jukebox', [list[2], list[0]])[0].id, 'long');
});

test('rankForPlay: keeps YouTube order when nothing differs; verified artist gets a lift; query words in title/channel help', () => {
  const same = [item({ id: 'a', title: 'x one' }), item({ id: 'b', title: 'x two' }), item({ id: 'c', title: 'x three' })];
  assert.deepEqual(mf.rankForPlay('zzz', same).map((i) => i.id), ['a', 'b', 'c']);
  const art = [item({ id: 'a', title: 'tune' }), item({ id: 'b', title: 'tune', artist: true })];
  assert.equal(mf.rankForPlay('tune', art)[0].id, 'b');
  const words = [item({ id: 'a', title: 'something else' }), item({ id: 'b', title: 'other', channel: 'Rick Astley' })];
  assert.equal(mf.rankForPlay('rick astley', words)[0].id, 'b');
  assert.equal(mf.rankForPlay('q', []).length, 0);
});

test('orderRelated: connected first, unrelated next, other versions of the same song last; live and over-long dropped', () => {
  const seed = { id: 'seed', title: 'Kesariya - Brahmastra | Arijit Singh', channel: 'Sony Music India', durationSec: 270 };
  const pool = [
    item({ id: 'drama', title: 'Evening drama episode 12', channel: 'ARY Digital' }),
    item({ id: 'version', title: 'Kesariya Lyrical Video', channel: 'Lyrics Hub' }),
    item({ id: 'same-channel', title: 'Another tune', channel: 'Sony Music India' }),
    item({ id: 'artist', title: 'Tum Hi Ho Arijit Singh', channel: 'T-Series' }),
    item({ id: 'live', title: 'Arijit live', channel: 'X', live: true }),
    item({ id: 'jukebox', title: 'Arijit jukebox', channel: 'Y', durationSec: 20 * 60 }),
    item({ id: 'seed', title: 'dup of seed' }),
    item({ id: 'drama', title: 'dup' }),
  ];
  assert.deepEqual(mf.orderRelated(seed, pool).map((i) => i.id), ['same-channel', 'artist', 'drama', 'version']);
  const forced = mf.orderRelated(seed, pool, new Set(['artist']));
  assert.deepEqual(forced.map((i) => i.id), ['same-channel', 'drama', 'version', 'artist']);
});

test('orderRelated: a long seed (over 15 min) has no length limit', () => {
  const seed = { id: 's', title: 'Lecture one', channel: 'Uni', durationSec: 3600 };
  const out = mf.orderRelated(seed, [item({ id: 'l', title: 'Lecture two', channel: 'Uni', durationSec: 4 * 3600 })]);
  assert.equal(out.length, 1);
});

test('orderLatest: two recorded videos, then at most one live stream, then the rest, other lives last', () => {
  const list = [
    item({ id: 'L1', live: true }), item({ id: 'r1' }), item({ id: 'L2', live: true }), item({ id: 'r2' }), item({ id: 'r3' }),
  ];
  assert.deepEqual(mf.orderLatest(list).map((i) => i.id), ['r1', 'r2', 'L1', 'r3', 'L2']);
});

// ── createMediaFinder / find ────────────────────────────────────────

test('createMediaFinder: returns find, related, searchYouTube, parseLink; falls back to global fetch', () => {
  const f = mf.createMediaFinder({ fetchImpl: async () => res(200, '') });
  assert.deepEqual(Object.keys(f).sort(), ['find', 'parseLink', 'related', 'searchYouTube']);
  assert.equal(typeof mf.createMediaFinder().find, 'function');
});

test('find: no query and no url → EMPTY_QUERY; unsupported link → UNSUPPORTED_LINK (exact messages)', async () => {
  const f = mf.createMediaFinder({ fetchImpl: fakeFetch(() => res(200, '')) });
  await assert.rejects(f.find({}), (e) => e.code === 'EMPTY_QUERY' && e.message === 'Tell me what to play — a song, a video, or a person or topic.');
  await assert.rejects(f.find({ query: '   ' }), (e) => e.code === 'EMPTY_QUERY');
  await assert.rejects(f.find(), (e) => e.code === 'EMPTY_QUERY');
  await assert.rejects(f.find({ url: 'https://example.com/x' }), (e) => e.code === 'UNSUPPORTED_LINK'
    && e.message === 'This link is not a video link Jarvis can play (YouTube, TikTok, Instagram, Facebook, Vimeo, Dailymotion).');
});

test('find (play, related:false): one YouTube search with browser-like headers; best ranked item only', async () => {
  const fetch = fakeFetch((url) => (url.includes('/results?') ? res(200, page(searchData([
    video({ id: 'COVER000001', title: 'Never Gonna Give You Up cover' }),
    video({ id: 'OFFICIAL001', title: 'Never Gonna Give You Up (Official Video)', channel: 'Rick Astley', artist: true }),
  ]))) : undefined));
  const f = mf.createMediaFinder({ fetchImpl: fetch });
  const r = await f.find({ query: '  never gonna   give you up ', related: false });
  assert.equal(fetch.calls.length, 1);
  assert.equal(fetch.calls[0].url, `https://www.youtube.com/results?search_query=${encodeURIComponent('never gonna give you up')}&hl=en`);
  const h = fetch.calls[0].init.headers;
  assert.match(h['User-Agent'], /Mozilla\/5\.0/);
  assert.equal(h['Accept-Language'], 'en-US,en;q=0.9');
  assert.match(h.Cookie, /CONSENT=YES/);
  assert.equal(fetch.calls[0].init.redirect, 'follow');
  assert.ok(fetch.calls[0].init.signal);
  assert.deepEqual(Object.keys(r).sort(), ['items', 'mode', 'platform']);
  assert.equal(r.mode, 'play');
  assert.equal(r.platform, 'youtube');
  assert.deepEqual(r.items.map((i) => i.id), ['OFFICIAL001']);
});

test('find (play, related wanted): best item now, related list later as a promise (≤9 items, from Up next + other results)', async () => {
  const results = [video({ id: 'BEST0000001', title: 'Kesariya Official', channel: 'Sony Music India', artist: true })];
  for (let i = 0; i < 6; i += 1) results.push(video({ id: `KESVER0000${i}`, title: `Kesariya version ${i}`, channel: `Fan ${i}` }));
  const upNext = [];
  for (let i = 0; i < 8; i += 1) upNext.push({ compactVideoRenderer: { videoId: `UPNEXT0000${i}`, title: simple(`Other song ${i}`), longBylineText: runs('Sony Music India'), lengthText: simple('4:00') } });
  upNext.push({ compactVideoRenderer: { videoId: 'SHORTCLIP01', title: simple('Short clip'), lengthText: simple('0:30') } });
  const fetch = fakeFetch((url) => {
    if (url.includes('/results?')) return res(200, page(searchData(results)));
    if (url.startsWith('https://www.youtube.com/watch?v=BEST0000001&hl=en')) return res(200, page(watchData(upNext)));
    return undefined;
  });
  const f = mf.createMediaFinder({ fetchImpl: fetch });
  const r = await f.find({ query: 'kesariya' });
  assert.deepEqual(r.items.map((i) => i.id), ['BEST0000001']);
  assert.equal(typeof r.related.then, 'function');
  const list = await r.related;
  assert.equal(list.length, 9);
  assert.ok(!list.some((i) => i.id === 'BEST0000001' || i.id === 'SHORTCLIP01'));
  assert.ok(list[0].id.startsWith('UPNEXT'));
  const firstVersion = list.findIndex((i) => i.id.startsWith('KESVER'));
  assert.ok(list.slice(firstVersion).every((i) => i.id.startsWith('KESVER')), 'versions last');
});

test('find (play): no results → NOT_FOUND with the query in the message', async () => {
  const f = mf.createMediaFinder({ fetchImpl: fakeFetch(() => res(200, page(searchData([])))) });
  await assert.rejects(f.find({ query: 'qwerty' }), (e) => e.code === 'NOT_FOUND' && e.message === 'No video found for "qwerty".');
});

test('find: YouTube unreachable / unreadable → error without a code (callers show their own network message)', async () => {
  const http = mf.createMediaFinder({ fetchImpl: fakeFetch(() => res(503, 'down')) });
  await assert.rejects(http.find({ query: 'x' }), (e) => !e.code && e.message === 'HTTP 503' && e.status === 503);
  const garbage = mf.createMediaFinder({ fetchImpl: fakeFetch(() => res(200, '<html>consent</html>')) });
  await assert.rejects(garbage.find({ query: 'x' }), (e) => !e.code && e.message === 'Could not understand the YouTube response');
  const offline = mf.createMediaFinder({ fetchImpl: async () => { throw new Error('offline'); } });
  await assert.rejects(offline.find({ query: 'x' }), (e) => !e.code && e.message === 'offline');
});

test('find (latest): this week first, then this month, then any time, until 5; no clips under 45 s; one live at 3rd place', async () => {
  const week = [video({ id: 'WEEK0000001', title: 'w1' }), video({ id: 'WEEKLIVE001', title: 'live now', live: true, duration: '' }), video({ id: 'WEEKSHORT01', title: 'short', duration: '0:20' })];
  const month = [video({ id: 'MONTH000001', title: 'm1' }), video({ id: 'WEEK0000001', title: 'dup' }), video({ id: 'MONTH000002', title: 'm2' })];
  const any = [video({ id: 'ANY00000001', title: 'a1' }), video({ id: 'ANY00000002', title: 'a2' })];
  const fetch = fakeFetch((url) => {
    const sp = new URL(url).searchParams.get('sp');
    if (sp === 'EgIIAw%3D%3D') return res(200, page(searchData(week)));
    if (sp === 'EgIIBA%3D%3D') return res(200, page(searchData(month)));
    if (sp === null) return res(200, page(searchData(any)));
    return undefined;
  });
  const f = mf.createMediaFinder({ fetchImpl: fetch });
  const r = await f.find({ query: 'gaza news', mode: 'latest' });
  assert.equal(fetch.calls.length, 3);
  assert.ok(fetch.calls[0].url.endsWith('&sp=EgIIAw%253D%253D'));
  assert.ok(fetch.calls[1].url.endsWith('&sp=EgIIBA%253D%253D'));
  assert.ok(!fetch.calls[2].url.includes('&sp='));
  assert.equal(r.mode, 'latest');
  assert.equal(r.related, undefined);
  assert.deepEqual(r.items.map((i) => i.id), ['WEEK0000001', 'MONTH000001', 'WEEKLIVE001', 'MONTH000002', 'ANY00000001', 'ANY00000002']);
});

test('find (latest): stops early once 5 are found; nothing at all → NOT_FOUND message', async () => {
  const five = Array.from({ length: 5 }, (_, i) => video({ id: `FIVE000000${i}`, title: `n${i}` }));
  const fetch = fakeFetch(() => res(200, page(searchData(five))));
  const r = await mf.createMediaFinder({ fetchImpl: fetch }).find({ query: 'x', mode: 'latest' });
  assert.equal(fetch.calls.length, 1);
  assert.equal(r.items.length, 5);
  const none = mf.createMediaFinder({ fetchImpl: fakeFetch(() => res(500, '')) });
  await assert.rejects(none.find({ query: 'cats', mode: 'latest' }), (e) => e.code === 'NOT_FOUND' && e.message === 'No recent videos found about "cats".');
});

test('find (latest): at most 10 items', async () => {
  const many = Array.from({ length: 14 }, (_, i) => video({ id: `MANY00000${String(i).padStart(2, '0')}`, title: `n${i}` }));
  const r = await mf.createMediaFinder({ fetchImpl: fakeFetch(() => res(200, page(searchData(many)))) }).find({ query: 'x', mode: 'latest' });
  assert.equal(r.items.length, 10);
});

const ddgPage = (links) => `<html>${links.map(([href, title]) => `<div><a rel="nofollow" class="result__a" href="${href}">${title}</a></div>`).join('')}</html>`;

test('find (TikTok): DuckDuckGo site: search, result links unwrapped, deduped, at most 6, channel from @handle', async () => {
  const links = [];
  for (let i = 0; i < 8; i += 1) {
    const target = `https://www.tiktok.com/@user${i}/video/73000000000000000${i}`;
    links.push([`//duckduckgo.com/l/?uddg=${encodeURIComponent(target)}&amp;rut=abc`, `User ${i} on TikTok: <b>Dance</b> &amp; fun ${i} | TikTok`]);
  }
  links.splice(1, 0, [links[0][0], 'duplicate']);
  links.push(['https://example.com/not-tiktok', 'other']);
  const fetch = fakeFetch((url) => (url.startsWith('https://html.duckduckgo.com/html/') ? res(200, ddgPage(links)) : undefined));
  const r = await mf.createMediaFinder({ fetchImpl: fetch }).find({ query: 'dance trend', platform: 'tiktok' });
  assert.equal(fetch.calls[0].url, `https://html.duckduckgo.com/html/?q=${encodeURIComponent('site:tiktok.com dance trend')}`);
  assert.equal(fetch.calls[0].init.headers.Cookie, undefined);
  assert.equal(r.platform, 'tiktok');
  assert.equal(r.mode, 'play');
  assert.equal(r.items.length, 6);
  assert.deepEqual(
    { key: r.items[0].key, title: r.items[0].title, channel: r.items[0].channel, embedUrl: r.items[0].embedUrl, thumbnail: r.items[0].thumbnail, durationSec: r.items[0].durationSec },
    { key: 'tiktok:730000000000000000', title: 'Dance & fun 0', channel: '@user0', embedUrl: 'https://www.tiktok.com/player/v1/730000000000000000?autoplay=1&rel=0&music_info=1&description=1', thumbnail: '', durationSec: 0 },
  );
});

test('find (Instagram): searches reels; title falls back to "Instagram video"', async () => {
  const fetch = fakeFetch(() => res(200, ddgPage([['https://www.instagram.com/reel/AbCdE123/', '']])));
  const r = await mf.createMediaFinder({ fetchImpl: fetch }).find({ query: 'sunset', platform: 'instagram' });
  assert.equal(fetch.calls[0].url, `https://html.duckduckgo.com/html/?q=${encodeURIComponent('site:instagram.com/reel sunset')}`);
  assert.equal(r.items[0].title, 'Instagram video');
  assert.equal(r.items[0].embedUrl, 'https://www.instagram.com/reel/AbCdE123/embed/');
});

test('find (TikTok, nothing found): falls back to YouTube with a notice', async () => {
  const fetch = fakeFetch((url) => (url.includes('duckduckgo') ? res(200, '<html></html>') : res(200, page(searchData([video({ id: 'YTFALLBACK1', title: 'fallback' })])))));
  const r = await mf.createMediaFinder({ fetchImpl: fetch }).find({ query: 'thing', platform: 'tiktok', related: false });
  assert.equal(r.platform, 'youtube');
  assert.equal(r.items[0].id, 'YTFALLBACK1');
  assert.equal(r.notice, 'TikTok search gave nothing, so these are from YouTube.');
});

test('find: unknown platform values mean YouTube', async () => {
  const fetch = fakeFetch(() => res(200, page(searchData([video({ id: 'YTDEFAULT01', title: 'd' })]))));
  const r = await mf.createMediaFinder({ fetchImpl: fetch }).find({ query: 'x', platform: 'myspace', related: false });
  assert.equal(r.platform, 'youtube');
  assert.ok(fetch.calls[0].url.startsWith('https://www.youtube.com/results?'));
});

test('find (YouTube link): oEmbed for title/channel; related:false → just that video', async () => {
  const id = 'dQw4w9WgXcQ';
  const fetch = fakeFetch((url) => (url.startsWith('https://www.youtube.com/oembed?') ? res(200, JSON.stringify({ title: 'Never Gonna', author_name: 'Rick Astley' })) : undefined));
  const r = await mf.createMediaFinder({ fetchImpl: fetch }).find({ url: `https://youtu.be/${id}`, related: false });
  assert.equal(fetch.calls[0].url, `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`);
  assert.deepEqual(r, { items: [r.items[0]], mode: 'play', platform: 'youtube' });
  assert.equal(r.items[0].title, 'Never Gonna');
  assert.equal(r.items[0].channel, 'Rick Astley');
  assert.equal(r.items[0].pageUrl, `https://www.youtube.com/watch?v=${id}`);
});

test('find (YouTube link): oEmbed failure still plays (default title); related list searches the channel', async () => {
  const id = 'dQw4w9WgXcQ';
  const noInfo = await mf.createMediaFinder({ fetchImpl: fakeFetch(() => res(404, '')) }).find({ url: `https://www.youtube.com/watch?v=${id}`, related: false });
  assert.equal(noInfo.items[0].title, 'YouTube video');

  const fetch = fakeFetch((url) => {
    if (url.includes('/oembed?')) return res(200, JSON.stringify({ title: 'Song', author_name: 'Band' }));
    if (url.includes('/results?')) return res(200, page(searchData([video({ id: 'BANDSONG001', title: 'Other Band song', channel: 'Band' })])));
    if (url.includes('/watch?')) return res(200, page(watchData([])));
    return undefined;
  });
  const r = await mf.createMediaFinder({ fetchImpl: fetch }).find({ url: `https://www.youtube.com/watch?v=${id}` });
  const list = await r.related;
  assert.ok(fetch.calls.some((c) => c.url === `https://www.youtube.com/results?search_query=Band&hl=en`));
  assert.deepEqual(list.map((i) => i.id), ['BANDSONG001']);
});

test('find (other platform link): embed item first; a query adds ranked YouTube results (≤9)', async () => {
  const many = Array.from({ length: 12 }, (_, i) => video({ id: `OTHER0000${String(i).padStart(2, '0')}`, title: `r${i}` }));
  const fetch = fakeFetch((url) => {
    if (url.startsWith('https://vimeo.com/api/oembed.json?')) return res(200, JSON.stringify({ title: 'Vimeo clip', author_name: 'Maker', thumbnail_url: 'https://i.vimeocdn.com/x.jpg' }));
    if (url.includes('/results?')) return res(200, page(searchData(many)));
    return undefined;
  });
  const r = await mf.createMediaFinder({ fetchImpl: fetch }).find({ url: 'https://vimeo.com/76979871', query: 'clip' });
  assert.equal(r.platform, 'vimeo');
  assert.equal(r.related, undefined);
  assert.equal(r.items.length, 10);
  assert.deepEqual(
    { key: r.items[0].key, title: r.items[0].title, channel: r.items[0].channel, thumbnail: r.items[0].thumbnail, embedUrl: r.items[0].embedUrl },
    { key: 'vimeo:76979871', title: 'Vimeo clip', channel: 'Maker', thumbnail: 'https://i.vimeocdn.com/x.jpg', embedUrl: 'https://player.vimeo.com/video/76979871?autoplay=1' },
  );
  const dm = await mf.createMediaFinder({ fetchImpl: fakeFetch(() => undefined) }).find({ url: 'https://dai.ly/x8abcde' });
  assert.equal(dm.items.length, 1);
  assert.equal(dm.items[0].thumbnail, 'https://www.dailymotion.com/thumbnail/video/x8abcde');
  assert.equal(dm.items[0].title, 'Dailymotion video');
  const fb = await mf.createMediaFinder({ fetchImpl: fakeFetch(() => undefined) }).find({ url: 'https://fb.watch/abcDEF/' });
  assert.equal(fb.items[0].title, 'Facebook video');
});

test('related(id): Up next list without live / under-45 s / excluded ids; bad id or failure → []', async () => {
  const fetch = fakeFetch((url) => (url.startsWith('https://www.youtube.com/watch?v=SEEDSEED001&hl=en') ? res(200, page(watchData([
    { compactVideoRenderer: { videoId: 'REL00000001', title: simple('r1'), lengthText: simple('3:00') } },
    { compactVideoRenderer: { videoId: 'REL00000002', title: simple('r2'), lengthText: simple('0:40') } },
    { compactVideoRenderer: { videoId: 'REL00000003', title: simple('r3'), lengthText: simple('3:00'), badges: [{ metadataBadgeRenderer: { style: 'BADGE_STYLE_TYPE_LIVE_NOW' } }] } },
    { compactVideoRenderer: { videoId: 'REL00000004', title: simple('r4'), lengthText: simple('3:00') } },
    { compactVideoRenderer: { videoId: 'SEEDSEED001', title: simple('self'), lengthText: simple('3:00') } },
  ]))) : res(500, '')));
  const f = mf.createMediaFinder({ fetchImpl: fetch });
  assert.deepEqual((await f.related('SEEDSEED001', { exclude: ['REL00000004'] })).map((i) => i.id), ['REL00000001']);
  assert.deepEqual(await f.related('bad'), []);
  assert.deepEqual(await f.related('OTHEROTHER1'), []);
  const withSeed = await f.related('SEEDSEED001', { seed: { title: 'r4 song', channel: 'c', durationSec: 200 } });
  assert.equal(withSeed.length, 2);
});

test('searchYouTube: optional upload filter and limit', async () => {
  const many = Array.from({ length: 40 }, (_, i) => video({ id: `SRCH00000${String(i).padStart(2, '0')}`, title: `s${i}` }));
  const fetch = fakeFetch(() => res(200, page(searchData(many))));
  const f = mf.createMediaFinder({ fetchImpl: fetch });
  assert.equal((await f.searchYouTube('a b')).length, 30);
  assert.equal((await f.searchYouTube('a', { limit: 5, filter: 'XYZ' })).length, 5);
  assert.equal(fetch.calls[1].url, 'https://www.youtube.com/results?search_query=a&hl=en&sp=XYZ');
});
