'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const d = require('../../electron/services/diagnostics');

const HOME = 'C:\\Users\\alex';
const R = (s, extra = {}) => d.redactText(s, { home: HOME, ...extra });

// Fake secrets of real shapes (none is a live credential).
const SAMPLES = {
  google: 'AIzaSyA1b2C3d4E5f6G7h8I9j0KLmnOPqrsTUvw',
  anthropic: 'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcdEF',
  openrouter: 'sk-or-v1-0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  openai: 'sk-proj-AbCdEfGhIjKlMnOpQrStUvWx12345678',
  groq: 'gsk_AbCdEfGhIjKlMnOpQrStUvWxYz012345',
  github: 'ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
  slack: 'xoxb-123456789012-abcdefghijkl',
  hf: 'hf_AbCdEfGhIjKlMnOpQrStUvWxYz',
  stripe: 'sk_live_AbCdEfGhIjKlMnOp',
  supabase: 'sb_secret_AbCdEfGhIjKlMnOp1234',
  googleOauth: 'ya29.a0AfH6SMBxyzxyzxyzxyzxyz',
  jwt: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4ifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
  engineToken: 'f'.repeat(16) + '0123456789abcdef'.repeat(3),
};

test('API keys of every known shape are removed', () => {
  for (const [name, secret] of Object.entries(SAMPLES)) {
    const out = R(`config loaded ${secret} done`);
    assert.ok(!out.includes(secret), `${name} leaked: ${out}`);
    assert.ok(out.startsWith('config loaded ') && out.endsWith(' done'), `${name}: surrounding text kept`);
  }
});

test('Bearer / Basic tokens and header-style pairs are removed', () => {
  assert.strictEqual(R('Authorization: Bearer abc.DEF-123_456~xyz'), 'Authorization: Bearer <token>');
  assert.ok(!R('authorization=Basic dXNlcjpwYXNzd29yZA==').includes('dXNlcjpwYXNzd29yZA'));
  assert.ok(!R('x-jarvis-voice-token: 9a8b7c6d5e4f').includes('9a8b7c6d5e4f'));
  assert.ok(!R('{"apiKey":"plain-looking-value-123"}').includes('plain-looking-value-123'));
  assert.ok(!R('https://x.test/cb?access_token=abc123def456&state=1').includes('abc123def456'));
  assert.ok(!R('password=hunter2hunter2').includes('hunter2'));
});

test('JWTs are removed, also inside JSON and URLs', () => {
  const j = SAMPLES.jwt;
  for (const s of [`{"token":"${j}"}`, `?id_token=${j}&x=1`, `jwt ${j}`, `"${j}"`]) {
    const out = R(s);
    assert.ok(!out.includes(j.split('.')[1]), out);
  }
});

test('emails are removed', () => {
  for (const e of ['someone@example.com', 'first.last+tag@sub.example.co.uk', 'A_B@x-y.io']) {
    const out = R(`user ${e} signed in`);
    assert.strictEqual(out, 'user <email> signed in');
  }
});

test('phone numbers are removed, timestamps and versions are not', () => {
  for (const p of ['+8801712345678', '+880 1712-345678', '01712345678', '+1 (415) 555-0132', '415-555-0132', '+44 20 7946 0958']) {
    const out = R(`call ${p} now`);
    assert.ok(!/\d{4}/.test(out.replace('call ', '').replace(' now', '')), `${p} → ${out}`);
  }
  for (const keep of ['2026-12-04T10:22:33.123Z', 'took 1234 ms', 'electron 45.6.0', 'port 51234', 'pid 12345', '1764841353123']) {
    assert.strictEqual(R(keep), keep);
  }
});

