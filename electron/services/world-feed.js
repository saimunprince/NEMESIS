'use strict';
// Written from docs/cleanroom/pilot.md (clean-room, 23 Dec 2026).
//
// Headlines for the World page card and the daily brief. Source: the open GDELT article index.
// Nothing from outside is trusted: links must belong to a short list of outlets, text loses
// markup and invisible characters, and pictures are size- and header-checked here and handed to
// the renderer only as small data: URLs, so the renderer never loads a remote resource.

const crypto = require('crypto');
const fsp = require('fs').promises;
const path = require('path');

const API = 'https://api.gdeltproject.org/api/v2/doc/doc';
const UA = 'Jarvis-Desktop/WorldFeed';
const CREDIT = Object.freeze({ attribution: 'GDELT Project', attributionUrl: 'https://www.gdeltproject.org/' });

const HOUR_MS = 36e5;
const CAP = {
  items: 20,
  topicSeed: 6,
  outlet: 5,
  freshCount: 8,
  freshAge: 24 * HOUR_MS,
  maxAge: 72 * HOUR_MS,
  carryAge: 36 * HOUR_MS,
  body: 2 * 1024 * 1024,
  picture: 3 * 1024 * 1024,
  thumbs: 8,
  thumbWorkers: 4,
  thumbChars: 200 * 1024,
  url: 2048,
  title: 160,
  country: 60,
};

const TIMING_DEFAULTS = {
  backoffMs: 9e5,
  firstLoadTimeoutMs: 2e4,
  forceMinGapMs: 6e4,
  queryGapMs: 6e3,
  requestTimeoutMs: 2.5e4,
  retryDelayMs: 1e4,
  thumbTimeoutMs: 8e3,
  ttlMs: 4 * HOUR_MS,
};

// topic -> [domain, display name]. Topic order is query order.
const DESKS = {
  world: [
    ['abc.net.au', 'ABC News (AU)'], ['aljazeera.com', 'Al Jazeera'], ['apnews.com', 'AP News'],
    ['bbc.co.uk', 'BBC'], ['dw.com', 'DW'], ['france24.com', 'France 24'], ['npr.org', 'NPR'],
    ['reuters.com', 'Reuters'], ['theguardian.com', 'The Guardian'],
  ],
  science: [
    ['arstechnica.com', 'Ars Technica'], ['livescience.com', 'Live Science'], ['nasa.gov', 'NASA'],
    ['nature.com', 'Nature'], ['phys.org', 'Phys.org'], ['space.com', 'Space.com'],
    ['techcrunch.com', 'TechCrunch'], ['theverge.com', 'The Verge'], ['wired.com', 'WIRED'],
  ],
};
const TOPIC_ORDER = ['world', 'science'];
const OUTLET_LIST = TOPIC_ORDER.flatMap((topic) => DESKS[topic].map(([domain, name]) => ({ topic, domain, name })));
// `domain:` in GDELT matches substrings; these four would pull in unrelated sites.
const STRICT = new Set(['apnews.com', 'dw.com', 'npr.org', 'space.com']);

const LISTING_PATHS = new Set(('audio author authors categories category hub iplayer podcast podcasts profile '
  + 'profiles programmes section sections sounds tag tags topic topics').split(' '));
const TRACKERS = /^(?:at_.*|cmpid|fbclid|gclid|ocid|utm_.*)$/i;
const CODE_SHAPE = /^[a-z][a-z-]{1,23}$/;
const THUMB_SHAPE = /^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/;

// ── text ────────────────────────────────────────────────────────────

