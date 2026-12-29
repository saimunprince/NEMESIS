'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const d = require('../../electron/services/doctor');
const { createCrashRecords } = require('../../electron/services/crash-records');

const NOW = Date.parse('2026-12-15T12:00:00Z');
const GB = 1024 ** 3;

test('every check has a fixed id, the microphone is left to the page', () => {
  // The first twelve keep their order; the whole-app checks follow them (tests/node/doctor-whole.test.js).
  assert.deepEqual(d.IDS.slice(0, 12), ['key', 'microphone', 'wake_word', 'engine', 'database', 'disk', 'skills', 'tools', 'network', 'phone_cert', 'clock', 'last_crash']);
  assert.equal(new Set(d.IDS).size, d.IDS.length);
  assert.ok(!d.MAIN_IDS.includes('microphone'));
});

test('key', () => {
  assert.equal(d.checkKey({ hasKey: true }).status, 'ok');
  assert.deepEqual(d.checkKey({ hasKey: false }), { id: 'key', status: 'fail', code: 'key_missing' });
});

test('engine follows the supervisor', () => {
  assert.equal(d.checkEngine({ state: 'running' }).code, 'engine_running');
  assert.equal(d.checkEngine({ state: 'stopped' }).code, 'engine_on_demand');
  assert.equal(d.checkEngine({ state: 'restarting' }).status, 'warn');
  assert.equal(d.checkEngine({ state: 'failed' }).status, 'fail');
  assert.equal(d.checkEngine(null).status, 'skip');
});

test('database', () => {
  assert.equal(d.checkDatabase({ ok: true, ready: true, enabled: true }).status, 'ok');
  assert.equal(d.checkDatabase({ ok: true, enabled: false }).code, 'db_off');
  assert.equal(d.checkDatabase({ ok: false, ready: false }).status, 'fail');
});

test('disk space limits', () => {
  assert.deepEqual(d.checkDisk({ bavail: 0.25 * GB, bsize: 1 }), { id: 'disk', status: 'fail', code: 'disk_full', data: { gb: 0.3 } });
  assert.equal(d.checkDisk({ bavail: GB, bsize: 1 }).status, 'warn');
  assert.equal(d.checkDisk({ bavail: 50 * GB / 4096, bsize: 4096 }).status, 'ok');
  assert.equal(d.checkDisk(null).status, 'skip');
});

test('skills: a folder that did not load is reported', () => {
  assert.deepEqual(d.checkSkills({ folders: 5, loaded: 3 }).data, { bad: 2, total: 5 });
  assert.equal(d.checkSkills({ folders: 2, loaded: 2 }).status, 'ok');
  assert.equal(d.checkSkills({ folders: 0, loaded: 0 }).code, 'skills_none');
});

test('network and clock from one answer', () => {
  const [net, clock] = d.checkNetworkAndClock({ ok: true, date: new Date(NOW - 10 * 60 * 1000).toUTCString() }, NOW);
  assert.equal(net.status, 'ok');
  assert.deepEqual(clock, { id: 'clock', status: 'warn', code: 'clock_off', data: { minutes: 10 } });
  assert.equal(d.checkNetworkAndClock({ ok: true, date: new Date(NOW).toUTCString() }, NOW)[1].status, 'ok');
  assert.equal(d.checkNetworkAndClock({ ok: false }, NOW)[0].code, 'net_down');
});

test('phone certificate: none, bad, near the end', () => {
  assert.equal(d.checkPhoneCert(null, NOW).code, 'cert_none');
  assert.equal(d.checkPhoneCert('not a certificate', NOW).code, 'cert_bad');
  const real = fs.readFileSync(path.join(__dirname, 'fixtures', 'doctor-cert.pem'), 'utf8');
  const until = Date.parse(new crypto.X509Certificate(real).validTo);
  assert.equal(d.checkPhoneCert(real, until - 5 * 86400000).code, 'cert_soon');
  assert.equal(d.checkPhoneCert(real, until + 86400000).code, 'cert_expired');
  assert.equal(d.checkPhoneCert(real, until - 90 * 86400000).status, 'ok');
});

test('last crash', () => {
  assert.equal(d.checkLastCrash(null, NOW).code, 'crash_none');
  assert.deepEqual(d.checkLastCrash({ at: NOW - 2 * 3600000, kind: 'window' }, NOW).data, { hours: 2, kind: 'window' });
  assert.equal(d.checkLastCrash({ at: NOW - 3 * 86400000, kind: 'app' }, NOW).status, 'ok');
});

