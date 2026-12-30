'use strict';
// Round 4 (R4-URL): the app's one reading of an address before it is handed to the system to open.
//   - only https (and mailto / http where the caller says so); every other scheme is refused;
//   - no user name or password, no backslash, no hidden or direction characters, no white space,
//     no numeric host in an unusual form, no leading dash, no network share;
//   - what is handed on is the address as the app read it (an international name as xn--…), never
//     the text it was given;
//   - every shell.openExternal in the main process goes through it (the list of places is checked).
// Run: node --test tests/node/r4-outside-url.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const load = () => require('../../electron/services/outside-url');

const GOOD = [
  ['https://example.org/', 'https://example.org/'],
  ['https://example.org/a/b?x=1&y=2#top', 'https://example.org/a/b?x=1&y=2#top'],
  ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'],
  ['https://en.wikipedia.org/wiki/Dhaka_(disambiguation)', 'https://en.wikipedia.org/wiki/Dhaka_(disambiguation)'],
  ['HTTPS://Example.ORG/Path', 'https://example.org/Path'],
  ['https://example.org:8443/x', 'https://example.org:8443/x'],
  ['https://93.184.216.34/', 'https://93.184.216.34/'],
  ['https://accounts.google.com/o/oauth2/v2/auth?client_id=abc&redirect_uri=http%3A%2F%2F127.0.0.1%3A53123%2Fcallback&scope=openid%20email', null],
];

const BAD = [
  ['javascript:alert(1)', 'scheme'],
  ['JaVaScRiPt:alert(1)', 'scheme'],
  ['data:text/html;base64,AAAA', 'scheme'],
  ['file:///C:/Windows/win.ini', 'scheme'],
  ['vbscript:msgbox(1)', 'scheme'],
  ['blob:https://example.org/9115d58c', 'scheme'],
  ['about:blank', 'scheme'],
  ['chrome://settings', 'scheme'],
  ['ms-settings:privacy', 'scheme'],
  ['search-ms:query=x', 'scheme'],
  ['ms-msdt:/id', 'scheme'],
  ['smb://evil.example/share', 'scheme'],
  ['http://example.org/', 'scheme'],
  ['\\\\evil.example\\share\\a.exe', 'backslash'],
  ['//evil.example/share', 'no_scheme'],
  ['https://allowed.example\\@evil.example/', 'backslash'],
  ['https://user:pw@example.org/', 'credentials'],
  ['https://allowed.example@evil.example/', 'credentials'],
  ['https://example.org%2eevil.example/', 'host'],
  ['https://exa mple.org/', 'hidden_chars'],
  ['https://example.org/\ta', 'hidden_chars'],
  ['https://example.org/\r\nHost: evil.example', 'hidden_chars'],
  ['https://example.org/\u0000', 'hidden_chars'],
  ['https://example.org/\u202egnp.exe', 'hidden_chars'],
  ['https://exam\u200bple.org/', 'hidden_chars'],
  ['https://exam\u200dple.org/', 'hidden_chars'],
  ['https://example.org/a\ufeffb', 'hidden_chars'],
  ['-https://example.org/', 'option'],
  ['example.org/path', 'no_scheme'],
  ['https:/example.org', 'malformed'],
  ['https:example.org', 'malformed'],
  ['https:///example.org', 'malformed'],
  ['https://', 'host'],
  ['https://example.org:99999/', 'port'],
  ['https://2130706433/', 'numeric_host'],
  ['https://0x7f000001/', 'numeric_host'],
  ['https://0x7f.0.0.1/', 'numeric_host'],
  ['https://0177.0.0.1/', 'numeric_host'],
  ['https://127.1/', 'numeric_host'],
  ['https://1.2.3.4.5/', 'numeric_host'],
  ['', 'invalid'],
  [null, 'invalid'],
  [['https://example.org/'], 'invalid'],
  [`https://example.org/${'a'.repeat(5000)}`, 'too_long'],
];

test('outside url: ordinary https addresses pass and come back as the app read them', () => {
  const { checkOutsideUrl } = load();
  for (const [raw, href] of GOOD) {
    const r = checkOutsideUrl(raw);
    assert.equal(r.ok, true, `${raw} -> ${r.code}`);
    if (href) assert.equal(r.href, href);
  }
});

test('outside url: every other form is refused with its reason', () => {
  const { checkOutsideUrl } = load();
  for (const [raw, code] of BAD) {
    const r = checkOutsideUrl(raw);
    assert.equal(r.ok, false, String(raw));
    assert.equal(r.code, code, String(raw));
    assert.equal(r.href, undefined);
  }
});

