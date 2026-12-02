'use strict';
// Policy tests for the privileged IPC channels in electron/main/ipc/system-handlers.js
// (system-fs-op, system-open, read-file-content, search-files-content, http-fetch, kill-process).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const zlib = require('zlib');

const {
  createFsPolicy, checkOpenTarget, filterImportedFolders, isInside, isDeniedSecret, checkSyntax,
} = require('../../electron/services/fs-policy');
const { safeFetch, isPublicAddress, filterHeaders } = require('../../electron/services/safe-fetch');
const { checkKill } = require('../../electron/services/process-policy');
const { searchFilesLiteral } = require('../../electron/services/file-content-search');

const WIN = process.platform === 'win32';
const winOnly = { skip: !WIN && 'Windows path syntax' };

// ---- fixture: a fake user profile --------------------------------------------------------
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'jv-policy-')));
const home = path.join(tmp, 'home');
const docs = path.join(home, 'Documents');
const downloads = path.join(home, 'Downloads');
const jarvisData = path.join(docs, 'Jarvis Data');
const vault = path.join(docs, 'Jarvis_Vault');
const userData = path.join(home, 'AppData', 'Roaming', 'jarvis');
const sibling = path.join(home, 'Documents2');
const outside = path.join(tmp, 'outside');
const imported = path.join(tmp, 'imported');
for (const d of [jarvisData, vault, downloads, userData, sibling, outside, imported, path.join(home, '.ssh'), path.join(docs, 'sub')]) {
  fs.mkdirSync(d, { recursive: true });
}
const put = (p, s = 'x') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); return p; };
put(path.join(docs, 'report.pdf'));
put(path.join(docs, 'run.exe'));
put(path.join(docs, 'run.bat'));
put(path.join(docs, 'link.lnk'));
put(path.join(userData, 'secret_key.json'), '{"apiKey":"k"}');
put(path.join(home, '.ssh', 'id_rsa'));
put(path.join(home, 'project', '.env'));
put(path.join(home, 'notes.txt'));
put(path.join(sibling, 'x.txt'));
put(path.join(outside, 'secret.txt'));
put(path.join(imported, 'data.csv'));

let importedList = [];
const policy = createFsPolicy({
  writeRoots: [docs, downloads],
  readRoots: [home],
  protectedRoots: [jarvisData, vault],
  denyRoots: [userData, path.join(home, 'AppData')],
  extraReadRoots: () => filterImportedFolders(importedList),
});

const refused = (fn, code) => {
  try {
    fn();
  } catch (err) {
    if (code) assert.equal(err.code, code, `expected ${code}, got ${err.code}: ${err.message}`);
    return;
  }
  assert.fail(`expected refusal ${code || ''}`);
};

test.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ } });

// ---- path syntax ------------------------------------------------------------------------
test('UNC and device namespace paths are refused (read, write, open)', winOnly, () => {
  for (const p of ['\\\\server\\share\\a.txt', '//server/share/a.txt', '\\\\?\\UNC\\server\\share\\a', '\\\\.\\PhysicalDrive0', '\\\\?\\C:\\Windows\\win.ini', '\\??\\C:\\x', '\\/server/share']) {
    refused(() => policy.check(p, 'read'), 'unc_refused');
    refused(() => policy.check(p, 'write'), 'unc_refused');
    refused(() => checkOpenTarget(p, policy), 'unc_refused');
  }
});

test('alternate data streams and drive-relative paths are refused', winOnly, () => {
  refused(() => policy.check(path.join(docs, 'report.pdf:hidden'), 'write'), 'ads_refused');
  refused(() => policy.check(`${path.join(docs, 'report.pdf')}::$DATA`, 'read'), 'ads_refused');
  refused(() => policy.check('C:Windows\\win.ini', 'read'), 'invalid_path');
});

