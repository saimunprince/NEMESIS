'use strict';
// Clean-room acceptance tests for electron/services/memory/normalize.js (docs/cleanroom/memory.md, A2).
// The fold/skel values here are stored in users' databases: they must not change.
const test = require('node:test');
const assert = require('node:assert/strict');
const N = require('../../electron/services/memory/normalize');

test('exports', () => {
  for (const f of ['detectScript', 'foldText', 'skeleton', 'normalizeForSearch', 'queryTokens', 'contentHash']) {
    assert.equal(typeof N[f], 'function', f);
  }
  assert.ok(N.STOPWORDS instanceof Set);
});

test('bad or empty input', () => {
  for (const v of ['', '   ', null, undefined, 5]) {
    assert.equal(N.foldText(v), '');
    assert.equal(N.skeleton(v), '');
    assert.deepEqual(N.queryTokens(v), []);
    assert.deepEqual(N.normalizeForSearch(v), { fold: '', skel: '', script: 'other' });
    assert.equal(N.detectScript(v), 'other');
  }
});

test('foldText: exact stored forms', () => {
  const cases = [
    ['Mujhay chai pasand hay.', 'mujhe chai pasand hai'],
    ['acha achha accha', 'acha acha acha'],
    ['nahi nahin nhi', 'nahi nahi nahi'],
    ["Ali's birthday", 'ali birthde'],
    ["don't ma'loom", 'dont malum'],
    ['10,000 and 1,50,000 and 12,13', '10000 and 150000 and 12 13'],
    ['café naïve Straße', 'cafe naive strase'],
    ['WhatsAppپر 5بجے', 'vhatsap پر 5 بجے'],
    ['bachche', 'bache'],
    ['phone check ticket', 'fone chek tiket'],
    ['meeting', 'miting'],
    ['school station doctor office', 'schul station doctor ofice'],
    ['phool پھول फूल', 'ful پھول फूल'],
    ['ज़रूरत जरूरत', 'जरूरत जरूरत'],
    ['माँ मां', 'मां मां'],
    ['\u064a \u0643 \u0647', 'ی ک ہ'],
    ['\u0663\u0664\u0665 \u09ea\u09eb\u09ec \u096a\u096b\u096c', '345 456 456'],
    ['gpt4 mp3 100', 'gpt4 mp3 100'],
    ['x', 'ks'],
    ['q', 'kyun'],
    ['kay', 'ke'],
    ['key pay day', 'key pay day'],
    ['acquire', 'akuire'],
    ['hello 😀 world', 'helo vorld'],
    ['আমার বোনের নাম', 'আমার বোনের নাম'],
  ];
  for (const [input, fold] of cases) assert.equal(N.foldText(input), fold, input);
});

test('skeleton: one consonant shape across Latin, Urdu, Devanagari and Bangla', () => {
  for (const w of ['kitab', 'کتاب', 'किताब']) assert.equal(N.skeleton(w), 'ktb', w);
  for (const w of ['amar boner nam', 'আমার বোনের নাম']) assert.equal(N.skeleton(w), 'mr bnr nm', w);
  const cases = [
    ['Mujhay chai pasand hay.', 'mj psnd'],
    ['phool پھول फूल', 'fl fl fl'],
    ['paisa پیسہ jagah subah', 'ps ps jg sb'],
    ['school station doctor office', 'skl stsn dktr fs'],
    ['ज़रूरत जरूरत', 'zrrt jrrt'],
    ['বাংলা bangla', 'bngl bngl'],
    ['ব্যবসা bebsha', 'bbs bbs'],
    ['স্বামী shami', 'sm sm'],
    ['ক্ষতি khoti', 'kt kt'],
    ['tumhara mazhab', 'tmhr mzhb'],
    ['acha achha accha', ''],          // skeletons shorter than 2 are dropped
    ['gpt4 mp3 100', 'gpt4 mp3 100'],
    ['10,000', '10000'],
  ];
  for (const [input, skel] of cases) assert.equal(N.skeleton(input), skel, input);
});

