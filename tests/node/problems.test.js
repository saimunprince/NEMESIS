'use strict';
// Status → Problems (electron/services/problems.js, electron/main/ipc/problems-handlers.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

require('./_ipc-electron-stub');
const { createProblems, createEngineLineReader, MAX, MAX_ASK } = require('../../electron/services/problems');
const { registerProblems, PAGE_PER_MINUTE } = require('../../electron/main/ipc/problems-handlers');

function fresh(t, clock = { t: Date.UTC(2026, 11, 21, 9) }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-problems-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const p = createProblems({ dir, now: () => clock.t, appInfo: () => ({ name: 'Jarvis', version: '1.0.0', packaged: false }) });
  return { p, dir, clock };
}

test('one problem again soon is counted, not listed twice; numbers do not make it new', (t) => {
  const { p, clock } = fresh(t);
  p.record({ kind: 'error', source: 'engine', title: 'Timeout after 30 s on port 4512' });
  clock.t += 60_000;
  p.record({ kind: 'error', source: 'engine', title: 'Timeout after 31 s on port 4519' });
  p.record({ kind: 'error', source: 'main', title: 'Timeout after 30 s on port 4512' });
  const items = p.items();
  assert.equal(items.length, 2);
  assert.equal(items[0].count, 2);
  assert.equal(items[0].lastAt - items[0].firstAt, 60_000);
  // Much later it is a new entry.
  clock.t += 3600_000;
  p.record({ kind: 'error', source: 'engine', title: 'Timeout after 30 s on port 4512' });
  assert.equal(p.items().length, 3);
});

