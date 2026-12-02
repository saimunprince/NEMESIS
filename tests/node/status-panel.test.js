'use strict';
// Jarvis status panel (electron/preload.js, Wave F3): the pure helpers are evaluated from the
// marked block; the rest is checked statically (preload needs Electron, so it is not loaded).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', '..', 'electron', 'preload.js'), 'utf8');

function helpers() {
  const m = /\/\/ @status-helpers:start[^\n]*\n([\s\S]*?)\/\/ @status-helpers:end/.exec(SRC);
  assert.ok(m, 'helpers block markers missing');
  return vm.runInNewContext(`${m[1]}\nSTATUS_HELPERS;`, {});
}
const H = helpers();
const BLOCK = SRC.slice(SRC.indexOf('// ---- Jarvis status panel (Wave F3)'));
const ALLOWED = new Set([...SRC.matchAll(/^\s+'([a-zA-Z0-9:_-]+)',$/gm)].map((m) => m[1]));

test('provider states map to readable labels', () => {
  assert.equal(H.providerState('closed').label, 'OK');
  assert.equal(H.providerState('open').label, 'Resting');
  assert.equal(H.providerState('half_open').label, 'Half-open');
  assert.equal(H.providerState(undefined).label, 'Unknown');
  assert.equal(H.errorLabel('rate_limit'), 'rate limit / quota');
  assert.equal(H.errorLabel(null), '');
});

test('providerRows reads the brain_health summary shape, sorted by name', () => {
  const rows = H.providerRows({
    changed: 'ollama', state: 'open',
    providers: {
      ollama: { state: 'open', calls: 5, ok: 2, fail: 3, avg_latency_ms: 1530, last_error: 'unreachable', retry_in: 42, last_ts: 1764660000.5 },
      anthropic: { state: 'closed', calls: 1, ok: 1, fail: 0, avg_latency_ms: 820, last_error: null },
    },
  });
  assert.deepEqual([...rows.map((r) => r.name)], ['anthropic', 'ollama']);
  assert.equal(rows[0].latency, '820 ms');
  assert.equal(rows[1].latency, '1.5 s');
  assert.equal(rows[1].retryIn, 42);
  assert.equal(rows[1].error, 'unreachable');
  assert.equal(rows[0].retryIn, 0);
  assert.equal(H.providerRows(null).length, 0);
  assert.equal(H.providerRows({ providers: 'junk' }).length, 0);
});

test('security entries become plain text, newest first, capped at 50', () => {
  const entries = Array.from({ length: 60 }, (_, i) => ({ ts: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(), kind: 'ipc_refused', channel: `c${i}` }));
  const out = H.newestFirst(entries, 50);
  assert.equal(out.length, 50);
  assert.equal(out[0].channel, 'c59');
  assert.equal(out[49].channel, 'c10');
  const line = H.securityDetails({ ts: 'x', kind: 'tool_denied', tool: 'PowerShell', reason: 'blocked path', cid: 'abc', approved: false, unknownKind: true, lastExitCode: 3 });
  assert.equal(line, 'tool: PowerShell · reason: blocked path · approved: no · last exit code: 3');
  assert.ok(!line.includes('{'));
  assert.equal(H.kindBadge('nav_blocked').label, 'Blocked page');
  assert.equal(H.kindBadge('weird_kind').label, 'weird kind');
  assert.equal(H.newestFirst('nope').length, 0);
});

test('time and number helpers', () => {
  const now = Date.UTC(2026, 11, 2, 12, 0, 0);
  assert.equal(H.ago(now - 10_000, now), 'just now');
  assert.equal(H.ago((now - 5 * 60_000) / 1000, now), '5 min ago'); // engine seconds
  assert.equal(H.ago(new Date(now - 3 * 3600_000).toISOString(), now), '3 h ago');
  assert.equal(H.ago(null, now), '');
  assert.match(H.clock('2026-12-02T10:05:00.000Z'), /^2026-12-0\d \d\d:\d\d$/);
  assert.equal(H.isTime('22:00'), true);
  assert.equal(H.isTime('24:00'), false);
  assert.equal(H.isTime('7:00'), false);
  assert.equal(H.num(12345), '12,345');
  assert.equal(H.num(null), '—');
  assert.equal(H.cost(null), 'not known');
  assert.equal(H.cost(0.01234), '$0.0123');
  assert.equal(H.sidecarName('voice-engine'), 'Voice engine');
  assert.equal(H.sidecarState('failed'), 'Failed');
});

test('panel only invokes allowlisted channels, or ones guarded by the allowlist check', () => {
  const used = [...BLOCK.matchAll(/call\('([a-zA-Z0-9:_-]+)'/g)].map((m) => m[1]);
  assert.ok(used.length >= 5);
  const optional = new Set(['voice-beta:usage', 'notify:recent']);
  for (const ch of used) assert.ok(ALLOWED.has(ch) || optional.has(ch), `${ch} is not allowlisted`);
  assert.match(BLOCK, /if \(!INVOKE_CHANNELS\.has\(channel\)\) return Promise\.resolve\(\{ ok: false, missing: true \}\)/);
  assert.ok(!/ipcRenderer\.invoke\('/.test(BLOCK), 'invoke must go through call()');
});

test('panel is an accessible dialog with Escape, tabs and stable ids', () => {
  assert.match(BLOCK, /setAttribute\('role', 'dialog'\)/);
  assert.match(BLOCK, /setAttribute\('aria-modal', 'true'\)/);
  assert.match(BLOCK, /e\.key === 'Escape'/);
  assert.match(BLOCK, /setAttribute\('role', 'tablist'\)/);
  assert.match(BLOCK, /setAttribute\('role', 'tab'\)/);
  for (const id of ['jv-status-entry', 'jv-status-open', 'jv-status-panel', 'jv-status-body', 'jv-status-close', 'jv-status-refresh', 'jv-status-quiet-start', 'jv-status-quiet-end', 'jv-status-quiet-save', 'jv-status-security-list', 'jv-status-sidecars', 'jv-status-providers']) {
    assert.ok(BLOCK.includes(`'${id}'`), `missing id ${id}`);
  }
  assert.match(BLOCK, /Not available/);
});

test('phones section: lists devices, confirms before revoke, handles signed_out', () => {
  assert.ok(ALLOWED.has('phone:devices') && ALLOWED.has('phone:revoke'));
  assert.match(BLOCK, /call\('phone:devices'\)/);
  assert.match(BLOCK, /call\('phone:revoke', d\.id\)/);
  assert.match(BLOCK, /'Remove\?'/);
  assert.match(BLOCK, /Sign in to see your phones\./);
  assert.ok(BLOCK.includes("'jv-status-phones'"));
  // The revoke call sits inside the Yes handler, not the first Remove click.
  const yes = BLOCK.indexOf("yes.addEventListener('click'");
  assert.ok(yes > 0 && BLOCK.indexOf("call('phone:revoke'") > yes);
  assert.match(BLOCK, /min-height:min\(56vh,480px\)/);
});
