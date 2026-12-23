'use strict';
// Two gaps the 22 Dec 2026 QA left open in the memory secret filter (electron/services/memory/secrets.js):
// a PIN written with a dash ("48-21") and the Banglish "pin ta 4821" were kept as written.
const test = require('node:test');
const assert = require('node:assert/strict');
const { redactSecrets } = require('../../electron/services/memory/secrets');

test('a PIN with a dash, or after Banglish "ta"/"ti", is masked', () => {
  for (const line of [
    'my pin is 48-21',
    'card pin 4821-77',
    'pin ta 4821',
    'amar pin ta holo 4821',
    'otp ti 482913',
    'আমার পিনটা ৪৮২১',
    'পিন টা ৪৮-২১',
  ]) {
    const out = redactSecrets(line);
    assert.match(out.text, /\[redacted otp\]/, line);
    assert.doesNotMatch(out.text, /48-?21|4821|482913|৪৮২১|৪৮-২১/, line);
  }
});

test('ordinary numbers with a dash or after "ta" stay as written', () => {
  for (const line of [
    'meeting 10-12 tarikh',
    'ami 5 ta boi kinechi',
    'score was 48-21 last night',
    'pin code 110001',
  ]) {
    assert.equal(redactSecrets(line).text, line, line);
  }
});
