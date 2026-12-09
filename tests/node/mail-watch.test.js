'use strict';
// Mail reminders (ported from the owner's red-hawk repo: actions/email_followup.py, email_snooze.py,
// vip_inbox.py, with their tests adapted): follow-ups, snoozes and VIP senders on top of the
// mail-calendar service. Stand-ins only: a fake mail service, or the real service over a fake fetch.
// Run: node --test tests/node/mail-watch.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createMailWatch, vipMatch, matchesReply, displayName, cleanSenders, FILE_NAME, VIP_KIND } = require('../../electron/services/mail-calendar/watch');
const { createMailCalendar } = require('../../electron/services/mail-calendar');
const { gEvent, mEvent } = require('../../electron/services/mail-calendar/providers');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T0 = Date.parse('2026-12-09T09:00:00Z');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mail-watch-'));

/** A stand-in mail service: connected providers, a mailbox per provider, every call recorded. */
function fakeMail({ connected = ['google'], boxes = {}, fail = {} } = {}) {
  const calls = [];
  return {
    calls,
    connectedList: connected,
    connected: () => connected.slice(),
    ownAddresses: () => ['me@gmail.com'],
    async searchMail({ query, max, provider }) {
      calls.push({ op: 'search', query, max, provider });
      if (fail[provider]) return { ok: false, code: fail[provider] };
      return { ok: true, messages: (boxes[provider] || []).slice(0, max), errors: [] };
    },
    async readMail({ id }) {
      calls.push({ op: 'read', id });
      if (id === 'g:missing00') return { ok: false, code: 'not_found' };
      return { ok: true, message: { id, from: 'Rahim Uddin <rahim@x.com>', subject: 'Q3 deck', text: 'SECRET BODY TEXT', date: T0 - HOUR } };
    },
  };
}

function fakeCenter({ quiet = false, ok = true } = {}) {
  const sent = [];
  return { sent, isQuiet: () => quiet, notify: (a) => { sent.push(a); return ok ? { ok: true, status: 'delivered' } : { ok: false, error: 'not_delivered' }; } };
}

function setup({ mail = fakeMail(), center = fakeCenter(), locked = () => false, suppressed = () => false, dir = tmp(), clock } = {}) {
  const time = clock || { t: T0 };
  const events = [];
  const watch = createMailWatch({
    userDataDir: dir,
    mail,
    getNotifyCenter: () => center,
    getNudges: () => ({ isSuppressed: suppressed }),
    isLocked: locked,
    emit: (e) => events.push(e),
    now: () => time.t,
    log: { log() {}, warn() {} },
  });
  return { watch, mail, center, events, time, dir };
}

const stored = (dir) => JSON.parse(fs.readFileSync(path.join(dir, FILE_NAME), 'utf8'));

// ── pure parts (red-hawk tests, adapted) ──

test('vipMatch: an address or a name fragment, case-insensitive (vip_inbox._is_vip)', () => {
  const roster = ['boss@acme.com', 'mom'];
  assert.equal(vipMatch('The Boss <boss@acme.com>', roster), 'boss@acme.com');
  assert.equal(vipMatch('MOM <mom@home.net>', roster), 'mom');
  assert.equal(vipMatch('stranger@nowhere.io', roster), '');
  assert.equal(vipMatch('', roster), '');
});

test('cleanSenders: lower case, no repeats, too short or odd entries dropped (vip_inbox._save)', () => {
  assert.deepEqual(cleanSenders(['Boss@Acme.com', 'boss@acme.com', '  Mom  ', '', 'ab', '<x>']), ['boss@acme.com', 'mom']);
});

