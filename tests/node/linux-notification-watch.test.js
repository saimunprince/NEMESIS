'use strict';
// Linux "what did I miss?": the session-bus watch and the reader over it. No real bus is touched:
// the lines are the shape `busctl --user monitor --json=short` printed on Ubuntu 26.04.
// Run: node --test tests/node/linux-notification-watch.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const { createNotificationWatch, parseMessage } = require('../../electron/services/linux-notification-watch');
const { createNotificationReader } = require('../../electron/services/notification-reader');
const { RULES } = require('../../electron/platform/capabilities');
const { describe } = require('../../electron/platform');

const notify = (app, title, body, hints = {}) => JSON.stringify({
  type: 'method_call', interface: 'org.freedesktop.Notifications', member: 'Notify',
  payload: { type: 'susssasa{sv}i', data: [app, 0, '', title, body, [], hints, -1] },
});
const gtk = (iface, appId, title, body) => JSON.stringify({
  type: 'method_call', interface: iface, member: 'AddNotification',
  payload: { type: 'ssa{sv}', data: [appId, 'n1', { title: { type: 's', data: title }, body: { type: 's', data: body } }] },
});

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.killed = false;
  child.kill = () => { child.killed = true; };
  return child;
}

function setup({ osName = 'linux', tool = '/usr/bin/busctl' } = {}) {
  const calls = [];
  const clock = { t: 1_000_000 };
  let child = null;
  const watch = createNotificationWatch({
    os: osName,
    which: () => tool,
    now: () => clock.t,
    start: (cmd, args, opts) => { calls.push({ cmd, args, opts }); child = fakeChild(); return child; },
    log: { warn() {} },
  });
  return { watch, calls, clock, say: (text) => child.stdout.emit('data', text), child: () => child };
}

test('a notification line becomes plain text; the desktop\'s own copy and transient ones are left out', () => {
  assert.deepEqual(parseMessage(notify('Slack', 'Asha', 'Lunch <b>now</b>? &amp; bring <a href="x">this</a>', { 'desktop-entry': { type: 's', data: 'com.slack.Slack' } })),
    { appId: 'com.slack.Slack', appName: 'Slack', title: 'Asha', body: 'Lunch now ? & bring this' });
  assert.equal(parseMessage(notify('Slack', 'Asha', 'x', { 'x-shell-sender': { type: 's', data: ':1.9' } })), null);
  assert.equal(parseMessage(notify('Player', 'Next song', '', { transient: { type: 'b', data: true } })), null);
  assert.equal(parseMessage(notify('Empty', '', '')), null);
  assert.deepEqual(parseMessage(gtk('org.gtk.Notifications', 'org.gnome.Calendar', 'Standup', 'in 10 minutes')),
    { appId: 'org.gnome.Calendar', appName: '', title: 'Standup', body: 'in 10 minutes' });
  assert.equal(parseMessage(gtk('org.freedesktop.impl.portal.Notification', 'org.telegram.desktop', 'Rafi', 'hi')).appId, 'org.telegram.desktop');
  for (const junk of ['', 'not json', '{}', '{"type":"signal"}', JSON.stringify({ type: 'method_call', interface: 'org.freedesktop.Notifications', member: 'Notify', payload: { data: 'x' } }), notify(7, 9, null)]) {
    assert.equal(parseMessage(junk), null);
  }
});

test('the watch starts busctl on the user bus, keeps what it sees in memory, and forgets it on stop', () => {
  const { watch, calls, clock, say, child } = setup();
  assert.equal(watch.available(), true);
  assert.equal(watch.start(), true);
  assert.equal(watch.start(), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, 'busctl');
  assert.deepEqual(calls[0].args.slice(0, 3), ['--user', 'monitor', '--json=short']);
  assert.equal(calls[0].args.filter((a) => a === '--match').length, 3);
  // A line split over two chunks, then a second notification a minute later.
  const first = notify('Slack', 'Asha', 'Lunch?');
  say(first.slice(0, 40));
  say(`${first.slice(40)}\n`);
  say(`${first}\n`); // the same one again at once: kept once
  clock.t += 60_000;
  say(`garbage\n${notify('Mail', 'Invoice', 'Due Friday')}\n`);
  const items = watch.items();
  assert.deepEqual(items.map((i) => i.title), ['Invoice', 'Asha']);
  assert.deepEqual(watch.items(clock.t).map((i) => i.title), ['Invoice']);
  const kid = child();
  watch.stop();
  assert.equal(kid.killed, true);
  assert.equal(watch.running, false);
  assert.deepEqual(watch.items(), []);
});

