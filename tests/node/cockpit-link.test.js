'use strict';
// The cockpit link (electron/services/cockpit-link): who may connect, what it may do, and what it never can.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { WebSocket } = require('ws');
const { createCockpitLink, originAllowed, hostAllowed, moodOf } = require('../../electron/services/cockpit-link');
const { createPageCalls, ALLOWED } = require('../../electron/services/cockpit-link/page-calls');
const { EN, BN } = require('../../electron/services/cockpit-link/strings');
const { AskRelay } = require('../../electron/services/cursor-ask');

const quiet = { log() {}, warn() {} };
const later = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, ms = 3000) { const end = Date.now() + ms; while (Date.now() < end) { const v = check(); if (v) return v; await later(10); } throw new Error(`waited in vain: ${check}`); }

async function rig(over = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cockpit-'));
  const seen = { declined: [], stopped: 0, revealed: 0, commands: [], sent: [], logged: [], called: [] };
  const state = { may: true };
  const page = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: (ch, p) => seen.sent.push([ch, p]) } };
  const relay = new AskRelay({ getMainWindow: () => page, log: quiet });
  const calls = createPageCalls();
  const answers = {
    'voice-beta:tasks': (a) => (a.action === 'list' ? { ok: true, tasks: [{ id: 'task1', goal: 'Compare laptops', status: 'running', progress: 'step 2' }] } : { ok: true }),
    'voice-beta:status': () => ({ ok: true, state: 'ready' }),
    'mail-calendar:status': () => ({ ok: true, providers: [{ id: 'google', name: 'Google', connected: true }] }),
    'mail-calendar:search': () => ({ ok: false, code: 'people_refused' }),
    ...over.answers,
  };
  for (const [ch, fn] of Object.entries(answers)) calls.offer(ch, (_e, a) => { seen.called.push([ch, a]); return fn(a); });
  const link = createCockpitLink({
    userDataDir: dir, calls, relay: () => relay, mayAct: () => state.may, ports: [0], log: quiet,
    presence: () => ({ command: (c) => seen.commands.push(c.type), linkChanged() {} }),
    decline: async (id) => { seen.declined.push(id); }, stopAll: async () => { seen.stopped += 1; }, revealMain: () => { seen.revealed += 1; }, answered: () => { seen.answered = (seen.answered ?? 0) + 1; },
    record: (kind, f) => seen.logged.push([kind, f]), ...over.opts,
  });
  const cockpit = async (token, opts) => {
    const [url, code] = link.address().split('/#');
    const ws = new WebSocket(url, opts); const events = []; const waits = new Map(); let n = 0; let closed = 0;
    ws.on('message', (d) => { const m = JSON.parse(d); if (m.event) events.push(m); else waits.get(m.id)?.(m); });
    ws.on('close', (c) => { closed = c || 1; }); ws.on('error', () => { closed = closed || 1; });
    await new Promise((r) => { ws.once('open', r); ws.once('error', r); });
    const ask = (method, params) => new Promise((r) => { const id = ++n; waits.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
    const hello = ws.readyState === 1 ? await ask('hello', { token: token ?? code }) : null;
    return { ws, ask, hello, events, of: (name) => events.filter((e) => e.event === name).map((e) => e.data), closed: () => closed };
  };
  return { dir, link, relay, page, seen, state, cockpit, end() { link.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('off by default, and nothing listens until it is switched on', async () => {
  const r = await rig();
  assert.equal(await r.link.begin(), false);
  assert.deepEqual([r.link.status().on, r.link.status().running, r.link.address()], [false, false, '']);
  r.state.may = false;
  assert.equal((await r.link.set(true)).code, 'locked');
  r.state.may = true;
  assert.equal((await r.link.set(true)).running, true);
  assert.equal(JSON.stringify(r.link.status()).includes(r.link.address().split('#')[1]), false, 'the status never carries the code');
  await r.link.set(false);
  assert.equal(r.link.status().running, false);
  r.end();
});

test('only this PC, only the cockpit page, only with the code', async () => {
  assert.deepEqual(['', undefined, 'file://', 'http://localhost:5173', 'http://127.0.0.1:5221'].map(originAllowed), [true, true, true, true, true]);
  // N1: a page without an address of its own (a data: page, a sandboxed frame any web page can make) is no cockpit.
  assert.deepEqual(['null', 'NULL', 'file:', 'file:///C:/x.html', 'data:', 'blob:null'].map(originAllowed), [false, false, false, false, false, false]);
  assert.deepEqual(['https://evil.example', 'http://localhost.evil.example', 'http://127.0.0.1.evil.example', 'https://localhost', 'chrome-extension://abc'].map(originAllowed), [false, false, false, false, false]);
  assert.deepEqual(['127.0.0.1:47931', 'localhost', 'evil.example:47931', ''].map(hostAllowed), [true, true, false, false]);
  const r = await rig(); await r.link.set(true);
  const web = await r.cockpit(undefined, { origin: 'https://evil.example' });
  assert.equal(web.hello, null);
  const rebound = await r.cockpit(undefined, { headers: { Host: 'evil.example' } });
  assert.equal(rebound.hello, null);
  const bad = await r.cockpit('nope');
  assert.equal(bad.hello.error, 'wrong token'); await until(() => bad.closed());
  assert.deepEqual(bad.events, []);
  const good = await r.cockpit();
  assert.ok(good.hello.result); await until(() => good.of('windows')[0]);
  assert.equal(r.link.status().connected, 1);
  const old = r.link.address(); r.link.renew(); await until(() => good.closed());
  assert.notEqual(r.link.address(), old);
  assert.equal((await r.cockpit(old.split('#')[1])).hello.error, 'wrong token');
  r.end();
});

test('a page without an address of its own (Origin: null) is refused at the door, also with the right code, and cannot shut out Jarvis\'s own window or a program', async () => {
  // Any web page can make such a frame and reach 127.0.0.1. N1: it never gets as far as the code, so it cannot try codes
  // and its tries cannot rest the link for the others.
  const r = await rig(); await r.link.set(true);
  try {
  for (let i = 0; i < 9; i++) assert.equal((await r.cockpit(`x${i}`, { origin: 'null' })).hello, null);
  assert.equal((await r.cockpit(undefined, { origin: 'null' })).hello, null, 'the right code does not help');
  assert.equal(r.link.status().connected, 0);
  assert.equal(r.seen.logged.filter(([, f]) => f.what === 'cockpit_refused_origin' && f.from === 'null').length, 10);
  assert.equal(r.seen.logged.some(([, f]) => f.what === 'cockpit_wrong_code'), false, 'no code was tried');
  const own = await r.link.hold();
  assert.equal((await r.cockpit(own.token, { origin: 'file://' })).hello.result.classic, true, "Jarvis's own cockpit window still gets in");
  assert.equal(typeof (await r.cockpit()).hello.result.name, 'string', 'and so does a cockpit program with the code');
  // Each kind still rests after its own eight wrong codes.
  for (let i = 0; i < 8; i++) assert.equal((await r.cockpit(`y${i}`, { origin: 'file://' })).hello.error, 'wrong token');
  assert.equal((await r.cockpit(own.token, { origin: 'file://' })).hello.error, 'wrong token');
  } finally { r.end(); }
});

test('eight wrong codes make the link rest, also for the right one', async () => {
  const r = await rig(); await r.link.set(true);
  for (let i = 0; i < 8; i++) assert.equal((await r.cockpit(`x${i}`)).hello.error, 'wrong token');
  assert.equal((await r.cockpit()).hello.error, 'wrong token');
  assert.ok(r.seen.logged.some(([, f]) => f.what === 'cockpit_wrong_code'));
  r.end();
});

test('nothing is answered before hello', async () => {
  const r = await rig(); await r.link.set(true);
  const ws = new WebSocket(r.link.address().split('/#')[0]); let got = '';
  ws.on('message', (d) => { got += d; }); let closed = false; ws.on('close', () => { closed = true; });
  await new Promise((ok) => ws.once('open', ok));
  ws.send(JSON.stringify({ id: 1, method: 'window.want', params: { window: 'jarvis-mail' } }));
  await until(() => closed);
  assert.match(got, /wrong token/); assert.deepEqual(r.seen.called, []);
  r.end();
});

test('an approval can be declined here, and never approved', async () => {
  const r = await rig(); await r.link.set(true);
  const c = await r.cockpit(); const id = 'a'.repeat(32);
  r.link.approval('open', { id, summary: 'Send the email', timeoutSecs: 60 });
  await until(() => c.of('scene')[0]);
  assert.equal(c.of('scene')[0].scene.parts[0].approvalId, id);
  const yes = await c.ask('approve', { id, by: 'screen' });
  assert.equal(yes.result.confirm, true); assert.equal(r.seen.revealed, 1); assert.deepEqual(r.seen.declined, []);
  await c.ask('decline', { id, by: 'timeout' }); await c.ask('decline', { id: 'b'.repeat(32), by: 'screen' });
  assert.deepEqual(r.seen.declined, []);
  await c.ask('decline', { id, by: 'screen' });
  assert.deepEqual(r.seen.declined, [id]);
  r.link.approval('open', { id: 'c'.repeat(32), summary: 'And this' }); r.link.approval('close', { id }); await until(() => c.of('approval.close')[0]); assert.equal(r.seen.answered, undefined, 'another one waits');
  r.link.approval('close', { id: 'c'.repeat(32) }); assert.equal(r.seen.answered, 1);
  r.end();
});

test('a chat goes through the page as a typed message and streams back', async () => {
  const r = await rig(); await r.link.set(true); const c = await r.cockpit();
  await c.ask('chat.send', { chat: 'c', id: 'm1', text: 'Hello', files: [], history: [{ role: 'owner', text: 'x' }] });
  const [channel, sent] = r.seen.sent[0];
  assert.equal(channel, 'ask-relay:submit'); assert.equal(sent.text, 'Hello');
  assert.match((await c.ask('chat.send', { id: 'm2', text: 'Again' })).error, /still being answered/);
  const from = { sender: r.page.webContents };
  r.relay.answer(from, { id: sent.id, text: 'Hi', done: false }); r.relay.answer(from, { id: sent.id, text: 'Hi there', done: false }); r.relay.answer(from, { id: sent.id, text: 'Hi there.', done: true });
  await until(() => c.of('chat.done')[0]);
  assert.deepEqual(c.of('chat.delta').map((d) => d.text), ['Hi', ' there', '.']); assert.deepEqual(c.of('chat.done')[0], { id: 'm1', text: 'Hi there.' });
  await c.ask('chat.send', { id: 'm3', text: 'Stop me' }); await c.ask('chat.stop', { id: 'm3' });
  await until(() => c.of('chat.done')[1]);
  assert.equal(c.of('chat.done')[1].stopped, true); assert.deepEqual(r.seen.commands, ['stop-work']); assert.equal(r.relay.pending, null);
  await c.ask('chat.send', { id: 'm4', text: 'See this', files: [{ name: 'a.txt' }] }); await until(() => c.of('chat.done')[2]);
  assert.match(c.of('chat.done')[2].error, /cannot be sent/);
  await c.ask('chat.send', { id: 'm5', text: 'Dropped' }); r.relay.submit({ text: 'from the box' }); await until(() => c.of('chat.done')[3]);
  assert.match(c.of('chat.done')[3].error, /newer question/);
  r.end();
});

test('behind the lock: no windows, no questions, no talking; Stop and No still work', async () => {
  const r = await rig(); await r.link.set(true); const c = await r.cockpit(); const id = 'c'.repeat(32);
  await c.ask('window.want', { window: 'jarvis-tasks' }); await until(() => c.of('window.open')[0]);
  assert.equal(c.of('window.open')[0].window.blocks[1].items[0].title, 'Compare laptops');
  r.link.approval('open', { id, summary: 'Delete it' });
  r.state.may = false; await until(() => c.of('window.patch').at(-1)?.blocks.say.text.includes('locked'));
  assert.deepEqual(c.of('window.patch').at(-1).blocks.list.items, []);
  const reads = r.seen.called.length;
  assert.match((await c.ask('chat.send', { id: 'x', text: 'hi' })).error, /locked/); assert.match((await c.ask('listen')).error, /locked/); assert.match((await c.ask('approve', { id })).error, /locked/);
  assert.match((await c.ask('window.act', { window: 'jarvis-tasks', block: 'act', item: 'stop' })).error, /locked/);
  assert.deepEqual((await c.ask('status')).result.connectors, []);
  r.link.notice({ title: 'secret' }); r.link.tap.snapshot({ core: 'speaking', reply: { id: 'r9', text: 'secret' } });
  assert.equal(r.seen.called.length, reads);
  await c.ask('stop'); await c.ask('decline', { id, by: 'screen' });
  assert.equal(r.seen.stopped, 1); assert.deepEqual(r.seen.declined, [id]);
  assert.deepEqual(c.of('notice'), []); assert.deepEqual(c.of('caption'), []);
  r.end();
});

test('windows read only through the page\'s own handlers, from a fixed list', async () => {
  const calls = createPageCalls(); let ran = 0;
  for (const ch of ['mail-calendar:send', 'voice-beta:approve-answer', 'keys:show-saved', 'voice-beta:save-config', 'home:action', 'routines:create']) { calls.offer(ch, () => { ran += 1; return { ok: true }; }); assert.equal((await calls.call(ch, {})).ok, false, ch); }
  calls.offer('voice-beta:tasks', () => { ran += 1; return { ok: true }; });
  assert.equal((await calls.call('voice-beta:tasks', { action: 'steer', id: 'task1', note: 'do this' })).code, 'bad_request');
  assert.equal(ran, 0);
  for (const ch of ALLOWED) assert.doesNotMatch(ch, /send|delete|save|key|approve|token|:set|create|update/, ch);
  const r = await rig(); await r.link.set(true); const c = await r.cockpit();
  await c.ask('window.want', { window: 'jarvis-mail' }); await until(() => c.of('window.open')[0]);
  assert.match(c.of('window.open')[0].window.blocks[0].text, /Not allowed/);
  assert.match((await c.ask('window.want', { window: '__proto__' })).error, /no such window/);
  assert.equal((await c.ask('constructor')).error, 'not available');
  await c.ask('window.want', { window: 'jarvis-tasks' }); await c.ask('window.act', { window: 'jarvis-tasks', block: 'list', item: 'task1' }); await c.ask('window.act', { window: 'jarvis-tasks', block: 'act', item: 'pause' });
  assert.ok(r.seen.called.some(([ch, a]) => ch === 'voice-beta:tasks' && a.action === 'pause' && a.id === 'task1'));
  await c.ask('window.shut', { window: 'jarvis-tasks' }); await c.ask('window.shut', { window: 'jarvis-mail' }); await later(1300);
  const n = r.seen.called.length; await later(1300); assert.equal(r.seen.called.length, n, 'a closed window asks for nothing');
  r.end();
});

test('mood, level and answers follow the main window', async () => {
  assert.deepEqual(['transcribing', 'memory', 'speaking', 'completed', undefined].map(moodOf), ['listening', 'thinking', 'speaking', 'idle', 'idle']);
  const r = await rig(); await r.link.set(true);
  r.link.tap.snapshot({ core: 'idle', reply: { id: 'old', text: 'before' } });
  assert.equal(r.link.tap.wanted(), false);
  const c = await r.cockpit(); assert.equal(r.link.tap.wanted(), true);
  r.link.tap.snapshot({ core: 'speaking', voice: 'on', reply: { id: 'old', text: 'before' } }); r.link.tap.frame({ ai: 0.7, mic: 0.1 });
  r.link.tap.snapshot({ core: 'listening', voice: 'on', reply: { id: 'new', text: 'It is done' } }); r.link.tap.frame({ ai: 0, mic: 0.4 });
  await until(() => c.of('level').length === 2);
  assert.deepEqual(c.of('level').map((l) => l.v), [0.7, 0.4]); assert.deepEqual(c.of('caption').map((x) => x.text), ['It is done']);
  assert.equal(c.of('mic').at(-1).open, true);
  r.end();
});

test('both languages have the same words', () => { assert.deepEqual(Object.keys(BN).sort(), Object.keys(EN).sort()); });

test('what the owner says aloud reaches the cockpit once, and not behind the lock', async () => {
  const r = await rig(); await r.link.set(true); const c = await r.cockpit(); const owner = () => c.of('caption').filter((d) => d.who === 'owner').map((d) => d.text);
  r.link.tap.snapshot({ core: 'idle', voice: 'off' });
  r.link.tap.snapshot({ core: 'listening', voice: 'on', heard: { id: 'u1', text: 'typed an hour ago' } });
  r.link.tap.snapshot({ core: 'thinking', voice: 'on', heard: { id: 'u2', text: 'show my mail' } });
  r.link.tap.snapshot({ core: 'speaking', voice: 'on', heard: { id: 'u2', text: 'show my mail' } });
  r.state.may = false; r.link.tap.snapshot({ core: 'thinking', voice: 'on', heard: { id: 'u3', text: 'a secret' } });
  await until(() => owner().length); await later(60);
  assert.deepEqual(owner(), ['show my mail']);
  c.ws.close(); r.end();
});

test('an old line is not told as if it had just been said, a new one is', async () => {
  const r = await rig(); await r.link.set(true); const c = await r.cockpit(); const voice = (heard) => r.link.tap.snapshot({ voice: 'on', heard });
  voice(undefined); voice({ id: 'old', text: 'hi', at: Date.now() - 3600_000 }); voice({ id: 'new', text: 'open mail', at: Date.now() }); await until(() => c.of('caption').length);
  assert.deepEqual(c.of('caption').map((x) => x.text), ['open mail']); r.end();
});

test('pages: only for its own window, with checked places, and not while locked', async () => {
  const did = []; const pages = { list: ['notes', 'settings'], open: (...a) => did.push(['open', ...a]), place: (...a) => did.push(['place', ...a]), close: (...a) => did.push(['close', ...a]) };
  const r = await rig({ opts: { pages } }); const at = await r.link.hold(); const waits = []; const events = [];
  const ws = new WebSocket(at.url); ws.on('message', (d) => { const m = JSON.parse(d); if (m.id) waits.shift()(m); else events.push(m); }); await new Promise((ok) => ws.once('open', ok)); const ask = (method, params) => new Promise((ok) => { waits.push(ok); ws.send(JSON.stringify({ id: 1, method, params })); });
  const hello = (await ask('hello', { token: at.token })).result; assert.deepEqual(hello.pages, [{ id: 'notes', title: 'Notes' }, { id: 'settings', title: 'Settings' }]); assert.equal(hello.look.lang, 'en');
  assert.equal((await ask('page.open', { id: 'notes', look: { colour: '#a060ff' } })).result.title, 'Notes'); await ask('page.open', { id: 'settings', section: 'n:voice' }); await ask('page.open', { id: 'settings', section: '<x>' });
  const rect = { x: 10, y: 20, width: 900, height: 600 }; await ask('page.place', { id: 'notes', rect }); await ask('page.place', { id: 'notes', rect: { ...rect, width: 1e9 } }); await ask('page.place', { id: 'notes', rect: null }); await ask('page.close', { id: 'notes' });
  assert.deepEqual(did, [['open', 'notes', '', '#a060ff'], ['open', 'settings', 'voice', ''], ['open', 'settings', 'interface', ''], ['place', 'notes', rect], ['place', 'notes', null], ['place', 'notes', null], ['close', 'notes']]);
  r.link.pageClosed('notes'); await until(() => events.some((e) => e.event === 'page.hide'));
  r.state.may = false; assert.ok((await ask('page.open', { id: 'notes' })).error); await ask('page.place', { id: 'notes', rect }); assert.deepEqual(did.at(-1), ['place', 'notes', null]); r.link.release();
  r.state.may = true; await r.link.set(true); const other = await r.cockpit(); assert.equal(other.hello.result.pages, undefined); assert.equal((await other.ask('page.open', { id: 'notes' })).error, 'not available'); r.end();
});

test('Jarvis\'s own cockpit window: its own code, only while it is open, and only it can hand back', async () => {
  let left = 0; let ears = false; const r = await rig({ opts: { leaveCockpit: () => { left += 1; } }, answers: { 'get-wake-word-enabled': () => ears, 'set-wake-word-enabled': (v) => { ears = v; } } });
  const at = await r.link.hold(); assert.match(at.token, /^[0-9a-f]{64}$/); assert.equal(r.link.status().on, false, 'the setting for other programs stays off');
  const talk = async (token) => { const ws = new WebSocket(at.url); const waits = []; let closed = 0; ws.on('message', (d) => { const m = JSON.parse(d); if (m.id) waits.shift()?.(m); }); ws.on('close', () => { closed = 1; }); await new Promise((ok) => ws.once('open', ok)); const ask = (method, params) => new Promise((ok) => { waits.push(ok); ws.send(JSON.stringify({ id: 1, method, params })); }); return { ws, ask, hello: await ask('hello', { token }), closed: () => closed }; };
  assert.equal((await talk('0'.repeat(64))).hello.error, 'wrong token');
  const own = await talk(at.token); assert.equal(own.hello.result.classic, true); assert.deepEqual((await own.ask('ui.classic')).result, {}); assert.equal(left, 1);
  assert.deepEqual((await own.ask('settings.set', { key: 'voice.wake', value: 'true' })).result, {}); assert.equal(ears, true); assert.equal((await own.ask('settings')).result['voice.wake'], true); assert.equal((await own.ask('settings.set', { key: 'safety', value: 'off' })).error, 'not available');
  r.link.release(); await until(own.closed); assert.equal(r.link.status().running, false);
  await r.link.set(true); const other = await r.cockpit(); assert.equal(other.hello.result.classic, undefined); assert.equal((await other.ask('ui.classic')).error, 'not available'); assert.equal((await other.ask('settings.set', { key: 'voice.wake', value: 'false' })).error, 'not available'); assert.equal(ears, true); assert.equal(left, 1); r.end();
});

test('chat from Jarvis\'s own cockpit: files by their place or what is in them, a new chat, and the past ones to read', async () => {
  const chats = [{ id: 'old', messages: [{ role: 'user', text: 'Book a table', timestamp: 5 }, { role: 'assistant', text: 'Done.', timestamp: 6 }, { role: 'tool', text: 'x' }] }, { id: 'empty', messages: [] }, { id: 'new', title: 'Trip', messages: [{ role: 'user', text: 'Dhaka', timestamp: 9 }] }];
  const r = await rig({ answers: { 'load-chats': () => chats } }); const at = await r.link.hold(); const waits = []; const events = [];
  const ws = new WebSocket(at.url); ws.on('message', (d) => { const m = JSON.parse(d); if (m.id) waits.shift()(m); else events.push(m); }); await new Promise((ok) => ws.once('open', ok)); const ask = (method, params) => new Promise((ok) => { waits.push(ok); ws.send(JSON.stringify({ id: 1, method, params })); });
  assert.equal((await ask('hello', { token: at.token })).result.chats, true); assert.deepEqual((await ask('chat.list')).result.items.map((x) => [x.id, x.title, x.at]), [['new', 'Trip', 9], ['old', 'Book a table', 6]]);
  assert.deepEqual((await ask('chat.open', { chat: 'old' })).result.messages.map((m) => [m.role, m.text]), [['owner', 'Book a table'], ['cockpit', 'Done.']]); assert.ok((await ask('chat.open', { chat: 'none' })).error);
  await ask('chat.send', { chat: 'old', id: 'a0', text: 'hi' }); await until(() => events.some((e) => e.data?.id === 'a0' && e.data.error)); assert.equal(r.seen.sent.length, 0, 'a past chat is only read');
  const file = path.join(r.dir, 'a.txt'); fs.writeFileSync(file, 'x'); const send = (id, files, more = {}) => ask('chat.send', { chat: 'c1', id, text: 'look', files, ...more });
  await send('a1', [{ name: 'a.txt', path: file }, { name: 'p.png', type: 'image/png', data: 'QUJD' }]); const sent = r.seen.sent.at(-1)[1]; assert.equal(sent.fresh, true); assert.deepEqual(sent.files, [{ name: 'a.txt', path: file }, { name: 'p.png', mimeType: 'image/png', data: 'data:image/png;base64,QUJD' }]);
  await ask('chat.stop', { id: 'a1' }); await send('a2', []); assert.equal(r.seen.sent.at(-1)[1].fresh, undefined, 'the same chat goes on'); await ask('chat.stop', { id: 'a2' }); const n = r.seen.sent.length;
  for (const [i, bad] of [{ name: 'x', path: '\\\\server\\share\\x' }, { name: 'x', path: 'relative.txt' }, { name: 'x', path: r.dir }, { name: 'x', path: `${file}\n- C:/secret` }, { name: 'x' }].entries()) { await send(`b${i}`, [bad]); await until(() => events.some((e) => e.data?.id === `b${i}` && e.data.error)); }
  assert.equal(r.seen.sent.filter((x) => x[0] === 'ask-relay:submit').length, r.seen.sent.slice(0, n).filter((x) => x[0] === 'ask-relay:submit').length); r.link.release();
  await r.link.set(true); const other = await r.cockpit(); assert.equal((await other.ask('chat.list')).error, 'not available'); r.end();
});

test('a large frame is refused as it arrives until the code was right, and a picture gets through afterwards', async () => {
  const r = await rig(); await r.link.set(true);
  const ws = new WebSocket(r.link.address().split('/#')[0]); let code = 0; ws.on('close', (c) => { code = c || 1; }); ws.on('error', () => {}); await new Promise((ok) => ws.once('open', ok));
  ws.send('x'.repeat(200_000)); await until(() => code); assert.equal(code, 1009, 'refused by the receiver itself: message too big');
  const c = await r.cockpit(); assert.equal(c.hello.result?.ok ?? Boolean(c.hello.result), true);
  const big = await c.ask('no.such.method', { data: 'x'.repeat(600_000) }); assert.ok(big.error, 'read and answered, not cut off'); assert.equal(c.closed(), 0);
  c.ws.close(); r.end();
});

test('before the code was right only a short first message is read', async () => {
  const r = await rig(); await r.link.set(true); const ws = new WebSocket(r.link.address().split('/#')[0]); let shut = 0; ws.on('close', () => { shut = 1; }); ws.on('error', () => {}); await new Promise((ok) => ws.once('open', ok)); ws.send('x'.repeat(10_000)); await until(() => shut); r.end();
});

test('the home screen reaches only its own cockpit, cut to size, and its to-dos and lane go back to the page', async () => {
  const page = []; let lang = 'en'; const r = await rig({ opts: { toPage: (...a) => page.push(a), getLanguage: () => lang } }); assert.deepEqual(r.link.home(null), { ok: true, watch: false });
  const at = await r.link.hold(); const waits = []; const events = []; const ws = new WebSocket(at.url); ws.on('message', (d) => { const m = JSON.parse(d); if (m.id) waits.shift()(m); else events.push(m); }); await new Promise((ok) => ws.once('open', ok)); const ask = (method, params) => new Promise((ok) => { waits.push(ok); ws.send(JSON.stringify({ id: 1, method, params })); });
  await ask('hello', { token: at.token }); assert.deepEqual(page.shift(), ['cockpit:watch', { on: true }]);
  const raw = { state: 'Standby', eye: 'Work desk', note: 'x'.repeat(999), lane: 'classic', colour: '#00d9ff', quality: 'lightweight', you: 'YOU › hi', say: 'y'.repeat(999), working: ['Reading'], gauges: [{ label: 'Memories', value: '8', fill: 7, left: true }], flags: [{ label: 'Cloud', on: true, tone: 'warn' }], todos: [{ id: 't1', title: 'Call', at: 5, allDay: false }, { title: 'no id' }] };
  assert.equal(r.link.home(raw).watch, true); await until(() => events.some((e) => e.event === 'home')); const h = events.find((e) => e.event === 'home').data; assert.equal(h.quality, 'lightweight'); assert.deepEqual([h.you, h.say.length, h.working, h.gauges[0].fill, h.gauges[0].left], ['YOU › hi', 600, ['Reading'], 1, true]); assert.deepEqual([h.state, h.lane, h.note.length, h.todos.length, h.gauges[0].value], ['Standby', 'classic', 240, 1, '8']);
  r.link.home({ ...raw, colour: 'red;}', quality: 'ultra' }); await until(() => events.filter((e) => e.event === 'home').length > 1); assert.equal(events.filter((e) => e.event === 'home').at(-1).data.colour, ''); assert.equal(events.filter((e) => e.event === 'home').at(-1).data.quality, '');
  lang = 'bn'; r.link.home(raw); await until(() => events.some((e) => e.event === 'look')); assert.equal(events.find((e) => e.event === 'look').data.lang, 'bn');
  await until(() => events.filter((e) => e.event === 'windows').length > 1); assert.ok(events.filter((e) => e.event === 'windows').at(-1).data.items.some((x) => x.id === 'jarvis-mail' && x.title === BN.mail), 'the names follow the language');
  await ask('todo', { what: 'add', title: ' Tea ', at: 9 }); await ask('todo', { what: 'done', id: 't1' }); await ask('todo', { what: 'lane' }); assert.deepEqual(page, [['cockpit:todo', { what: 'add', title: 'Tea', at: 9, allDay: false }], ['cockpit:todo', { what: 'done', id: 't1' }], ['cockpit:todo', { what: 'lane' }]]);
  assert.ok((await ask('todo', { what: 'format' })).error); assert.ok((await ask('todo', { what: 'done' })).error); r.state.may = false; assert.ok((await ask('todo', { what: 'lane' })).error); r.state.may = true;
  r.link.release(); await until(() => page.some((p) => p[1].on === false)); await r.link.set(true); const other = await r.cockpit(); r.link.home(raw); await later(30); assert.deepEqual(other.of('home'), []); assert.equal((await other.ask('todo', { what: 'lane' })).error, 'not available'); r.end();
});

test('reminders say their time in words, never as a schedule line, and an absent smart home is named as one', async () => {
  const { createWindows } = require('../../electron/services/cockpit-link/windows');
  const { words } = require('../../electron/services/cockpit-link/strings');
  const items = [
    { prompt: 'Bank', cron: '30 14 9 12 *', recurring: false }, { prompt: 'Water', cron: '0 17 * * *', recurring: true },
    { prompt: 'Walk', cron: '0 9 * * 6', recurring: true }, { prompt: 'Stand up', cron: '*/5 * * * *', recurring: true },
  ];
  const make = (language) => createWindows({
    call: async (ch) => (ch === 'voice-beta:reminders' ? { ok: true, items } : ch === 'home:state' ? { ok: false, code: 'not_configured' } : { ok: false }),
    getWords: () => words(language), getLanguage: () => language,
  });
  const said = async (language) => (await make(language).look('jarvis-reminders')).blocks.list.items.map((x) => x.value);
  assert.deepEqual((await said('en')).map((v) => v.replace(/\s/g, ' ')), ['9 Dec, 2:30 pm', 'every day, 5:00 pm', 'Sat, 9:00 am', 'repeats']);
  assert.ok((await said('bn')).every((v) => v && !/[*]/.test(v)));
  assert.match((await make('en').look('jarvis-home')).blocks.say.text, /smart home/);
});
test('pages: grouped with a sign, and the Self page only for whom the main window shows it to', async () => {
  const did = []; const pages = { list: [{ id: 'notes', group: 'daily', icon: 'text' }, { id: 'self', group: 'jarvis', icon: 'ring' }, { id: 'settings.voice', group: 'settings', icon: 'mic' }], open: (id) => did.push(id), place() {}, close() {} };
  const r = await rig({ opts: { pages } }); const at = await r.link.hold(); const waits = []; const events = [];
  const ws = new WebSocket(at.url); ws.on('message', (d) => { const m = JSON.parse(d); if (m.id) waits.shift()(m); else events.push(m); }); await new Promise((ok) => ws.once('open', ok)); const ask = (method, params) => new Promise((ok) => { waits.push(ok); ws.send(JSON.stringify({ id: 1, method, params })); });
  try {
    const hello = (await ask('hello', { token: at.token })).result; assert.deepEqual(hello.pages, [{ id: 'notes', title: 'Notes', group: 'Everyday', icon: 'text' }, { id: 'settings.voice', title: 'Voice settings', group: 'Settings', icon: 'mic' }]);
    assert.ok((await ask('page.open', { id: 'self' })).error); assert.equal((await ask('page.open', { id: 'settings.voice' })).result.title, 'Voice settings');
    r.link.home({ state: 'x', self: true }); await until(() => events.some((e) => e.event === 'pages')); assert.equal(events.find((e) => e.event === 'pages').data.items.length, 3);
    await ask('page.open', { id: 'self' }); assert.deepEqual(did, ['settings.voice', 'self']);
  } finally { r.end(); }
});
test('what Jarvis can do: from the tools it has and what really works now, and a row opens the page for it', async () => {
  const pages = { list: [{ id: 'settings.mail', group: 'settings', icon: 'mail' }], open() {}, place() {}, close() {} };
  const r = await rig({ opts: { pages, unavailable: () => new Set(['send_mail']) }, answers: { 'skills-get-all': () => ({ success: true, skills: [{ name: 'Weekly report', description: 'x', enabled: true, usable: true }] }), 'connectors:list': () => ({ ok: true, connectors: [{ id: 'c', name: 'Files', enabled: true, status: { state: 'error', error: 'no' }, env: [{ name: 'KEY', value: 'hidden-value' }] }] }) } });
  const at = await r.link.hold(); const waits = []; const events = []; const of = (n) => events.filter((e) => e.event === n).map((e) => e.data);
  const ws = new WebSocket(at.url); ws.on('message', (d) => { const m = JSON.parse(d); if (m.id) waits.shift()(m); else events.push(m); }); await new Promise((ok) => ws.once('open', ok)); const ask = (method, params) => new Promise((ok) => { waits.push(ok); ws.send(JSON.stringify({ id: 1, method, params })); });
  try {
    await ask('hello', { token: at.token }); assert.ok(of('windows')[0].items.some((w) => w.id === 'jarvis-abilities'));
    r.link.home({ state: 'x', tools: ['send_mail', 'manage_notes', 'brand_new_tool', '<bad>'], actions: [{ id: 'new-chat', label: 'New chat', group: 'Chat' }, { id: 'a b', label: 'x' }] });
    await until(() => of('actions')[0]); assert.deepEqual(of('actions')[0].items, [{ id: 'new-chat', title: 'New chat', group: 'Chat' }]);
    assert.equal(of('home').at(-1)?.tools, undefined);
    await ask('window.want', { window: 'jarvis-abilities' }); await until(() => of('window.open')[0]); const w = of('window.open')[0].window; const list = (key) => w.blocks.find((b) => b.key === key).items;
    assert.deepEqual(list('tools').map((x) => [x.title, x.value]), [['Send a mail, after you approve', 'set it up'], ['Write and edit notes', 'ready'], ['Brand new tool', 'ready']]); assert.equal(w.note, '2 / 3');
    assert.equal(list('skills')[0].title, 'Weekly report'); assert.deepEqual(list('links').map((x) => [x.title, x.value]), [['Google', 'connected'], ['Files', 'problem']]); assert.equal(JSON.stringify(events).includes('hidden-value'), false);
    await ask('window.act', { window: 'jarvis-abilities', block: 'tools', item: 't.send_mail' }); assert.equal(of('page.show')[0].id, 'settings.mail');
    await ask('window.want', { window: 'jarvis-mail' }); await until(() => of('window.open')[1]); const act = of('window.open')[1].window.blocks.find((b) => b.key === 'act').items; assert.deepEqual(act, [{ id: 'page', label: 'Set it up' }]);
    await ask('window.act', { window: 'jarvis-mail', block: 'act', item: 'page' }); assert.equal(of('page.show').length, 2);
    assert.deepEqual((await ask('action.run', { id: 'new-chat' })).result, {}); assert.ok((await ask('action.run', { id: 'quit' })).error);
    r.state.may = false; assert.ok((await ask('action.run', { id: 'new-chat' })).error); r.state.may = true;
    await r.link.set(true); const other = await r.cockpit(); assert.equal(other.of('windows')[0].items.some((x) => x.id === 'jarvis-abilities'), false); assert.ok((await other.ask('window.want', { window: 'jarvis-abilities' })).error); await other.ask('window.want', { window: 'jarvis-mail' }); await until(() => other.of('window.open')[0]); assert.deepEqual(other.of('window.open')[0].window.blocks.find((b) => b.key === 'act').items, []); assert.ok((await other.ask('action.run', { id: 'new-chat' })).error);
  } finally { r.end(); }
});

test('every tool of the app has words in both languages, and a page that exists', () => {
  const { ABOUT } = require('../../electron/services/cockpit-link/abilities'); const { PAGES } = require('../../electron/services/cockpit-pages'); const dir = path.join(__dirname, '../../src/renderer/services/tools');
  const names = fs.readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.includes('.test.')).flatMap((f) => [...fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/^\s+name: '([a-z_]+)',$/gm)].map((m) => m[1])).filter((n) => n !== 'quick_command');
  assert.ok(names.length > 40); for (const n of names) assert.ok(ABOUT[n], n);
  for (const [n, [en, bn, page]] of Object.entries(ABOUT)) { assert.ok(names.includes(n), n); assert.ok(en && bn && PAGES.includes(page), n); }
});

test('every event the cockpit sends to the main window is let through by its preload', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8'); const pre = read('electron/preload.js');
  const sent = ['electron/services/cockpit-link/index.js', 'electron/services/cockpit-pages.js'].flatMap((f) => [...read(f).matchAll(/(?:toPage|\.send)\('(cockpit:[a-z]+)'/g)].map((m) => m[1]));
  assert.ok(sent.length >= 5); for (const ch of new Set(sent)) assert.ok(pre.includes(`"${ch}"`), ch);
});

test('the way it listens, hold to talk and a pressed notice: from Jarvis\'s own cockpit, never while locked, but letting go always counts', async () => {
  const sent = []; const shown = []; const r = await rig({ opts: { presence: () => ({ command: (c) => sent.push(c), linkChanged() {} }), pages: { list: ['todos'], open: (id) => shown.push(id), place() {}, close() {} } } });
  await r.link.set(true); const at = await r.link.hold(); const own = await r.cockpit(at.token); const other = await r.cockpit(); const last = () => own.of('voice').at(-1);
  await until(last); assert.deepEqual([last().on, last().hold, last().modes.map((m) => m.id)], ['conversation', false, ['conversation', 'ptt']]);
  assert.deepEqual((await own.ask('voice.mode', { id: 'ptt' })).result, {}); assert.deepEqual(sent.at(-1), { type: 'listen', mode: 'ptt' }); assert.ok((await own.ask('voice.mode', { id: 'spy' })).error);
  r.link.tap.snapshot({ voice: 'on', listenMode: 'ptt', core: 'listening' }); await until(() => last().hold); assert.match((await own.ask('voice.mode', { id: 'conversation' })).error, /conversation/);
  await own.ask('ptt', { down: true }); assert.deepEqual(sent.at(-1), { type: 'ptt', state: 'down' });
  r.state.may = false; await own.ask('ptt', { down: false }); assert.deepEqual(sent.at(-1), { type: 'ptt', state: 'up' }); assert.ok((await own.ask('ptt', { down: true })).error); r.state.may = true;
  for (const m of ['voice.mode', 'ptt']) assert.ok((await other.ask(m, { id: 'ptt', down: true })).error, m); assert.equal(other.of('voice').length, 0);
  await own.ask('notice.act', { id: 'window.jarvis-tasks' }); await until(() => own.of('window.open').some((d) => d.window.id === 'jarvis-tasks')); await own.ask('notice.act', { id: 'todo' }); await until(() => own.of('page.show').some((d) => d.id === 'todos'));
  assert.deepEqual((await own.ask('notice.act', { id: 'x1' })).result, {}, 'one that only tells something'); r.end();
});

test('a question that could not be handed over does not block the next one', async () => {
  let broken = true; const r = await rig({ opts: { relay: () => ({ pending: null, submit() { if (broken) throw new Error('gone'); return 'q'; }, cancel() {} }) } }); await r.link.set(true); const c = await r.cockpit();
  assert.match((await c.ask('ask', { text: 'one' })).error, /gone/); broken = false; assert.equal((await c.ask('ask', { text: 'two' })).error, undefined); r.end();
});