const ENTITY = {
  Aacute: 'Á', aacute: 'á', Acirc: 'Â', acirc: 'â', Agrave: 'À', agrave: 'à', amp: '&', apos: "'",
  Aring: 'Å', aring: 'å', Atilde: 'Ã', atilde: 'ã', Auml: 'Ä', auml: 'ä', bdquo: '„', bull: '•',
  Ccedil: 'Ç', ccedil: 'ç', copy: '©', deg: '°', Eacute: 'É', eacute: 'é', Ecirc: 'Ê', ecirc: 'ê',
  Egrave: 'È', egrave: 'è', euml: 'ë', Euml: 'Ë', euro: '€', gt: '>', hellip: '…', Iacute: 'Í',
  iacute: 'í', Icirc: 'Î', icirc: 'î', Igrave: 'Ì', igrave: 'ì', Iuml: 'Ï', iuml: 'ï', laquo: '«',
  ldquo: '“', lsquo: '‘', lt: '<', mdash: '—', middot: '·', nbsp: ' ', ndash: '–', Ntilde: 'Ñ',
  ntilde: 'ñ', Oacute: 'Ó', oacute: 'ó', Ocirc: 'Ô', ocirc: 'ô', Ograve: 'Ò', ograve: 'ò', Oslash: 'Ø',
  oslash: 'ø', Otilde: 'Õ', otilde: 'õ', Ouml: 'Ö', ouml: 'ö', pound: '£', quot: '"', raquo: '»',
  rdquo: '”', reg: '®', rsquo: '’', sbquo: '‚', szlig: 'ß', trade: '™', Uacute: 'Ú', uacute: 'ú',
  Ucirc: 'Û', ucirc: 'û', Ugrave: 'Ù', ugrave: 'ù', Uuml: 'Ü', uuml: 'ü', Yacute: 'Ý', yacute: 'ý', yuml: 'ÿ',
};

function charFor(cp) {
  const bad = !Number.isFinite(cp) || cp < 1 || cp > 0x10ffff || (cp >= 0xd800 && cp < 0xe000);
  return bad ? '' : String.fromCodePoint(cp);
}

const ENTITY_RE = /&(?:#(\d+)|#[xX]([\da-fA-F]+)|([A-Za-z][\dA-Za-z]*));/g;
function unescapeHtml(text) {
  return text.replace(ENTITY_RE, (all, dec, hex, name) => {
    if (dec !== undefined) return charFor(Number.parseInt(dec, 10));
    if (hex !== undefined) return charFor(Number.parseInt(hex, 16));
    return Object.hasOwn(ENTITY, name) ? ENTITY[name] : all;
  });
}

const MARKUP = /<[^>]*>/g;
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

function plainText(raw) {
  if (raw === null || raw === undefined) return '';
  const once = String(raw).replace(MARKUP, ' ');
  // Feeds often escape twice (&amp;#39;), so unescape two rounds before the second strip.
  return unescapeHtml(unescapeHtml(once)).replace(MARKUP, ' ').replace(HIDDEN, ' ').replace(/\s+/g, ' ').trim();
}

const squeeze = (s) => String(s ?? '').toLowerCase().replace(/[^a-z\d]/g, '');

function dropSourceTail(headline, outlet) {
  const marks = [outlet.name, outlet.domain, outlet.domain.split('.')[0]].map(squeeze).filter((m) => m.length > 1);
  let text = headline;
  for (let pass = 0; pass < 2; pass += 1) {
    const tail = /\s[|\-–—]\s(?!.*\s[|\-–—]\s)(.{2,40})$/.exec(text);
    if (!tail || !marks.some((m) => squeeze(tail[1]).includes(m))) return text;
    text = text.slice(0, tail.index).trim();
  }
  return text;
}

function shorten(headline) {
  if (headline.length <= CAP.title) return headline;
  let piece = headline.slice(0, CAP.title - 1);
  const gap = piece.lastIndexOf(' ');
  if (gap > CAP.title * 0.6) piece = piece.slice(0, gap);
  return piece.replace(/[\s,;:.\-–—]+$/, '') + '…';
}

const SPACING_FIXES = [
  [/united kingdom/g, 'UK'],
  [/united states/g, 'US'],
  [/(\d)\s*:\s*(\d)/g, '$1:$2'],
  [/([\p{L}\p{N}]) - (\p{Ll})/gu, '$1-$2'],
  [/\s+([,.;:!?%)\]}])/g, '$1'],
  [/([(\[{])\s+/g, '$1'],
];

function headlineFor(raw, outlet) {
  let text = plainText(raw);
  for (const [re, to] of SPACING_FIXES) text = text.replace(re, to);
  return shorten(dropSourceTail(text, outlet).trim());
}

const countryFor = (raw) => plainText(raw).slice(0, CAP.country) || null;

// ── links ───────────────────────────────────────────────────────────

/** Normalised https URL string, or null when the link is not acceptable at all. */
function httpsOnly(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed.length > CAP.url) return null;
  let parsed;
  try { parsed = new URL(trimmed); } catch { return null; }
  const portOk = parsed.port === '' || parsed.port === '443';
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !portOk) return null;
  return parsed.hostname.includes('.') ? parsed.href : null;
}