test('matchesReply: from that person and, when known, the same subject (email_followup._matches_reply)', () => {
  const rec = { who: 'alice@x.com', subject: 'Q3 deck' };
  assert.ok(matchesReply(rec, { from: 'alice@x.com', subject: 'Re: Q3 deck' }));
  assert.ok(!matchesReply(rec, { from: 'alice@x.com', subject: 'unrelated' }));
  assert.ok(!matchesReply(rec, { from: 'eve@x.com', subject: 'Re: Q3 deck' }));
  assert.ok(matchesReply({ who: 'alice@x.com', subject: '' }, { from: 'Alice <alice@x.com>', subject: 'hi' }));
  // The user's own "Re:" on the subject does not stop a match.
  assert.ok(matchesReply({ who: 'rahim', subject: 'Re: invoice' }, { from: 'Rahim <r@x.com>', subject: 'RE: Invoice for March' }));
});

test('displayName: the name part of a From header', () => {
  assert.equal(displayName('Rahim Uddin <rahim@x.com>'), 'Rahim Uddin');
  assert.equal(displayName('"Boss" <boss@acme.com>'), 'Boss');
  assert.equal(displayName('boss@acme.com'), 'boss@acme.com');
});

// ── follow-ups ──

test('follow-up: kept on disk with its due time; nothing is read before it is due', async () => {
  const { watch, mail, center, time, dir } = setup();
  const res = watch.trackReply({ who: 'Rahim', subject: 'Q3 deck', due: T0 + 3 * DAY });
  assert.equal(res.ok, true);
  assert.equal(res.item.id, 'f1');
  const rec = stored(dir).followUps[0];
  assert.equal(rec.who, 'Rahim');
  assert.equal(rec.since, T0);
  assert.equal(rec.due, T0 + 3 * DAY);
  time.t = T0 + 2 * DAY;
  await watch.tick();
  assert.equal(mail.calls.length, 0);
  assert.equal(center.sent.length, 0);
});

test('follow-up: no reply by the due time → one notification, then never again', async () => {
  const mail = fakeMail({ boxes: { google: [{ id: 'g:aaa111', from: 'Spam <s@x.com>', subject: 'buy now', date: T0 + DAY }] } });
  const { watch, center, time } = setup({ mail });
  watch.trackReply({ who: 'rahim@x.com', subject: 'Q3 deck', due: T0 + 3 * DAY });
  time.t = T0 + 3 * DAY + MIN;
  await watch.tick();
  assert.equal(center.sent.length, 1);
  assert.match(center.sent[0].title, /No reply from rahim@x\.com yet/);
  assert.match(center.sent[0].body, /Q3 deck/);
  // Gmail is asked for mail from that person since the request.
  assert.equal(mail.calls[0].query, `from:rahim@x.com after:${Math.floor(T0 / 1000)}`);
  time.t += 2 * HOUR;
  await watch.tick();
  assert.equal(center.sent.length, 1);
  assert.equal(watch.state().followUps[0].state, 'reminded');
});

test('follow-up: a reply that arrived closes it silently (email_followup scan)', async () => {
  const mail = fakeMail({ boxes: { google: [{ id: 'g:bbb222', from: 'Rahim <rahim@x.com>', subject: 'Re: Q3 deck — my thoughts', date: T0 + DAY }] } });
  const { watch, center, time } = setup({ mail });
  watch.trackReply({ who: 'rahim', subject: 'Q3 deck', due: T0 + 3 * DAY });
  time.t = T0 + 3 * DAY + MIN;
  await watch.tick();
  assert.equal(center.sent.length, 0);
  assert.equal(watch.state().followUps[0].state, 'replied');
});

test('follow-up: a reply older than the request does not count', async () => {
  const mail = fakeMail({ boxes: { google: [{ id: 'g:ccc333', from: 'Rahim <rahim@x.com>', subject: 'Re: Q3 deck', date: T0 - HOUR }] } });
  const { watch, center, time } = setup({ mail });
  watch.trackReply({ who: 'rahim', subject: 'Q3 deck', due: T0 + DAY });
  time.t = T0 + DAY + MIN;
  await watch.tick();
  assert.equal(center.sent.length, 1);
});

