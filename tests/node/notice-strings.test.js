'use strict';
// FEATURES_A open item 4: main's own desktop notices were English only. Their words now live in
// services/notice-strings.js, English and Bangla, picked by the interface language.
// Run: node --test tests/node/notice-strings.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const strings = require('../../electron/services/notice-strings');

test.afterEach(() => strings.setLanguageReader(() => 'en'));

test('every notice has English and Bangla words with the same places to fill', () => {
  assert.deepEqual(Object.keys(strings.BN).sort(), Object.keys(strings.EN).sort());
  for (const key of Object.keys(strings.EN)) {
    assert.match(strings.BN[key], /[\u0980-\u09FF]/, key);
    const places = (text) => (text.match(/\{\w+\}/g) || []).sort();
    assert.deepEqual(places(strings.BN[key]), places(strings.EN[key]), key);
  }
});

test('the interface language picks the words; auto and a failing reader mean English', () => {
  assert.equal(strings.notice('hw.disk.body', { name: 'C:', pct: 97 }), 'C: is 97% full. Free some space.');
  strings.setLanguageReader(() => 'bn');
  assert.equal(strings.notice('hw.disk.body', { name: 'C:', pct: 97 }), 'C: 97% ভরা। কিছু জায়গা খালি করুন।');
  assert.equal(strings.notice('reminder.title'), 'রিমাইন্ডার');
  strings.setLanguageReader(() => 'auto');
  assert.equal(strings.notice('reminder.title'), 'Reminder');
  strings.setLanguageReader(() => { throw new Error('no file'); });
  assert.equal(strings.notice('reminder.title'), 'Reminder');
  assert.equal(strings.notice('no.such.key'), 'no.such.key');
});

test('the hardware alerts, the follow-up and the commitment notice follow the language', () => {
  const hw = require('../../electron/services/hardware-monitor');
  const battery = hw.batteryRule ? hw.batteryRule({ hasBattery: true, percent: 5, isCharging: false, acConnected: false }) : null;
  if (battery) assert.equal(battery.title, 'Battery critically low');
  strings.setLanguageReader(() => 'bn');
  assert.ok(battery, 'the rule fires');
  {
    const bn = hw.batteryRule({ hasBattery: true, percent: 5, isCharging: false, acConnected: false });
    assert.equal(bn.title, 'ব্যাটারি খুবই কম');
    assert.match(bn.body, /5%/);
  }
});

test('main.js and the services no longer carry these notices as fixed English', () => {
  const read = (rel) => fs.readFileSync(path.join(__dirname, '..', '..', 'electron', rel), 'utf8');
  const main = require('./_main-source').mainSource();
  for (const fixed of ["title: 'Wake word stopped'", "named('A phone wants to link to Jarvis')", "title: 'Jarvis remembered something new'", "title: 'A suggestion is waiting in Memory'"]) assert.ok(!main.includes(fixed), fixed);
  assert.ok(/setLanguageReader\(\(\) => readLanguage\(\)\)/.test(main), 'main hands its language reader in');
  assert.ok(!read('services/hardware-monitor.js').includes("title: 'Disk almost full'"));
  assert.ok(!read('services/follow-ups.js').includes("title: 'How did it go?'"));
  assert.ok(!read('services/context-reminders.js').includes("title: 'Reminder'"));
  assert.ok(!read('services/memory/commitments.js').includes("title: 'A commitment is due'"));
  assert.ok(!read('services/notify-center.js').includes('alerts during quiet hours'));
});

// ── interface QA round, 29 Dec 2026: the rest of main's own words ──────────────────────────────

