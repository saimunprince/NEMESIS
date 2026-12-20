'use strict';

// Self-awareness: electron/services/self/redact.js. The app's log redaction, unchanged, and the
// shapes it does not know (review finding: AWS key ids, bare hex tokens, a password inside an
// address, a password said in a sentence, the user's folder name), plus "redact before cutting".

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const base = require('../../electron/services/log-redact');
const { redact, redactThenCut } = require('../../electron/services/self/redact');
const { cleanText, redactor } = require('../../electron/services/self/read-guard');

const SELF_DIR = path.join(__dirname, '..', '..', 'electron', 'services', 'self');

// Built at run time so no real-looking key sits in the repository.
const AWS = `AKIA${'IOSFODNN7'}${'EXAMPLE'}`;
const HEX = `${'a3f91c0d7e5b4a2f'}${'8c6d1e0b9a7f5c3d'}`;
const GOOGLE = `AIza${'SyA1234567890abcdef'}${'ghijklmnopqrstu'}`;

test('everything the app\'s log redaction removes is still removed, with the same placeholders', () => {
  const lines = [
    `sk-ant-api03-${'Zx9'.repeat(10)}`, `sk-${'a1B2c3D4'.repeat(4)}`, GOOGLE, `ghp_${'A1b2C3d4E5'.repeat(3)}`,
    `xoxb-${'1234567890'}-abcdefghij`, `eyJ${'hbGciOiJIUzI1'}.eyJ${'zdWIiOiIxMjM0'}.sig_part-123`, 'Authorization: Bearer tok_9f8e7d6c5b4a', 'token=abcd1234efgh',
  ];
  for (const line of lines) {
    assert.equal(redact(`before ${line} after`), base.redact(`before ${line} after`), line.slice(0, 12));
    assert.equal(redact(line).includes(line), false);
  }
  assert.equal(redact('The report is ready.'), 'The report is ready.');
});

test('the shapes the log redaction lets through are removed here', () => {
  // The gap, stated: the app's own redaction leaves each of these as it is.
  for (const raw of [AWS, HEX, 'https://bob:S3cretPass@example.com/x', 'my bank password is Hunter2!xyz']) assert.equal(base.redact(raw), raw);

  assert.equal(redact(`key id ${AWS} here`), 'key id <aws-key-id> here');
  assert.equal(redact(`token ${HEX}.`), 'token <hex-token>.');
  assert.equal(redact('see https://bob:S3cretPass@example.com/x now'), 'see https://<redacted>@example.com/x now');
  assert.equal(redact('ftp://u:p4ss@host.lan/file'), 'ftp://<redacted>@host.lan/file');
  assert.equal(redact('my bank password is Hunter2!xyz'), 'my bank password is <redacted>');
  assert.equal(redact('The PIN was 4821, and the passcode: 9911'), 'The PIN was <redacted>, and the passcode: <redacted>');
  assert.equal(redact('spawn failed C:\\Users\\rahim\\AppData\\x.log'), 'spawn failed C:\\Users\\<user>\\AppData\\x.log');
  assert.equal(redact('open /home/rahim/notes.txt and /Users/rahim/x'), 'open /home/<user>/notes.txt and /Users/<user>/x');
});

test('ordinary text is left alone: short hex, ids with dashes, an address without a password, the word "password"', () => {
  for (const plain of [
    'task t-1a2b3c4d finished', 'colour #a3f91c', 'id 550e8400-e29b-41d4-a716-446655440000', 'open https://example.com/a?b=1',
    'mail bob@example.com', 'reset the password in Settings', 'C:\\Program Files\\App\\x.exe', 'the pin board', '/usr/home/readme',
  ]) assert.equal(redact(plain), plain, plain);
});

test('redact first, cut second: a key across the cut leaves no part of itself', () => {
  const text = `${'n'.repeat(176)} ${GOOGLE}`;
  // The wrong order, shown: the cut key no longer has its shape, so 19 of its characters stay.
  assert.ok(redact(text.slice(0, 200)).includes(GOOGLE.slice(0, 19)));
  const right = redactThenCut(text, 200);
  assert.equal(right.includes('AIza'), false);
  assert.ok(right.endsWith('<google-key>'));
  assert.ok(right.length <= 200);
  // cleanText (every text of identity, environment, goals, behaviour) keeps the same order.
  const cleaned = cleanText(redactor(), text, 200);
  assert.equal(cleaned.includes('AIza'), false);
  assert.equal(redactThenCut(null, 10), '');
});

test('never throws, whatever it is given', () => {
  for (const odd of [undefined, null, 12, {}, [], Symbol.iterator]) assert.equal(typeof redact(odd), 'string');
});

test('every module in the folder takes its default redaction from redact.js, and none cuts before it redacts', () => {
  for (const name of fs.readdirSync(SELF_DIR).filter((f) => f.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(SELF_DIR, name), 'utf8');
    if (name !== 'redact.js') assert.doesNotMatch(src, /require\(['"]\.\.\/log-redact['"]\)/, `${name} must use ./redact`);
    // redact(x.slice(0, n)): the order that lets half a key through.
    assert.doesNotMatch(src, /redact\([^()]*(?:\([^()]*\))?[^()]*\.slice\(0,/, `${name} cuts before it redacts`);
  }
  // redact.js is the app's log redaction first.
  assert.match(fs.readFileSync(path.join(SELF_DIR, 'redact.js'), 'utf8'), /require\('\.\.\/log-redact'\)/);
});
