'use strict';
// Clean-room acceptance tests for electron/services/memory/secrets.js (docs/cleanroom/memory.md, A1).
// Black-box: only the public API (redactSecrets, hasSecret, KINDS).
const test = require('node:test');
const assert = require('node:assert/strict');
const { redactSecrets, hasSecret, KINDS } = require('../../electron/services/memory/secrets');

const kinds = (line) => redactSecrets(line).found.map((f) => f.kind);

function expectMasked(table) {
  for (const [line, text, found] of table) {
    const out = redactSecrets(line);
    assert.equal(out.text, text, line);
    assert.deepEqual(out.found.map((f) => f.kind), found, line);
    assert.equal(hasSecret(line), true, line);
  }
}

function expectKept(lines) {
  for (const line of lines) {
    const out = redactSecrets(line);
    assert.equal(out.text, line, line);
    assert.deepEqual(out.found, [], line);
    assert.equal(hasSecret(line), false, line);
  }
}

test('KINDS is the fixed list of placeholder kinds', () => {
  assert.deepEqual([...KINDS], ['card', 'cvv', 'otp', 'password', 'api_key', 'private_key', 'cnic', 'iban', 'bank_account']);
  assert.ok(Object.isFrozen(KINDS));
});

test('bad input gives an empty result, never throws', () => {
  for (const v of ['', null, undefined, 42, {}, []]) {
    assert.deepEqual(redactSecrets(v), { text: '', found: [] });
    assert.equal(hasSecret(v), false);
  }
});

test('cards: Luhn-valid numbers with a card start are masked, others kept', () => {
  expectMasked([
    ['card 4111 1111 1111 1111 exp', 'card [redacted card] exp', ['card']],
    ['4111111111111111', '[redacted card]', ['card']],
    ['Visa 4111 1111 1111 1111, exp 12/27', 'Visa [redacted card], exp 12/27', ['card']],
    ['order 4111111111111111', 'order [redacted card]', ['card']],
    ['4111\u00a01111\u00a01111\u00a01111', '[redacted card]', ['card']],
    ['card \u0664\u0661\u0661\u0661\u0661\u0661\u0661\u0661\u0661\u0661\u0661\u0661\u0661\u0661\u0661\u0661', 'card [redacted card]', ['card']],
  ]);
  expectKept([
    '4111 1111 1111 1112',          // Luhn fails
    '1234567890123456',             // starts with 1
    '+4111111111111111',            // phone prefix
    'card4111111111111111',         // glued to letters
    '3.4111111111111111',           // decimal fraction
    'imei 490154203237518',         // IMEI
    '50363238 20171208',            // two numbers, not a card grouping
  ]);
});

test('cvv: a 3-4 digit number shortly after a cvv word', () => {
  expectMasked([
    ['cvv 123', 'cvv [redacted cvv]', ['cvv']],
    ['CVV for card: 4567', 'CVV for card: [redacted cvv]', ['cvv']],
    ['my card 4111-1111-1111-1111 cvv 123', 'my card [redacted card] cvv [redacted cvv]', ['card', 'cvv']],
  ]);
  expectKept(['cvv 500 rupees']);
});

test('otp / pin: strong words reach into the sentence, weak words need the number close', () => {
  expectMasked([
    ['Your OTP for login is 482913', 'Your OTP for login is [redacted otp]', ['otp']],
    ['otp 4 8 2 9 1 3', 'otp [redacted otp]', ['otp']],
    ['482913 is your Google verification code', '[redacted otp] is your Google verification code', ['otp']],
    ['pin 4821', 'pin [redacted otp]', ['otp']],
    ['pin 482 913', 'pin [redacted otp]', ['otp']],
    ['4821 mera pin hai', '[redacted otp] mera pin hai', ['otp']],
    ['1998 mera pin hai', '[redacted otp] mera pin hai', ['otp']],
    ['pin 1998 hai', 'pin [redacted otp] hai', ['otp']],
    ['code is 1234', 'code is [redacted otp]', ['otp']],
    ['the passcode is 7788', 'the passcode is [redacted otp]', ['otp']],
    ['my pin for the card is 4821', 'my pin for the card is [redacted otp]', ['otp']],
    ['Your code for Jarvis is 482913', 'Your code for Jarvis is [redacted otp]', ['otp']],
    ['verification code: 482-913', 'verification code: [redacted otp]', ['otp']],
    ['atm pin 1234', 'atm pin [redacted otp]', ['otp']],
    ['otp sent at 10:30 is 554433', 'otp sent at 10:30 is [redacted otp]', ['otp']],
    ['pin code 1234', 'pin code [redacted otp]', ['otp']],
    ['mera otp \u06f4\u06f8\u06f2\u06f1\u06f9\u06f3 hai', 'mera otp [redacted otp] hai', ['otp']],
    ['my otp is 4821 and pin 9988', 'my otp is [redacted otp] and pin [redacted otp]', ['otp', 'otp']],
  ]);
  expectKept([
    'code 2019 mein likha',
    'ye code line 1200 par crash',
    'promo code 4821',
    'error code 4040',
    'ifsc code 1234',
    'OTP wali transaction Rs 5000 ki thi',
    'order 48213 otp nahi aya',
    'In 2023 my code was messy',
    '2019 is the code freeze year',
    'pin code 54000',               // 5-6 digit "pin code" is a postal code
  ]);
});