test('follow-up: a mailbox that cannot be reached is tried again later, and the user is told after a day', async () => {
  const mail = fakeMail({ fail: { google: 'network' } });
  const { watch, center, time } = setup({ mail });
  watch.trackReply({ who: 'rahim', due: T0 + DAY });
  time.t = T0 + DAY + MIN;
  for (let i = 0; i < 5; i += 1) { await watch.tick(); time.t += 31 * MIN; }
  assert.equal(center.sent.length, 0);
  await watch.tick();
  assert.equal(center.sent.length, 1);
  assert.match(center.sent[0].title, /Could not check/);
  assert.equal(watch.state().followUps[0].state, 'unchecked');
});

test('follow-up: checked input (who, due, since, connected account)', () => {
  const { watch } = setup();
  assert.equal(watch.trackReply({ who: 'R', due: T0 + DAY }).code, 'who_invalid');
  assert.equal(watch.trackReply({ who: 'Rahim', due: T0 }).code, 'due_invalid');
  assert.equal(watch.trackReply({ who: 'Rahim', due: T0 + 40 * DAY }).code, 'due_invalid');
  assert.equal(watch.trackReply({ who: 'Rahim', due: T0 + DAY, since: T0 - 20 * DAY }).code, 'since_invalid');
  assert.equal(watch.trackReply({ who: 'Rahim', due: T0 + DAY, provider: 'microsoft' }).code, 'not_connected');
  const none = setup({ mail: fakeMail({ connected: [] }) });
  assert.equal(none.watch.trackReply({ who: 'Rahim', due: T0 + DAY }).code, 'not_connected');
});

// ── snooze ──

test('snooze: the message is checked once, only who/what is kept, and it comes back once at its time', async () => {
  const { watch, mail, center, time, dir } = setup();
  const res = await watch.snooze({ id: 'g:abc12345', until: T0 + DAY });
  assert.equal(res.ok, true);
  assert.equal(res.item.subject, 'Q3 deck');
  assert.ok(!fs.readFileSync(path.join(dir, FILE_NAME), 'utf8').includes('SECRET BODY TEXT'));
  assert.deepEqual(mail.calls.map((c) => c.op), ['read']);
  time.t = T0 + DAY - MIN;
  await watch.tick();
  assert.equal(center.sent.length, 0);
  time.t = T0 + DAY + MIN;
  await watch.tick();
  assert.equal(center.sent.length, 1);
  assert.equal(center.sent[0].title, 'Snoozed mail is back');
  assert.match(center.sent[0].body, /"Q3 deck" from Rahim Uddin/);
  assert.ok(!center.sent[0].body.includes('SECRET'));
  // Coming back needs no mail reading.
  assert.deepEqual(mail.calls.map((c) => c.op), ['read']);
  await watch.tick();
  assert.equal(center.sent.length, 1);
  const back = watch.state().snoozes[0];
  assert.equal(back.state, 'back');
  assert.equal(back.messageId, 'g:abc12345');
});

test('snooze: bad id, past time, missing message, account not connected', async () => {
  const { watch } = setup();
  assert.equal((await watch.snooze({ id: 'abc', until: T0 + DAY })).code, 'id_invalid');
  assert.equal((await watch.snooze({ id: 'g:abc12345', until: T0 - 1 })).code, 'until_invalid');
  assert.equal((await watch.snooze({ id: 'g:missing00', until: T0 + DAY })).code, 'not_found');
  assert.equal((await watch.snooze({ id: 'm:AAMkAGI2TG93AAA=', until: T0 + DAY })).code, 'not_connected');
});

test('snooze without a notification centre waits; nothing is lost', async () => {
  const { watch, time } = setup({ center: null });
  await watch.snooze({ id: 'g:abc12345', until: T0 + HOUR });
  time.t = T0 + 2 * HOUR;
  await watch.tick();
  assert.equal(watch.state().snoozes[0].state, 'waiting');
});

