'use strict';
// SEC-03: the Content-Security-Policy main.js puts on the app's own pages (setupSession).
// Read from the source, as geo.test.js does: main.js cannot be loaded without Electron.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');

function policy() {
  const main = require('./_main-source').mainSource();
  const block = /const csp = \[([\s\S]*?)\]\.join\('; '\);/.exec(main);
  assert.ok(block, 'the policy is a list joined with "; " in setupSession');
  const lines = [...block[1].matchAll(/^\s*(["'])(.*)\1,\s*$/gm)].map((m) => m[2]);
  const map = new Map();
  for (const line of lines) {
    const [name, ...sources] = line.split(/\s+/);
    assert.equal(map.has(name), false, `${name} is set once`);
    map.set(name, sources);
  }
  return map;
}

test('SEC-03: frames only from the app itself and the two video players the page can embed', () => {
  const frames = policy().get('frame-src');
  assert.deepEqual(frames, ["'self'", 'https://www.youtube-nocookie.com', 'https://player.vimeo.com']);
  // No whole scheme and no wildcard: a page (or an injected one) cannot frame an arbitrary site,
  // a data: document or a blob: document.
  for (const source of frames) assert.doesNotMatch(source, /^(\*|https?:|data:|blob:|filesystem:|wss?:)$/);
});

test('SEC-03: every frame the page makes is covered by frame-src', () => {
  const frames = policy().get('frame-src');
  // The info panel's video block: the only <iframe src>. Its addresses are built in videoEmbed.
  const markdown = read('src', 'renderer', 'features', 'windows', 'markdown.tsx');
  const made = [...markdown.matchAll(/src: `(https:\/\/[^/`$]+)\//g)].map((m) => m[1]);
  assert.deepEqual([...new Set(made)].sort(), ['https://player.vimeo.com', 'https://www.youtube-nocookie.com']);
  for (const origin of made) assert.ok(frames.includes(origin), `${origin} is allowed`);
  // Every other <iframe> in the page is a sandboxed srcdoc one (no address to allow).
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) files.push(full);
    }
  };
  walk(path.join(ROOT, 'src', 'renderer'));
  const withFrames = files.filter((file) => /<iframe\b/.test(fs.readFileSync(file, 'utf8'))).map((file) => path.relative(ROOT, file).replace(/\\/g, '/'));
  assert.deepEqual(withFrames.sort(), ['src/renderer/features/visual/VisualFrame.tsx', 'src/renderer/features/windows/markdown.tsx']);
  const hub = read('src', 'renderer', 'features', 'visual', 'VisualFrame.tsx');
  const tag = /<iframe\b[^>]*>/.exec(hub)[0];
  assert.match(tag, /srcDoc=\{/);
  assert.doesNotMatch(tag, /\ssrc=/);
  assert.match(tag, /sandbox="allow-scripts"/, 'no allow-same-origin: the page has an opaque origin');
});

test('SEC-03: what was already closed stays closed', () => {
  const csp = policy();
  assert.deepEqual(csp.get('default-src'), ["'self'"]);
  assert.deepEqual(csp.get('object-src'), ["'none'"]);
  assert.deepEqual(csp.get('base-uri'), ["'self'"]);
  assert.deepEqual(csp.get('form-action'), ["'self'"]);
  const scripts = csp.get('script-src');
  // No remote script and no eval. 'unsafe-inline' stays for the Visual Hub's srcdoc pages (see main.js).
  for (const source of scripts) assert.doesNotMatch(source, /^(\*|https?:|data:|'unsafe-eval')$|^https?:\/\//);
  assert.deepEqual(csp.get('worker-src'), ["'self'", 'blob:']);
});

// ── 29 Dec 2026: style-src / font-src without https:, connect-src by scheme, and the Hub's own origin ──

const walkSource = (dir, keep, out = []) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (entry.name !== 'node_modules') walkSource(full, keep, out); } else if (keep.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
};
const rendererFiles = () => walkSource(path.join(ROOT, 'src', 'renderer'), /\.(ts|tsx|mts|css|html)$/);
const rel = (file) => path.relative(ROOT, file).replace(/\\/g, '/');

test('SEC-03: styles and fonts only from the app itself', () => {
  const csp = policy();
  assert.deepEqual(csp.get('style-src'), ["'self'", "'unsafe-inline'"]);
  assert.deepEqual(csp.get('font-src'), ["'self'", 'data:']);
});

test('SEC-03: the source loads no stylesheet and no font from outside (if this fails, ship the file with the app; do not open the policy)', () => {
  const remote = [
    [/@import\s+(?:url\(\s*)?["']?(?:https?:)?\/\//i, 'a remote @import'],
    [/url\(\s*["']?(?:https?:)?\/\/[^)]*\)/i, 'a remote url()'],
    [/<link\b[^>]*\bhref\s*=\s*["'{`]?\s*(?:https?:)?\/\//i, 'a remote <link>'],
    [/fonts\.(?:googleapis|gstatic)\.com|use\.typekit\.net|fonts\.bunny\.net|cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com|unpkg\.com/i, 'a font or style CDN'],
    [/new\s+FontFace\(\s*[^,]+,\s*["'`]url\(\s*["']?(?:https?:)?\/\//i, 'a remote FontFace'],
    [/createElement\(\s*["']link["']\s*\)/, 'a <link> made by script'],
  ];
  const found = [];
  for (const file of rendererFiles()) {
    const text = fs.readFileSync(file, 'utf8');
    for (const [pattern, what] of remote) if (pattern.test(text)) found.push(`${rel(file)}: ${what}`);
  }
  assert.deepEqual(found, []);
  // The page itself: nothing but its own module script.
  const html = read('src', 'renderer', 'index.html');
  assert.doesNotMatch(html, /<link\b|<style\b|@import/i);
  // Fonts ship with the app (@fontsource, bundled by the build).
  assert.match(read('src', 'renderer', 'main.tsx'), /import '@fontsource\/orbitron\//);
});

test('SEC-03: connect-src names its schemes; any http(s) or ws(s) host stays reachable for a provider or a LAN model', () => {
  const connect = policy().get('connect-src');
  assert.deepEqual(connect, ["'self'", 'https:', 'http:', 'ws:', 'wss:', 'jarvis-tiles:']);
  assert.equal(connect.includes('*'), false);
  // data: and blob: are not there because nothing in the page fetches them. If this fails, name the scheme in main.js.
  const found = [];
  for (const file of rendererFiles().filter((f) => /\.(ts|tsx)$/.test(f))) {
    const text = fs.readFileSync(file, 'utf8');
    if (/\bfetch\(\s*["'`](?:data|blob):/.test(text)) found.push(`${rel(file)}: fetch on a data: or blob: address`);
    if (/\bfetch\(\s*(?:URL\.createObjectURL|[A-Za-z_$.]*(?:dataUrl|dataURL|blobUrl|blobURL|objectUrl|objectURL)\b)/.test(text)) found.push(`${rel(file)}: fetch on an object or data address`);
    if (/\.open\(\s*["'](?:GET|POST)["']\s*,\s*["'`](?:data|blob):/.test(text)) found.push(`${rel(file)}: XMLHttpRequest on a data: or blob: address`);
  }
  assert.deepEqual(found, []);
  // The map's scheme is the one main registers.
  assert.equal(require('../../electron/services/geo/tile-protocol').TILE_SCHEME, 'jarvis-tiles');
});

test('SEC-03: the app\'s own page has no inline script and no inline handler (so its script-src can lose \'unsafe-inline\' once Hub pages have their own origin)', () => {
  const html = read('src', 'renderer', 'index.html');
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  assert.equal(scripts.length, 1);
  assert.match(scripts[0][1], /\bsrc="\.\/start\.tsx"/);
  assert.equal(scripts[0][2].trim(), '');
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i);
  const found = [];
  for (const file of rendererFiles().filter((f) => /\.(ts|tsx)$/.test(f))) {
    const text = fs.readFileSync(file, 'utf8');
    for (const [pattern, what] of [
      [/dangerouslySetInnerHTML/, 'dangerouslySetInnerHTML'],
      [/\.(?:innerHTML|outerHTML)\s*=[^=]/, 'innerHTML'],
      [/insertAdjacentHTML|document\.write\(/, 'HTML written by script'],
      [/setAttribute\(\s*["']on[a-z]+["']/, 'an inline handler'],
      [/createElement\(\s*["']script["']\s*\)/, 'a script element'],
      [/\b(?:href|src)\s*=\s*["'`{]\s*["'`]?javascript:/i, 'a javascript: address'],
    ]) if (pattern.test(text)) found.push(`${rel(file)}: ${what}`);
  }
  assert.deepEqual(found, []);
});

test('SEC-03 step 3 (off unless JARVIS_HUB_ORIGIN=1): the policy with the switch on has no inline script for the app and frames Hub pages by their own scheme', () => {
  const hub = require('../../electron/services/hub-origin');
  assert.equal(hub.hubOriginOn({}), false);
  assert.equal(hub.hubOriginOn({ JARVIS_HUB_ORIGIN: '0' }), false);
  assert.equal(hub.hubOriginOn({ JARVIS_HUB_ORIGIN: 'true' }), false);
  assert.equal(hub.hubOriginOn({ JARVIS_HUB_ORIGIN: '1' }), true);
  const main = require('./_main-source').mainSource();
  const block = /const csp = \[([\s\S]*?)\]\.join\('; '\);/.exec(main);
  const lines = [...block[1].matchAll(/^\s*(["'])(.*)\1,\s*$/gm)].map((m) => m[2]);
  const tight = new Map(hub.tighten(lines.join('; ')).split('; ').map((line) => { const [name, ...sources] = line.split(/\s+/); return [name, sources]; }));
  assert.deepEqual(tight.get('script-src'), ["'self'", "'wasm-unsafe-eval'", 'blob:']);
  assert.deepEqual(tight.get('frame-src'), ["'self'", 'https://www.youtube-nocookie.com', 'https://player.vimeo.com', 'jarvis-hub:']);
  // Nothing else moves, and doing it twice changes nothing more.
  const before = policy();
  for (const [name, sources] of before) if (name !== 'script-src' && name !== 'frame-src') assert.deepEqual(tight.get(name), sources, name);
  assert.equal(hub.tighten(hub.tighten(lines.join('; '))), hub.tighten(lines.join('; ')));
  // Default: as it was. main.js picks by the switch, and names the scheme as privileged only with it.
  assert.ok(before.get('script-src').includes("'unsafe-inline'"));
  assert.equal(before.get('frame-src').includes('jarvis-hub:'), false);
  assert.match(main, /const pageCsp = hubOrigin\.hubOriginOn\(\) \? hubOrigin\.tighten\(csp\) : csp;/);
  assert.match(main, /headers\['Content-Security-Policy'\] = \[pageCsp\];/);
  assert.match(main, /\.\.\.\(require\('\.\/services\/hub-origin'\)\.hubOriginOn\(\) \? \[require\('\.\/services\/hub-origin'\)\.HUB_SCHEME_PRIVILEGES\] : \[\]\),/);
  assert.deepEqual(hub.HUB_SCHEME_PRIVILEGES, { scheme: 'jarvis-hub', privileges: { standard: true, secure: true } });
  // The page's own policy is the renderer's, word for word.
  assert.ok(read('src', 'renderer', 'services', 'visual', 'html.ts').includes(`export const PAGE_CSP = "${hub.PAGE_CSP}";`));
});

test('SEC-03 step 3: Hub pages are kept in memory, served once known, with their own policy; anything else is 404', () => {
  const hub = require('../../electron/services/hub-origin');
  let n = 0;
  const pages = hub.createHubPages({ kept: 2, newId: () => String(++n).padStart(32, '0') });
  assert.deepEqual(pages.put(''), { ok: false, code: 'bad_request' });
  assert.deepEqual(pages.put(null), { ok: false, code: 'bad_request' });
  assert.deepEqual(pages.put('x'.repeat(1_500_001)), { ok: false, code: 'bad_request' });
  const a = pages.put('<p>one</p><script>1</script>');
  assert.deepEqual(a, { ok: true, url: `jarvis-hub://page/${'0'.repeat(31)}1` });
  const got = pages.respond(a.url, { ancestor: 'http://127.0.0.1:5123' });
  assert.equal(got.status, 200);
  assert.equal(got.body, '<p>one</p><script>1</script>');
  assert.equal(got.headers['Content-Type'], 'text/html; charset=utf-8');
  const csp = got.headers['Content-Security-Policy'];
  assert.ok(csp.startsWith(`${hub.PAGE_CSP}; `));
  assert.match(csp, /; sandbox allow-scripts; frame-ancestors http:\/\/127\.0\.0\.1:5123$/);
  assert.doesNotMatch(csp, /allow-same-origin|allow-top-navigation|allow-popups|allow-forms|connect-src [^']|https?:\/\/(?!127\.0\.0\.1:5123)/);
  assert.equal(got.headers['Cache-Control'], 'no-store');
  // Without the app's origin nobody may frame it.
  assert.match(pages.respond(a.url).headers['Content-Security-Policy'], /frame-ancestors 'none'$/);
  assert.match(pages.respond(a.url, { ancestor: 'http://x; script-src *' }).headers['Content-Security-Policy'], /frame-ancestors 'none'$/);
  // Not a page that was given, another host, a path under it, another method.
  for (const url of [`jarvis-hub://page/${'f'.repeat(32)}`, `jarvis-hub://other/${'0'.repeat(31)}1`, `${a.url}/x`, `${a.url}?x=1`, 'jarvis-hub://page/', 'jarvis-hub://page/../main.js', '', null]) assert.equal(pages.respond(url).status, 404, String(url));
  assert.equal(pages.respond(a.url, { method: 'POST' }).status, 405);
  // Only the newest few are kept.
  const b = pages.put('<p>two</p>'); const c = pages.put('<p>three</p>');
  assert.equal(pages.size(), 2);
  assert.equal(pages.respond(a.url).status, 404);
  assert.deepEqual([pages.respond(b.url).body, pages.respond(c.url).body], ['<p>two</p>', '<p>three</p>']);
});

test('SEC-03 step 3: the channel answers "off" without the switch and registers no scheme; with it, a locked app gets no address', async () => {
  const hub = require('../../electron/services/hub-origin');
  const rig = (env, may = true) => {
    const handlers = new Map(); const schemes = new Map();
    const out = hub.registerHubOrigin({ ipcMain: { handle: (c, f) => handlers.set(c, f) }, protocol: { handle: (s, f) => schemes.set(s, f) }, env, mayAct: () => may, appOrigin: () => 'http://127.0.0.1:5123', log: { warn() {} } });
    return { handlers, schemes, out };
  };
  const off = rig({});
  assert.deepEqual(await off.handlers.get('visual-hub:page')({}, { html: '<p>x</p>' }), { ok: false, code: 'off' });
  assert.equal(off.schemes.size, 0);
  assert.equal(off.out.pages.size(), 0, 'nothing is kept while it is off');

  const on = rig({ JARVIS_HUB_ORIGIN: '1' });
  assert.deepEqual([...on.schemes.keys()], ['jarvis-hub']);
  const put = await on.handlers.get('visual-hub:page')({}, { html: '<p>x</p>' });
  assert.match(put.url, /^jarvis-hub:\/\/page\/[0-9a-f]{32}$/);
  const res = await on.schemes.get('jarvis-hub')({ url: put.url, method: 'GET' });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), '<p>x</p>');
  assert.match(res.headers.get('content-security-policy'), /sandbox allow-scripts; frame-ancestors http:\/\/127\.0\.0\.1:5123$/);
  assert.equal((await on.schemes.get('jarvis-hub')({ url: 'jarvis-hub://page/nope', method: 'GET' })).status, 404);
  assert.deepEqual(await on.handlers.get('visual-hub:page')({}, 'not an object'), { ok: false, code: 'bad_request' });

  const locked = rig({ JARVIS_HUB_ORIGIN: '1' }, false);
  assert.deepEqual(await locked.handlers.get('visual-hub:page')({}, { html: '<p>x</p>' }), { ok: false, code: 'locked' });
});

test('SEC-03 step 3: the frame guard still stops a Hub page that points its own frame elsewhere, also at another Hub address', () => {
  const { shouldBlockFrameNavigation } = require('../../electron/services/frame-guard');
  const top = { origin: 'http://127.0.0.1:5123', parent: null };
  const hubFrame = { origin: 'null', parent: top }; // sandboxed without allow-same-origin: opaque, whatever its address
  // The app's page puts the Hub page into the frame: let through.
  assert.equal(shouldBlockFrameNavigation({ isMainFrame: false, url: `jarvis-hub://page/${'a'.repeat(32)}`, frame: hubFrame, initiator: top }), false);
  // The Hub page itself asks: blocked, wherever to.
  for (const url of [`jarvis-hub://page/${'b'.repeat(32)}`, 'https://example.com/', 'http://127.0.0.1:5123/index.html']) {
    assert.equal(shouldBlockFrameNavigation({ isMainFrame: false, url, frame: hubFrame, initiator: hubFrame }), true, url);
  }
});

test('SEC-03 step 3: both Hub frames are script-only sandboxes, and the page is told the channel', () => {
  const hubFrame = read('src', 'renderer', 'features', 'visual', 'VisualFrame.tsx');
  const tags = hubFrame.match(/<iframe\b[^>]*>/g);
  assert.equal(tags.length, 2);
  for (const tag of tags) { assert.match(tag, /sandbox="allow-scripts"/); assert.doesNotMatch(tag, /allow-same-origin/); }
  assert.match(tags[1], /\ssrc=\{hub\.url\}/);
  assert.doesNotMatch(tags[1], /srcDoc/);
  assert.match(hubFrame, /const HUB_ADDRESS = \/\^jarvis-hub:\\\/\\\/page\\\/\[0-9a-f\]\{32\}\$\/;/);
  assert.ok(read('electron', 'preload.js').includes("  'visual-hub:page',"));
  assert.ok(read('src', 'renderer', 'types', 'ipc.ts').includes("'visual-hub:page': [{ html: string }, { ok: true; url: string } | Failure];"));
  // Not one of the channels that answer behind the lock screen.
  assert.equal(require('../../electron/services/held-channels').WHILE_HELD.has('visual-hub:page'), false);
});