test('reserved device names, trailing dots/spaces and NUL are refused', () => {
  refused(() => policy.check(`${docs}${path.sep}a\0.txt`, 'read'), 'invalid_path');
  if (WIN) {
    refused(() => policy.check(path.join(docs, 'CON'), 'write'), 'device_refused');
    refused(() => policy.check(path.join(docs, 'nul.txt'), 'write'), 'device_refused');
    refused(() => policy.check(path.join(docs, 'COM1.log'), 'write'), 'device_refused');
    refused(() => policy.check(`${docs}\\evil.exe.`, 'write'), 'invalid_path');
    refused(() => policy.check(`${docs}\\evil.exe `, 'write'), 'invalid_path');
  }
});

test('8.3 short-name look-alikes are refused for paths that do not exist yet', winOnly, () => {
  refused(() => policy.check(path.join(docs, 'NEWFIL~1.TXT'), 'write'), 'short_name_refused');
  refused(() => policy.check(path.join(docs, 'PROGRA~9', 'x.txt'), 'write'), 'short_name_refused');
});

// ---- inside checks ------------------------------------------------------------------------
test('isInside uses path.relative, not startsWith (sibling prefix)', () => {
  assert.equal(isInside(docs, path.join(docs, 'a', 'b.txt')), true);
  assert.equal(isInside(docs, docs), true);
  assert.equal(isInside(docs, sibling), false);
  assert.equal(isInside(docs, path.join(sibling, 'x.txt')), false);
  assert.equal(isInside(docs, path.join(docs, '..', 'Documents2', 'x.txt')), false);
  assert.equal(isInside(docs, path.join(docs, '..foo')), true); // a folder literally named "..foo"
  if (WIN) assert.equal(isInside(docs, docs.toUpperCase()), true);
});

test('sibling folder sharing the prefix is not a write root', () => {
  refused(() => policy.check(path.join(sibling, 'x.txt'), 'write'), 'outside_allowed');
  refused(() => policy.check(path.join(sibling, 'x.txt'), 'delete'), 'outside_allowed');
  // It is in the user profile, so it may be read.
  assert.equal(policy.check(path.join(sibling, 'x.txt'), 'read').exists, true);
});

test('traversal out of Jarvis Data is resolved first and then refused', () => {
  refused(() => policy.check(path.join(jarvisData, '..', '..', 'AppData', 'Roaming', 'jarvis', 'secret_key.json'), 'read'), 'denied');
  refused(() => policy.check(path.join(jarvisData, '..', '..', '..', 'outside', 'secret.txt'), 'read'), 'outside_allowed');
  refused(() => policy.check(path.join(jarvisData, '..', '..', 'evil.txt'), 'write'), 'outside_allowed');
  refused(() => policy.check(path.join(jarvisData, '..', '..', 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'x.txt'), 'write'), 'denied');
  // Normal relative use still works.
  assert.equal(policy.check(path.join(jarvisData, 'notes', 'today.md'), 'write').exists, false);
});

test('reads: user profile and user folders yes; app keys, AppData and secrets no', () => {
  assert.ok(policy.check(path.join(home, 'notes.txt'), 'read').exists);
  assert.ok(policy.check(path.join(docs, 'report.pdf'), 'read').exists);
  refused(() => policy.check(path.join(userData, 'secret_key.json'), 'read'), 'denied');
  refused(() => policy.check(path.join(home, 'AppData', 'Local', 'Google', 'Chrome', 'User Data', 'Default', 'Login Data'), 'read'), 'denied');
  refused(() => policy.check(path.join(home, '.ssh', 'id_rsa'), 'read'), 'denied');
  refused(() => policy.check(path.join(home, 'project', '.env'), 'read'), 'denied');
  refused(() => policy.check(path.join(docs, 'Cookies'), 'read'), 'denied');
  refused(() => policy.check(path.join(docs, 'cert.pem'), 'read'), 'denied');
  refused(() => policy.check(path.join(outside, 'secret.txt'), 'read'), 'outside_allowed');
  assert.equal(isDeniedSecret(path.join(docs, 'production.env')), true);
  assert.equal(isDeniedSecret(path.join(docs, 'environment.md')), false);
});