const bareHost = (href) => new URL(href).hostname.toLowerCase().replace(/\.$/, '');

function deskOf(href) {
  const host = bareHost(href);
  return OUTLET_LIST.find((o) => host === o.domain || host.endsWith('.' + o.domain)) || null;
}

const listingPage = (href) => new URL(href).pathname.split('/').some((part) => LISTING_PATHS.has(part.toLowerCase()));

const PRIVATE_SUFFIX = /\.(?:corp|home|internal|lan|local|localhost)$/;
function pictureUrl(raw) {
  const href = httpsOnly(raw);
  if (href === null) return null;
  const host = bareHost(href);
  const isIp = /^[\d.]+$/.test(host) || host[0] === '[';
  return isIp || host === 'localhost' || PRIVATE_SUFFIX.test(host) ? null : href;
}

const idFor = (href) => crypto.createHash('sha256').update(href).digest('hex').slice(0, 16);

function sameStoryTitle(title) {
  return title.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function sameStoryLink(href) {
  const u = new URL(href);
  const host = u.hostname.toLowerCase().replace(/^(?:amp|m|mobile|www)\./, '');
  const kept = [];
  for (const [k, v] of u.searchParams) if (!TRACKERS.test(k)) kept.push([k, v]);
  kept.sort(([a], [b]) => (a === b ? 0 : a < b ? -1 : 1));
  const query = kept.map(([k, v]) => k + '=' + v).join('&');
  return (host === 'bbc.co.uk' ? 'bbc.com' : host) + u.pathname.replace(/\/+$/, '') + '?' + query;
}

function seenAt(stamp) {
  const parts = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(typeof stamp === 'string' ? stamp : '');
  if (!parts) return NaN;
  const [yr, mon, day, hr, min, sec] = parts.slice(1).map(Number);
  const valid = mon >= 1 && mon <= 12 && day >= 1 && day <= 31 && hr <= 23 && min <= 59 && sec <= 59;
  return valid ? Date.UTC(yr, mon - 1, day, hr, min, sec) : NaN;
}

// ── articles ────────────────────────────────────────────────────────

function publicItem(href, title, when, desk, country, image) {
  return { id: idFor(href), title, url: href, source: desk.name, domain: desk.domain, publishedAt: when, image, country, topic: desk.topic };
}

/** Raw GDELT article -> { item, picture } or null when it must be dropped. */
function fromArticle(article, clock) {
  if (!article || typeof article !== 'object') return null;
  const href = httpsOnly(article.url);
  const desk = href && deskOf(href);
  if (!desk || listingPage(href)) return null;
  const lang = article.language;
  if (lang !== undefined && lang !== null && lang !== '' && String(lang).trim().toLowerCase() !== 'english') return null;
  const seen = seenAt(article.seendate);
  if (Number.isNaN(seen) || clock - seen > CAP.maxAge) return null;
  const title = headlineFor(article.title, desk);
  if (title.length < 12) return null;
  return {
    item: publicItem(href, title, Math.min(seen, clock), desk, countryFor(article.sourcecountry), null),
    picture: pictureUrl(article.socialimage),
  };
}

// ── picking ─────────────────────────────────────────────────────────

function byRecency(x, y) {
  const d = y.item.publishedAt - x.item.publishedAt;
  if (d) return d;
  if (x.item.title === y.item.title) return 0;
  return x.item.title < y.item.title ? -1 : 1;
}

function dedupe(sorted) {
  const titleSeen = new Set();
  const linkSeen = new Set();
  return sorted.filter(({ item }) => {
    const tk = sameStoryTitle(item.title);
    if (!tk) return false;
    const lk = sameStoryLink(item.url);
    if (titleSeen.has(tk) || linkSeen.has(lk)) return false;
    titleSeen.add(tk);
    linkSeen.add(lk);
    return true;
  });
}

function moveTo(list, from, to) {
  if (from > to) list.splice(to, 0, ...list.splice(from, 1));
}

function pickHeadlines(cands, clock) {
  const unique = dedupe([...cands].sort(byRecency));
  const recent = unique.filter(({ item }) => clock - item.publishedAt <= CAP.freshAge);
  const pool = recent.length >= CAP.freshCount ? recent : unique;

  const picked = new Set();
  const perDesk = {};
  const full = () => picked.size >= CAP.items;
  const add = (c) => { picked.add(c); perDesk[c.item.domain] = (perDesk[c.item.domain] || 0) + 1; };
  const underCap = (c) => (perDesk[c.item.domain] || 0) < CAP.outlet;

  for (const topic of TOPIC_ORDER) {
    let taken = 0;
    for (const c of pool) {
      if (full() || taken === CAP.topicSeed) break;
      if (c.item.topic === topic && !picked.has(c) && underCap(c)) { add(c); taken += 1; }
    }
  }
  for (const c of pool) if (!full() && !picked.has(c) && underCap(c)) add(c);
  for (const c of pool) if (!full() && !picked.has(c)) add(c);

  const out = [...picked].sort(byRecency);
  if (out.length >= 3) {
    const lead = out[0].item;
    let k = out.findIndex((c, n) => n > 0 && c.item.topic !== lead.topic && c.item.domain !== lead.domain);
    if (k === -1) k = out.findIndex((c, n) => n > 0 && c.item.domain !== lead.domain);
    moveTo(out, k, 1);
    const next = out[1].item;
    moveTo(out, out.findIndex((c, n) => n > 1 && c.item.domain !== lead.domain && c.item.domain !== next.domain), 2);
  }
  return out;
}

// ── bodies ──────────────────────────────────────────────────────────

/** Whole body as a Buffer, or null once more than `limit` bytes have arrived. */
async function bodyUpTo(res, limit) {
  const stream = res.body;
  if (stream && typeof stream.getReader === 'function') {
    const reader = stream.getReader();
    const chunks = [];
    let total = 0;
    for (let step = await reader.read(); !step.done; step = await reader.read()) {
      total += step.value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(Buffer.from(step.value));
    }
    return Buffer.concat(chunks);
  }
  const whole = Buffer.from(await res.arrayBuffer());
  return whole.length > limit ? null : whole;
}

function dropBody(res) {
  try { res?.body?.cancel?.()?.catch?.(() => {}); } catch { /* nothing to free */ }
}

function fixLooseJson(text) {
  // Control characters become spaces; a backslash that does not open a legal escape is doubled.
  return text.replace(/[\u0000-\u001f]/g, ' ').replace(/\\(u[\da-fA-F]{4}|["\\/bfnrt])?/g, (m, legal) => (legal ? m : '\\\\'));
}

function readArticles(text) {
  const body = text.replace(/^\ufeff/, '').trim();
  if (body === '') return { ok: true, articles: [] };
  if (!body.startsWith('{')) return { ok: false, code: 'bad-response' };
  let parsed;
  try { parsed = JSON.parse(body); } catch {
    try { parsed = JSON.parse(fixLooseJson(body)); } catch { return { ok: false, code: 'bad-response' }; }
  }
  return { ok: true, articles: Array.isArray(parsed?.articles) ? parsed.articles : [] };
}

// ── pictures ────────────────────────────────────────────────────────

function pngSize(b) {
  const sig = b.length >= 24 && b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a;
  return sig && b.toString('latin1', 12, 16) === 'IHDR' ? [b.readUInt32BE(16), b.readUInt32BE(20)] : null;
}

function jpegSize(b) {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let at = 2;
  while (at + 3 < b.length) {
    if (b[at] !== 0xff) { at += 1; continue; }
    let kind = b[at + 1];
    while (kind === 0xff && at + 2 < b.length) { at += 1; kind = b[at + 1]; }
    const standalone = kind === 0x01 || kind === 0xd8 || (kind >= 0xd0 && kind <= 0xd7);
    if (standalone) { at += 2; continue; }
    if (kind === 0xd9 || kind === 0xda || at + 3 >= b.length) return null;
    const frame = kind >= 0xc0 && kind <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(kind);
    if (frame) return at + 8 < b.length ? [b.readUInt16BE(at + 7), b.readUInt16BE(at + 5)] : null;
    const span = b.readUInt16BE(at + 2);
    if (span < 2) return null;
    at += 2 + span;
  }
  return null;
}

function decodable(buf) {
  const dims = pngSize(buf) || jpegSize(buf);
  if (!dims) return false;
  const [w, h] = dims;
  return Math.min(w, h) >= 32 && w * h <= 4e7;
}

const goodThumb = (v) => typeof v === 'string' && v.length <= CAP.thumbChars && THUMB_SHAPE.test(v);

// ── factory ─────────────────────────────────────────────────────────

function gdeltRequest(topic) {
  const terms = DESKS[topic].map(([d]) => (STRICT.has(d) ? 'domainis:' : 'domain:') + d);
  const u = new URL(API);
  const params = [
    ['query', '(' + terms.join(' OR ') + ') sourcelang:english'],
    ['mode', 'ArtList'], ['format', 'json'], ['maxrecords', '150'], ['timespan', '72h'], ['sort', 'DateDesc'],
  ];
  for (const [k, v] of params) u.searchParams.set(k, v);
  return u.toString();
}

function pickTimings(given) {
  const t = { ...TIMING_DEFAULTS };
  for (const name of Object.keys(t)) {
    const v = given?.[name];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) t[name] = v;
  }
  return t;
}

const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const isAbort = (err) => err?.name === 'AbortError' || err?.name === 'TimeoutError';

function createWorldFeed(options) {
  const cfg = options ?? {};
  if (typeof cfg.fetchImpl !== 'function') throw new TypeError('world feed: fetchImpl must be a function');
  const net = cfg.fetchImpl;
  const file = cfg.cacheFile || null;
  const clock = typeof cfg.now === 'function' ? cfg.now : Date.now;
  const wait = typeof cfg.sleep === 'function' ? cfg.sleep : pause;
  const thumbMaker = typeof cfg.makeThumbnail === 'function' ? cfg.makeThumbnail : null;
  const t = pickTimings(cfg.timings);

  function log(kind, text) {
    const sink = cfg.logger;
    if (!sink) return;
    try {
      const fn = typeof sink[kind] === 'function' ? sink[kind] : sink.log;
      if (typeof fn === 'function') fn.call(sink, '[WorldFeed] ' + text);
    } catch { /* never let logging break the feed */ }
  }

  let held = [];
  let fetchedAt = null;
  let lastAttemptAt = 0;
  let nextRefreshAt = 0;
  let lastError = null;
  const pictures = new Map(); // item id -> vetted picture URL; kept out of every public shape
  const subscribers = new Set();
  let waiters = [];
  let current = null;
  let loaded = null;
  let saving = Promise.resolve();

  function view() {
    const aged = held.length > 0 && (!fetchedAt || clock() - fetchedAt > t.ttlMs);
    const snap = {
      ok: true,
      items: [...held],
      fetchedAt,
      stale: Boolean(lastError) || aged,
      refreshing: current !== null,
      ...CREDIT,
    };
    if (lastError) snap.error = lastError;
    return snap;
  }

  const fingerprint = (list) => list.map((it) => it.id + (it.image ? '+' : '-')).join('|');

  function releaseWaiters() {
    const list = waiters;
    waiters = [];
    list.forEach((go) => go());
  }

  function show(items, when) {
    held = items;
    fetchedAt = when;
    lastError = null;
    if (items.length > 0) releaseWaiters();
  }

  // ── cache file ──

  function trustCached(raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.url !== 'string') return null;
    const href = httpsOnly(raw.url);
    if (href !== raw.url) return null;
    const desk = deskOf(href);
    if (!desk || listingPage(href)) return null;
    const when = raw.publishedAt;
    if (typeof when !== 'number' || !Number.isFinite(when) || when <= 0) return null;
    const title = shorten(plainText(raw.title));
    if (title.length < 12) return null;
    const item = publicItem(href, title, when, desk, countryFor(raw.country), goodThumb(raw.image) ? raw.image : null);
    item.topic = TOPIC_ORDER.includes(raw.topic) ? raw.topic : 'world';
    return item;
  }

  const posNum = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

  async function readFile() {
    if (!file) return;
    let raw;
    try {
      raw = await fsp.readFile(file, 'utf8');
    } catch (err) {
      if (err?.code !== 'ENOENT') log('warn', 'could not read cache: ' + (err?.message ?? err));
      return;
    }
    let saved = null;
    try { saved = JSON.parse(raw); } catch { saved = null; }
    if (saved?.version !== 1 || !Array.isArray(saved.items)) {
      log('warn', 'cache file corrupt, ignored');
      return;
    }
    held = saved.items.slice(0, CAP.items).map(trustCached).filter(Boolean);
    fetchedAt = posNum(saved.fetchedAt) || null;
    lastAttemptAt = posNum(saved.lastAttemptAt);
    nextRefreshAt = Math.min(posNum(saved.nextRefreshAt), clock() + t.ttlMs);
    lastError = typeof saved.lastError === 'string' && CODE_SHAPE.test(saved.lastError) ? saved.lastError : null;
  }

  const ready = () => {
    loaded ??= readFile().catch((err) => log('warn', 'cache load failed: ' + err?.message));
    return loaded;
  };

  async function moveIntoPlace(from, to) {
    for (let tries = 0; ; tries += 1) {
      try { return await fsp.rename(from, to); } catch (err) {
        // EPERM/EBUSY/EACCES on a rename are Windows file locks (scanners, indexers): try again shortly.
        if (!['EACCES', 'EBUSY', 'EPERM'].includes(err?.code) || tries === 3) throw err;
        await pause(40 * (tries + 1));
      }
    }
  }

  async function writeFile() {
    const scratch = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    const doc = { version: 1, fetchedAt, lastAttemptAt, nextRefreshAt, lastError, items: held };
    try {
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await fsp.writeFile(scratch, JSON.stringify(doc), 'utf8');
      await moveIntoPlace(scratch, file);
    } catch (err) {
      log('warn', 'could not save cache: ' + (err?.message ?? err));
      await fsp.unlink(scratch).catch(() => {});
    }
  }

  function save() {
    if (!file) return Promise.resolve();
    saving = saving.then(writeFile, writeFile);
    return saving;
  }

  // ── network ──

  async function askOnce(topic) {
    const ctl = new AbortController();
    let ours = false;
    const timer = setTimeout(() => { ours = true; ctl.abort(); }, t.requestTimeoutMs);
    const thrown = (err) => ({ ok: false, code: ours || isAbort(err) ? 'timeout' : 'network', retry: !ours });
    try {
      let res;
      try {
        res = await net(gdeltRequest(topic), {
          method: 'GET',
          credentials: 'omit',
          headers: { Accept: 'application/json', 'User-Agent': UA },
          signal: ctl.signal,
        });
      } catch (err) {
        return thrown(err);
      }
      const st = res.status;
      if (st === 429 || st < 200 || st > 299) {
        dropBody(res);
        return st === 429 ? { ok: false, code: 'rate-limited', retry: true } : { ok: false, code: 'http-error', retry: st >= 500 };
      }
      let bytes;
      try { bytes = await bodyUpTo(res, CAP.body); } catch (err) { return thrown(err); }
      if (bytes === null) return { ok: false, code: 'too-large', retry: false };
      const parsed = readArticles(bytes.toString('utf8'));
      return parsed.ok ? parsed : { ...parsed, retry: false };
    } finally {
      clearTimeout(timer);
    }
  }

  async function ask(topic) {
    let out = await askOnce(topic);
    for (let n = 1; n <= 2 && !out.ok && out.retry; n += 1) {
      await wait(t.retryDelayMs * n);
      out = await askOnce(topic);
    }
    if (!out.ok && !CODE_SHAPE.test(out.code)) out.code = 'network';
    return { ...out, topic };
  }

  // ── thumbnails ──

  async function fetchPicture(start) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), t.thumbTimeoutMs);
    try {
      let target = pictureUrl(start);
      for (let hops = 0; target && hops <= 3; hops += 1) {
        const res = await net(target, {
          method: 'GET',
          redirect: 'manual',
          credentials: 'omit',
          headers: { Accept: 'image/jpeg,image/png;q=0.9,image/*;q=0.1', 'User-Agent': UA },
          signal: ctl.signal,
        });
        const header = (n) => res.headers?.get?.(n) ?? null;
        if (res.status > 299 && res.status < 400) {
          dropBody(res);
          const where = header('location');
          if (!where) return null;
          try { target = pictureUrl(new URL(where, target).href); } catch { return null; }
          continue;
        }
        const kind = String(header('content-type') || '').toLowerCase();
        const size = Number(header('content-length') || 0);
        if (res.status < 200 || res.status > 299 || !kind.startsWith('image/') || size > CAP.picture) {
          dropBody(res);
          return null;
        }
        return await bodyUpTo(res, CAP.picture);
      }
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function addThumbs(items) {
    if (!thumbMaker) return;
    const todo = items.filter((it) => !it.image && pictures.has(it.id)).slice(0, CAP.thumbs);
    const worker = async () => {
      for (let it = todo.shift(); it; it = todo.shift()) {
        try {
          const bytes = await fetchPicture(pictures.get(it.id));
          if (!bytes || !decodable(bytes)) continue;
          const made = await thumbMaker(bytes);
          if (goodThumb(made)) it.image = made;
        } catch {
          it.image = null;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CAP.thumbWorkers, todo.length) }, worker));
  }

  // ── refresh cycle ──

  const toCandidates = (articles, at) => articles.map((a) => fromArticle(a, at)).filter(Boolean);

  async function cycle() {
    const before = held;
    lastAttemptAt = clock();
    const outcomes = [];
    for (const [n, topic] of TOPIC_ORDER.entries()) {
      if (n > 0) await wait(t.queryGapMs);
      const out = await ask(topic);
      outcomes.push(out);
      if (n === 0 && out.ok && held.length === 0) {
        const at = clock();
        const quick = pickHeadlines(toCandidates(out.articles, at), at);
        if (quick.length > 0) {
          quick.forEach(({ item, picture }) => { if (picture) pictures.set(item.id, picture); });
          show(quick.map((c) => c.item), at);
        }
      }
    }

    const at = clock();
    const good = outcomes.filter((o) => o.ok);
    const bad = outcomes.filter((o) => !o.ok);
    const pool = good.flatMap((o) => toCandidates(o.articles, at));
    if (good.length > 0 && bad.length > 0) {
      const missing = new Set(bad.map((o) => o.topic));
      for (const it of before) {
        if (missing.has(it.topic) && at - it.publishedAt < CAP.carryAge) pool.push({ item: { ...it }, picture: null });
      }
    }
    const chosen = good.length > 0 ? pickHeadlines(pool, at) : [];

    if (chosen.length === 0) {
      held = before;
      lastError = bad.length > 0 ? bad[0].code : 'no-headlines';
      nextRefreshAt = at + t.backoffMs;
      log('warn', 'no new headlines: ' + lastError);
      await save();
      return;
    }

    const knownThumbs = new Map();
    for (const it of [...before, ...held]) if (it.image) knownThumbs.set(it.id, it.image);
    pictures.clear();
    const items = chosen.map(({ item, picture }) => {
      if (picture) pictures.set(item.id, picture);
      return { ...item, image: item.image || knownThumbs.get(item.id) || null };
    });

    nextRefreshAt = at + (bad.length > 0 ? t.backoffMs : t.ttlMs);
    show(items, at);
    await addThumbs(items);
    held = [...items];
    await save();
    log('info', `${items.length} headlines, ${items.filter((it) => it.image).length} with a picture, ${bad.length} topic(s) failed`);
  }

  function refresh() {
    if (current) return current;
    const mark = fingerprint(held);
    current = (async () => {
      let broke = false;
      try {
        await cycle();
      } catch (err) {
        broke = true;
        lastError = 'internal';
        nextRefreshAt = clock() + t.backoffMs;
        log('warn', 'refresh crashed: ' + err?.message);
      }
      current = null;
      releaseWaiters();
      const payload = { ...view(), changed: broke || fingerprint(held) !== mark };
      for (const fn of [...subscribers]) {
        try { fn(payload); } catch (err) { log('warn', 'listener threw: ' + err?.message); }
      }
    })();
    return current;
  }

  // ── public ──

  async function get({ force = false } = {}) {
    try {
      await ready();
      const at = clock();
      const wentBack = at < lastAttemptAt - t.forceMinGapMs;
      const due = at >= nextRefreshAt || wentBack;
      const forcedOk = Boolean(force) && (wentBack || at - lastAttemptAt >= t.forceMinGapMs);
      if (current === null && (due || forcedOk)) refresh();
      if (held.length === 0 && current !== null) {
        let timer = null;
        await Promise.race([
          current,
          new Promise((go) => waiters.push(go)),
          new Promise((go) => { timer = setTimeout(go, t.firstLoadTimeoutMs); timer.unref?.(); }),
        ]);
        clearTimeout(timer);
      }
    } catch (err) {
      log('warn', 'get failed: ' + err?.message);
    }
    return view();
  }

  function open(url) {
    const fits = typeof url === 'string' && url.length > 0 && url.length <= CAP.url;
    return fits && httpsOnly(url) === url && held.some((it) => it.url === url);
  }

  function onUpdate(fn) {
    if (typeof fn !== 'function') return () => {};
    subscribers.add(fn);
    return () => subscribers.delete(fn);
  }

  return {
    get,
    open,
    onUpdate,
    // For tests only; the app never calls these.
    _refresh: async () => { await ready(); return refresh(); },
    _state: () => ({ items: [...held], fetchedAt, lastAttemptAt, nextRefreshAt, error: lastError, refreshing: current !== null }),
    _whenIdle: async () => { await ready(); if (current) await current; await saving; },
  };
}

module.exports = { createWorldFeed };
