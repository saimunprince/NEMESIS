'use strict';
/**
 * SEC-15 (HS-11): a PIN typed in answer to a PIN prompt is not kept in the chat history.
 *
 * Only one case is touched: a message of the user that comes directly after a message of the
 * assistant that asks for a PIN, a passcode or a one-time code. In that one message every run
 * of digits becomes a fixed mark (the length is not kept either). Numbers anywhere else stay.
 * Masking twice changes nothing, and a chat with nothing to mask comes back as the same object.
 */

const MASK = '••••';

// What the secret is called (en, bn, hi). "pin" as a word of its own, so "pinned" and "spin" do not count.
const NAMED = /(?<![a-z])(?:pin(?:\s*code)?|passcode|pass\s*code|otp|one[- ]time\s+(?:code|password|pin)|verification\s+code|security\s+code)(?![a-z])|পিন|পাসকোড|ওটিপি|যাচাইকরণ কোড|पिन|ओटीपी|पासकोड/i;
// A request for it, in the same sentence: a question, or a word that asks for it to be given.
const ASKS = /[?？]|(?<![a-z])(?:enter|type|tell|give|provide|share|what(?:'s| is))(?![a-z])|দিন|দাও|বলুন|বলো|লিখুন|লেখো|লিখো|জানান|बताएं|बताओ|बताइए|दर्ज|लिखें/i;
// Not a request to type it here: "prove it with your PIN in Settings, People" sends the user elsewhere.
const ELSEWHERE = /(?<![a-z])settings(?![a-z])|সেটিংস|सेटिंग/i;

// A run of digits (ASCII, Bangla, Devanagari), also when said one by one: "4 8 1 5", "48-15".
const DIGIT = '[0-9\\u09E6-\\u09EF\\u0966-\\u096F]';
const RUN = new RegExp(`${DIGIT}(?:[ \\t.-]?${DIGIT})+`, 'g');

const textOf = (m) => (m && typeof m === 'object' && typeof m.text === 'string' ? m.text : '');

/** Does this text of the assistant ask the user for a PIN or a code? */
function asksForPin(text) {
  for (const sentence of String(text || '').split(/(?<=[.!?？।\n])/)) {
    if (NAMED.test(sentence) && ASKS.test(sentence) && !ELSEWHERE.test(sentence)) return true;
  }
  return false;
}

/** Every run of two or more digits becomes the mark. */
function maskDigitRuns(text) {
  return String(text ?? '').replace(RUN, MASK);
}

/** The chat with PIN answers masked; the same object when nothing changed. */
function maskPinAnswers(chat) {
  if (!chat || typeof chat !== 'object' || !Array.isArray(chat.messages)) return chat;
  let out = null;
  const messages = chat.messages;
  for (let i = 1; i < messages.length; i += 1) {
    const m = messages[i];
    const before = messages[i - 1];
    if (!m || m.role !== 'user' || !before || before.role !== 'assistant') continue;
    const text = textOf(m);
    if (!text || !asksForPin(textOf(before))) continue;
    const masked = maskDigitRuns(text);
    if (masked === text) continue;
    if (!out) out = messages.slice();
    out[i] = { ...m, text: masked };
  }
  return out ? { ...chat, messages: out } : chat;
}

/** A list of chats, each one masked; the same list when nothing changed. */
function maskPinAnswersInList(list) {
  if (!Array.isArray(list)) return list;
  let out = null;
  for (let i = 0; i < list.length; i += 1) {
    const masked = maskPinAnswers(list[i]);
    if (masked === list[i]) continue;
    if (!out) out = list.slice();
    out[i] = masked;
  }
  return out || list;
}

module.exports = { MASK, asksForPin, maskDigitRuns, maskPinAnswers, maskPinAnswersInList };