test('cancel removes a follow-up or a snooze', async () => {
  const { watch } = setup();
  watch.trackReply({ who: 'Rahim', due: T0 + DAY });
  await watch.snooze({ id: 'g:abc12345', until: T0 + DAY });
  assert.equal(watch.cancel({ id: 'f1' }).followUps.length, 0);
  assert.equal(watch.cancel({ id: 's1' }).snoozes.length, 0);
  assert.equal(watch.cancel({ id: 's9' }).code, 'not_found');
});

// ── VIP senders ──

test('VIP: off by default; nothing is read', async () => {
  const { watch, mail, time } = setup();
  assert.equal(watch.state().vip.enabled, false);
  time.t += HOUR;
  await watch.tick();
  assert.equal(mail.calls.length, 0);
});

test('VIP: switched on, only mail after that counts; subject only, never the text; once per message', async () => {
  const box = [];
  const mail = fakeMail({ boxes: { google: box } });
  const { watch, center, events, time } = setup({ mail });
  assert.equal(watch.setSettings({ vip: { enabled: true, senders: ['Boss@Acme.com'] } }).ok, true);
  box.push({ id: 'g:old00001', from: 'The Boss <boss@acme.com>', subject: 'Old one', snippet: 'old text', date: T0 - HOUR });
  box.push({ id: 'g:new00001', from: 'The Boss <boss@acme.com>', subject: 'Budget today', snippet: 'PRIVATE TEXT', date: T0 + 5 * MIN });
  box.push({ id: 'g:new00002', from: 'Someone <s@x.com>', subject: 'Hello', snippet: 'x', date: T0 + 6 * MIN });
  time.t = T0 + 9 * MIN;
  await watch.tick();
  assert.equal(mail.calls.length, 0, 'the interval (15 min) is not over yet');
  time.t = T0 + 15 * MIN;
  await watch.tick();
  assert.equal(mail.calls.length, 1);
  assert.equal(mail.calls[0].query, `in:inbox after:${Math.floor(T0 / 1000)}`);
  assert.equal(center.sent.length, 1);
  assert.equal(center.sent[0].title, 'New mail from The Boss');
  assert.equal(center.sent[0].body, 'Budget today');
  assert.ok(!JSON.stringify(center.sent).includes('PRIVATE'));
  assert.deepEqual(events.filter((e) => e.type === 'nudge'), [{ type: 'nudge', kind: VIP_KIND, text: 'New mail from The Boss' }]);
  time.t += 15 * MIN;
  await watch.tick();
  assert.equal(center.sent.length, 1, 'the same message is never announced twice');
});

test('VIP: held while locked, while quiet, while silenced, and without an account', async () => {
  const lock = { on: true };
  const center = fakeCenter({ quiet: false });
  const mail = fakeMail({ boxes: { google: [{ id: 'g:new00001', from: 'boss@acme.com', subject: 'x', date: T0 + MIN }] } });
  const silence = { on: false };
  const s = setup({ mail, center, locked: () => lock.on, suppressed: (k) => silence.on && k === VIP_KIND });
  lock.on = false;
  s.watch.setSettings({ vip: { enabled: true, senders: ['boss@acme.com'] } });
  lock.on = true;
  s.time.t = T0 + HOUR;
  assert.equal((await s.watch.tick()).held, 'locked');
  assert.equal(s.watch.state().code, 'locked');
  lock.on = false;
  center.isQuiet = () => true;
  assert.equal(s.watch.vipHeld(), 'quiet');
  center.isQuiet = () => false;
  silence.on = true;
  assert.equal(s.watch.vipHeld(), 'silenced');
  silence.on = false;
  mail.connectedList.length = 0;
  assert.equal(s.watch.vipHeld(), 'not_connected');
  assert.equal(mail.calls.length, 0);
});

