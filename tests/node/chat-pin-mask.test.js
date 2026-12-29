'use strict';
// SEC-15 (HS-11): electron/services/chat-pin-mask.js. Only the user's message that directly answers
// a PIN prompt is masked; numbers anywhere else stay as typed.
const test = require('node:test');
const assert = require('node:assert');
const { MASK, asksForPin, maskDigitRuns, maskPinAnswers, maskPinAnswersInList } = require('../../electron/services/chat-pin-mask');

test('asksForPin: a request for a PIN or a code, in English, Bangla and Hindi', () => {
  for (const text of [
    'What is your PIN?',
    'Please enter your 4-digit PIN.',
    'Tell me the OTP you received',
    'I sent a code. What is the verification code?',
    'Type the one-time code from the SMS.',
    'আপনার পিন দিন',
    'পিন কোডটা কত?',
    'ওটিপি বলুন',
    'अपना पिन बताएं',
  ]) assert.equal(asksForPin(text), true, text);
});

test('asksForPin: talk about a PIN that is not a request to type it here', () => {
  for (const text of [
    'Your PIN was changed.',
    'I pinned the tab for you.',
    'Open Settings, People, and prove it is you with your PIN, then ask again.',
    'Please enter your PIN in Settings, People, then ask again.',
    'The spin class is at 6. Tell me if you want a reminder.',
    'What time should I set the alarm?',
    '',
  ]) assert.equal(asksForPin(text), false, text);
});

test('maskDigitRuns: runs of digits, also said one by one, in three scripts; the length is not kept', () => {
  assert.equal(maskDigitRuns('4815'), MASK);
  assert.equal(maskDigitRuns('it is 4 8 1 5 ok'), `it is ${MASK} ok`);
  assert.equal(maskDigitRuns('48-15 and 123456'), `${MASK} and ${MASK}`);
  assert.equal(maskDigitRuns('৪৮১৫'), MASK);
  assert.equal(maskDigitRuns('४८१५'), MASK);
  assert.equal(maskDigitRuns('no digits here'), 'no digits here');
  assert.equal(maskDigitRuns(maskDigitRuns('my pin 4815')), `my pin ${MASK}`, 'masking twice changes nothing');
});

test('maskPinAnswers: only the direct answer; the same object when nothing changes', () => {
  const plain = { id: 'a', messages: [{ role: 'user', text: 'call 01711000000' }, { role: 'assistant', text: 'Calling.' }, { role: 'user', text: 'and 999 too' }] };
  assert.equal(maskPinAnswers(plain), plain);
  const chat = { id: 'b', title: 't', messages: [
    { role: 'assistant', text: 'Enter your PIN to continue.' },
    { role: 'user', text: '2468', source: 'voice' },
    { role: 'user', text: 'also remind me at 1030' },        // not directly after the prompt
    { role: 'assistant', text: 'What is your PIN?' },
    { role: 'assistant', text: 'Still there?' },
    { role: 'user', text: 'yes 77' },                        // the message before is not the prompt
  ] };
  const out = maskPinAnswers(chat);
  assert.deepEqual(out.messages.map((m) => m.text), ['Enter your PIN to continue.', MASK, 'also remind me at 1030', 'What is your PIN?', 'Still there?', 'yes 77']);
  assert.equal(out.messages[1].source, 'voice');
  assert.equal(chat.messages[1].text, '2468', 'the input is not changed');
  assert.equal(maskPinAnswers(out), out, 'already masked: the same object');
  for (const odd of [null, 'x', { id: 1 }, { messages: 'no' }, { messages: [null, 5] }]) assert.equal(maskPinAnswers(odd), odd);
});

test('maskPinAnswersInList: the same list when nothing changes, a new one otherwise', () => {
  const clean = [{ id: 1, messages: [] }, null];
  assert.equal(maskPinAnswersInList(clean), clean);
  const list = [{ id: 1, messages: [{ role: 'assistant', text: 'ওটিপি বলুন' }, { role: 'user', text: '৯৯৮৮৭৭' }] }, clean[0]];
  const out = maskPinAnswersInList(list);
  assert.notEqual(out, list);
  assert.equal(out[0].messages[1].text, MASK);
  assert.equal(out[1], clean[0]);
  assert.equal(maskPinAnswersInList('nope'), 'nope');
});