test('"auto" means the same in main as in the page: English, unless the setting itself is Bangla', () => {
  // The page's rule (src/renderer/i18n/index.ts uiLanguageFor): only the saved mode 'bn' shows Bangla.
  const page = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'i18n', 'index.ts'), 'utf8');
  const rule = /export function uiLanguageFor\(mode: unknown\): UiLanguage \{\s*return mode === 'bn' \? 'bn' : 'en';\s*\}/;
  assert.match(page, rule, 'the page resolves the setting with this one line; if it changes, notice-strings.js currentLanguage must change with it');
  const pageRule = (mode) => (mode === 'bn' ? 'bn' : 'en');
  for (const mode of ['auto', 'en', 'bn', 'bn-BD', 'BN', '', undefined, null, 7]) {
    strings.setLanguageReader(() => mode);
    assert.equal(strings.currentLanguage(), pageRule(mode), `mode ${String(mode)}`);
  }
  // A notice is Bangla exactly when the interface is.
  strings.setLanguageReader(() => 'bn');
  assert.match(strings.notice('tray.quit'), /[\u0980-\u09FF]/);
  strings.setLanguageReader(() => 'auto');
  assert.equal(strings.notice('tray.quit'), 'Quit');
});

test('mail watch, self proposals, routine push, engine problems, downloads, dialogs, tray: no fixed English left', () => {
  const read = (rel) => fs.readFileSync(path.join(__dirname, '..', '..', 'electron', rel), 'utf8');
  const gone = {
    'services/mail-calendar/watch.js': ["title: 'Snoozed mail is back'", 'title: `No reply from', 'title: `Could not check for a reply', 'title: `New mail from', "'(no subject)'", "toLocaleDateString('en-GB'"],
    'services/routines.js': ["title: 'Jarvis routine'"],
    'main/ipc/routines-handlers.js': ["buttons: ['Allow', 'Cancel']", "Send this routine's results", "named('Jarvis routine')", 'wants to set up the routine'],
    'services/voice-beta-manager.js': ["title: 'The engine kept stopping", "title: 'The engine stopped unexpectedly", "title: 'Screen sharing stopped'", 'title: `Screen sharing stopped'],
    'services/browser/downloads.js': ["title: 'Save download'", "buttonLabel: 'Save'"],
    'services/login-result-page.js': ["h1: \"You're signed in\"", "'This page is finished'", "'You can close this tab after that.'", 'Back to Jarvis app ${', '<html lang="en">'],
    'main.js': ["named('Jarvis ran into an unexpected problem.')", "buttons: ['Restart now', 'Keep using']", "named('Jarvis is not responding')", "buttons: ['Keep waiting', 'Reload', 'Quit']", 'stopped unexpectedly.`', "buttons: ['Reload', 'Quit']",
      "message: 'Delete all your data on this PC?'", "buttons: ['Cancel', 'Delete everything']", "title: 'Save taught skill'", "buttons: ['Save skill', 'Cancel']", "label: 'Quit'", "named('Show Jarvis')", "title: 'AI model replaced'"],
  };
  for (const [file, fixed] of Object.entries(gone)) {
    const src = file === 'main.js' ? require('./_main-source').mainSource() : read(file);
    for (const text of fixed) assert.ok(!src.includes(text), `${file} still has: ${text}`);
    assert.match(src, /notice-strings/, `${file} takes its words from notice-strings.js`);
  }
});

test('no notice names the assistant except as the word the sink replaces, and none is empty', () => {
  for (const table of [strings.EN, strings.BN]) {
    for (const [key, text] of Object.entries(table)) {
      assert.ok(text.length > 0, key);
      // The chosen name is put in by named(): the tables only ever say "Jarvis" (never জার্ভিস, which named() would leave).
      assert.ok(!/জার্ভিস/.test(text), `${key}: write "Jarvis" so the chosen name can replace it`);
    }
  }
});

test('the dialogs and the tray speak the interface language, with the chosen name', () => {
  const name = require('../../electron/services/assistant-name');
  strings.setLanguageReader(() => 'bn');
  for (const key of ['dialog.fault.message', 'dialog.fault.detail', 'dialog.fault.restart', 'dialog.fault.keep', 'dialog.unresponsive.message', 'dialog.unresponsive.detail', 'dialog.unresponsive.wait', 'dialog.reload', 'dialog.quit',
    'dialog.gone.message', 'dialog.erase.message', 'dialog.erase.detail', 'dialog.erase.cancel', 'dialog.erase.confirm', 'dialog.teach.title', 'dialog.teach.message', 'dialog.teach.save', 'dialog.teach.cancel', 'tray.show', 'tray.quit',
    'download.save.title', 'download.save.button', 'routine.push.title', 'engine.gaveUp.title', 'engine.restarting.title', 'screenShare.stopped.title', 'model.replaced.title', 'model.replaced.body']) {
    assert.match(strings.notice(key), /[\u0980-\u09FF]/, key);
  }
  assert.equal(strings.notice('dialog.teach.message', { name: 'Open mail' }), strings.BN['dialog.teach.message'].replace('{name}', 'Open mail'));
  assert.equal(typeof name.named, 'function');
  assert.match(strings.EN['tray.show'], /\bJarvis\b/);
});