test('run: all main checks in order; a check that throws or hangs does not stop the others', async () => {
  const doc = d.createDoctor({
    hasKey: () => true,
    engineStatus: () => { throw new Error('boom'); },
    databaseStatus: () => ({ ok: true, ready: true }),
    statfs: async () => ({ bavail: 10 * GB, bsize: 1 }),
    skillCounts: () => ({ folders: 1, loaded: 1 }),
    probeServer: () => new Promise(() => {}),
    phoneCert: () => null,
    lastCrash: () => null,
    now: () => NOW,
  }, { timeoutMs: 50 });
  const out = await doc.run();
  assert.deepEqual(out.checks.map((c) => c.id), d.MAIN_IDS);
  const by = Object.fromEntries(out.checks.map((c) => [c.id, c]));
  assert.equal(by.engine.code, 'check_error');
  assert.equal(by.network.code, 'net_down');
  assert.equal(by.clock.status, 'skip');
  assert.equal(by.disk.status, 'ok');
  assert.ok(!JSON.stringify(out).includes('boom'));
});

test('crash records: unclean exit found at next start, clean quit leaves none', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crash-'));
  let t = NOW;
  const rec = createCrashRecords({ dir, now: () => t });
  assert.equal(rec.begin(), false);
  rec.cleanExit();
  assert.equal(rec.begin(), false);
  t += 1000;
  // No cleanExit: the next start finds the marker.
  assert.equal(createCrashRecords({ dir, now: () => t }).begin(), true);
  assert.deepEqual(rec.last(), { at: t, kind: 'app', reason: 'unclean_exit' });
});

test('crash records: only fixed kinds and short reason words; three in five minutes is a loop', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crash-'));
  let t = NOW;
  const rec = createCrashRecords({ dir, now: () => t });
  rec.record('window', 'C:\\Users\\someone\\secret path');
  assert.deepEqual(rec.last(), { at: NOW, kind: 'window', reason: 'unknown' });
  rec.record('nonsense', 'oom');
  assert.equal(rec.last().kind, 'app');
  assert.equal(rec.loop(), false);
  rec.record('helper', 'crashed');
  assert.equal(rec.loop(), true);
  t += 6 * 60 * 1000;
  assert.equal(rec.loop(), false);
  for (let i = 0; i < 30; i++) rec.record('app', 'x');
  assert.equal(rec.list().length, 20);
});

test('phone link remakes a certificate that cannot be read or is ending', () => {
  const { stillValid } = require('../../electron/services/phone-server');
  const real = fs.readFileSync(path.join(__dirname, 'fixtures', 'doctor-cert.pem'), 'utf8');
  const until = Date.parse(new crypto.X509Certificate(real).validTo);
  assert.equal(stillValid('garbage'), false);
  assert.equal(stillValid(real, until - 3600000), false);
  assert.equal(stillValid(real, until - 10 * 86400000), true);
});

test('crash loop: "start normally" stops earlier crashes counting, the list is kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crash-'));
  let t = NOW;
  const rec = createCrashRecords({ dir, now: () => t });
  for (let i = 0; i < 3; i++) { rec.record('app', 'unclean_exit'); t += 1000; }
  assert.equal(rec.loop(), true);
  assert.equal(rec.recent(), 3);
  rec.resetLoop();
  t += 1000;
  assert.equal(rec.loop(), false);
  assert.equal(rec.list().length, 3);
  rec.record('window', 'crashed');
  assert.equal(rec.recent(), 1);
});

test('before start: a leftover marker or two recent crashes mean "keep GPU separate"', () => {
  const { lastRunUnclean } = require('../../electron/services/crash-records');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crash-'));
  assert.equal(lastRunUnclean(dir), false);
  fs.writeFileSync(path.join(dir, 'running.marker'), '1');
  assert.equal(lastRunUnclean(dir), true);
  fs.rmSync(path.join(dir, 'running.marker'));
  fs.writeFileSync(path.join(dir, 'crashes.json'), JSON.stringify([{ at: NOW - 60000, kind: 'window' }, { at: NOW - 30000, kind: 'helper' }]));
  assert.equal(lastRunUnclean(dir, NOW), true);
  assert.equal(lastRunUnclean(dir, NOW + 20 * 60000), false);
  fs.writeFileSync(path.join(dir, 'crashes.json'), 'garbage');
  assert.equal(lastRunUnclean(dir, NOW), false);
});