test('password: assignment, copula and owner forms; ordinary words kept', () => {
  expectMasked([
    ['password: hunter22', 'password: [redacted password]', ['password']],
    ['password is sunshine.', 'password is [redacted password].', ['password']],
    ['mera password sunshine hai', 'mera password [redacted password] hai', ['password']],
    ['password Abc123', 'password [redacted password]', ['password']],
    ['password ye hai Abc123', 'password ye hai [redacted password]', ['password']],
    ['DB_PASSWORD=s3cretValue', 'DB_PASSWORD=[redacted password]', ['password']],
    ['smtpPassword: Xy7!pq', 'smtpPassword: [redacted password]', ['password']],
    ['{"password": "x9y8z7"}', '{"password": "[redacted password]"}', ['password']],
    ['?password=Abc123&user=ali', '?password=[redacted password]&user=ali', ['password']],
    ['postgres://user:Lahore@2026@host/db', 'postgres://user:[redacted password]@host/db', ['password']],
    ['my password is "meri billi" ok', 'my password is "[redacted password]" ok', ['password']],
    ['gmail ka password "meri billi" hai', 'gmail ka password "[redacted password]" hai', ['password']],
    ['password is Abc123!', 'password is [redacted password]', ['password']],
    ['password: Abc123.', 'password: [redacted password].', ['password']],
    ['\u092e\u0947\u0930\u093e \u092a\u093e\u0938\u0935\u0930\u094d\u0921 Abc@123 \u0939\u0948', '\u092e\u0947\u0930\u093e \u092a\u093e\u0938\u0935\u0930\u094d\u0921 [redacted password] \u0939\u0948', ['password']],
  ]);
  expectKept([
    'password is wrong',
    'password bhool gaya',
    'compass: north',
    'mere pass hai 500',
    'pass: 104',
    'password 2024 mein badla',
    'password = req.body.password',
    'password == foo',
    'password 0300 1234567 par bhejo',
    'password: ********',
    'password: https://x.com',
    'password: \u062f\u0631\u06a9\u0627\u0631',
  ]);
});

test('api keys: known prefixes and long random tokens; words, hashes, UUIDs and file names kept', () => {
  expectMasked([
    ['sk-ant-api03-Xk9fQ2mN7pL4rT8vB1cD6eH3jK5sW0yZ', '[redacted api_key]', ['api_key']],
    ['sk-or-v1-9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c', '[redacted api_key]', ['api_key']],
    ['sk_' + 'live_' + '4eC39HqLyjWDarjtT1zdp7dc', '[redacted api_key]', ['api_key']],
    ['AIzaSyA1234567890abcdefghijklmnopqrstuv', '[redacted api_key]', ['api_key']],
    ['ghp_abcdefghijklmnopqrstuvwxyz0123', '[redacted api_key]', ['api_key']],
    ['gsk_abcdefghijklmnopqrst1234', '[redacted api_key]', ['api_key']],
    ['xoxb-1234567890-abcdef', '[redacted api_key]', ['api_key']],
    ['AKIAABCDEFGHIJKLMNOP', '[redacted api_key]', ['api_key']],
    ['eyJhbGciOi.eyJzdWIiOi.abcdef', '[redacted api_key]', ['api_key']],
    ['key 3f2a9b8c7d6e5f4a3b2c1d0e9f8a7b6c', 'key [redacted api_key]', ['api_key']],
  ]);
  expectKept([
    'polar_bear_photos_collection_here',
    'sk-ant-abcdefghijklmnopqrstuvwxyz0123',    // wordy prefix + parts that are words
    'commit 3f2a9b8c7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a',
    'handleGen3SubscriptionRenewalWebhookEvent',
    '550e8400-e29b-41d4-a716-446655440000',
    'file a8Fk2Lq9Zx7Wm3Np5Rt1Yv6Bc4Dg0Hj.png',
  ]);
});