test('a junction / symlink inside an allowed root is judged by where it points', (t) => {
  const link = path.join(docs, 'escape');
  try {
    fs.symlinkSync(outside, link, WIN ? 'junction' : 'dir');
  } catch (err) {
    t.skip(`cannot create link: ${err.code}`);
    return undefined;
  }
  assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
  refused(() => policy.check(path.join(link, 'secret.txt'), 'read'), 'outside_allowed');
  refused(() => policy.check(path.join(link, 'new.txt'), 'write'), 'outside_allowed');
  refused(() => policy.check(link, 'delete'), 'outside_allowed');
  fs.unlinkSync(link);
  return undefined;
});

// ---- writes and deletes -----------------------------------------------------------------
test('writes: only user folders, never programs / scripts / shortcuts / desktop.ini', () => {
  assert.ok(policy.check(path.join(docs, 'sub', 'a.txt'), 'write'));
  assert.ok(policy.check(path.join(downloads, 'b.md'), 'write'));
  refused(() => policy.check(path.join(home, 'notes.txt'), 'write'), 'outside_allowed');
  refused(() => policy.check(path.join(outside, 'x.txt'), 'write'), 'outside_allowed');
  for (const name of ['evil.exe', 'run.BAT', 'x.ps1', 'y.lnk', 'z.url', 'a.vbs', 'b.hta', 'c.js', 'desktop.ini', 'd.scr']) {
    refused(() => policy.check(path.join(docs, name), 'write'), 'executable_refused');
  }
});

test('recursive delete: inside a write root only, never a root, Jarvis Data or a parent of them', () => {
  assert.ok(policy.check(path.join(docs, 'sub'), 'delete'));
  assert.ok(policy.check(path.join(jarvisData, 'old-note.md'), 'delete'));
  refused(() => policy.check(docs, 'delete'), 'root_refused');
  refused(() => policy.check(downloads, 'delete'), 'root_refused');
  refused(() => policy.check(jarvisData, 'delete'), 'root_refused');
  refused(() => policy.check(vault, 'delete'), 'root_refused');
  refused(() => policy.check(home, 'delete'), 'outside_allowed');
  refused(() => policy.check(tmp, 'delete'), 'outside_allowed');
  refused(() => policy.check(path.join(jarvisData, '..'), 'delete'), 'root_refused');
});

// ---- system-open --------------------------------------------------------------------------
test('system-open: https and existing documents/folders open; programs and odd schemes do not', () => {
  assert.deepEqual(checkOpenTarget('https://example.com/a?b=1', policy), { kind: 'url', value: 'https://example.com/a?b=1' });
  assert.equal(checkOpenTarget(path.join(docs, 'report.pdf'), policy).kind, 'path');
  assert.equal(checkOpenTarget(docs, policy).kind, 'path');
  refused(() => checkOpenTarget(path.join(docs, 'run.exe'), policy), 'executable_refused');
  refused(() => checkOpenTarget(path.join(docs, 'run.bat'), policy), 'executable_refused');
  refused(() => checkOpenTarget(path.join(docs, 'link.lnk'), policy), 'executable_refused');
  refused(() => checkOpenTarget(path.join(docs, 'missing.pdf'), policy), 'not_found');
  refused(() => checkOpenTarget(path.join(outside, 'secret.txt'), policy), 'outside_allowed');
  for (const t of ['http://example.com', 'file:///C:/Windows/System32/calc.exe', 'ms-msdt:/id PCWDiagnostic', 'search-ms:query=x&crumb=location:\\\\evil\\s', 'ms-settings:', 'javascript:alert(1)', 'vbscript:x', 'mailto:a@b.c']) {
    refused(() => checkOpenTarget(t, policy), 'protocol_refused');
  }
  refused(() => checkOpenTarget('https://user:pw@example.com', policy), 'credentials_refused');
  refused(() => checkOpenTarget('', policy), 'invalid_target');
  refused(() => checkOpenTarget(undefined, policy), 'invalid_target');
  if (WIN) refused(() => checkOpenTarget('C:\\Windows\\System32\\calc.exe', policy));
});

