'use strict';
// Round 8 helpers: links in answers (site shown beside the words), Bangla for our profile cards and
// the home screen's labels (Settings → Language: Bangla).
const test = require('node:test');
const assert = require('node:assert');
const polish = require('../../dist/jv-polish.js');
const home = require('../../dist/jv-home.js');

test('linkDomain: the site when the words do not say it', () => {
  assert.strictEqual(polish.linkDomain('https://nodejs.org/en/docs', 'Node.js docs'), 'nodejs.org');
  assert.strictEqual(polish.linkDomain('https://www.bbc.com/news/x', 'the story'), 'bbc.com');
  assert.strictEqual(polish.linkDomain('https://github.com/a/b', 'https://github.com/a/b'), '');
  assert.strictEqual(polish.linkDomain('https://github.com/a/b', 'see github.com'), '');
  assert.strictEqual(polish.linkDomain('mailto:a@b.c', 'mail me'), '');
  assert.strictEqual(polish.linkDomain('not a url', 'x'), '');
});

test('cardBangla: known lines, patterns, unknown lines untouched, spacing kept', () => {
  assert.strictEqual(polish.cardBangla('Language'), 'ভাষা');
  assert.strictEqual(polish.cardBangla(' Off '), ' বন্ধ ');
  assert.strictEqual(polish.cardBangla('Reached. 3 models on this server.'), 'পৌঁছানো গেছে। এই সার্ভারে 3টি মডেল।');
  assert.match(polish.cardBangla('Now: Gemini · Flash. Keys stay in Settings → AI Engine.'), /^এখন: Gemini · Flash।/);
  assert.strictEqual(polish.cardBangla('Something brand new'), 'Something brand new');
  assert.strictEqual(polish.cardBangla(''), '');
  for (const [en, bn] of polish.PM_BN) { assert.ok(en.trim() && bn.trim(), `empty pair for ${en}`); assert.ok(!/[ঀ-৿]/.test(en), en); }
});

test('home labels in Bangla', () => {
  assert.strictEqual(home.bnNum(2026), '২০২৬');
  assert.strictEqual(home.memoryLabel({ stats: { memories: 12 } }, 'bn'), '১২টি স্মৃতি');
  assert.strictEqual(home.memoryLabel({ stats: { memories: 12 } }), '12 memories');
  assert.strictEqual(home.memoryLabel({ enabled: false }, 'bn'), 'বন্ধ');
  assert.strictEqual(home.skillsLabel({ skills: [{}, { enabled: false }, {}, {}] }, 'bn'), '৪টির ৩টি চালু');
  assert.strictEqual(home.skillsLabel({ skills: [{}, {}] }, 'bn'), '২টি স্কিল');
  assert.strictEqual(home.skyText('partlycloudy_night', 'bn'), 'আংশিক মেঘলা');
  assert.strictEqual(home.skyText('partlycloudy_night'), 'Partly cloudy');
  const now = Date.UTC(2026, 11, 3, 12);
  assert.strictEqual(home.ago(now - 5 * 60000, now, 'bn'), '৫ মি');
  assert.strictEqual(home.ago(now - 10000, now, 'bn'), 'এখন');
  assert.strictEqual(home.ago(now - 3 * 3600000, now), '3h');
  assert.strictEqual(home.activityText('web_search', 'Searching: weather', 'bn'), 'ওয়েবে খুঁজছি');
  assert.strictEqual(home.activityText('web_search', 'Searching: weather'), 'Searching: weather');
  assert.strictEqual(home.activityText('browse_open', '', 'bn'), 'ব্রাউজার চালাচ্ছি');
  assert.strictEqual(home.activityText('end_session', '', 'bn'), '');
  assert.strictEqual(home.taskSummary([{ id: 'a', status: 'running' }, { id: 'b', status: 'queued' }], 'bn').label, '২টি কাজ চলছে');
  assert.strictEqual(home.askLine('Rain  today', 'bn'), 'এটা নিয়ে আরও বলো: Rain today');
  const read = (k) => ({ JARVIS_ACTIVE_CHARACTER_ID: 'female_partner', JARVIS_PERSONA_V1: '{"female_partner":{"name":"Mira"}}' })[k] || null;
  assert.strictEqual(home.characterLabel(read, 'bn'), 'Mira · সঙ্গী');
  assert.strictEqual(home.characterLabel(read), 'Mira · Partner');
});
