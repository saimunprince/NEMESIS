#!/usr/bin/env node
'use strict';
/**
 * Writes the rule table (electron/services/safety/rules.js) for the engine:
 *   jarvis-voice/jarvis_voice/rules_table.json      the table itself (rules.toJSON())
 *   jarvis-voice/tests/rules_table_vectors.json     answers of rules.decide() for the Python test
 *                                                   (tests/test_rules_table.py) to compare with
 *
 *   node tools/gen-rules-table.js           write both files
 *   node tools/gen-rules-table.js --check   exit 1 when either file is not what it would write
 *
 * tests/node/safety-export.test.js runs the check.
 */
const fs = require('fs');
const path = require('path');
const rules = require('../electron/services/safety/rules');

const ROOT = path.resolve(__dirname, '..');
const TABLE_FILE = path.join(ROOT, 'jarvis-voice', 'jarvis_voice', 'rules_table.json');
const VECTORS_FILE = path.join(ROOT, 'jarvis-voice', 'tests', 'rules_table_vectors.json');

function tableText() {
  return `${JSON.stringify(rules.toJSON(), null, 2)}\n`;
}

/** [kind, origin, taint, workflow, risk] → [effect, risk, dryRun]; null = not given. */
function cases() {
  const out = [];
  const add = (kind, origin, taint, workflow, risk) => {
    const d = rules.decide(kind, {
      ...(origin === null ? {} : { origin }), ...(taint === null ? {} : { taint }), workflow, ...(risk === null ? {} : { risk }),
    });
    out.push([kind, origin, taint, workflow, risk, d.effect, d.risk, d.dryRun]);
  };
  const origins = [...rules.ORIGINS, null];
  for (const kind of rules.KINDS) {
    for (const origin of origins) {
      for (const taint of [...rules.TAINTS, null]) add(kind, origin, taint, false, null);
      for (const risk of [null, ...rules.RISKS]) add(kind, origin, null, true, risk);
      add(kind, origin, null, false, 'high');
      add(kind, origin, 'untrusted', true, 'medium');
    }
  }
  // Unknown values: kind denied, origin strictest, taint untrusted, risk high.
  add('not_a_kind', 'local_typed', null, false, null);
  add('not_a_kind', 'local_typed', null, true, 'low');
  add('', null, null, false, null);
  add('everyday', 'martian', null, false, null);
  add('change_files', 'local_typed', 'weird', false, null);
  add('everyday', 'local_typed', null, true, 'extreme');
  add('everyday', 'local_typed', null, false, 'extreme');
  return out;
}

/** decideAll: [kinds, origin, taint, workflow, risk] → [effect, risk, dryRun, kind]; null = not given. */
function allCases() {
  const out = [];
  const add = (kinds, origin, taint, workflow, risk) => {
    const d = rules.decideAll(kinds, {
      ...(origin === null ? {} : { origin }), ...(taint === null ? {} : { taint }), workflow, ...(risk === null ? {} : { risk }),
    });
    out.push([kinds, origin, taint, workflow, risk, d.effect, d.risk, d.dryRun, d.kind]);
  };
  for (const origin of [...rules.ORIGINS, null]) {
    add('run_command', origin, null, false, null); // a bare string is one kind, not its letters
    add('everyday', origin, 'untrusted', false, null);
    add(['everyday', 'delete_files'], origin, null, false, null);
    add(['change_files', 'everyday'], origin, null, true, 'low');
    add(['talk', 'talk', 'control_screen'], origin, 'screen', true, 'medium');
    add([], origin, null, false, null);
    add(null, origin, null, false, null);
    add([5, 'everyday'], origin, null, false, null);
    add([...rules.KINDS], origin, null, false, null); // more than 16: only the first 16 are judged
    add(['everyday', 'not_a_kind'], origin, null, true, 'high');
  }
  return out;
}

function vectorsText() {
  const lines = cases().map((c) => `    ${JSON.stringify(c)}`);
  const all = allCases().map((c) => `    ${JSON.stringify(c)}`);
  return `{\n  "about": "rules.decide() answers: [kind, origin, taint, workflow, risk] -> [effect, risk, dryRun]; rules.decideAll() answers (all_cases): [kinds, origin, taint, workflow, risk] -> [effect, risk, dryRun, kind]; null = not given. Written by tools/gen-rules-table.js.",\n  "version": ${rules.VERSION},\n  "cases": [\n${lines.join(',\n')}\n  ],\n  "all_cases": [\n${all.join(',\n')}\n  ]\n}\n`;
}

const read = (file) => {
  try { return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'); } catch { return null; }
};

function main(argv) {
  const want = [[TABLE_FILE, tableText()], [VECTORS_FILE, vectorsText()]];
  if (argv.includes('--check')) {
    const stale = want.filter(([file, text]) => read(file) !== text).map(([file]) => path.relative(ROOT, file));
    if (stale.length) {
      console.error(`Out of sync with electron/services/safety/rules.js: ${stale.join(', ')}. Run: node tools/gen-rules-table.js`);
      return 1;
    }
    console.log('rules table: in sync');
    return 0;
  }
  for (const [file, text] of want) fs.writeFileSync(file, text, 'utf8');
  console.log(`wrote ${want.map(([file]) => path.relative(ROOT, file)).join(', ')}`);
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { tableText, vectorsText, cases, allCases, TABLE_FILE, VECTORS_FILE, main };