test('imported folders become read/open roots, but never a drive root, system folder or UNC', () => {
  refused(() => checkOpenTarget(imported, policy), 'outside_allowed');
  importedList = [imported, { path: outside, name: 'Out' }, WIN ? 'C:\\' : '/', WIN ? '\\\\srv\\share' : '/usr/lib', process.env.SystemRoot || '/etc'];
  try {
    assert.equal(checkOpenTarget(imported, policy).kind, 'path');
    assert.ok(policy.check(path.join(imported, 'data.csv'), 'read').exists);
    refused(() => policy.check(path.join(imported, 'new.txt'), 'write'), 'outside_allowed');
    const roots = filterImportedFolders(importedList);
    assert.equal(roots.length, 2);
  } finally {
    importedList = [];
  }
});

// ---- search ---------------------------------------------------------------------------
test('search: the query is literal text, so regex input cannot hang main', () => {
  const dir = path.join(docs, 'search');
  put(path.join(dir, 'evil.txt'), `${'a'.repeat(50000)}!\nliteral (a+)+$ here\n.* stars`);
  put(path.join(dir, 'credentials.json'), '{"token":"(a+)+$"}');
  const t0 = Date.now();
  const r = searchFilesLiteral({ query: '(a+)+$', basePath: dir, fileTypes: 'txt,json', isReadable: (p) => !isDeniedSecret(p) });
  assert.ok(Date.now() - t0 < 2000);
  assert.equal(r.success, true);
  assert.equal(r.totalMatches, 1); // credentials.json skipped as a secret
  assert.equal(r.results[0].matches[0].line, 2);
  const dots = searchFilesLiteral({ query: '.*', basePath: dir, fileTypes: 'txt' });
  assert.equal(dots.results[0].matches.length, 1); // only the line that literally has ".*"
  assert.equal(searchFilesLiteral({ query: 'x'.repeat(201), basePath: dir }).success, false);
  assert.equal(searchFilesLiteral({ query: '   ', basePath: dir }).success, false);
});

test('search: result and file caps hold, and links are not followed', () => {
  const dir = path.join(docs, 'many');
  for (let i = 0; i < 30; i += 1) put(path.join(dir, `f${i}.txt`), 'needle');
  const r = searchFilesLiteral({ query: 'needle', basePath: dir }, {
    maxQueryLength: 200, maxResults: 10, maxDepth: 5, maxFileSize: 1024, maxFilesScanned: 1000, maxMillis: 5000, maxMatchesPerFile: 5,
  });
  assert.equal(r.results.length, 10);
  assert.equal(r.truncated, true);
  const ldir = path.join(docs, 'linked');
  fs.mkdirSync(ldir, { recursive: true });
  try {
    fs.symlinkSync(outside, path.join(ldir, 'out'), WIN ? 'junction' : 'dir');
    put(path.join(outside, 'leak.txt'), 'needle');
    assert.equal(searchFilesLiteral({ query: 'needle', basePath: ldir }).totalMatches, 0);
  } catch (err) {
    if (err.code !== 'EPERM') throw err;
  }
});

test('the handler file no longer builds a RegExp from the search query', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main', 'ipc', 'system-handlers.js'), 'utf8');
  assert.equal(/new RegExp\(\s*query/.test(src), false);
  assert.equal(/await open\(target\)/.test(src), false);
});