test('VIP settings: interval at least 10 minutes, bad senders refused, nothing half-saved', () => {
  const { watch } = setup();
  assert.equal(watch.setSettings({ vip: { intervalMin: 5 } }).code, 'interval_invalid');
  assert.equal(watch.setSettings({ vip: { senders: ['ok@x.com', '<bad>'], intervalMin: 30 } }).code, 'sender_invalid');
  assert.deepEqual(watch.state().vip.senders, []);
  assert.equal(watch.state().vip.intervalMin, 15);
  assert.equal(watch.setSettings({ work: { start: '18:00', end: '09:00' } }).code, 'work_invalid');
  assert.equal(watch.setSettings({ work: { days: [] } }).code, 'work_days_invalid');
  const ok = watch.setSettings({ work: { start: '10:00', end: '17:30', days: [0, 1, 2, 3, 4] } });
  assert.deepEqual(ok.work, { start: '10:00', end: '17:30', days: [0, 1, 2, 3, 4] });
});

// ── privacy, lock, disconnect: with the real service over a fake fetch ──

function memoryKeyStore() {
  const files = new Map();
  return {
    files,
    readObject: (f) => (files.has(f) ? JSON.parse(JSON.stringify(files.get(f))) : null),
    writeObject: (f, data) => { files.set(f, JSON.parse(JSON.stringify(data))); },
    encryptionAvailable: () => true,
  };
}
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

function realStack({ locked = () => false } = {}) {
  const ks = memoryKeyStore();
  const dir = tmp();
  const events = [];
  const time = { t: T0 };
  const calls = [];
  let watch = null;
  const fetchImpl = async (url, init = {}) => {
    calls.push(url);
    if (url.startsWith('https://oauth2.googleapis.com/token')) return json({ access_token: 'a', expires_in: 3600 });
    if (url.startsWith('https://oauth2.googleapis.com/revoke')) return json({});
    if (url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/messages?')) return json({ messages: [{ id: 'abc12345' }] });
    if (url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/messages/abc12345')) {
      return json({ id: 'abc12345', internalDate: String(T0 + 5 * MIN), payload: { headers: [{ name: 'From', value: 'Boss <boss@acme.com>' }, { name: 'Subject', value: 'Budget' }] }, snippet: 'secret' });
    }
    return json({ error: 'no route' }, 404);
  };
  const svc = createMailCalendar({
    userDataDir: dir, keyStore: ks, openBrowser: async () => {}, resultPage: () => '', isLocked: locked,
    emit: (e) => events.push(e), fetchImpl, now: () => time.t, log: { log() {}, warn() {} },
    onSignedOut: (pid) => watch.forgetProvider(pid),
  });
  svc.setClient('google', { clientId: '123456789012-abcdefghijklmnop.apps.googleusercontent.com', clientSecret: 'GOCSPX-abcdefghijklmnop' });
  const file = [...ks.files.keys()].find((f) => f.endsWith('mail-google.json'));
  ks.files.set(file, { ...ks.files.get(file), refreshToken: 'r', address: 'me@gmail.com' });
  const center = fakeCenter();
  watch = createMailWatch({ userDataDir: dir, mail: svc, getNotifyCenter: () => center, getNudges: () => null, isLocked: locked, emit: (e) => events.push(e), now: () => time.t, log: { log() {}, warn() {} } });
  return { svc, watch, events, time, calls, center, dir };
}

test('a background VIP look shows "Reading mail" while it runs and writes nothing to the security log', async () => {
  const { watch, events, time, center } = realStack();
  const secLog = require('../../electron/services/security-log');
  const log = secLog.createSecurityLog({ dir: tmp() });
  let logged;
  try {
    watch.setSettings({ vip: { enabled: true, senders: ['boss@acme.com'] } });
    time.t = T0 + 20 * MIN;
    await watch.tick();
    logged = log.recent ? log.recent(50) : [];
  } finally { secLog.resetDefaultLog(); }
  const busy = events.filter((e) => e.type === 'busy');
  assert.equal(busy[0].mail, true);
  assert.equal(busy.at(-1).mail, false);
  assert.equal(center.sent.length, 1);
  assert.equal(center.sent[0].body, 'Budget');
  assert.equal(logged.length, 0);
});

test('Disconnect clears that provider’s follow-ups, snoozes and VIP marks; the VIP list stays', async () => {
  const { svc, watch, dir } = realStack();
  watch.setSettings({ vip: { enabled: true, senders: ['boss@acme.com'] } });
  watch.trackReply({ who: 'Rahim', due: T0 + DAY, provider: 'google' });
  watch.trackReply({ who: 'Karim', due: T0 + DAY });
  assert.equal((await watch.snooze({ id: 'g:abc12345', until: T0 + DAY })).ok, true);
  await svc.disconnect('google');
  const st = stored(dir);
  assert.equal(st.followUps.length, 0);
  assert.equal(st.snoozes.length, 0);
  assert.equal(st.seen.google, undefined);
  assert.deepEqual(st.vip.senders, ['boss@acme.com']);
});

test('the lock coming on during a look: nothing is announced', async () => {
  const lock = { on: false };
  const { watch, time, center } = realStack({ locked: () => lock.on });
  watch.setSettings({ vip: { enabled: true, senders: ['boss@acme.com'] } });
  time.t = T0 + 20 * MIN;
  lock.on = true;
  await watch.tick();
  assert.equal(center.sent.length, 0);
});

test('a broken state file is kept aside and defaults are used', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, FILE_NAME), '{not json');
  const { watch } = setup({ dir });
  assert.equal(watch.state().vip.enabled, false);
  assert.ok(fs.existsSync(path.join(dir, `${FILE_NAME}.bad`)));
});