test('home folder becomes ~ in every spelling, other user folders become <user>', () => {
  assert.strictEqual(R('C:\\Users\\alex\\AppData\\Roaming\\Jarvis\\logs'), '~\\AppData\\Roaming\\Jarvis\\logs');
  assert.strictEqual(R('c:/users/Alex/Desktop'), '~/Desktop');
  assert.strictEqual(R('{"p":"C:\\\\Users\\\\alex\\\\x.json"}'), '{"p":"~\\\\x.json"}');
  assert.strictEqual(R('C:\\Users\\prince2\\x'), 'C:\\Users\\<user>\\x');
  assert.strictEqual(R('D:\\Users\\someone\\file.txt'), 'D:\\Users\\<user>\\file.txt');
  assert.strictEqual(R('C:\\Users\\Public\\x'), 'C:\\Users\\Public\\x');
  assert.strictEqual(d.redactText('/home/alice/.config/Jarvis', { home: '/home/alice' }), '~/.config/Jarvis');
  assert.strictEqual(d.redactText('/home/bob/.config', { home: '/home/alice' }), '/home/<user>/.config');
  assert.strictEqual(d.redactText('/Users/carol/Library', { home: '/x' }), '/Users/<user>/Library');
});

test('known secrets of unknown shape are removed literally', () => {
  const odd = 'my-custom-gateway-secret!!';
  assert.strictEqual(R(`using ${odd} now`, { knownSecrets: [odd, null, '', 'short'] }), 'using <secret> now');
  // Too short to be safe to replace everywhere: left to the other rules.
  assert.strictEqual(R('short story', { knownSecrets: ['short'] }), 'short story');
});

test('redactValue drops strings under sensitive names, keeps booleans and numbers', () => {
  const out = d.redactValue({
    mode: 'cloud',
    keys: { gemini: { set: true, hint: '…wxyz', source: 'file' }, openrouter: { set: false, hint: '' } },
    cloud: { email: 'a@b.co', phone: '+8801712345678', signedIn: true, accessToken: 'abc', sessions: 2 },
    nested: { list: ['C:\\Users\\alex\\a', 'ok'] },
    password: 'x', apiKey: 'plain', userPin: '1234', count: 3,
  }, { home: HOME });
  assert.deepStrictEqual(out.keys, { gemini: { set: true, hint: '<redacted>', source: '<redacted>' }, openrouter: { set: false, hint: '' } });
  assert.deepStrictEqual(out.cloud, { email: '<redacted>', phone: '<redacted>', signedIn: true, accessToken: '<redacted>', sessions: 2 });
  assert.deepStrictEqual(out.nested.list, ['~\\a', 'ok']);
  assert.strictEqual(out.password, '<redacted>');
  assert.strictEqual(out.apiKey, '<redacted>');
  assert.strictEqual(out.userPin, '<redacted>');
  assert.strictEqual(out.mode, 'cloud');
  assert.strictEqual(out.count, 3);
});

test('redactValue survives cycles-by-depth, functions and odd values', () => {
  const deep = {}; let cur = deep; for (let i = 0; i < 20; i++) { cur.n = {}; cur = cur.n; }
  assert.doesNotThrow(() => d.redactValue(deep));
  assert.deepStrictEqual(d.redactValue({ f() {}, u: undefined, b: 10n }), { u: null, b: 'bigint' });
});

