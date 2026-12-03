'use strict';
// Agent S3 sidecar in own-keys mode (docs/ARCHITECTURE_MAP.md discrepancy 11): the page sends
// `computer:configure { mode: 'byok' }` with no key, and main.js must give the ComputerManager a
// BYOK provider that reads the user's saved OpenRouter key. Without one, configure always failed
// with "custom API is only available on a Lifetime licence".
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const stub = require('./_ipc-electron-stub');

delete process.env.JARVIS_COMPUTER_API_URL;
delete process.env.JARVIS_COMPUTER_API_KEY;

const { ComputerManager } = require('../../electron/services/computer-manager');
const { registerComputerHandlers } = require('../../electron/main/ipc/computer-handlers');

/** A manager that never starts the Python sidecar. */
function manager() {
  const mgr = new ComputerManager({ prewarm: false });
  mgr._startLater = () => {};
  return mgr;
}

test('without a BYOK provider, own-keys configure fails (the old main.js state)', () => {
  const mgr = manager();
  const r = mgr.configure({ mode: 'byok' });
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /Lifetime/);
});

test('with the provider main.js sets, own-keys configure uses the saved OpenRouter key', () => {
  let saved = 'sk-or-v1-test';
  const mgr = manager();
  mgr.setByokProvider({ allowed: () => true, getKey: () => saved || null });
  assert.deepStrictEqual(mgr.configure({ mode: 'byok' }), { ok: true, changed: true });
  assert.deepStrictEqual(mgr.configure({ mode: 'byok' }), { ok: true, changed: false });
  const cfg = mgr._resolvedConfig();
  assert.strictEqual(cfg.route, 'byok');
  assert.strictEqual(cfg.apiKey, 'sk-or-v1-test');
  assert.match(cfg.apiUrl, /^https:\/\/openrouter\.ai\//);
  assert.strictEqual(mgr.isConfigured(), true);
  // The key never shows up in the status the renderer reads.
  assert.doesNotMatch(JSON.stringify(mgr.getStatus()), /sk-or-v1-test/);

  // Key removed in Settings: a clear "needs an OpenRouter key" answer, never a silent cloud fallback.
  saved = '';
  const r = mgr.configure({ mode: 'byok' });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'no_key');
  assert.strictEqual(mgr.isConfigured(), false);
});

test('computer:configure over IPC: { mode: "byok" } reaches the provider; a key from the page is refused', async () => {
  const mgr = manager();
  mgr.setByokProvider({ allowed: () => true, getKey: () => 'sk-or-v1-ipc' });
  registerComputerHandlers({ getComputerManager: () => mgr });
  assert.deepStrictEqual(await stub.invoke('computer:configure', { mode: 'byok' }), { ok: true, changed: true });
  const status = await stub.invoke('computer:status');
  assert.strictEqual(status.ok, true);
  assert.strictEqual(status.configured, true);
  assert.doesNotMatch(JSON.stringify(status), /sk-or-v1-ipc/);
  const bad = await stub.invoke('computer:configure', { mode: 'cloud-please' });
  assert.strictEqual(bad.ok, false);
});

test('main.js wires the BYOK provider to the key store (never the renderer)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  assert.match(src, /services\.computer\.setByokProvider\(\{ allowed: \(\) => true, getKey: \(\) => keys\.openrouter\(\) \|\| null \}\)/);
});