test('private keys: a PEM block is masked whole, also without its END line', () => {
  expectMasked([
    ['-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAxyz1234567890abcdef\n-----END RSA PRIVATE KEY-----', '[redacted private_key]', ['private_key']],
    ['-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC then text', '[redacted private_key] then text', ['private_key']],
  ]);
});

test('cnic, iban and bank account', () => {
  expectMasked([
    ['35202-1234567-1', '[redacted cnic]', ['cnic']],
    ['my cnic is 3520212345671', 'my cnic is [redacted cnic]', ['cnic']],
    ['PK36SCBL0000001123456702', '[redacted iban]', ['iban']],
    ['IBAN: PK36-SCBL-0000-0011-2345-6702', 'IBAN: [redacted iban]', ['iban']],
    ['GB82 WEST 1234 5698 7654 32', '[redacted iban]', ['iban']],
    ['DE89370400440532013000', '[redacted iban]', ['iban']],
    ['account number PK36SCBL0000001123456702', 'account number [redacted iban]', ['iban']],
    ['account number 12345678901', 'account number [redacted bank_account]', ['bank_account']],
    ['acc no. 00123456789', 'acc no. [redacted bank_account]', ['bank_account']],
    ['my account number is 1234 5678 9012 and then', 'my account number is [redacted bank_account] and then', ['bank_account']],
  ]);
  expectKept([
    '3520212345671',                 // 13 plain digits with no ID word nearby
    'account no 12-10-2026',          // a date
    'a/c 1234567',                    // fewer than 8 digits
  ]);
});

test('ordinary memories are never changed', () => {
  expectKept([
    'mera phone 03001234567 hai',
    'price Rs 4,500',
    'meeting at 10:30 on 2026-12-01',
    'Their favourite colour is teal.',
    'tracking number 1Z999AA10123456784',
  ]);
});

test('several secrets in one line are masked in order; found follows text order', () => {
  const out = redactSecrets('pin 4821 card 4111 1111 1111 1111 password: Abc123!');
  assert.equal(out.text, 'pin [redacted otp] card [redacted card] password: [redacted password]');
  assert.deepEqual(out.found, [{ kind: 'otp' }, { kind: 'card' }, { kind: 'password' }]);
});

test('existing placeholders are left alone and are a wall between a keyword and a number', () => {
  expectKept(['already [redacted otp] 4821', 'pin [redacted otp]']);
});

test('idempotent: masking the output again changes nothing and finds nothing', () => {
  for (const line of ['pin 4821 password: x9!aa', 'card 4111 1111 1111 1111 cvv 123', 'Your OTP for login is 482913']) {
    const once = redactSecrets(line);
    const twice = redactSecrets(once.text);
    assert.equal(twice.text, once.text, line);
    assert.deepEqual(twice.found, [], line);
  }
});

test('placeholder shape is exactly "[redacted <kind>]" with a kind from KINDS', () => {
  const out = redactSecrets('cvv 123 and cnic 35202-1234567-1 and AKIAABCDEFGHIJKLMNOP');
  const marks = out.text.match(/\[redacted [a-z_]+\]/g);
  assert.deepEqual(marks, ['[redacted cvv]', '[redacted cnic]', '[redacted api_key]']);
  for (const k of kinds('cvv 123')) assert.ok(KINDS.includes(k));
});

test('long single-line input finishes quickly', () => {
  for (const big of ['1'.repeat(50000), 'password '.repeat(6000), `${'a'.repeat(25000)}${' 1 '.repeat(8000)}`]) {
    const t = Date.now();
    redactSecrets(big);
    assert.ok(Date.now() - t < 2000, `took ${Date.now() - t} ms`);
  }
});
