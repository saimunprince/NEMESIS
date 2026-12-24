'use strict';
// Clean-room black-box tests for electron/services/voice-beta/files.js and runs.js
// (docs/cleanroom/voice-beta.md, sections 4 and 5).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { VoiceBetaManager } = require('../../electron/services/voice-beta-manager');
const { FilesPart } = require('../../electron/services/voice-beta/files');
const { RunsPart } = require('../../electron/services/voice-beta/runs');

const dirs = [];
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

function manager(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-cr-vb-fr-'));
  dirs.push(dir);
  const runs = [];
  const mgr = new VoiceBetaManager({ userDataDir: dir, recordRun: (r) => runs.push(r), ...opts });
  return { mgr, dir, runs };
}
const b64 = (text) => Buffer.from(text).toString('base64');
const SID = '0123abcd-0123-4567-89ab-0123456789ab';

test('exports', () => {
  assert.equal(typeof FilesPart, 'function');
  assert.equal(typeof RunsPart, 'function');
});

test('forgetSession: removes the notebook file and folder in every project; bad ids refused', () => {
  const { mgr, dir } = manager();
  assert.deepEqual(mgr.forgetSession({ id: 'nope' }), { ok: false, code: 'bad_session' });
  assert.deepEqual(mgr.forgetSession({ id: SID }), { ok: true, removed: 0 });
  const projects = path.join(dir, 'voice-beta-agent', 'projects');
  for (const p of ['p1', 'p2']) fs.mkdirSync(path.join(projects, p), { recursive: true });
  fs.writeFileSync(path.join(projects, 'p1', `${SID}.jsonl`), '{}');
  fs.mkdirSync(path.join(projects, 'p2', SID));
  fs.writeFileSync(path.join(projects, 'p2', SID, 'sub.jsonl'), '{}');
  fs.writeFileSync(path.join(projects, 'p2', 'other.jsonl'), '{}');
  assert.deepEqual(mgr.forgetSession({ id: SID.toUpperCase() }), { ok: true, removed: 2 });
  assert.equal(fs.existsSync(path.join(projects, 'p1', `${SID}.jsonl`)), false);
  assert.equal(fs.existsSync(path.join(projects, 'p2', SID)), false);
  assert.equal(fs.existsSync(path.join(projects, 'p2', 'other.jsonl')), true);
});

test('stageFiles: refuses bad input and writes nothing', () => {
  const { mgr, dir } = manager();
  assert.deepEqual(mgr.stageFiles({}), { ok: false, code: 'bad_files' });
  assert.deepEqual(mgr.stageFiles({ files: [] }), { ok: false, code: 'bad_files' });
  const six = Array.from({ length: 6 }, () => ({ name: 'a.png', data: b64('x') }));
  assert.deepEqual(mgr.stageFiles({ files: six }), { ok: false, code: 'bad_files' });
  assert.deepEqual(mgr.stageFiles({ files: [{ name: 'a.png', data: '' }] }), { ok: false, code: 'bad_files' });
  assert.equal(fs.existsSync(path.join(dir, 'voice-beta-attachments')), false);
});

test('stageFiles: safe names, data URLs, repeated names numbered, own folder under userData', () => {
  const { mgr, dir } = manager();
  const out = mgr.stageFiles({ files: [
    { name: 'image.png', data: `data:image/png;base64,${b64('one')}` },
    { name: 'IMAGE.png', data: b64('two') },
    { name: '..\\..\\evil?.txt', data: b64('three') },
    { name: '', mimeType: 'image/jpeg', data: b64('four') },
  ] });
  assert.equal(out.ok, true);
  assert.equal(out.paths.length, 4);
  const root = path.join(dir, 'voice-beta-attachments');
  const folder = path.dirname(out.paths[0]);
  assert.equal(path.dirname(folder), root);
  assert.match(path.basename(folder), /^\d+-[0-9a-f]{8}$/);
  assert.deepEqual(out.paths.map((p) => path.basename(p)), ['image.png', 'IMAGE (2).png', 'evil_.txt', 'attachment.jpg']);
  assert.equal(fs.readFileSync(out.paths[0], 'utf8'), 'one');
  assert.equal(fs.readFileSync(out.paths[3], 'utf8'), 'four');
});

test('stageFiles sweeps upload folders older than 14 days', () => {
  const { mgr, dir } = manager();
  const root = path.join(dir, 'voice-beta-attachments');
  const old = path.join(root, 'old');
  const fresh = path.join(root, 'fresh');
  fs.mkdirSync(old, { recursive: true });
  fs.mkdirSync(fresh, { recursive: true });
  const past = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
  fs.utimesSync(old, past, past);
  mgr.stageFiles({ files: [{ name: 'a.txt', data: b64('a') }] });
  assert.equal(fs.existsSync(old), false);
  assert.equal(fs.existsSync(fresh), true);
  mgr._sweepAttachments(path.join(dir, 'missing')); // never throws
});

