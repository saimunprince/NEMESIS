'use strict';
// Plan D12: when the background digest keeps a new memory, the service says so ('learned').
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MemoryService } = require('../../electron/services/memory/service');

test('the digest keeping a memory emits learned with the count', async (t) => {
  const clock = { t: new Date(2026, 11, 9, 10, 0).getTime() };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-learned-'));
  const svc = new MemoryService({ baseDir: dir, now: () => clock.t });
  assert.equal(svc.init().ok, true, svc.reason);
  t.after(() => { svc.shutdown(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows */ } });

  const quote = 'I always drink green tea in the morning';
  svc.appendTurns({ channel: 'voice', sessionId: 's1', turns: [
    { speaker: 'user', text: quote, ts: clock.t - 2000 },
    { speaker: 'assistant', text: 'Noted.', ts: clock.t - 1500 },
    { speaker: 'user', text: 'And I take it without sugar', ts: clock.t - 1000 },
    { speaker: 'assistant', text: 'Got it.', ts: clock.t - 500 },
  ] });
  svc.setLlm(async () => ({
    text: JSON.stringify({ memories: [{ text_original: 'Drinks green tea in the morning.', text_en: 'Drinks green tea in the morning.', type: 'preference', origin: 'stated', quote, turn: 1 }] }),
    costUsd: 0,
  }));
  const seen = [];
  svc.on('learned', (info) => seen.push(info));
  for (let i = 0; i < 6 && !seen.length; i++) {
    clock.t += 60 * 60 * 1000;
    await svc.tick();
  }
  assert.equal(seen.length, 1, 'learned was emitted once');
  assert.ok(seen[0].memories >= 1);
});
