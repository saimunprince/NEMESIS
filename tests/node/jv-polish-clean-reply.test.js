// Chat bubble clean-up (dist/jv-polish.js cleanReply): tool calls written as text and Google's raw
// block notice never show in Jarvis's bubbles. The DOM part is checked in a smoke run.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const { cleanReply, NOTICE } = require(path.join(__dirname, '..', '..', 'dist', 'jv-polish.js'));

test('the two replies from the owner report', () => {
  assert.equal(
    cleanReply("এখনই চালিয়ে দিচ্ছি, sir।<default_api:m\n\n(Google's safety filter stopped this reply: PROHIBITED_CONTENT.)"),
    `এখনই চালিয়ে দিচ্ছি, sir। ${NOTICE.blocked[1]}`,
  );
  assert.equal(
    cleanReply('[for-me]দেখছি, sir।<default_api:Read file_path="C:\\Users\\me\\voice-beta-attachments\\1-a\\phone-photo.jpg"/>'),
    'দেখছি, sir।',
  );
});

test('a notice on its own becomes one short line in the chosen language', () => {
  const raw = "(Google's safety filter stopped this reply: PROHIBITED_CONTENT.)";
  assert.equal(cleanReply(raw, true), NOTICE.blocked[1]);
  assert.equal(cleanReply(raw, false), NOTICE.blocked[0]);
  assert.equal(cleanReply('Done.\n\n(Gemini could not form the next action. Ask again to continue.)'), `Done. ${NOTICE.badCall[0]}`);
});

test('python-style calls, block tags and tool_code fences go', () => {
  assert.equal(cleanReply('On it. print(default_api.mcp__jarvis__play_media(query="In the End (Linkin Park)")) Enjoy.'), 'On it. Enjoy.');
  assert.equal(cleanReply('x <tool_call>{"name":"Read"}</tool_call> y'), 'x y');
  assert.equal(cleanReply('Sure.\n```tool_code\nprint(default_api.Glob(pattern="*"))\n```\nDone.').replace(/\s+/g, ' '), 'Sure. Done.');
  assert.equal(cleanReply('cut off <default_api:Read file_pa'), 'cut off ');
});

test('ordinary replies are left exactly as they are', () => {
  for (const text of ['Hello there.', 'a < b and print(5) is fine', '```python\nprint(1)\n```', '<b>bold</b>', 'আজ আবহাওয়া ভালো।', 'defaults matter', '']) {
    assert.equal(cleanReply(text), text);
  }
});