test('usage: engine off, days clamped, engine answer mapped', async () => {
  const { mgr } = manager();
  const off = await mgr.usage({});
  assert.equal(off.ok, false);
  assert.equal(off.code, 'engine_off');
  mgr.child = {}; mgr.state = 'ready';
  const routes = [];
  mgr._request = async (m, r) => { routes.push([m, r]); return { status: 200, data: { ok: true, usage: { a: 1 }, health: { b: 2 } } }; };
  assert.deepEqual(await mgr.usage({ days: 9999 }), { ok: true, usage: { a: 1 }, health: { b: 2 } });
  await mgr.usage({ days: 0 });
  await mgr.usage({ days: 7 });
  assert.deepEqual(routes, [['GET', '/usage?days=366'], ['GET', '/usage?days=30'], ['GET', '/usage?days=7']]);
  mgr._request = async () => ({ status: 200, data: { ok: false } });
  assert.deepEqual(await mgr.usage({}), { ok: false, code: 'engine_error' });
  mgr._request = async () => { throw new Error('gone'); };
  assert.deepEqual(await mgr.usage({}), { ok: false, code: 'engine_error', message: 'gone' });
});

test('_onRun: unknown mode/status ignored; known values only; caps and route', () => {
  const { mgr, runs } = manager();
  mgr._onRun({ mode: 'other', status: 'completed' });
  mgr._onRun({ mode: 'new', status: 'weird' });
  assert.equal(runs.length, 0);
  const tools = [{ name: 'Bash', calls: 2.9, errors: -1, ms: 1e12 }, { name: 'Bash', calls: 5 }, { name: 'bad tool' }];
  for (let i = 0; i < 30; i++) tools.push({ name: `t${i}`, calls: 1 });
  mgr._onRun({ mode: 'new', status: 'failed', trigger: 'robot', error_kind: 'Bad Kind', steps: 3.7, tool_calls: 'x', tool_errors: 99999, held: 1, refused: 0, duration_ms: 5, tools, text: 'secret words' });
  assert.equal(runs.length, 1);
  const r = runs[0];
  assert.equal(r.mode, 'new');
  assert.equal(r.route, 'gemini');
  assert.equal(r.trigger, 'user');
  assert.equal(r.errorKind, 'unknown');
  assert.equal(r.steps, 3);
  assert.equal(r.toolCalls, 0);
  assert.equal(r.toolErrors, 10000);
  assert.equal(r.durationMs, 5);
  assert.equal(r.tools.length, 20);
  assert.deepEqual(r.tools[0], { name: 'Bash', calls: 2, errors: 0, ms: 24 * 60 * 60 * 1000 });
  assert.ok(!JSON.stringify(r).includes('secret words'));
  assert.ok(!('origin' in r) && !('chat' in r) && !('self' in r));
});

test('_onRun: classic origin, new-run chat, completed has empty errorKind, self facts only when on', () => {
  const { mgr, runs } = manager();
  mgr._onRun({ mode: 'classic', status: 'completed', origin: 'notice', error_kind: 'x' });
  assert.equal(runs[0].origin, 'notice');
  assert.equal(runs[0].errorKind, '');
  mgr._onRun({ mode: 'classic', status: 'stopped', origin: 'weird' });
  assert.equal(runs[1].origin, 'task');
  mgr._session = { chat: 'chat-1' };
  mgr._selfOn = () => true;
  mgr._onRun({ mode: 'new', status: 'completed', self: { checks: { seen: 1, receipt: 0, asked: 0, missing: 0 } } });
  assert.equal(runs[2].chat, 'chat-1');
  assert.deepEqual(runs[2].self.checks, { seen: 1, receipt: 0, asked: 0, missing: 0 });
  mgr._session = null;
});

test('_onRun never throws when recordRun throws', () => {
  const { mgr } = manager({ recordRun: () => { throw new Error('x'); } });
  const warn = console.warn; console.warn = () => {};
  try { mgr._onRun({ mode: 'new', status: 'completed' }); } finally { console.warn = warn; }
});

test('_runRoute: cloud, provider, unknown', () => {
  const { mgr } = manager();
  assert.equal(mgr._runRoute(), 'gemini');
  mgr.saveConfig({ mode: 'cloud' });
  assert.equal(mgr._runRoute(), 'cloud');
  mgr._read = () => { throw new Error('x'); };
  assert.equal(mgr._runRoute(), 'unknown');
});

test('_onSelfFact: only while self-awareness is on and a hook is set', () => {
  const { mgr } = manager();
  const facts = [];
  const fact = { kind: 'fallback', where: 'turn', failed: 'gemini', using: 'claude', reason: 'rate_limit' };
  mgr.onSelfFact = (f) => facts.push(f);
  mgr._selfOn = () => false;
  mgr._onSelfFact(fact);
  assert.equal(facts.length, 0);
  mgr._selfOn = () => true;
  mgr._onSelfFact({ kind: 'other' });
  mgr._onSelfFact(fact);
  assert.deepEqual(facts, [fact]);
  mgr.onSelfFact = null;
  mgr._onSelfFact(fact);
});