test('normalizeForSearch returns fold, skel and script together', () => {
  assert.deepEqual(N.normalizeForSearch('Mujhay chai pasand hay.'), { fold: 'mujhe chai pasand hai', skel: 'mj psnd', script: 'latin' });
  assert.deepEqual(N.normalizeForSearch('WhatsAppپر 5بجے'), { fold: 'vhatsap پر 5 بجے', skel: 'htsp pr 5 bj', script: 'mixed' });
  for (const t of ['kitab', 'phone check ticket', 'আমার বোনের নাম']) {
    const r = N.normalizeForSearch(t);
    assert.equal(r.fold, N.foldText(t));
    assert.equal(r.skel, N.skeleton(t));
    assert.equal(r.script, N.detectScript(t));
  }
});

test('folding is stable: fold(fold(x)) === fold(x)', () => {
  const words = ['Mujhay chai pasand hay', 'acquire accquire', 'bachche achchha', 'eeiioo', 'phphph', 'cccck', 'key pay day okey', 'xerox', 'quick', 'aaayyy', 'theeeey',
    'the quick brown fox', 'zyada ziyada', 'WhatsApp', 'ma\'loom', 'cheque', 'succeed'];
  for (const w of words) {
    const once = N.foldText(w);
    assert.equal(N.foldText(once), once, w);
  }
});

test('detectScript: dominant script, "mixed" at 20% of two scripts', () => {
  assert.equal(N.detectScript('hello world'), 'latin');
  assert.equal(N.detectScript('کتاب'), 'urdu');
  assert.equal(N.detectScript('किताब'), 'devanagari');
  assert.equal(N.detectScript('یہ ایک لمبا اردو جملہ ہے PDF'), 'urdu');
  assert.equal(N.detectScript('hello दुनिया'), 'mixed');
  assert.equal(N.detectScript('123 !!'), 'other');
  assert.equal(N.detectScript('Привет мир'), 'other');
  assert.equal(N.detectScript('আমার বোন'), 'other');
});

test('queryTokens: drops stopwords, duplicates and one-letter words; keeps numbers', () => {
  assert.deepEqual(N.queryTokens('What is my sister ka naam? x 5 the the bon'), [
    { raw: 'sister', fold: 'sister', skel: 'sstr' },
    { raw: 'ka', fold: 'ka', skel: '' },
    { raw: 'naam', fold: 'nam', skel: 'nm' },
    { raw: '5', fold: '5', skel: '5' },
    { raw: 'bon', fold: 'bon', skel: 'bn' },
  ]);
  assert.deepEqual(N.queryTokens('আমার বোনের নাম কি'), [
    { raw: 'বোনের', fold: 'বোনের', skel: 'bnr' },
    { raw: 'নাম', fold: 'নাম', skel: 'nm' },
  ]);
});

test('STOPWORDS: English, Roman Bangla and Bangla glue words, stored folded; day words are not stopwords', () => {
  for (const w of ['and', 'ami', 'amar', 'kintu', 'আমি', 'এবং']) assert.ok(N.STOPWORDS.has(N.foldText(w)), w);
  for (const w of ['kal', 'aj', 'aaj', 'but', 'app', 'diya']) assert.ok(!N.STOPWORDS.has(N.foldText(w)), w);
});

test('contentHash: SHA-256 hex of the fold without spaces; spelling, spacing and punctuation do not matter', () => {
  const h = N.contentHash('Hello, world!');
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.equal(h, '03ba93a2c52716d0a18cbce05a8a048f9c508a8f54010c8bd733256150e49227');
  assert.equal(N.contentHash('hello world'), h);
  assert.equal(N.contentHash('helo  world.'), h);
  assert.notEqual(N.contentHash('hello there'), h);
});
