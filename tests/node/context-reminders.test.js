const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { createContextReminders, appMatches, appKey, validateAdd } = require('../../electron/services/context-reminders');

function setup(t, { awareness = true, locked = false, notifyOk = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'context-reminders-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ctx = {
    file: path.join(dir, 'sub', 'context-reminders.json'),
    clock: 1_000_000,
    idle: 0,
    focus: null,
    call: null,
    locked,
    sent: [],
    notifyOk,
  };
  ctx.power = Object.assign(new EventEmitter(), { getSystemIdleTime: () => ctx.idle });
  ctx.awareness = { running: awareness, currentFocus: () => ctx.focus, micInCall: () => ctx.call };
  ctx.make = () =>
    createContextReminders({
      file: ctx.file,
      getAwareness: () => ctx.awareness,
      powerMonitor: ctx.power,
      notify: async (n) => {
        if (!ctx.notifyOk) return { ok: false, error: 'quiet' };
        ctx.sent.push(n);
        return { ok: true };
      },
      isLocked: () => ctx.locked,
      now: () => ctx.clock,
      log: { log() {}, warn() {} },
      pollMs: 60_000,
    });
  ctx.svc = ctx.make();
  t.after(() => ctx.svc.stop());
  return ctx;
}

test('app names: what people say matches what Windows reports', () => {
  assert.equal(appKey('Microsoft Excel'), 'excel');
  assert.equal(appKey('VS Code'), 'code');
  assert.equal(appKey('Word'), 'winword');
  assert.ok(appMatches('Excel', { app: 'EXCEL', title: 'Book1 - Excel' }));
  assert.ok(appMatches('word', { app: 'WINWORD', title: 'Doc1 - Word' }));
  assert.ok(appMatches('Outlook', { app: 'olk', title: 'Inbox - Outlook' }));
  assert.ok(!appMatches('Excel', { app: 'chrome', title: 'Excel tips - YouTube - Google Chrome' }));
  assert.ok(!appMatches('Excel', { app: 'Jarvis (this app)', title: '', own: true }));
  assert.ok(!appMatches('Excel', { app: 'olk', title: '(private)', private: true }));
  assert.ok(!appMatches('', { app: 'EXCEL', title: '' }));
});

test('validateAdd refuses what it cannot watch for', () => {
  assert.equal(validateAdd({ kind: 'time', text: 'x' }).code, 'bad_kind');
  assert.equal(validateAdd({ kind: 'back', text: '  ' }).code, 'no_text');
  assert.equal(validateAdd({ kind: 'app', text: 'send invoice' }).code, 'no_app');
  assert.deepEqual(validateAdd({ kind: 'app', text: ' send  the invoice ', app: 'Excel' }), { ok: true, kind: 'app', text: 'send the invoice', app: 'Excel' });
  assert.equal(validateAdd({ kind: 'back', text: 'x'.repeat(900) }).text.length, 300);
});

test('add, list and delete are kept on disk', (t) => {
  const ctx = setup(t);
  const made = ctx.svc.add({ kind: 'app', app: 'Excel', text: 'Send the invoice' });
  assert.equal(made.ok, true);
  assert.equal(made.item.kind, 'app');
  const again = ctx.make();
  const listed = again.list();
  assert.equal(listed.awareness, true);
  assert.deepEqual(listed.items.map((i) => [i.kind, i.app, i.text]), [['app', 'Excel', 'Send the invoice']]);
  assert.equal(again.remove({ id: made.item.id }).ok, true);
  assert.equal(ctx.make().list().items.length, 0);
  assert.equal(again.remove({ id: 'nope' }).code, 'not_found');
});

test('app reminder fires once, only after the app is opened (not because it was already in front)', async (t) => {
  const ctx = setup(t);
  ctx.focus = { app: 'EXCEL', title: 'Book1 - Excel' };
  ctx.svc.add({ kind: 'app', app: 'Excel', text: 'Send the invoice' });
  await ctx.svc.tick();
  assert.equal(ctx.sent.length, 0, 'Excel already in front when it was made');
  ctx.focus = { app: 'Jarvis (this app)', title: '', own: true };
  await ctx.svc.tick();
  assert.equal(ctx.sent.length, 0);
  ctx.focus = { app: 'EXCEL', title: 'Book2 - Excel' };
  await ctx.svc.tick();
  assert.equal(ctx.sent.length, 1);
  assert.match(ctx.sent[0].body, /Send the invoice \(you opened Excel\)/);
  assert.equal(ctx.sent[0].priority, 'urgent');
  assert.equal(ctx.svc.list().items.length, 0, 'one-shot: gone after it fired');
  ctx.focus = { app: 'notepad', title: '' };
  await ctx.svc.tick();
  ctx.focus = { app: 'EXCEL', title: '' };
  await ctx.svc.tick();
  assert.equal(ctx.sent.length, 1);
});

test('app and call reminders wait while Awareness is off; it is never switched on here', async (t) => {
  const ctx = setup(t, { awareness: false });
  ctx.svc.add({ kind: 'app', app: 'Excel', text: 'Send the invoice' });
  assert.equal(ctx.svc.list().awareness, false);
  ctx.focus = { app: 'notepad', title: '' };
  await ctx.svc.tick();
  ctx.focus = { app: 'EXCEL', title: '' };
  await ctx.svc.tick();
  assert.equal(ctx.sent.length, 0);
  assert.equal(ctx.awareness.running, false);
});