// ---- http-fetch -------------------------------------------------------------------------
test('isPublicAddress: private, loopback, link-local, metadata and mapped forms are not public', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255',
    '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:7f00:1', '64:ff9b::a9fe:a9fe', '2002:7f00:1::', 'ff02::1', 'not-an-ip']) {
    assert.equal(isPublicAddress(ip), false, ip);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
    assert.equal(isPublicAddress(ip), true, ip);
  }
});

test('http-fetch refuses loopback / private / metadata targets, http:, and non-GET methods', async () => {
  for (const url of ['https://127.0.0.1/', 'https://10.0.0.1/', 'https://169.254.169.254/latest/meta-data/', 'https://[::1]/', 'https://[::ffff:127.0.0.1]/', 'https://2130706433/', 'https://0x7f.1/', 'https://localhost/', 'https://printer.local/', 'https://metadata.google.internal/']) {
    const r = await safeFetch({ url });
    assert.equal(r.code, 'address_refused', `${url}: ${JSON.stringify(r)}`);
  }
  assert.equal((await safeFetch({ url: 'http://example.com/' })).code, 'protocol_refused');
  assert.equal((await safeFetch({ url: 'file:///etc/passwd' })).code, 'protocol_refused');
  assert.equal((await safeFetch({ url: 'https://u:p@example.com/' })).code, 'credentials_refused');
  assert.equal((await safeFetch({ url: 'https://example.com/', method: 'POST' })).code, 'method_refused');
});

test('http-fetch request headers: only the allowlist passes', () => {
  const out = filterHeaders({
    Accept: 'application/json', Cookie: 'a=1', Authorization: 'Bearer x', Host: 'evil', 'X-Forwarded-For': '1.2.3.4',
    Connection: 'keep-alive', 'Proxy-Authorization': 'x', 'User-Agent': 'jv', 'Accept-Language': 'en\r\nX-Injected: 1',
  });
  assert.deepEqual(out, { accept: 'application/json', 'user-agent': 'jv' });
});

