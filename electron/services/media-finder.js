'use strict';
// Written from docs/cleanroom/pilot.md (clean-room, 23 Dec 2026).
//
// Main-process side of `play_media`. Given words or a link it returns something playable:
//   - words: the best YouTube match (parsed from the results page; no API key, no cost), or a
//     short "what's new" list, or TikTok / Instagram hits found through DuckDuckGo's plain HTML
//     page with a site: filter (their own search wants a login);
//   - a link: the platform's own page URL and official embed URL.
// It never downloads media or pulls out streams; that is a fixed rule (platform terms).

const MAX_ITEMS = 10;
const YT = 'https://www.youtube.com';
const PLATFORM_NAMES = {
  dailymotion: 'Dailymotion',
  facebook: 'Facebook',
  instagram: 'Instagram',
  tiktok: 'TikTok',
  vimeo: 'Vimeo',
  youtube: 'YouTube',
};

// Registrable domains per platform; a host matches when equal or a subdomain.
const HOSTS = new Map([
  ['dai.ly', 'dailymotion'], ['dailymotion.com', 'dailymotion'],
  ['facebook.com', 'facebook'], ['fb.watch', 'facebook'],
  ['instagram.com', 'instagram'],
  ['tiktok.com', 'tiktok'],
  ['vimeo.com', 'vimeo'],
  ['youtu.be', 'youtube'], ['youtube-nocookie.com', 'youtube'], ['youtube.com', 'youtube'],
]);

const DESKTOP_CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const LANG_HEADER = 'en-US,en;q=0.9';
const EU_CONSENT = 'CONSENT=YES+1; SOCS=CAI'; // skips the EU consent interstitial
const MS = { search: 9000, watch: 6000, oembed: 4000 };
const UPLOAD_FILTERS = ['EgIIAw%253D%253D', 'EgIIBA%253D%253D', '']; // this week, this month, any time
const SHORTEST_RELATED = 45;
const SOCIAL_MAX = 6;
const ENOUGH_LATEST = 5;

const VIDEO_ID = /^[\w-]{11}$/;
const INITIAL_DATA_MARKERS = ['var ytInitialData = ', 'window["ytInitialData"] = ', 'ytInitialData = '];

const TEXT = {
  unsupported: 'This link is not a video link Jarvis can play (YouTube, TikTok, Instagram, Facebook, Vimeo, Dailymotion).',
  empty: 'Tell me what to play — a song, a video, or a person or topic.',
  noVideo: (q) => `No video found for "${q}".`,
  noRecent: (q) => `No recent videos found about "${q}".`,
  fallback: (name) => `${name} search gave nothing, so these are from YouTube.`,
};

// ── helpers ─────────────────────────────────────────────────────────

