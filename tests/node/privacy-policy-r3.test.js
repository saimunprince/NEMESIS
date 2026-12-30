'use strict';
// Round 3 (outbound data): the privacy policy says what the code does about four things it had wrong
// or left out: where the memory summary goes, what Awareness sends, and what the account channel
// carries for the phone link.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const policy = fs.readFileSync(path.join(ROOT, 'docs', 'legal', 'PRIVACY_POLICY.md'), 'utf8');
const page = fs.readFileSync(path.join(ROOT, 'site', 'legal', 'privacy.html'), 'utf8');

test('the memory summary: which provider, and when it does not run', () => {
  assert.doesNotMatch(policy, /memory summary step[^\n]*to your chosen provider/);
  assert.match(policy, /memory summary step[^\n]*whose key you saved[^\n]*Google[^\n]*OpenRouter[^\n]*Anthropic/);
  assert.match(policy, /memory summary step[^\n]*may not be the (one|provider) that answers you/);
  assert.match(policy, /memory summary step[^\n]*does not run[^\n]*local model[^\n]*Local-only mode/);
});

test('camera and screen: Awareness is named as a sender', () => {
  assert.match(policy, /\*\*Camera:\*\*[^\n]*Awareness/);
  assert.match(policy, /\*\*Screen:\*\*[^\n]*Awareness/);
  assert.match(policy, /\*\*Screen:\*\*[^\n]*Screen control[^\n]*off/);
});

test('the phone link: what the account service carries, and from when', () => {
  assert.match(policy, /once a phone is linked[^\n]*titles of your recent conversations/);
  assert.match(policy, /names of your characters/);
});

test('the public page says the same', () => {
  assert.match(page, /whose key you saved/);
  assert.match(page, /once a phone is linked/);
});