test('http-fetch against a local server: redirects re-checked, size cap, timeout, headers', async (t) => {
  const hits = [];
  let echoed = null;
  const big = Buffer.alloc(6000, 'a');
  const bomb = zlib.gzipSync(Buffer.alloc(2 * 1024 * 1024));
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    const port = server.address().port;
    const go = (loc) => { res.writeHead(302, { location: loc }); res.end(); };
    switch (req.url) {
      case '/ok': res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'sid=1' }); res.end('{"ok":true}'); break;
      case '/echo': echoed = req.headers; res.end('echo'); break;
      case '/redir-loopback': go(`http://127.0.0.1:${port}/secret`); break;
      case '/redir-meta': go('http://169.254.169.254/latest/meta-data/'); break;
      case '/redir-internal': go(`http://internal.test:${port}/secret`); break;
      case '/redir-ok': go('/ok'); break;
      case '/loop': go('/loop'); break;
      case '/big': res.writeHead(200, { 'content-length': big.length }); res.end(big); break;
      case '/big-chunked': res.writeHead(200); res.write(big.subarray(0, 3000)); res.end(big.subarray(3000)); break;
      case '/bomb': res.writeHead(200, { 'content-encoding': 'gzip' }); res.end(bomb); break;
      case '/slow': break; // never answers
      case '/secret': res.end('SECRET'); break;
      default: res.writeHead(404); res.end('nope');
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const port = server.address().port;
  const fakeDns = { 'public.test': '127.0.0.1', 'internal.test': '10.0.0.5' };
  const options = {
    allowHttp: true,
    maxBytes: 1000,
    timeoutMs: 2000,
    // Treat the test server's name as a public host; every other address goes through the real rule.
    isAllowedAddress: (ip, host) => host === 'public.test' || isPublicAddress(ip),
    lookup: (host, _opts, cb) => (fakeDns[host]
      ? cb(null, [{ address: fakeDns[host], family: 4 }])
      : cb(Object.assign(new Error('not found'), { code: 'ENOTFOUND' }))),
  };
  const base = `http://public.test:${port}`;

  const ok = await safeFetch({ url: `${base}/ok` }, options);
  assert.equal(ok.success, true);
  assert.deepEqual(ok.data, { ok: true });
  assert.equal(ok.headers['set-cookie'], undefined);

  assert.equal((await safeFetch({ url: `${base}/redir-ok` }, options)).success, true);
  assert.equal((await safeFetch({ url: `${base}/redir-loopback` }, options)).code, 'address_refused');
  assert.equal((await safeFetch({ url: `${base}/redir-meta` }, options)).code, 'address_refused');
  assert.equal((await safeFetch({ url: `${base}/redir-internal` }, options)).code, 'address_refused');
  assert.equal(hits.includes('/secret'), false, 'a refused redirect target must never be contacted');

  const before = hits.length;
  assert.equal((await safeFetch({ url: `${base}/loop` }, options)).code, 'too_many_redirects');
  assert.equal(hits.length - before, 6); // first request + 5 redirects

  assert.equal((await safeFetch({ url: `${base}/big` }, options)).code, 'too_large');
  assert.equal((await safeFetch({ url: `${base}/big-chunked` }, options)).code, 'too_large');
  assert.equal((await safeFetch({ url: `${base}/bomb` }, options)).code, 'too_large');
  assert.equal((await safeFetch({ url: `${base}/slow` }, { ...options, timeoutMs: 300 })).code, 'timeout');

  await safeFetch({ url: `${base}/echo`, headers: { Cookie: 'a=1', Authorization: 'Bearer t', 'X-Forwarded-For': '1.1.1.1', Accept: 'text/plain' } }, options);
  assert.equal(echoed.cookie, undefined);
  assert.equal(echoed.authorization, undefined);
  assert.equal(echoed['x-forwarded-for'], undefined);
  assert.equal(echoed.accept, 'text/plain');

  // Without the test override, the same host (resolving to 127.0.0.1) is refused outright.
  const strict = await safeFetch({ url: `${base}/ok` }, { ...options, isAllowedAddress: (ip) => isPublicAddress(ip) });
  assert.equal(strict.code, 'address_refused');
});

// ---- kill-process -----------------------------------------------------------------------
test('kill-process policy', () => {
  const ctx = (name) => ({ name, protectedPids: [process.pid, 7777], appExeNames: ['Jarvis.exe'] });
  for (const pid of [0, -1, 1.5, 'abc', null, undefined, '', 2 ** 40]) assert.equal(checkKill(pid, ctx('notepad.exe')).ok, false, String(pid));
  assert.equal(checkKill(4, ctx('System')).error, 'system_process_refused');
  assert.equal(checkKill(process.pid, ctx('node.exe')).error, 'own_process_refused');
  assert.equal(checkKill(7777, ctx('whatever.exe')).error, 'own_process_refused');
  assert.equal(checkKill(1234, ctx('Jarvis.exe')).error, 'own_process_refused');
  for (const n of ['csrss.exe', 'wininit.exe', 'winlogon.exe', 'lsass.exe', 'services.exe', 'smss.exe', 'svchost.exe', 'explorer.exe', 'MsMpEng.exe', 'dwm.exe']) {
    assert.equal(checkKill(1234, ctx(n)).error, 'system_process_refused', n);
  }
  assert.equal(checkKill(1234, ctx(null)).error, 'process_not_found');
  assert.deepEqual(checkKill(1234, ctx('notepad.exe')), { ok: true, pid: 1234 });
  assert.deepEqual(checkKill('5678', ctx('chrome.exe')), { ok: true, pid: 5678 });
});

test('checkSyntax accepts normal paths', () => {
  checkSyntax(path.join(docs, 'My Report (final).docx'));
  checkSyntax(path.join(docs, 'নোট.md'));
  if (WIN) checkSyntax('D:/data/sales.xlsx');
});