const tidy = (v, max = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function userError(code, message) {
  return Object.assign(new Error(message), { code });
}

function durationSeconds(label) {
  const m = /^(\d{1,2}):(\d\d)(?::(\d\d))?$/.exec(String(label ?? '').trim());
  if (!m) return 0;
  const nums = m.slice(1).filter((x) => x !== undefined).map(Number);
  return nums.reduce((total, n) => total * 60 + n, 0);
}

function cp(n) {
  if (!(n > 0 && n < 0x110000)) return '';
  try { return String.fromCodePoint(n); } catch { return ''; }
}

const SIMPLE_ENTITIES = new Map([['amp', '&'], ['apos', "'"], ['gt', '>'], ['lt', '<'], ['nbsp', ' '], ['quot', '"']]);

function decodeHtml(s) {
  if (s === null || s === undefined) return '';
  return String(s)
    .replace(/&#[xX]([\da-fA-F]{1,6});/g, (_, h) => cp(Number.parseInt(h, 16)))
    .replace(/&#(\d{1,7});/g, (_, d) => cp(Number.parseInt(d, 10)))
    .replace(/&(amp|apos|gt|lt|nbsp|quot);/g, (_, n) => SIMPLE_ENTITIES.get(n));
}

function socialTitle(raw) {
  const steps = [
    [/\s*[|\-–]\s*(?:tiktok|instagram)\s*$/i, ''],
    [/^.{0,60}?\bon (?:tiktok|instagram):\s*/i, ''],
    [/^["“”]([\s\S]*)["“”]$/, '$1'],
  ];
  let text = tidy(raw, 300);
  for (const [re, to] of steps) text = text.replace(re, to);
  return tidy(text, 140);
}

const strippedHost = (u) => u.hostname.toLowerCase().replace(/^(?:www|m|music)\./, '');

function platformOf(host) {
  for (const [domain, platform] of HOSTS) {
    if (host === domain || host.endsWith('.' + domain)) return platform;
  }
  return null;
}

// ── links ───────────────────────────────────────────────────────────

const firstSegment = (u) => u.pathname.split('/').find(Boolean) || '';

const EMBEDDERS = {
  youtube(u, host) {
    let id;
    if (host === 'youtu.be' || host.endsWith('.youtu.be')) id = firstSegment(u);
    else id = u.searchParams.get('v') || (/\/(?:embed|live|shorts|v)\/([\w-]{11})(?:[/?#]|$)/.exec(u.pathname) || [])[1] || '';
    return VIDEO_ID.test(id) ? { id, pageUrl: `${YT}/watch?v=${id}`, platform: 'youtube' } : null;
  },
  tiktok(u) {
    const id = (/\/(?:embed\/v2|player\/v1|video)\/(\d{8,25})(?:\/|$)/.exec(u.pathname) || [])[1];
    if (!id) return null;
    const player = new URL('https://www.tiktok.com/player/v1/' + id);
    player.search = 'autoplay=1&rel=0&music_info=1&description=1';
    return { platform: 'tiktok', id, pageUrl: 'https://www.tiktok.com' + u.pathname, embedUrl: player.href };
  },
  instagram(u) {
    const hit = /^\/(p|reels?|tv)\/([\w-]{5,40})(?:\/|$)/.exec(u.pathname);
    if (!hit) return null;
    const base = `https://www.instagram.com/${hit[1] === 'reels' ? 'reel' : hit[1]}/${hit[2]}/`;
    return { platform: 'instagram', id: hit[2], pageUrl: base, embedUrl: base + 'embed/' };
  },
  facebook(u, host) {
    const looksLikeVideo = host === 'fb.watch' || /\/videos\/|\/watch(?:\/|$)|\/reel\/|\/share\/[rv]\//.test(u.pathname);
    if (!looksLikeVideo) return null;
    const v = u.searchParams.get('v');
    const page = 'https://' + u.hostname + u.pathname + (v ? '?v=' + encodeURIComponent(v) : '');
    const href = encodeURIComponent(page);
    const plugin = `https://www.facebook.com/plugins/video.php?href=${href}&show_text=false&autoplay=true&width=1280`;
    return { platform: 'facebook', id: page, pageUrl: page, embedUrl: plugin };
  },
  vimeo(u) {
    const id = (/^\/(?:video\/)?(\d{5,12})(?:\/|$)/.exec(u.pathname) || [])[1];
    return id ? { embedUrl: `https://player.vimeo.com/video/${id}?autoplay=1`, pageUrl: 'https://vimeo.com/' + id, platform: 'vimeo', id } : null;
  },
  dailymotion(u, host) {
    const short = host === 'dai.ly' || host.endsWith('.dai.ly');
    const id = short ? firstSegment(u) : (/\/video\/([A-Za-z\d]{5,12})/.exec(u.pathname) || [])[1];
    if (!id) return null;
    const site = 'https://www.dailymotion.com/';
    return { embedUrl: `${site}embed/video/${id}?autoplay=1`, pageUrl: `${site}video/${id}`, id, platform: 'dailymotion' };
  },
};

function parseLink(raw) {
  if (raw === null || raw === undefined) return null;
  let u;
  try { u = new URL(String(raw).trim()); } catch { return null; }
  if (!['http:', 'https:'].includes(u.protocol)) return null;
  const host = strippedHost(u);
  const platform = platformOf(host);
  return platform ? EMBEDDERS[platform](u, host) : null;
}

function isAllowedExternal(raw) {
  try {
    const u = new URL(String(raw));
    return u.protocol === 'https:' && Boolean(platformOf(strippedHost(u)));
  } catch {
    return false;
  }
}

// ── reading YouTube pages ───────────────────────────────────────────

/** Text of the JSON object opening at `from`, braces counted outside string literals. */
function objectText(src, from) {
  let level = 0;
  let quoted = false;
  for (let i = from; i < src.length; i += 1) {
    const c = src[i];
    if (quoted) {
      if (c === '\\') i += 1;
      else if (c === '"') quoted = false;
    } else if (c === '"') {
      quoted = true;
    } else if (c === '{') {
      level += 1;
    } else if (c === '}' && --level === 0) {
      return src.slice(from, i + 1);
    }
  }
  return null;
}

function parseInitialData(html) {
  if (typeof html !== 'string') return null;
  for (const marker of INITIAL_DATA_MARKERS) {
    const found = html.indexOf(marker);
    if (found === -1) continue;
    let at = found + marker.length;
    while (/\s/.test(html.charAt(at))) at += 1;
    if (html.charAt(at) !== '{') continue;
    const json = objectText(html, at);
    if (json === null) continue;
    try {
      const obj = JSON.parse(json);
      if (obj && typeof obj === 'object') return obj;
    } catch { /* next marker */ }
  }
  return null;
}

function readText(v) {
  if (typeof v === 'string') return v;
  if (!v || typeof v !== 'object') return '';
  if (typeof v.simpleText === 'string') return v.simpleText;
  if (typeof v.content === 'string') return v.content;
  return Array.isArray(v.runs) ? v.runs.map((r) => (typeof r?.text === 'string' ? r.text : '')).join('') : '';
}

function allStrings(node, bag = [], depth = 0) {
  if (typeof node === 'string') bag.push(node);
  else if (node && typeof node === 'object' && depth < 30) {
    for (const v of Array.isArray(node) ? node : Object.values(node)) allStrings(v, bag, depth + 1);
  }
  return bag;
}

function ytEntry(id, f) {
  const label = tidy(f.duration, 40);
  const flags = { artist: Boolean(f.artist), live: Boolean(f.live), verified: Boolean(f.verified) };
  return {
    id,
    key: 'youtube:' + id,
    platform: 'youtube',
    pageUrl: `${YT}/watch?v=${id}`,
    thumbnail: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
    title: tidy(f.title) || 'YouTube video',
    channel: tidy(f.channel, 80),
    published: tidy(f.published, 40),
    views: tidy(f.views, 40),
    duration: label,
    durationSec: durationSeconds(label),
    ...flags,
  };
}

const stylesIn = (badges) => (Array.isArray(badges) ? badges : [])
  .map((b) => b?.metadataBadgeRenderer?.style)
  .filter((s) => typeof s === 'string');

function fromVideoRenderer(r) {
  const id = String(r?.videoId ?? '');
  if (!VIDEO_ID.test(id)) return null;
  const length = readText(r.lengthText);
  const views = readText(r.shortViewCountText) || readText(r.viewCountText);
  const owner = stylesIn(r.ownerBadges);
  const overlays = Array.isArray(r.thumbnailOverlays) ? r.thumbnailOverlays : [];
  const liveOverlay = overlays.some((o) => o && typeof o === 'object' && Object.values(o).some((v) => v?.style === 'LIVE'));
  return ytEntry(id, {
    title: readText(r.title),
    channel: readText(r.ownerText) || readText(r.longBylineText) || readText(r.shortBylineText),
    duration: length,
    views,
    published: readText(r.publishedTimeText),
    live: stylesIn(r.badges).some((s) => s.includes('LIVE')) || liveOverlay || (!tidy(length) && /watching/i.test(views)),
    verified: owner.some((s) => s.includes('VERIFIED')),
    artist: owner.some((s) => s.includes('VERIFIED_ARTIST')),
  });
}

function fromLockupView(v) {
  const id = String(v?.contentId ?? '');
  if (v?.contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO' || !VIDEO_ID.test(id)) return null;
  const meta = v.metadata?.lockupMetadataViewModel ?? {};
  const rows = meta.metadata?.contentMetadataViewModel?.metadataRows;
  const table = (Array.isArray(rows) ? rows : []).map((row) => (Array.isArray(row?.metadataParts) ? row.metadataParts : []).map((p) => readText(p?.text)));
  const flat = table.flat();
  const pictureTexts = allStrings(v.contentImage).map((s) => s.trim());
  let badgeText = '';
  try { badgeText = JSON.stringify(rows) ?? ''; } catch { badgeText = ''; }
  return ytEntry(id, {
    title: readText(meta.title),
    channel: table[0]?.[0] ?? '',
    duration: pictureTexts.find((s) => /^\d{1,2}(?::\d\d){1,2}$/.test(s)) ?? '',
    views: flat.find((p) => /\bviews?\b|watching/i.test(p)) ?? '',
    published: flat.find((p) => /\bago\b|streamed/i.test(p)) ?? '',
    live: pictureTexts.includes('LIVE') || flat.some((p) => /watching/i.test(p)),
    verified: badgeText.includes('VERIFIED'),
    artist: false,
  });
}

const BLOCKED_KEY_PARTS = ['adlayout', 'adslot', 'channelrenderer', 'movierenderer', 'playlistrenderer', 'pyv',
  'radiorenderer', 'reelitem', 'reelshelf', 'shortslockup'];

function blockedKey(name) {
  const k = name.toLowerCase();
  return k.startsWith('ad') || k.startsWith('promoted') || BLOCKED_KEY_PARTS.some((part) => k.includes(part));
}

function collectVideos(root, limit = 30) {
  const out = [];
  const ids = new Set();
  const walk = (node, depth) => {
    if (out.length >= limit || depth > 60 || node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length && out.length < limit; i += 1) walk(node[i], depth + 1);
      return;
    }
    const renderer = node.videoRenderer || node.compactVideoRenderer;
    if (renderer || node.lockupViewModel) {
      const entry = renderer ? fromVideoRenderer(renderer) : fromLockupView(node.lockupViewModel);
      if (entry && !ids.has(entry.id)) { ids.add(entry.id); out.push(entry); }
      return;
    }
    for (const name of Object.keys(node)) {
      if (out.length >= limit) return;
      if (!blockedKey(name)) walk(node[name], depth + 1);
    }
  };
  walk(root, 0);
  return out;
}

// ── ranking ─────────────────────────────────────────────────────────

const words = (s) => s.split(' ');
const FILLER = new Set(words('a an and by chalao gaana gana ka ke ki ko liye mere mujhe of play please se song songs the video wala wali'));
const ALT_VERSION = words('8d cover dance guitar instrumental karaoke lofi mashup nightcore piano reaction remix reverb ringtone shorts slowed status tutorial')
  .concat(['lo fi', 'sped up']);
const LONG_FORM = words('album bayan compilation dars documentary episode full ghante hour hours interview jukebox lecture live mashup mix movie naat nonstop playlist podcast qawwali')
  .concat(['non stop']);
const NOT_DISTINCTIVE = new Set([...FILLER, ...words('4k 8k audio best feat film for from ft full hd hits in latest lyric lyrical lyrics movie music new now '
  + 'official on out remaster remastered that this to top version video videos visualiser visualizer with you your')]);

function fold(text) {
  return String(text ?? '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

const spaced = (s) => ' ' + s + ' ';
const holds = (haystack, word) => haystack.includes(spaced(word));

function rankForPlay(query, items) {
  const src = Array.isArray(items) ? items : [];
  const q = spaced(fold(query));
  const terms = fold(query).split(' ').filter((w) => w.length > 1 && !FILLER.has(w));
  const longWanted = LONG_FORM.some((w) => holds(q, w));
  const scoreOf = (it, pos) => {
    const title = spaced(fold(it?.title));
    const hay = spaced(fold(`${it?.title ?? ''} ${it?.channel ?? ''}`));
    const secs = Number(it?.durationSec) || 0;
    let s = 100 - pos * 5;
    if (terms.length) s += (terms.filter((w) => holds(hay, w)).length / terms.length) * 30;
    if (ALT_VERSION.some((w) => holds(title, w) && !holds(q, w))) s -= 35;
    if (it?.live && !holds(q, 'live')) s -= 60;
    if (secs > 900 && !longWanted) s -= 30;
    if (secs > 0 && secs < 60) s -= 20;
    s += it?.artist ? 12 : it?.verified ? 5 : 0;
    if (holds(title, 'official') && !holds(q, 'official')) s += 6;
    return s;
  };
  return src
    .map((it, pos) => ({ it, pos, s: scoreOf(it, pos) }))
    .sort((a, b) => b.s - a.s || a.pos - b.pos)
    .map((r) => r.it);
}

function distinctive(text) {
  return fold(text).split(' ').filter((w) => w.length > 2 && !/^\d+$/.test(w) && !NOT_DISTINCTIVE.has(w));
}

function songCore(title, channel) {
  const byChannel = new Set(distinctive(channel));
  for (const part of String(title ?? '').split(/ \| | - | – | — | : |[|([]/)) {
    const ws = distinctive(part);
    if (ws.length === 0) continue;
    const fresh = ws.filter((w) => !byChannel.has(w)).length;
    if (fresh > 0 && fresh * 2 >= ws.length) return ws;
  }
  return [];
}

function orderRelated(seed, pool, versions = new Set()) {
  const sd = seed ?? {};
  const core = songCore(sd.title, sd.channel);
  const coreSet = new Set(core);
  const context = new Set(distinctive(`${sd.title ?? ''} ${sd.channel ?? ''}`).filter((w) => !coreSet.has(w)));
  const channel = fold(sd.channel);
  const secs = Number(sd.durationSec) || 0;
  const maxSecs = secs > 900 ? Infinity : secs > 0 && secs < 600 ? Math.max(720, secs * 3) : 1200;

  const near = [];
  const far = [];
  const alike = [];
  const done = new Set();
  for (const it of Array.isArray(pool) ? pool : []) {
    if (!it || it.id === sd.id || done.has(it.id)) continue;
    done.add(it.id);
    if (it.live || (Number(it.durationSec) || 0) > maxSecs) continue;
    const titleWords = new Set(distinctive(it.title));
    const isVersion = versions?.has(it.id) || (core.length > 0 && core.every((w) => titleWords.has(w)));
    if (isVersion) alike.push(it);
    else if ((channel && fold(it.channel) === channel) || distinctive(`${it.title ?? ''} ${it.channel ?? ''}`).some((w) => context.has(w))) near.push(it);
    else far.push(it);
  }
  return near.concat(far, alike);
}

function orderLatest(items) {
  const all = Array.isArray(items) ? items : [];
  const vod = all.filter((x) => !x.live);
  const streams = all.filter((x) => x.live);
  return [...vod.slice(0, 2), ...streams.slice(0, 1), ...vod.slice(2), ...streams.slice(1)];
}

// Frames (non-YouTube) carry no stats: empty labels, zero length, every flag off.
const NO_STATS = Object.freeze({ artist: false, live: false, verified: false, published: '', views: '', duration: '', durationSec: 0 });

function embedEntry(link, extra = {}) {
  return {
    ...NO_STATS,
    id: link.id,
    platform: link.platform,
    key: link.platform + ':' + link.id,
    embedUrl: link.embedUrl,
    pageUrl: link.pageUrl,
    thumbnail: extra.thumbnail ? String(extra.thumbnail) : '',
    title: tidy(extra.title) || PLATFORM_NAMES[link.platform] + ' video',
    channel: tidy(extra.channel, 80),
  };
}

const handleFrom = (pageUrl) => (/\/(@[^/]+)/.exec(pageUrl) || [])[1] || '';

// ── finder ──────────────────────────────────────────────────────────

function createMediaFinder({ fetchImpl } = {}) {
  const http = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch;
  if (typeof http !== 'function') throw new Error('media finder: no fetch available');

  async function pageText(url, ms, withConsent = true) {
    const headers = { 'Accept-Language': LANG_HEADER, 'User-Agent': DESKTOP_CHROME };
    if (withConsent) headers.Cookie = EU_CONSENT;
    let res;
    try {
      res = await http(url, { method: 'GET', redirect: 'follow', headers, signal: AbortSignal.timeout(ms) });
    } catch (err) {
      // A `code` marks a user-level failure for media-browser; transport errors must not carry one.
      if (err?.code !== undefined) throw new Error(err.message || 'Network error', { cause: err });
      throw err;
    }
    if (res.status < 200 || res.status > 299) throw Object.assign(new Error('HTTP ' + res.status), { status: res.status });
    return res.text();
  }

  async function oembed(url) {
    try {
      const res = await http(url, { method: 'GET', headers: { 'User-Agent': DESKTOP_CHROME }, signal: AbortSignal.timeout(MS.oembed) });
      if (res.status < 200 || res.status > 299) return null;
      const obj = JSON.parse(await res.text());
      return obj && typeof obj === 'object' ? obj : null;
    } catch {
      return null;
    }
  }

  async function searchYouTube(query, { filter = '', limit = 30 } = {}) {
    const sp = filter ? `&sp=${filter}` : '';
    const url = `${YT}/results?search_query=${encodeURIComponent(query)}&hl=en${sp}`;
    const data = parseInitialData(await pageText(url, MS.search));
    if (!data) throw new Error('Could not understand the YouTube response');
    const root = data.contents?.twoColumnSearchResultsRenderer?.primaryContents ?? data.contents ?? data;
    return collectVideos(root, limit).slice(0, limit);
  }

  const searchOrNothing = (query, opts) => searchYouTube(query, opts).catch(() => []);

  async function related(id, { exclude = [], seed = null } = {}) {
    if (!VIDEO_ID.test(String(id ?? ''))) return [];
    try {
      const data = parseInitialData(await pageText(`${YT}/watch?v=${id}&hl=en`, MS.watch));
      const side = data?.contents?.twoColumnWatchNextResults?.secondaryResults;
      if (!side) return [];
      const banned = new Set([id].concat(Array.isArray(exclude) ? exclude : []));
      const list = collectVideos(side, 30)
        .filter((v) => !banned.has(v.id) && !v.live && !(v.durationSec > 0 && v.durationSec < SHORTEST_RELATED));
      return seed ? orderRelated({ durationSec: 0, channel: '', title: '', id, ...seed }, list) : list;
    } catch {
      return [];
    }
  }

  async function relatedFor(seed, extras, extrasAreVersions) {
    const upNext = await related(seed.id);
    const marked = new Set(extrasAreVersions ? extras.map((x) => x.id) : []);
    return orderRelated(seed, upNext.concat(extras), marked).slice(0, MAX_ITEMS - 1);
  }

  async function searchSocial(platform, query) {
    const site = platform === 'tiktok' ? 'tiktok.com' : 'instagram.com/reel';
    const q = encodeURIComponent(`site:${site} ${query}`);
    const html = await pageText(`https://html.duckduckgo.com/html/?q=${q}`, MS.search, false);
    const wanted = platform === 'tiktok' ? /tiktok\.com\/@[\w.-]+\/video\/\d+/ : /instagram\.com\/(?:p|reel)\/[\w-]+/;
    const found = [];
    const ids = new Set();
    for (const [, attrs, inner] of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
      if (found.length >= SOCIAL_MAX) break;
      if (!/class\s*=\s*["'][^"']*\bresult__a\b/.test(attrs)) continue;
      const quoted = /href\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(attrs);
      if (!quoted) continue;
      let target = decodeHtml(quoted[1] ?? quoted[2]);
      try {
        const hop = new URL(target, 'https://duckduckgo.com');
        const real = hop.searchParams.get('uddg');
        if (/(?:^|\.)duckduckgo\.com$/.test(hop.hostname) && real) target = real;
      } catch { continue; }
      const piece = wanted.exec(target);
      const link = piece && parseLink('https://www.' + piece[0]);
      if (!link || ids.has(link.id)) continue;
      ids.add(link.id);
      found.push(embedEntry(link, {
        title: socialTitle(decodeHtml(inner.replace(/<[^>]*>/g, ''))),
        channel: platform === 'tiktok' ? handleFrom(link.pageUrl) : '',
      }));
    }
    return found;
  }

  async function playLink(link, query, wantRelated) {
    if (link.platform === 'youtube') {
      const target = encodeURIComponent(link.pageUrl);
      const info = await oembed(`${YT}/oembed?format=json&url=${target}`);
      const entry = ytEntry(link.id, { title: info?.title, channel: info?.author_name });
      const out = { items: [entry], mode: 'play', platform: 'youtube' };
      if (wantRelated) {
        out.related = (async () => relatedFor(entry, entry.channel ? await searchOrNothing(entry.channel) : [], false))()
          .catch(() => []);
      }
      return out;
    }

    const extra = {};
    if (link.platform === 'tiktok') extra.channel = handleFrom(link.pageUrl);
    if (link.platform === 'dailymotion') extra.thumbnail = 'https://www.dailymotion.com/thumbnail/video/' + link.id;
    if (link.platform === 'vimeo') {
      const target = encodeURIComponent(link.pageUrl);
      const info = await oembed(`https://vimeo.com/api/oembed.json?url=${target}`);
      if (info) Object.assign(extra, { title: info.title, channel: info.author_name, thumbnail: typeof info.thumbnail_url === 'string' ? info.thumbnail_url : '' });
    }
    const items = [embedEntry(link, extra)];
    if (query) items.push(...rankForPlay(query, await searchOrNothing(query)).slice(0, MAX_ITEMS - 1));
    return { items, mode: 'play', platform: link.platform };
  }

  async function latest(query) {
    const gathered = [];
    const ids = new Set();
    for (const filter of UPLOAD_FILTERS) {
      for (const v of await searchOrNothing(query, { filter })) {
        const tooShort = v.durationSec > 0 && v.durationSec < SHORTEST_RELATED;
        if (!tooShort && !ids.has(v.id)) { ids.add(v.id); gathered.push(v); }
      }
      if (gathered.length >= ENOUGH_LATEST) break;
    }
    if (gathered.length === 0) throw userError('NOT_FOUND', TEXT.noRecent(query));
    return { items: orderLatest(gathered).slice(0, MAX_ITEMS), mode: 'latest', platform: 'youtube' };
  }

  async function find(request = {}) {
    const ask = request ?? {};
    const query = tidy(ask.query, 200);
    const mode = ask.mode === 'latest' ? 'latest' : 'play';
    const platform = ['instagram', 'tiktok'].includes(ask.platform) ? ask.platform : 'youtube';
    const wantRelated = ask.related !== false;

    if (ask.url) {
      const link = parseLink(ask.url);
      if (!link) throw userError('UNSUPPORTED_LINK', TEXT.unsupported);
      return playLink(link, query, wantRelated);
    }
    if (!query) throw userError('EMPTY_QUERY', TEXT.empty);

    if (platform !== 'youtube') {
      const hits = await searchSocial(platform, query).catch(() => []);
      if (hits.length > 0) return { items: hits.slice(0, MAX_ITEMS), mode, platform };
      const yt = await find({ query, mode, related: ask.related });
      return { ...yt, notice: TEXT.fallback(PLATFORM_NAMES[platform]) };
    }
    if (mode === 'latest') return latest(query);

    const results = await searchYouTube(query);
    if (results.length === 0) throw userError('NOT_FOUND', TEXT.noVideo(query));
    const [best, ...others] = rankForPlay(query, results);
    const out = { items: [best], mode, platform };
    if (wantRelated) out.related = relatedFor(best, others, true).catch(() => []);
    return out;
  }

  return { find, related, searchYouTube, parseLink };
}

module.exports = {
  MAX_ITEMS,
  PLATFORM_NAMES,
  collectVideos,
  createMediaFinder,
  decodeHtml,
  durationSeconds,
  isAllowedExternal,
  orderLatest,
  orderRelated,
  parseInitialData,
  parseLink,
  rankForPlay,
  socialTitle,
};