test('T-016: the wake word row says off, listening, restarting or why it stopped', () => {
  const { checkWakeWord } = require('../../electron/services/doctor');
  assert.equal(checkWakeWord(null).status, 'skip');
  assert.equal(checkWakeWord({ enabled: false }).code, 'wake_off');
  assert.equal(checkWakeWord({ enabled: true, running: true }).code, 'wake_listening');
  assert.equal(checkWakeWord({ enabled: true, restarting: true }).status, 'warn');
  const gaveUp = checkWakeWord({ enabled: true, gaveUp: { reason: 'microphone' } });
  assert.deepEqual([gaveUp.status, gaveUp.code, gaveUp.data.reason], ['fail', 'wake_gave_up', 'microphone']);
  assert.equal(checkWakeWord({ enabled: true, gaveUp: { reason: 'C:\\secret path' } }).data.reason, 'unknown');
});

test('tools: a tool that keeps failing is flagged by name; a few failures are not', () => {
  const { checkTools } = require('../../electron/services/doctor');
  assert.equal(checkTools(null).status, 'skip');
  assert.equal(checkTools({ calls: 0, tools: [] }).code, 'tools_none');
  assert.deepEqual(checkTools({ calls: 12, tools: [{ name: 'Read', calls: 10, okRate: 90 }, { name: 'Bash', calls: 2, okRate: 0 }] }), { id: 'tools', status: 'ok', code: 'tools_ok', data: { calls: 12 } });
  assert.deepEqual(checkTools({ calls: 20, tools: [{ name: 'Read', calls: 10, okRate: 70 }, { name: 'web', calls: 10, okRate: 40 }] }).data, { name: 'web', rate: 40, calls: 10, more: 1 });
  assert.equal(checkTools({ calls: 6, tools: [{ name: 'Read', calls: 6, okRate: 50 }] }).code, 'tools_failing');
});

// Production readiness 5A (26 Dec 2026): a listener that main did not start (Local-only with no offline
// model, the offline speech pack or the wake runtime missing) was reported as "Starting." for ever.
test('the wake word row says paused, and why, when main did not start the listener', () => {
  const { checkWakeWord } = require('../../electron/services/doctor');
  const lo = checkWakeWord({ enabled: true, running: false, restarting: false, gaveUp: null, localOnlyPaused: true });
  assert.deepEqual([lo.status, lo.code, lo.data.reason], ['warn', 'wake_paused', 'local_only']);
  for (const reason of ['no_pack', 'runtime', 'local_only']) {
    const r = checkWakeWord({ enabled: true, running: false, paused: reason });
    assert.deepEqual([r.status, r.code, r.data.reason], ['warn', 'wake_paused', reason]);
  }
  assert.equal(checkWakeWord({ enabled: true, running: false, paused: 'C:\\odd' }).data.reason, 'unknown');
  assert.equal(checkWakeWord({ enabled: true, running: true, paused: null }).code, 'wake_listening');
  assert.equal(checkWakeWord({ enabled: true, running: false, paused: null }).code, 'wake_starting');
});

test('main.js records why it did not start the wake word listener', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../electron/main.js'), 'utf8');
  for (const reason of ['no_pack', 'runtime', 'local_only']) assert.ok(src.includes(`wake.paused = '${reason}'`), reason);
  assert.ok(/paused: wake\.paused \|\| null/.test(src), 'wakeStatus passes it on');
});

test('the wake word give-up notice uses the chosen assistant name (named), not a fixed "Jarvis"', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../electron/main.js'), 'utf8');
  // The words moved to services/notice-strings.js (English and Bangla); main still passes them through named().
  const text = src.indexOf("'wake.stopped.microphone'");
  assert.ok(text > 0);
  const body = src.slice(src.lastIndexOf('body:', text), text);
  assert.ok(/^body: named\(/.test(body), 'body goes through named()');
  const { EN } = require('../../electron/services/notice-strings');
  assert.match(EN['wake.stopped.microphone'], /could not open the microphone for the wake word/);
});

// Settings > Voice said "Saved" for a wake word that could not start (no offline speech pack…). Main now
// hands the reason back with the answer, so the switch can say so.
test('set-wake-word-enabled answers with why the listener did not start', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', '..', 'electron', 'main.js'), 'utf8');
  const at = src.indexOf("handle('set-wake-word-enabled'");
  assert.ok(at > 0);
  const body = src.slice(at, at + 1200);
  assert.ok(/return \{ success: true, enabled, paused: enabled \? wake\.paused \|\| null : null \};/.test(body));
});
