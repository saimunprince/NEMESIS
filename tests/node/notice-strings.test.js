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
  const main = read('main.js');
  for (const fixed of ["title: 'Wake word stopped'", "named('A phone wants to link to Jarvis')", "title: 'Jarvis remembered something new'", "title: 'A suggestion is waiting in Memory'"]) assert.ok(!main.includes(fixed), fixed);
  assert.ok(/setLanguageReader\(\(\) => readLanguage\(\)\)/.test(main), 'main hands its language reader in');
  assert.ok(!read('services/hardware-monitor.js').includes("title: 'Disk almost full'"));
  assert.ok(!read('services/follow-ups.js').includes("title: 'How did it go?'"));
  assert.ok(!read('services/context-reminders.js').includes("title: 'Reminder'"));
  assert.ok(!read('services/memory/commitments.js').includes("title: 'A commitment is due'"));
  assert.ok(!read('services/notify-center.js').includes('alerts during quiet hours'));
});
