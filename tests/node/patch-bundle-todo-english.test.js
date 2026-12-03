'use strict';
// Owner rule: to-dos are always saved in English. tools/patch-bundle.js rewrites the manage_tasks
// tool's descriptions in the renderer bundle; these checks cover the rules and the applied bundle.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { S } = require('../../tools/patch-bundle.js');

const apply = (text) => S.reduce((s, [re, rep]) => s.replace(re, rep), text);

test('the to-do text argument asks for English', () => {
  const out = apply('description:"To-do text (add), or a keyword to find one."');
  assert.match(out, /always write it in English \(translate if the user spoke Bangla or another language\); or a keyword to find one\./);
});

test('the tool description and bulk list ask for English, and applying twice changes nothing', () => {
  const src = 'Bulk: "tasks" array to add many; "ids" or "texts" to complete/delete many. | To-dos to add in bulk: [{text}].';
  const once = apply(src);
  assert.match(once, /Always write the text of a to-do in English/);
  assert.match(once, /\[\{text\}\]\. Text in English\./);
  assert.strictEqual(apply(once), once);
});

test('the shipped bundle carries the rule', () => {
  const bundle = fs.readFileSync(path.join(__dirname, '../../dist/assets/index-jctDx1f9.js'), 'utf8');
  assert.ok(bundle.includes('always write it in English (translate if the user spoke Bangla or another language)'));
  assert.ok(!bundle.includes('To-do text (add), or a keyword to find one.'));
});