test('not Linux, or no busctl: nothing is started', () => {
  const win = setup({ osName: 'windows' });
  assert.equal(win.watch.available(), false);
  assert.equal(win.watch.start(), false);
  assert.equal(win.calls.length, 0);
  assert.equal(setup({ tool: '' }).watch.available(), false);
});

test('the reader on Linux: the watch runs only while it is on, and the summary is what it saw', () => {
  const { watch, calls, clock, say } = setup();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notif-linux-'));
  let locked = false;
  const events = [];
  const reader = createNotificationReader({ userDataDir: dir, platform: 'linux', watch, isLocked: () => locked, emit: (e) => events.push(e), now: () => clock.t, log: { log() {}, warn() {} } });
  assert.equal(reader.status().available, 'ok');
  assert.equal(reader.status().method, 'live');
  assert.equal(calls.length, 0, 'off by default: nothing is watched');
  assert.equal(reader.summary({}).code, 'off');

  reader.setSettings({ enabled: true });
  assert.equal(watch.running, true);
  say(`${notify('Slack', 'Asha', 'Lunch?', { 'desktop-entry': { type: 's', data: 'com.slack.Slack' } })}\n`);
  clock.t += 5000;
  say(`${gtk('org.gtk.Notifications', 'org.gnome.Calendar', 'Standup', 'in 10 minutes')}\n`);
  clock.t += 1000;
  const res = reader.summary({ markSeen: true });
  assert.equal(res.ok, true);
  assert.equal(res.total, 2);
  assert.deepEqual(res.items.map((i) => [i.app, i.title, i.text]), [['Calendar', 'Standup', 'in 10 minutes'], ['Slack', 'Asha', 'Lunch?']]);
  assert.ok(events.some((e) => e.type === 'busy' && e.reading === true));
  assert.deepEqual(reader.apps().apps.map((a) => [a.id, a.count]).sort(), [['com.slack.Slack', 1], ['org.gnome.Calendar', 1]]);
  // Asked again: only what came since.
  clock.t += 1000;
  assert.equal(reader.summary({}).total, 0);
  // The app filter.
  reader.setSettings({ mode: 'only', apps: ['com.slack.Slack'] });
  const only = reader.summary({ hours: 1 });
  assert.equal(only.total, 1);
  assert.equal(only.hidden, 1);
  // Locked: nothing is given out.
  locked = true;
  assert.equal(reader.summary({ hours: 1 }).code, 'locked');
  locked = false;
  // Off: the watch stops and what it saw is gone.
  reader.setSettings({ enabled: false });
  assert.equal(watch.running, false);
  assert.deepEqual(watch.items(), []);

  // The next start of the app with the reader on: the watch runs again without a click.
  const again = setup();
  fs.writeFileSync(path.join(dir, 'notification-reader.json'), JSON.stringify({ enabled: true }));
  const second = createNotificationReader({ userDataDir: dir, platform: 'linux', watch: again.watch, log: { log() {}, warn() {} } });
  assert.equal(again.watch.running, true);
  second.stop();
  assert.equal(again.watch.running, false);
});

test('the reader on Linux without busctl says so; the capability answer agrees', () => {
  const { watch } = setup({ tool: '' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notif-linux-'));
  const reader = createNotificationReader({ userDataDir: dir, platform: 'linux', watch, log: { log() {}, warn() {} } });
  assert.equal(reader.status().available, 'no_tool');
  reader.setSettings({ enabled: true });
  assert.equal(watch.running, false);
  assert.equal(reader.summary({}).code, 'no_tool');
  const desc = describe({ platform: 'linux', arch: 'x64', env: { XDG_SESSION_TYPE: 'wayland' } });
  assert.equal(RULES['notifications.readMissed']({ desc, which: () => '' }).status, 'Requires dependency');
  assert.equal(RULES['notifications.readMissed']({ desc, which: () => '/usr/bin/busctl' }).status, 'Partially supported');
});