test('outside url: mailto and http only where the caller allows them', () => {
  const { checkOutsideUrl } = load();
  assert.equal(checkOutsideUrl('mailto:a@example.org').ok, false);
  assert.equal(checkOutsideUrl('mailto:a@example.org', { mailto: true }).ok, true);
  assert.equal(checkOutsideUrl('mailto:a@example.org\r\nBcc: x@evil.example', { mailto: true }).ok, false);
  assert.equal(checkOutsideUrl('http://example.org/', { http: true }).ok, true);
  assert.equal(checkOutsideUrl('javascript:1', { mailto: true, http: true }).ok, false);
});

test('outside url: an international name is handed on and shown in its ASCII form', () => {
  const { checkOutsideUrl } = load();
  const r = checkOutsideUrl('https://\u0430pple.com/login'); // the first letter is Cyrillic
  assert.equal(r.ok, true);
  assert.match(r.host, /^xn--/);
  assert.match(r.href, /^https:\/\/xn--/);
  assert.ok(![...r.href].some((ch) => ch.charCodeAt(0) > 127));
});

test('outside url: openOutsideUrl hands the system only what passed, as one string', async () => {
  const { openOutsideUrl } = load();
  const opened = [];
  const shell = { openExternal: async (url) => { opened.push(url); } };
  assert.deepEqual(await openOutsideUrl(shell, 'https://example.org/a?b=1'), { ok: true });
  assert.deepEqual(await openOutsideUrl(shell, 'mailto:a@example.org', { mailto: true }), { ok: true });
  for (const [raw, code] of BAD) {
    assert.deepEqual(await openOutsideUrl(shell, raw, { mailto: true }), { ok: false, code }, String(raw));
  }
  assert.deepEqual(opened, ['https://example.org/a?b=1', 'mailto:a@example.org']);
  const failing = { openExternal: async () => { throw new Error('no browser'); } };
  assert.deepEqual(await openOutsideUrl(failing, 'https://example.org/'), { ok: false, code: 'failed' });
});

// Every place in the main process that hands an address to the system. A new one has to be added
// here, with its reason, or go through outside-url.js.
const RAW_ALLOWED = {
  // The validator itself.
  'electron/services/outside-url.js': 'the one place that calls it',
  // Fixed x-apple.systempreferences: addresses written in the file, never from a page or the brain.
  'electron/platform/adapters/macos/permissions.js': 'fixed System Settings addresses',
};

function jsFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) jsFiles(full, out);
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

test('outside url: no other file in the main process calls shell.openExternal itself', () => {
  const raw = [];
  for (const file of jsFiles(path.join(ROOT, 'electron'))) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
      const code = line.replace(/^\s*(\/\/|\*|\/\*).*$/, '');
      if (/shell\b[^\n]*\.openExternal\s*\(/.test(code) && !RAW_ALLOWED[rel]) raw.push(`${rel}:${i + 1}`);
    });
  }
  assert.deepEqual(raw, []);
});