test('tailFile returns the last lines and reads only the end of big files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diag-'));
  const f = path.join(dir, 'a.log');
  fs.writeFileSync(f, Array.from({ length: 1000 }, (_, i) => `line ${i}`).join('\r\n') + '\r\n');
  const t = d.tailFile(f, 3);
  assert.deepStrictEqual(t.lines, ['line 997', 'line 998', 'line 999']);
  assert.deepStrictEqual(d.tailFile(path.join(dir, 'missing.log')).lines, []);
  const big = path.join(dir, 'big.log');
  fs.writeFileSync(big, `${'x'.repeat(600 * 1024)}\nlast one\n`);
  assert.deepStrictEqual(d.tailFile(big, 5).lines, ['last one']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('buildBundle + renderBundle: full bundle has no secret, email, phone or home path', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diag-'));
  const settingsFile = path.join(dir, 'app-config.json');
  fs.writeFileSync(settingsFile, JSON.stringify({ name: 'Alex', email: 'someone@example.com', theme: 'dark', openrouterKey: SAMPLES.openrouter }));
  const encFile = path.join(dir, 'voice_beta.json');
  fs.writeFileSync(encFile, JSON.stringify({ enc: 'jarvis-dpapi-v1', data: 'djEwSECRETCIPHERTEXT' }));
  const logFile = path.join(dir, 'axe-main.log');
  fs.writeFileSync(logFile, [
    `[Main] key ${SAMPLES.google} loaded from C:\\Users\\alex\\AppData\\Roaming\\Jarvis`,
    `[Net] Authorization: Bearer ${SAMPLES.jwt}`,
    '[Cloud] signed in as someone@example.com phone +8801712345678',
    `[Engine] token ${SAMPLES.engineToken}`,
    `[Odd] gateway says my-custom-gateway-secret!!`,
  ].join('\n'));
  const bundle = await d.buildBundle({
    versions: { app: '1.2.3', electron: '45.6.0', os: 'Windows_NT 10.0.26300' },
    settingsFiles: { 'app-config.json': settingsFile, 'voice_beta.json': encFile, 'gone.json': path.join(dir, 'nope.json') },
    settingsLive: { voice: () => ({ mode: 'custom', keys: { anthropic: { set: true, hint: '…ABCD' } } }) },
    logFiles: { app: logFile },
    engineHealth: async () => ({ state: 'ready', health: { ok: true, sessions: 0 } }),
    probes: { ok: () => ({ running: true, dir: 'C:\\Users\\alex\\x' }), broken: () => { throw new Error('boom'); }, slow: () => new Promise(() => {}) },
    knownSecrets: ['my-custom-gateway-secret!!'],
    home: HOME,
    now: () => new Date('2026-12-04T10:00:00Z'),
  });
  assert.strictEqual(bundle.versions.electron, '45.6.0');
  assert.deepStrictEqual(bundle.settings['voice_beta.json'], { encrypted: true });
  assert.strictEqual(bundle.settings['app-config.json'].theme, 'dark');
  assert.strictEqual(bundle.settings['gone.json'].missing, true);
  assert.strictEqual(bundle.engine.state, 'ready');
  assert.strictEqual(bundle.services.ok.running, true);
  assert.match(bundle.services.broken.error, /boom/);
  assert.match(bundle.services.slow.error, /timed out/);
  assert.strictEqual(bundle.logs.app.lines.length, 5);
  for (const format of ['json', 'txt']) {
    const text = d.renderBundle(bundle, { format, home: HOME, knownSecrets: ['my-custom-gateway-secret!!'] });
    for (const bad of [...Object.values(SAMPLES), 'someone007', '8801712345678', 'Users\\alex', 'Users\\\\alex', 'SECRETCIPHERTEXT', 'my-custom-gateway-secret', '…ABCD']) {
      assert.ok(!text.includes(bad), `${format}: leaked ${bad}`);
    }
    if (format === 'json') assert.strictEqual(JSON.parse(text).kind, 'jarvis-diagnostics');
    else assert.match(text, /=== Log: app \(last 5 lines\) ===/);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('file name and format helpers', () => {
  assert.strictEqual(d.defaultFileName(new Date(2026, 11, 4, 9, 5), 'json'), 'jarvis-diagnostics-20261204-0905.json');
  assert.strictEqual(d.formatFor('C:\\x\\a.TXT'), 'txt');
  assert.strictEqual(d.formatFor('a.json'), 'json');
  assert.strictEqual(d.formatFor('noext'), 'json');
});

test('diagnostics:export is allowlisted and registered from main', () => {
  const root = path.join(__dirname, '..', '..');
  assert.ok(fs.readFileSync(path.join(root, 'electron', 'preload.js'), 'utf8').includes("'diagnostics:export',"));
  assert.ok(fs.readFileSync(path.join(root, 'electron', 'main', 'ipc', 'diagnostics-handlers.js'), 'utf8').includes("ipcMain.handle('diagnostics:export'"));
  assert.ok(fs.readFileSync(path.join(root, 'electron', 'main.js'), 'utf8').includes('registerDiagnosticsHandlers'));
});

test('the account name is removed where it appears on its own (a "<name>@local" folder)', () => {
  const { redactText } = require('../../electron/services/diagnostics');
  const out = redactText('dir: D:\\data\\Memory\\alice@local, D:/x/ALICE/y, malice stays', { home: 'C:\\Users\\alice' });
  assert.ok(!/alice/i.test(out.replace('malice', '')), out);
  assert.ok(out.includes('malice'));
  assert.equal(redactText('ab@local', { home: 'C:\\Users\\ab' }), 'ab@local');
});