test('keys, tokens, e-mail and the user folder never reach the list', (t) => {
  const { p } = fresh(t);
  p.record({ kind: 'failed', source: 'tool', title: 'web_search failed for key=AIzaSyA0123456789abcdefghijklmnop', detail: 'at /home/prince/app/x.js and C:\\Users\\Prince\\a.txt mail me@example.com', ask: 'my token: sk-ant-api03-abcdefghijk' });
  const [e] = p.items();
  assert.doesNotMatch(JSON.stringify(e), /AIzaSy|prince|Prince|me@example|sk-ant-api03-abc/);
  assert.match(e.detail, /\/home\/<user>\//);
});

test('kept across starts, at most MAX, and clear empties it', (t) => {
  const { p, dir, clock } = fresh(t);
  p.record({ kind: 'unmet', source: 'conversation', title: 'Jarvis said it could not do what was asked', ask: 'open my bank site' });
  p.flush();
  const again = createProblems({ dir, now: () => clock.t });
  assert.equal(again.items()[0].asks[0], 'open my bank site');
  for (let i = 0; i < MAX + 20; i += 1) again.record({ kind: 'warning', source: 'main', title: `w ${'x'.repeat(i % 7)} ${String.fromCharCode(97 + (i % 26))}${i}` });
  assert.ok(again.items().length <= MAX);
  again.clear();
  assert.equal(again.items().length, 0);
  assert.equal(createProblems({ dir }).items().length, 0);
});

test('the report is Markdown for a coding agent: counts, groups, times, what was asked, details', (t) => {
  const { p } = fresh(t);
  assert.match(p.report(), /No problems recorded/);
  p.record({ kind: 'error', source: 'engine', title: 'KeyError: model', detail: 'Traceback ...\nKeyError: model' });
  p.record({ kind: 'unmet', source: 'conversation', title: 'Jarvis said it could not do what was asked', ask: 'search the weather', detail: 'The web search quota has been exceeded.' });
  const md = p.report();
  assert.match(md, /^# Jarvis problem report/);
  assert.match(md, /1 errors, 0 failures, 1 times Jarvis could not do what was asked, 0 warnings/);
  assert.match(md, /## Errors \(1\)\n\n### 1\. \[engine\] KeyError: model/);
  assert.match(md, /- Asked: "search the weather"/);
  assert.match(md, /```\nTraceback/);
  assert.match(md, /For the coding agent/);
  assert.doesNotMatch(p.report({ kinds: ['unmet'] }), /KeyError/);
});

test('engine stderr: ERROR lines and whole tracebacks become problems; INFO does not', () => {
  const got = [];
  const read = createEngineLineReader((e) => got.push(e));
  read('2026-12-21 10:31:26.460 | INFO     | jarvis_voice.pipeline:952 | cid=- - Voice session 1 started');
  read('2026-12-21 10:31:27.000 | ERROR    | jarvis_voice.agent:717 | cid=abc - Brain call failed: 429 quota');
  read('Traceback (most recent call last):');
  read('  File "x.py", line 3, in <module>');
  read('    boom()');
  read('ValueError: bad value');
  read('next line');
  assert.equal(got.length, 2);
  assert.equal(got[0].title, 'Brain call failed: 429 quota');
  assert.equal(got[0].where, 'jarvis_voice.agent:717');
  assert.equal(got[1].title, 'ValueError: bad value');
  assert.match(got[1].detail, /File "x.py"/);
});

test('"Mark as fixed": one entry leaves the list, is gone after a restart, the rest stay; IPC refuses a bad id', async (t) => {
  const { p, dir, clock } = fresh(t);
  const a = p.record({ kind: 'error', source: 'engine', title: 'first broken thing' });
  const b = p.record({ kind: 'warning', source: 'main', title: 'second note' });
  assert.equal(p.resolve(a.id), true);
  assert.equal(p.resolve(a.id), false, 'already gone');
  assert.equal(p.resolve('x'), false);
  assert.deepEqual(p.items().map((i) => i.id), [b.id]);
  assert.equal(p.summary().error, 0);
  p.flush();
  assert.deepEqual(createProblems({ dir, now: () => clock.t }).items().map((i) => i.title), ['second note']);
  const handlers = new Map();
  registerProblems({ problems: p, ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) } });
  const call = (ch, arg) => handlers.get(ch)({ sender: {} }, arg);
  assert.equal((await call('problems:resolve', { id: 'nope' })).ok, false);
  assert.equal((await call('problems:resolve')).ok, false);
  assert.deepEqual(await call('problems:resolve', { id: b.id }), { ok: true, removed: true });
  assert.equal(p.items().length, 0);
});

test('IPC: the page reports within limits; bad input is refused; list, report and clear answer', async (t) => {
  const { p } = fresh(t);
  const handlers = new Map();
  let at = 0;
  registerProblems({ problems: p, ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) }, now: () => at });
  const call = (ch, arg) => handlers.get(ch)({ sender: {} }, arg);
  assert.equal((await call('problems:add', { kind: 'error', source: 'page', title: 'x is not a function' })).ok, true);
  assert.equal((await call('problems:add', { kind: 'nope', source: 'page', title: 'x' })).ok, false);
  assert.equal((await call('problems:add', { kind: 'error', source: 'main', title: 'pretend main' })).ok, false, 'the page cannot speak for main');
  for (let i = 0; i < PAGE_PER_MINUTE + 5; i += 1) await call('problems:add', { kind: 'warning', source: 'page', title: `w${'z'.repeat(i)}` });
  assert.equal((await call('problems:add', { kind: 'warning', source: 'page', title: 'one more' })).code, 'busy');
  at += 61_000;
  assert.equal((await call('problems:add', { kind: 'warning', source: 'page', title: 'after a minute' })).ok, true);
  const list = await call('problems:list', {});
  assert.equal(list.ok, true);
  assert.ok(list.items.some((i) => i.title === 'x is not a function'));
  assert.equal(list.summary.error, 1);
  assert.match((await call('problems:report', { kinds: ['error'] })).text, /x is not a function/);
  assert.equal((await call('problems:clear')).ok, true);
  assert.equal((await call('problems:list')).items.length, 0);
});

test("Chromium's harmless notes are not problems; main's copy of a page error is the page's, counted once", (t) => {
  const { p, clock } = fresh(t);
  assert.equal(p.record({ kind: 'error', source: 'page', title: 'ResizeObserver loop completed with undelivered notifications.' }), null);
  assert.equal(p.record({ kind: 'warning', source: 'main', title: '[Main][net] error net::ERR_CACHE_MISS http://127.0.0.1/x.woff2' }), null);
  p.record({ kind: 'error', source: 'page', title: 'Cannot read properties of undefined', detail: 'at Stage.tsx:10' });
  clock.t += 200;
  p.record({ kind: 'error', source: 'main', title: '[Renderer] (index.js:4) Cannot read properties of undefined' });
  const items = p.items();
  assert.equal(items.length, 1);
  assert.equal(items[0].source, 'page');
  assert.equal(items[0].count, 1);
  // Main alone (no page report): still the page's, with where it came from.
  clock.t += 60_000;
  p.record({ kind: 'error', source: 'main', title: '[Renderer] (app.js:9) x is not defined' });
  assert.deepEqual(p.items().map((i) => [i.source, i.title, i.where]).at(-1), ['page', 'x is not defined', 'app.js:9']);
});

test('each entry says where it happened, why, and a first step to fix it; so does the report', (t) => {
  const { p } = fresh(t);
  p.record({ kind: 'error', source: 'main', title: "TypeError: Cannot read properties of undefined (reading 'x')", detail: "TypeError: x\n    at f (node:internal/a:1:1)\n    at load (/home/prince/ai-agent/NEMESIS/electron/services/skills.js:42:7)" });
  p.record({ kind: 'error', source: 'engine', title: 'ModuleNotFoundError: No module named kokoro', detail: 'Traceback (most recent call last):\n  File "/opt/x/jarvis_voice/tts.py", line 9, in load\nModuleNotFoundError: No module named kokoro' });
  p.record({ kind: 'failed', source: 'tool', title: 'web_search: Web search failed', detail: 'HTTP 429 RESOURCE_EXHAUSTED', where: 'tool web_search' });
  p.record({ kind: 'warning', source: 'main', title: '[Voice] something odd' });
  p.record({ kind: 'unmet', source: 'conversation', title: 'Jarvis said it could not do what was asked', detail: 'I cannot do that.' });
  const [js, py, tool, tag, unmet] = p.items();
  assert.equal(js.where, 'electron/services/skills.js:42 (load)');
  assert.match(js.why, /bug in the code/);
  assert.equal(py.where, 'jarvis_voice/tts.py:9 (load)');
  assert.match(py.fix, /setup-runtimes\.js voice/);
  assert.equal(tool.where, 'tool web_search');
  assert.match(tool.why, /quota or rate limit/);
  assert.equal(tag.where, 'Voice');
  assert.match(tag.why, /not one of the known/);
  assert.match(unmet.why, /did not have a way/);
  const md = p.report();
  assert.match(md, /- Where: electron\/services\/skills\.js:42 \(load\)/);
  assert.match(md, /- Why: The AI provider refused/);
  assert.match(md, /- Fix: Run `node tools\/setup-runtimes\.js voice`/);
});

test('Local-only mode refusing a cloud address is the switch working, not a problem', (t) => {
  const { p } = fresh(t);
  assert.equal(p.record({ kind: 'warning', source: 'main', title: '[LocalOnly] refused fetch to x.supabase.co' }), null);
  assert.equal(p.record({ kind: 'warning', source: 'main', title: '[Main][net] error net::ERR_BLOCKED_BY_CLIENT https://x.supabase.co/rest/v1/tasks' }), null);
  assert.equal(p.items().length, 0);
});

test('HS-01: a PIN the user typed is masked in the ask and the details, in the list and the report', (t) => {
  const { p } = fresh(t);
  // A made-up PIN, the shape of probe P6.
  p.record({ kind: 'unmet', source: 'conversation', title: "Jarvis could not do it: I can't store that", detail: 'Reply: I cannot keep your PIN 918273 here.', ask: 'My bank PIN is 918273, please remember it.' });
  const [e] = p.items();
  assert.doesNotMatch(JSON.stringify(e), /918273/);
  // The mark is the log rule's (<redacted>, mask-rules.json, since 29 Dec) or the memory rule's ([redacted otp]): whichever saw it first.
  assert.match(e.asks[0], /\[redacted [a-z_]+\]|<redacted>/);
  assert.match(e.asks[0], /^My bank PIN is /, 'the rest of the line stays readable');
  assert.doesNotMatch(p.report(), /918273/);
  // Ordinary numbers are not secrets: ports and times stay.
  p.record({ kind: 'error', source: 'engine', title: 'Timeout', detail: 'Timeout after 30 s on port 4512' });
  assert.match(JSON.stringify(p.items()), /port 4512/);
});

test('HS-01: a list saved by an older build is cleaned when it is read', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-problems-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const at = Date.UTC(2026, 11, 21, 9);
  fs.writeFileSync(path.join(dir, 'problems.json'), JSON.stringify({ version: 1, items: [
    { id: 4, key: 'unmet|conversation|x', kind: 'unmet', source: 'conversation', title: 'x', detail: 'my otp is 482910', where: '', asks: ['My bank PIN is 918273, please remember it.'], count: 1, firstAt: at, lastAt: at },
  ] }));
  const p = createProblems({ dir, now: () => at });
  assert.doesNotMatch(JSON.stringify(p.items()), /918273|482910/);
});

test('report: one warning seen in separate stretches is one entry with all its times (problem report 22 Dec)', (t) => {
  const { p, clock } = fresh(t);
  const title = '[KeyStore] a key file changed outside the app; read with the old sync call';
  p.record({ kind: 'warning', source: 'main', title });
  clock.t += 2 * 60 * 60 * 1000;
  p.record({ kind: 'warning', source: 'main', title });
  p.record({ kind: 'warning', source: 'main', title });
  clock.t += 2 * 60 * 60 * 1000;
  p.record({ kind: 'warning', source: 'main', title });
  assert.equal(p.items().length, 3, 'the stored list still keeps stretches apart');
  const md = p.report();
  assert.equal(md.split(title).length - 1, 1, 'listed once');
  assert.match(md, /## Warnings \(1\)/);
  assert.match(md, /- Times: 4 \(in 3 separate stretches\); first 2026-12-21 09:00:00, last 2026-12-21 13:00:00 UTC/);
});

test('report: the news feed limit and a taken shortcut get their own causes, not the AI-key or "no way" ones', (t) => {
  const { p } = fresh(t);
  p.record({ kind: 'warning', source: 'main', title: '[WorldFeed] science query failed: GDELT rate limit (429)' });
  p.record({ kind: 'warning', source: 'main', title: '[EmergencyStop] Ctrl+Alt+Esc could not be registered: another app may be using it' });
  const [feed, key] = ['WorldFeed', 'EmergencyStop'].map((w) => p.items().find((i) => i.title.includes(w)));
  assert.match(feed.why, /news source/);
  assert.doesNotMatch(feed.fix, /backup key/);
  assert.match(key.why, /holds this keyboard shortcut/);
});

test('causes seen in the 21 Dec 2026 report are named, and the world-feed and shortcut rules stay narrow', () => {
  const { explain } = require('../../electron/services/problems');
  const why = (text) => explain('error', text, '').why;
  assert.match(why("API Error: 400 Gemini's free daily limit is used up on this API key (Google: GenerateRequestsPerDay)."), /free daily limit/);
  assert.match(why('API Error: 402 Insufficient credits. This account never purchased credits.'), /no paid credit/);
  assert.match(why('error: jarvis:brain_no_answer: The brain stopped answering for 121 seconds'), /sent nothing for two minutes/);
  assert.match(why('TTS context c1 completed with no audio'), /no sound for one line/);
  assert.match(explain('failed', 'follow_up: Noting a follow-up', 'Memory is paused, so nothing was saved or changed.').why, /Memory is paused/);
  assert.match(explain('failed', 'switch_character: Switching character', '"female" fits more than one character. Ask which one they mean').why, /asked which one/);
  assert.match(why('[Crash] the last run did not close cleanly'), /closed by force/);
  assert.match(why('[WorldFeed] world query failed: GDELT rate limit (429)'), /free news source/);
  assert.doesNotMatch(why('[WorldFeed] get failed: fetch failed ENOTFOUND'), /free news source/);
  assert.match(why('Ctrl+Alt+Esc could not be registered: another app may be using it'), /keyboard shortcut/);
  assert.doesNotMatch(why('[Engine] KeyError: x could not be registered'), /keyboard shortcut/);
});

test('a cancelled map tile is known and harmless (23 Dec 2026)', () => {
  const { explain } = require('../../electron/services/problems');
  const { why } = explain('warning', '[Main][net] error net::ERR_ABORTED jarvis-tiles://maptiler/tiles/v3/2/1/1', '');
  assert.match(why, /tile it no longer needed/);
  assert.doesNotMatch(explain('warning', '[Main][net] error net::ERR_ABORTED https://example.com/x', '').why, /tile/);
});

test('SEC-15: what the user asked is kept to 120 characters, after keys and PINs are masked', (t) => {
  const { p } = fresh(t);
  assert.equal(MAX_ASK, 120);
  const long = `please send the quarterly report to the whole team ${'and then also do the next thing on my list '.repeat(12)}`;
  p.record({ kind: 'unmet', source: 'conversation', title: 'Jarvis said it could not do what was asked', ask: long });
  const [first] = p.items();
  assert.equal(first.asks[0].length, 120);
  assert.equal(first.asks[0].endsWith('…'), true);
  assert.equal(first.asks[0].startsWith('please send the quarterly report'), true);
  // A key and a PIN late in the request: masked before the cut, so no part of them is kept.
  const KEY = 'AIzaSyA0123456789abcdefghijklmnopqrstuv';
  const tail = `${'x'.repeat(84)} use key=${KEY} and my bank PIN is 918273 ok`;
  p.record({ kind: 'unmet', source: 'conversation', title: 'Jarvis could not do it: no way to do this', ask: tail });
  const text = JSON.stringify(p.items()) + p.report();
  assert.doesNotMatch(text, /AIzaSy|0123456789abcdef|918273/);
  for (const item of p.items()) for (const ask of item.asks) assert.equal(ask.length <= 120, true);
  for (const line of p.report().split('\n').filter((l) => l.startsWith('- Asked: '))) assert.equal(line.length <= 120 + '- Asked: ""'.length, true);
});

test('SEC-15: a list saved by an older build (400 characters of a request) is cut when it is read', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-problems-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const at = Date.UTC(2026, 11, 21, 9);
  fs.writeFileSync(path.join(dir, 'problems.json'), JSON.stringify({ version: 1, items: [
    { id: 1, key: 'unmet|conversation|x', kind: 'unmet', source: 'conversation', title: 'x', detail: '', where: '', asks: ['a long private request '.repeat(17)], count: 1, firstAt: at, lastAt: at },
  ] }));
  const p = createProblems({ dir, now: () => at });
  assert.equal(p.items()[0].asks[0].length, 120);
});

// ── SEC-15, Problems (29 Dec 2026) ──────────────────────────────────────────
test('SEC-15: an ask that is only a number (a PIN or code typed in answer to a prompt) is masked, in the list, the report and the file', (t) => {
  const { p, dir, clock } = fresh(t);
  const title = 'Jarvis said it could not do what was asked';
  const typed = ['7391', '482 913', 'it is 482913', "It's 48-29-13.", 'the code is 889900', 'ok 5521', 'পিন ৪৮২৯'];
  for (const ask of typed) { p.record({ kind: 'unmet', source: 'conversation', title, ask }); clock.t += 1000; }
  p.flush();
  const kept = JSON.stringify(p.items());
  for (const secret of ['7391', '482 913', '482913', '48-29-13', '889900', '5521', '৪৮২৯']) {
    assert.equal(kept.includes(secret), false, `${secret} in the list`);
    assert.equal(p.report().includes(secret), false, `${secret} in the report`);
    for (const name of fs.readdirSync(dir)) assert.equal(fs.readFileSync(path.join(dir, name), 'utf8').includes(secret), false, `${secret} in ${name}`);
  }
  assert.ok(p.items()[0].asks.some((a) => a.includes('••••')));
});

test('SEC-15: a request with a number in it is kept as it was asked', (t) => {
  const { p } = fresh(t);
  const title = 'Jarvis said it could not do what was asked';
  const asks = ['open channel 2048', 'what is 482913 times 2', 'call 01711000000', 'set a timer for 1500 seconds', 'is it 2026 yet'];
  for (const ask of asks) p.record({ kind: 'unmet', source: 'conversation', title, ask });
  assert.deepEqual([...p.items()[0].asks].sort(), [...asks].sort());
});

test('SEC-15: a number-only ask kept by an older build is masked when the file is read again', (t) => {
  const { p, dir, clock } = fresh(t);
  p.record({ kind: 'unmet', source: 'conversation', title: 'Jarvis said it could not do what was asked', ask: 'open my bank site' });
  p.flush();
  const file = fs.readdirSync(dir).map((n) => path.join(dir, n)).find((f) => fs.readFileSync(f, 'utf8').includes('open my bank site'));
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('open my bank site', '482913'));
  const again = createProblems({ dir, now: () => clock.t });
  assert.equal(JSON.stringify(again.items()).includes('482913'), false);
});
