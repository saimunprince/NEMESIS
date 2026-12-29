'use strict';
// The Chrome extension's popup has no build step and cannot ask the app for its language, so its
// words sit in extensions/jarvis-chrome/popup-strings.js, English and Bangla, chosen by the
// browser's own language (navigator.language: bn* means Bangla).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', '..', 'extensions', 'jarvis-chrome');
const read = (name) => fs.readFileSync(path.join(DIR, name), 'utf8');
const strings = require(path.join(DIR, 'popup-strings.js'));

test('every popup line has English and Bangla words with the same places to fill', () => {
  assert.deepEqual(Object.keys(strings.POPUP.bn).sort(), Object.keys(strings.POPUP.en).sort());
  for (const key of Object.keys(strings.POPUP.en)) {
    assert.match(strings.POPUP.bn[key], /[\u0980-\u09FF]/, key);
    const places = (text) => (text.match(/\{\w+\}/g) || []).sort();
    assert.deepEqual(places(strings.POPUP.bn[key]), places(strings.POPUP.en[key]), key);
  }
});

test('the browser language picks the table: bn, bn-BD, bn-IN are Bangla, everything else English', () => {
  for (const lang of ['bn', 'bn-BD', 'bn-IN', 'BN-bd']) assert.equal(strings.popupLanguage({ language: lang }), 'bn', lang);
  for (const lang of ['en', 'en-GB', 'hi-IN', 'bnx', '', undefined]) assert.equal(strings.popupLanguage({ language: lang }), 'en', String(lang));
  assert.equal(strings.popupLanguage(null), 'en');
  assert.equal(strings.popupText('en', 'site.using', { host: 'example.com' }), 'Jarvis is using this tab (example.com).');
  assert.match(strings.popupText('bn', 'site.using', { host: 'example.com' }), /example\.com/);
  assert.equal(strings.popupText('bn', 'no.such.key'), 'no.such.key');
});

test('popup.html and popup.js take their words from the table', () => {
  const html = read('popup.html');
  assert.ok(html.indexOf('<script src="popup-strings.js"></script>') > 0 && html.indexOf('popup-strings.js') < html.indexOf('<script src="popup.js">'), 'the table loads before the popup script');
  const keys = [...html.matchAll(/data-i18n(?:-placeholder|-label)?="([\w.]+)"/g)].map((m) => m[1]);
  assert.ok(keys.length >= 7, 'the fixed lines of the page are marked');
  for (const key of keys) assert.ok(strings.POPUP.en[key], `popup.html names ${key}`);
  const js = read('popup.js');
  for (const fixed of ['Not paired with Jarvis yet.', 'Jarvis is locked. Unlock it first.', 'Connected to Jarvis.', "'Paired.'", "'Stopped.'", "'Unpaired.'", 'Only https pages can be used.', 'Jarvis said no.', 'This tab is not an https page']) {
    assert.ok(!js.includes(fixed), `popup.js still has: ${fixed}`);
  }
  // Each key popup.js asks for exists.
  for (const m of js.matchAll(/\bT\('([\w.]+)'/g)) assert.ok(strings.POPUP.en[m[1]], `popup.js asks for ${m[1]}`);
  for (const code of ['not_paired', 'offline', 'not_connected', 'other_extension', 'forbidden']) assert.ok(strings.POPUP.en[`status.${code}`], code);
});