test('outside url: a URL never reaches a shell: no spawn with shell:true, no opener program started with an address', () => {
  const found = [];
  for (const file of jsFiles(path.join(ROOT, 'electron'))) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    const text = fs.readFileSync(file, 'utf8');
    text.split(/\r?\n/).forEach((line, i) => {
      const code = line.replace(/^\s*(\/\/|\*|\/\*).*$/, '');
      if (/\bshell\s*:\s*true\b/.test(code)) found.push(`${rel}:${i + 1} shell:true`);
      if (/(?:spawn|execFile|exec|execSync|spawnSync)\s*\(\s*['"`](?:xdg-open|open|start|explorer(?:\.exe)?|rundll32(?:\.exe)?)['"`]/.test(code)) found.push(`${rel}:${i + 1} opener`);
    });
  }
  assert.deepEqual(found, []);
});

// ── Allowlists read the address the same way as the thing that opens it ──────

test('chrome control: the address checked against the allowed sites is the address that is sent to Chrome', () => {
  const { validateAction, siteFor } = require('../../electron/services/chrome-control');
  const sites = ['allowed.example'];
  const v = validateAction('open', { url: 'HTTPS://Allowed.Example/orders?page=2' });
  assert.equal(v.ok, true);
  assert.equal(v.args.url, 'https://allowed.example/orders?page=2');
  assert.equal(siteFor(v.args.url, sites), 'allowed.example');
  for (const url of [
    'https://allowed.example@evil.example/', 'https://allowed.example\\@evil.example/', 'https://allowed.example%2eevil.example/',
    'https://allowed.example/\u202ex', 'https://allowed.\u200bexample/', 'javascript:alert(1)', 'file:///C:/x', 'http://allowed.example/',
    'https://user:pw@allowed.example/', '//allowed.example/x', 'https://allowed.example /x',
  ]) {
    const r = validateAction('open', { url });
    assert.equal(r.ok, false, url);
    assert.equal(r.code, 'bad_request', url);
  }
});

test('chrome control: an allowed site is its own name and its subdomains on the usual port, nothing that only looks like it', () => {
  const { siteFor, normalizeSite } = require('../../electron/services/chrome-control');
  const sites = ['allowed.example'];
  for (const url of ['https://allowed.example/', 'https://www.allowed.example/a', 'https://ALLOWED.example./a', 'https://shop.allowed.example/x?y=1', 'https://allowed.example:443/']) {
    assert.equal(siteFor(url, sites), 'allowed.example', url);
  }
  for (const url of [
    'https://allowed.example.evil.example/', 'https://evilallowed.example/', 'https://allowed.example@evil.example/',
    'https://allowed.example\\@evil.example/', 'https://allowed.example%2eevil.example/', 'http://allowed.example/',
    'https://allowed.example:8443/', 'https://xn--llowed-2nf.example/', 'https://\u0430llowed.example/', 'https://evil.example/?allowed.example',
    'https://evil.example/allowed.example', 'https://evil.example#allowed.example',
  ]) {
    assert.equal(siteFor(url, sites), '', url);
  }
  // What the user types into the list: a name, never a pattern, an address with a port or a look-alike.
  for (const raw of ['*.example', 'allowed.example:8443', 'user@allowed.example', '10.0.0.1', 'localhost', 'allowed.example\\@evil.example', 'https://evil.example/@allowed.example']) {
    assert.notEqual(normalizeSite(raw), 'allowed.example', raw);
  }
  assert.equal(normalizeSite('https://evil.example/@allowed.example'), 'evil.example');
});

test('media: a video link is opened only on a known video site, however the address is dressed up', () => {
  const { isAllowedExternal } = require('../../electron/services/media-finder');
  assert.equal(isAllowedExternal('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), true);
  for (const url of [
    'https://www.youtube.com@evil.example/watch?v=x', 'https://www.youtube.com.evil.example/watch?v=x', 'https://evil.example/www.youtube.com/watch',
    'http://www.youtube.com/watch?v=x', 'javascript:alert(1)//www.youtube.com', 'https://evil.example/?u=https://www.youtube.com/watch?v=x',
  ]) {
    assert.equal(isAllowedExternal(url), false, url);
  }
});

// ── The brain's own "open this page" in the built-in browsers ────────────────

test('built-in browsers: an address the brain names is read by the same rules before the browser rules look at it', () => {
  const agent = require('../../electron/services/web-agent');
  const { validateBrowserAction } = require('../../electron/services/browser/automation');
  // A plain address goes on as written; guards.js checkUrl parses it and loads what it parsed.
  const good = agent.validateAction('open', { url: ' http://example.org/a?b=1 ' });
  assert.equal(good.ok, true);
  assert.equal(good.args.url, 'http://example.org/a?b=1');
  assert.equal(validateBrowserAction('open', { url: 'https://example.org/a' }).args.url, 'https://example.org/a');
  assert.equal(validateBrowserAction('new_tab', {}).args.url, '');
  assert.equal(validateBrowserAction('new_tab', { url: 'https://example.org/a' }).args.url, 'https://example.org/a');
  for (const url of [
    'https://example.org\\@evil.example/', 'https://example.org@evil.example/', 'https://example.org%2eevil.example/',
    'https://exam\u200bple.org/', 'https://example.org/\u202ex', 'http://0x7f.1/', 'http://2130706433/', 'http://0177.0.0.1/',
    'javascript:alert(1)', 'file:///C:/x', 'data:text/html,x', 'chrome://settings', 'about:blank', '\\\\evil.example\\share',
  ]) {
    for (const r of [agent.validateAction('open', { url }), validateBrowserAction('open', { url }), validateBrowserAction('new_tab', { url })]) {
      assert.equal(r.ok, false, url);
      assert.equal(r.code, 'invalid_url', url);
    }
  }
});
