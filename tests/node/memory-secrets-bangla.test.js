'use strict';
// The memory secret filter (electron/services/memory/secrets.js) with Bangla: a PIN or an OTP
// written in Bangla words or Bangla digits is masked before memory keeps it. Found in the final
// QA, 22 Dec 2026: "আমার কার্ডের পিন ৪৮২১" was kept as written.
const test = require('node:test');
const assert = require('node:assert/strict');
const { redactSecrets } = require('../../electron/services/memory/secrets');

test('a PIN or OTP in Bangla words or Bangla digits is masked', () => {
  for (const line of [
    'আমার কার্ডের পিন ৪৮২১',
    'আমার কার্ডের পিন 4821',
    'আমার পিন হলো ৪৮২১',
    'ওটিপি ৮২৯১৩৪',
    'আমার ওটিপি কোড হলো 482913',
    'my card PIN is ৪৮২১',
  ]) {
    const out = redactSecrets(line);
    assert.match(out.text, /\[redacted otp\]/, line);
    assert.doesNotMatch(out.text, /4821|৪৮২১|482913|৮২৯১৩৪/, line);
  }
});

test('ordinary Bangla numbers are kept as written', () => {
  for (const line of [
    'পোস্টাল কোড ১২০৭',
    'এরর কোড ৪০৪',
    'আমার বাসা নম্বর ১২',
    'ami ৫ ta boi kinechi',
    '২০২৪ সালে কোড লিখেছি',
  ]) {
    assert.equal(redactSecrets(line).text, line, line);
  }
});
