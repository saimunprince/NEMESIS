'use strict';
// Low items fixed on 23 Dec 2026 (docs/qa/SECURITY_PRIVACY_AUDIT.md): QA-SEC-12, -13, -14, -15, -16 (IPC part).
// QA-SEC-11 is in api-bridge.test.js; QA-SEC-16's engine Host check in jarvis-voice tests/test_engine_hardening.py.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('QA-SEC-12: bare GitHub fine-grained, Telegram bot, AWS key id and ElevenLabs tokens are hidden in logs', () => {
  const { redact } = require('../../electron/services/log-redact');
  const cases = [
    ['token github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz here', '<github-token>'],
    ['bot 123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw5 said', '<telegram-token>'],
    ['id AKIAIOSFODNN7EXAMPLE used', '<aws-key-id>'],
    ['voice sk_0123456789abcdef0123456789abcdef0123456789abcdef ok', '<elevenlabs-key>'],
  ];
  for (const [text, mark] of cases) {
    const out = redact(text);
    assert.ok(out.includes(mark), `${text} -> ${out}`);
  }
  // Hashes and ids stay readable on purpose (the Problems list and the log quote them).
  assert.equal(redact('commit 0123456789abcdef0123456789abcdef01234567'), 'commit 0123456789abcdef0123456789abcdef01234567');
  assert.equal(redact('at 12:30:45 on 2026-12-23'), 'at 12:30:45 on 2026-12-23');
});

test('QA-SEC-13: pnpm smoke runs on the smoke profile, never the real one', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.match(pkg.scripts.smoke, /AXE_PROFILE=jarvis-smoke/);
});

test('QA-SEC-14: main makes the profile folder owner-only at start (a no-op on Windows)', () => {
  assert.match(require('./_main-source').mainSource(), /require\('\.\/platform\/paths'\)\.ownerOnlyDir\(USER_DATA\)/);
  const { ownerOnlyDir } = require('../../electron/platform/paths');
  assert.equal(ownerOnlyDir('x', { platform: 'win32' }), 'skipped');
  const done = [];
  assert.equal(ownerOnlyDir('/p', { platform: 'linux', stat: () => ({ mode: 0o755 }), chmod: (d, m) => done.push([d, m]) }), 'tightened');
  assert.deepEqual(done, [['/p', 0o700]]);
});

test('QA-SEC-15: a connector whose saved program was changed to a shell is refused at start, not spawned', { timeout: 30_000 }, async () => {
  const { createConnectors, commandLine } = require('../../electron/services/mcp/connectors');
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-sec15-'));
  const files = new Map();
  const keyStore = { encryptionAvailable: () => true, readObject: (f) => (files.has(f) ? JSON.parse(files.get(f)) : null), writeObject: (f, d) => { files.set(f, JSON.stringify(d)); } };
  const spawned = [];
  const make = () => createConnectors({ userDataDir, keyStore, isLocked: () => false, emit: () => {}, recordRisk: () => {}, log: { info() {}, warn() {} } });
  const STANDIN = path.join(__dirname, '_mcp-standin.js');
  try {
    const svc = make();
    const draft = { kind: 'local', name: 'Stand-in', command: process.execPath, args: [STANDIN], env: [] };
    const added = await svc.add(draft, { confirmLine: commandLine(process.execPath, [STANDIN]) });
    assert.equal(added.ok, true, JSON.stringify(added));
    svc.shutdown();
    // Another program edits the saved file: the connector now starts PowerShell with inline code.
    const file = path.join(userDataDir, 'connectors.json');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    const list = Array.isArray(saved) ? saved : saved.connectors;
    list[0].command = 'powershell.exe';
    list[0].args = ['-Command', 'Write-Output planted'];
    fs.writeFileSync(file, JSON.stringify(saved));
    const svc2 = createConnectors({ userDataDir, keyStore, isLocked: () => false, emit: () => {}, recordRisk: () => {}, log: { info() {}, warn() {} }, spawn: (...a) => { spawned.push(a); throw new Error('must not spawn'); } });
    const tested = await svc2.test(list[0].id);
    assert.equal(tested.ok, false);
    assert.match(String(tested.message || tested.error || JSON.stringify(tested)), /shell|system tool/i);
    assert.deepEqual(spawned, []);
    svc2.shutdown();
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('QA-SEC-16: an about:blank top frame gets no IPC (the sender gate in main.js)', () => {
  const src = require('./_main-source').mainSource();
  const gate = src.slice(src.indexOf('const trusted = (event) => {'), src.indexOf('const warned = new Set();'));
  assert.match(gate, /if \(\/\^about:\/i\.test\(String\(frame\.url \|\| ''\)\)\) return false;/);
  assert.ok(gate.indexOf('about:') < gate.indexOf('return isAppUrl(frame.url, serverUrl);'));
});