test('the Google sign-in result page is in the interface language', () => {
  const { loginResultPage } = require('../../electron/services/login-result-page');
  assert.match(loginResultPage({ kind: 'ok' }), /<html lang="en">/);
  strings.setLanguageReader(() => 'bn');
  const ok = loginResultPage({ kind: 'ok', email: 'a@x.com', nonce: 'n1' });
  assert.match(ok, /<html lang="bn">/);
  assert.ok(ok.includes(`<h1>${strings.BN['login.ok.h1']}</h1>`));
  assert.ok(ok.includes(strings.BN['login.back']));
  assert.ok(ok.includes(JSON.stringify(strings.BN['login.opened'])), 'the words the script shows are Bangla too, as JSON strings');
  assert.ok(!ok.includes("You're signed in") && !ok.includes('You can close this tab'));
  const fail = loginResultPage({ kind: 'fail' });
  assert.ok(fail.includes(strings.BN['login.fail.h1']) && fail.includes(strings.BN['login.fail.fallback']));
  assert.ok(loginResultPage({ kind: 'done' }).includes(strings.BN['login.done.h1']));
});

test('mail watch: a snoozed mail coming back is told in Bangla when the interface is Bangla', async () => {
  strings.setLanguageReader(() => 'bn');
  assert.equal(strings.notice('mail.snooze.title'), strings.BN['mail.snooze.title']);
  assert.match(strings.notice('mail.followup.none.bodyAbout', { who: 'Asha', subject: 'Invoice', day: '২৯ ডিসে' }), /Asha.*Invoice|Invoice.*Asha/);
  assert.match(strings.notice('self.toolFailing.title', { tool: 'send_mail' }), /send_mail/);
  assert.match(strings.notice('self.memoryConflicts.title.many', { n: 4 }), /4/);
});

test('self proposals: the words come in through `words`; the file itself still reads no setting', () => {
  const { createProposals, WORDS } = require('../../electron/services/self/proposals');
  // The built-in English and the notice table say the same thing, key for key.
  for (const [key, text] of Object.entries(WORDS)) assert.equal(strings.EN[key], text, key);
  assert.deepEqual(Object.keys(strings.EN).filter((k) => k.startsWith('self.')).sort(), Object.keys(WORDS).sort());
  const at = Date.now();
  const parts = { at, ok: true, memory: { at, ok: true, stale: { at, ok: true, rule: 'unconfirmed_guess_idle', days: 90, count: 12, items: [] }, conflicts: { at, ok: true, count: 4, memories: 9, truncated: false, groups: [] } } };
  const english = createProposals({}).candidates(parts);
  strings.setLanguageReader(() => 'bn');
  const bangla = createProposals({ words: (key, vars) => strings.notice(key, vars) }).candidates(parts);
  const titles = (got) => (got.candidates || []).map((c) => c.title);
  assert.deepEqual(titles(english), ['12 unconfirmed memories were not used for 90 days', '4 memory conflicts are waiting']);
  assert.deepEqual(titles(bangla), [strings.BN['self.memoryStale.title'].replace('{count}', '12').replace('{days}', '90'), strings.BN['self.memoryConflicts.title.many'].replace('{n}', '4')]);
  assert.match(bangla.candidates[1].suggestion, /[\u0980-\u09FF]/);
  // A words function that throws, or knows no line, falls back to English.
  const broken = createProposals({ words: () => { throw new Error('x'); } }).candidates(parts);
  assert.deepEqual(titles(broken), titles(english));
  const main = require('./_main-source').mainSource();
  assert.match(main, /words: \(key, vars\) => notice\(key, vars\)/);
});