// ── provider event shapes used by find_free_time and meeting_prep ──

test('events carry attendees, free/busy and short notes (Google and Microsoft)', () => {
  const g = gEvent({
    id: 'e1', summary: 'Q3 planning', start: { dateTime: '2026-12-10T08:00:00Z' }, end: { dateTime: '2026-12-10T09:00:00Z' },
    organizer: { email: 'Bob@Acme.com', displayName: 'Bob' }, description: '<p>Bring the <b>numbers</b></p>',
    attendees: [{ email: 'bob@acme.com', displayName: 'Bob', responseStatus: 'accepted' }, { email: 'me@gmail.com', self: true, responseStatus: 'accepted' }, { email: 'room@resource.calendar.google.com', resource: true }],
  });
  assert.equal(g.busy, true);
  assert.equal(g.organizerEmail, 'bob@acme.com');
  assert.deepEqual(g.attendees.map((a) => a.email), ['bob@acme.com', 'me@gmail.com']);
  assert.equal(g.notes, 'Bring the numbers');
  assert.equal(gEvent({ id: 'e2', summary: 'x', transparency: 'transparent', start: { dateTime: '2026-12-10T08:00:00Z' }, end: { dateTime: '2026-12-10T09:00:00Z' } }).busy, false);
  assert.equal(gEvent({ id: 'e3', summary: 'x', start: { dateTime: '2026-12-10T08:00:00Z' }, end: { dateTime: '2026-12-10T09:00:00Z' }, attendees: [{ email: 'me@x.com', self: true, responseStatus: 'declined' }] }).busy, false);
  const m = mEvent({
    id: 'm1', subject: 'Lunch', start: { dateTime: '2026-12-10T07:00:00.0000000' }, end: { dateTime: '2026-12-10T08:00:00.0000000' }, showAs: 'busy',
    organizer: { emailAddress: { name: 'Rahim', address: 'rahim@x.com' } }, bodyPreview: 'Agenda: budget',
    attendees: [{ type: 'required', emailAddress: { name: 'Karim', address: 'karim@x.com' }, status: { response: 'accepted' } }, { type: 'resource', emailAddress: { name: 'Room 1', address: 'r1@x.com' } }],
  });
  assert.equal(m.busy, true);
  assert.deepEqual(m.attendees.map((a) => a.email), ['karim@x.com']);
  assert.equal(m.notes, 'Agenda: budget');
  assert.equal(mEvent({ id: 'm2', subject: 'x', start: { dateTime: '2026-12-10T07:00:00' }, end: { dateTime: '2026-12-10T08:00:00' }, showAs: 'free' }).busy, false);
});
