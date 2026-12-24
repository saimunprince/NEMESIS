'use strict';
// Intelligence plan I14 (jarvis-voice/jarvis_voice/recall_retry.py), measure first: the same fixed
// paraphrase cases as the engine's test (jarvis-voice/tests/recall_paraphrase_cases.json), on the
// app's Memory Core word search (memory/service.js `recall`, what the brain's `recall` tool reads
// through memory:recall). A miss is what the renderer's recall tool calls one: no items or no text
// (src/renderer/services/tools/recall.ts). The second search uses the fixture's hand-written
// stand-in for the rephrase model's reply: a fake, not a real model. Real store (node:sqlite shim),
// test clock, no network, no model call.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MemoryService } = require('../../electron/services/memory/service');

const CASES = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'jarvis-voice', 'tests', 'recall_paraphrase_cases.json'), 'utf8'));

function memory(t) {
  const clock = { t: new Date(2026, 11, 22, 10, 0).getTime() };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-i14-'));
  const svc = new MemoryService({ baseDir: dir, now: () => clock.t });
  assert.equal(svc.init().ok, true, svc.reason);
  t.after(() => { svc.shutdown(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows may hold a file a moment */ } });
  return svc;
}

/** The renderer's recall tool: [found, text]. */
function search(svc, query) {
  const out = svc.recall({ query, mind: 'voice', purpose: 'answer' });
  const items = Array.isArray(out.items) ? out.items.length : 0;
  const text = typeof out.text === 'string' ? out.text.trim() : '';
  return items && text ? [true, text] : [false, ''];
}

/** recall_retry.clean_words for these replies: one line of lower-case words; NONE = no words. */
const words = (reply) => (String(reply).trim().toUpperCase() === 'NONE' ? '' : String(reply).toLowerCase().split(/\s+/).filter(Boolean).join(' '));

// What the test below measured. First measurement (22 Dec 2026): first_found 1, first_missed 14,
// model_calls 14, recovered 10. Re-measured on the clean-room memory search (24 Dec 2026): one more
// case ("kid's school name" and "amar priyo phol" both) is found on the first search, with the
// right memory; nothing is found wrong and the absent cases stay empty.
const EXPECTED = {
  cases: 15, first_found: 2, first_missed: 13, model_calls: 13, recovered: 9,
  wrong_memory: 0, still_missed: 4, absent_kept_empty: 3, absent_cases: 3, first_found_wrong: 0,
};

test('I14 measurement on the Memory Core word search (fake model replies)', (t) => {
  const svc = memory(t);
  for (const text of CASES.memories) assert.equal(svc.store.addMemory({ text, origin: 'stated', type: 'other' }).ok, true);

  const out = { cases: 0, first_found: 0, first_missed: 0, model_calls: 0, recovered: 0, wrong_memory: 0, still_missed: 0, absent_kept_empty: 0, absent_cases: 0, first_found_wrong: 0 };
  const stillMissed = [];
  const missedFirst = [];
  for (const c of CASES.cases) {
    out.cases += 1;
    const expect = c.expect.toLowerCase();
    if (!expect) out.absent_cases += 1;
    const [found, text] = search(svc, c.query);
    if (found) {
      out.first_found += 1;
      if (!expect || !text.toLowerCase().includes(expect)) out.first_found_wrong += 1;
      continue;
    }
    out.first_missed += 1;
    missedFirst.push(c.query);
    out.model_calls += 1;
    const again = words(c.model_reply);
    const [found2, text2] = again ? search(svc, again) : [false, ''];
    if (!found2) {
      out.still_missed += 1;
      if (expect) stillMissed.push(c.query);
      if (!expect) out.absent_kept_empty += 1;
    } else if (expect && text2.toLowerCase().includes(expect)) out.recovered += 1;
    else out.wrong_memory += 1;
  }
  console.log(`I14 measurement (Memory Core word search, fake model, ${out.cases} cases): ${JSON.stringify(out)}; missed first: ${JSON.stringify(missedFirst)}; still missed (answer stored): ${JSON.stringify(stillMissed)}`);
  assert.equal(out.first_found + out.first_missed, out.cases);
  assert.equal(out.recovered + out.wrong_memory + out.still_missed, out.first_missed);
  assert.deepEqual(out, EXPECTED, 'the measured numbers changed: re-check and report them');
});