test('back at the PC: after 3 minutes idle and input again, or after a lock / sleep', async (t) => {
  const ctx = setup(t, { awareness: false });
  ctx.svc.add({ kind: 'back', text: 'Stretch' });
  ctx.idle = 5;
  await ctx.svc.tick();
  assert.equal(ctx.sent.length, 0, 'never left');
  ctx.idle = 200;
  await ctx.svc.tick();
  ctx.idle = 2;
  await ctx.svc.tick();
  assert.equal(ctx.sent.length, 1);
  assert.match(ctx.sent[0].body, /Stretch/);

  ctx.svc.add({ kind: 'back', text: 'Drink water' });
  ctx.svc.start();
  ctx.power.emit('lock-screen');
  ctx.power.emit('unlock-screen');
  await new Promise((r) => setImmediate(r));
  await ctx.svc.tick();
  assert.equal(ctx.sent.length, 2);
  assert.match(ctx.sent[1].body, /Drink water/);
});

test('call end: needs a call seen after it was made, gone for 15 s', async (t) => {
  const ctx = setup(t);
  ctx.svc.add({ kind: 'call_end', text: 'Call Rahim' });
  await ctx.svc.tick();
  assert.equal(ctx.sent.length, 0);
  ctx.call = 'Teams';
  await ctx.svc.tick();
  ctx.call = null;
  ctx.clock += 5000;
  await ctx.svc.tick();
  ctx.clock += 5000;
  await ctx.svc.tick();
  assert.equal(ctx.sent.length, 0, 'a blink of the microphone list is not the end');
  ctx.call = 'Teams';
  await ctx.svc.tick();
  ctx.call = null;
  await ctx.svc.tick();
  ctx.clock += 16_000;
  await ctx.svc.tick();
  assert.equal(ctx.sent.length, 1);
  assert.match(ctx.sent[0].body, /Call Rahim \(your call ended\)/);
});

test('Face Lock holds a due reminder and shows it after unlock', async (t) => {
  const ctx = setup(t, { locked: true });
  ctx.locked = false;
  ctx.svc.add({ kind: 'app', app: 'Excel', text: 'Send the invoice' });
  ctx.locked = true;
  ctx.focus = { app: 'notepad', title: '' };
  await ctx.svc.tick();
  ctx.focus = { app: 'EXCEL', title: '' };
  await ctx.svc.tick();
  assert.equal(ctx.sent.length, 0);
  assert.equal(ctx.svc.list().items[0].due, true);
  ctx.focus = { app: 'notepad', title: '' };
  ctx.locked = false;
  ctx.svc.unlocked();
  await new Promise((r) => setImmediate(r));
  await ctx.svc.tick();
  assert.equal(ctx.sent.length, 1);
});

test('a failed notification is tried again after a back-off, not lost', async (t) => {
  const ctx = setup(t, { notifyOk: false });
  ctx.svc.add({ kind: 'back', text: 'Stretch' });
  ctx.idle = 200;
  await ctx.svc.tick();
  ctx.idle = 1;
  await ctx.svc.tick();
  assert.equal(ctx.sent.length, 0);
  assert.equal(ctx.svc.list().items.length, 1);
  ctx.notifyOk = true;
  // Not on every poll: the next try waits 30 s.
  await ctx.svc.tick();
  assert.equal(ctx.sent.length, 0);
  ctx.clock += 30_000;
  await ctx.svc.tick();
  assert.equal(ctx.sent.length, 1);
});

test('IPC refuses changes while Jarvis is locked', async (t) => {
  const ctx = setup(t, { locked: true });
  const handlers = {};
  ctx.svc.registerIpc({ handle: (name, fn) => { handlers[name] = fn; } });
  assert.deepEqual(Object.keys(handlers).sort(), ['context-reminders:add', 'context-reminders:delete', 'context-reminders:list']);
  assert.equal((await handlers['context-reminders:add']({}, { kind: 'back', text: 'x' })).code, 'locked');
  assert.equal((await handlers['context-reminders:list']({})).ok, true);
});

// Production readiness (29 Dec 2026): a file that cannot be read loaded as "no reminders", and the next
// add or remove saved that over it.
test('a damaged file is kept aside before the list starts empty; a missing one sets nothing aside', (t) => {
  const ctx = setup(t);
  const dir = path.dirname(ctx.file);
  assert.equal(fs.existsSync(dir) ? fs.readdirSync(dir).length : 0, 0, 'no file yet: nothing is set aside');

  for (const damaged of ['{"version":1,"items":[{"id":"x","kind":"idle","text":"stre', JSON.stringify({ version: 1, items: 'none' })]) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(ctx.file, damaged);
    const svc = ctx.make();
    t.after(() => svc.stop());
    svc.list();
    const aside = fs.readdirSync(dir).filter((n) => n.startsWith('context-reminders.json.damaged-'));
    assert.equal(aside.length, 1, 'the damaged file is kept');
    assert.equal(fs.readFileSync(path.join(dir, aside[0]), 'utf8'), damaged);
    assert.equal(fs.existsSync(ctx.file), false, 'nothing was written over it');
  }
});
