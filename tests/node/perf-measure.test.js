'use strict';
// tools/perf/measure.js: the timeline it hands the smoke harness and the reading of its log.
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildTimeline, runLines, parseRun, summarise, summariseCounters, interference, range, argv } = require('../../tools/perf/measure');

test('timeline: steps in time order, the quality choice put back after the quality runs', () => {
  const { steps, endMs } = buildTimeline({ plan: 'full' });
  for (let i = 1; i < steps.length; i++) assert.ok(steps[i].at >= steps[i - 1].at);
  assert.ok(endMs > steps.at(-1).at);
  const js = steps.filter((s) => s.js).map((s) => s.js);
  const lastSet = js.map((c, i) => (/k: 'quality', set:/.test(c) ? i : -1)).filter((i) => i >= 0).at(-1);
  const restore = js.findIndex((c) => /quality-restore/.test(c));
  assert.ok(lastSet >= 0 && restore > lastSet, 'restore comes after the last quality change');
  // The orb's context is released last: nothing measures the orb after it.
  const lose = js.findIndex((c) => /loseContext/.test(c));
  assert.ok(lose > restore);
  assert.ok(!js.slice(lose + 1).some((c) => /fps-start|nx:quality/.test(c)));
});

test('timeline: quick plan has no quality runs and no context loss; idle minutes add a sample a minute', () => {
  const quick = buildTimeline({ plan: 'quick' }).steps.map((s) => s.js || '').join('\n');
  assert.ok(!/nx:quality/.test(quick));
  assert.ok(!/loseContext/.test(quick));
  const idle = buildTimeline({ plan: 'idle', idleMin: 3, gpuProbe: false });
  assert.equal(idle.steps.filter((s) => s.metrics).length, 4);
});

test('timeline: an early frame count in every plan but startup; each quality run is profiled inside its frame count', () => {
  const early = (plan) => buildTimeline({ plan }).steps.filter((s) => s.js && s.js.includes(`k: 'fps', tag: "early"`));
  assert.equal(early('startup').length, 0);
  for (const plan of ['quick', 'full', 'idle', 'gpu', 'hud']) assert.equal(early(plan).length, 1, plan);
  const { steps } = buildTimeline({ plan: 'full' });
  for (const q of ['cinematic', 'balanced', 'lightweight']) {
    const at = (re) => steps.find((s) => s.js && re.test(s.js))?.at;
    const fpsRead = at(new RegExp(`k: 'fps', tag: "q-${q}"`));
    const profRead = at(new RegExp(`k: 'profile', tag: "q-${q}"`));
    assert.ok(profRead && fpsRead && profRead < fpsRead, q);
  }
  // The draw-call counter and the focus at the start are part of the frame count.
  const start = steps.find((s) => s.js && /k: 'fps-start'/.test(s.js)).js;
  assert.match(start, /st\.calls\.set/);
  assert.match(steps.find((s) => s.js && /k: 'fps', tag/.test(s.js)).js, /callsPerFrame[\s\S]*callsByMode[\s\S]*focusAtStart/);
});

test('the frame count page scripts run: frames, draw calls per frame and by primitive, originals put back', () => {
  const vm = require('node:vm');
  const { steps } = buildTimeline({ plan: 'quick' });
  const start = steps.find((s) => s.js && /k: 'fps-start'/.test(s.js)).js;
  const read = steps.find((s) => s.js && s.js.includes(`k: 'fps', tag: "early"`)).js;
  let now = 0;
  const queue = [];
  class WebGLRenderingContext {}
  const original = function drawArrays() {};
  WebGLRenderingContext.prototype.drawArrays = original;
  const canvas = { width: 880, height: 820, closest: () => ({}) };
  const gl = Object.assign(new WebGLRenderingContext(), { canvas });
  const window = {
    WebGLRenderingContext,
    requestAnimationFrame: (fn) => queue.push(fn),
    cancelAnimationFrame: () => {},
  };
  const document = { hasFocus: () => true, visibilityState: 'visible', documentElement: { dataset: { quality: 'cinematic' } } };
  const ctx = vm.createContext({ window, document, performance: { now: () => now }, requestAnimationFrame: window.requestAnimationFrame, cancelAnimationFrame: window.cancelAnimationFrame });
  assert.equal(vm.runInContext(start, ctx).k, 'fps-start');
  // Two display frames: the orb draws 3 lines and 2 triangles in the first, nothing in the second.
  for (let f = 0; f < 2; f++) {
    if (f === 0) { for (let i = 0; i < 3; i++) gl.drawArrays(3); gl.drawArrays(4); gl.drawArrays(4); }
    now += 500;
    queue.shift()();
  }
  const out = vm.runInContext(read, ctx);
  assert.equal(out.k, 'fps');
  assert.equal(out.rafFps, 2);
  assert.equal(out.canvases.length, 1);
  assert.equal(out.canvases[0].callsPerFrame, 5);
  assert.deepEqual({ ...out.callsByMode }, { lineStrip: 3, triangles: 2 });
  assert.equal(out.focusAtStart, true);
  assert.equal(WebGLRenderingContext.prototype.drawArrays, original);
});

test('--local: set after the home is shown with an orb rebuild, put back before the run ends, absent by default', () => {
  assert.ok(!buildTimeline({ plan: 'quick' }).steps.some((s) => s.js && /k: 'local'/.test(s.js)));
  for (const plan of ['startup', 'quick', 'full']) {
    const { steps, endMs } = buildTimeline({ plan, local: { 'jarvis-next:orb-sprite-glyphs': '1' } });
    for (let i = 1; i < steps.length; i++) assert.ok(steps[i].at >= steps[i - 1].at);
    const set = steps.find((s) => s.js && /k: 'local', set/.test(s.js));
    const back = steps.find((s) => s.js && /k: 'local-restore'/.test(s.js));
    assert.ok(set && back && set.at < back.at && back.at < endMs, plan);
    assert.match(set.js, /orb-sprite-glyphs[\s\S]*nx:quality/);
  }
  const o = argv(['--local', 'a=b=c']);
  assert.deepEqual(o.local, { a: 'b=c' });
});

test('--local page scripts: the old value comes back, a key that was not there is removed', () => {
  const vm = require('node:vm');
  const { steps } = buildTimeline({ plan: 'startup', local: { a: '1', b: '2' } });
  const set = steps.find((s) => s.js && /k: 'local', set/.test(s.js)).js;
  const back = steps.find((s) => s.js && /k: 'local-restore'/.test(s.js)).js;
  const store = new Map([['a', 'old']]);
  const events = [];
  const localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  const window = { dispatchEvent: (e) => events.push(e.type) };
  const ctx = vm.createContext({ window, localStorage, Event: class { constructor(t) { this.type = t; } } });
  vm.runInContext(set, ctx);
  assert.deepEqual([...store], [['a', '1'], ['b', '2']]);
  assert.deepEqual(events, ['nx:quality']);
  vm.runInContext(back, ctx);
  assert.deepEqual([...store], [['a', 'old']]);
});

test('runLines keeps only the run that started after the spawn', () => {
  const text = [
    '--- Jarvis MAIN PROCESS LOG START: 2026-12-19T07:00:00.000Z ---',
    '2026-12-19T07:00:00.100Z INFO  [Main] Jarvis 1.0.0 starting (electron 45.6.0, dev=false, smoke=true)',
    '--- Jarvis MAIN PROCESS LOG START: 2026-12-19T08:00:00.000Z ---',
    '2026-12-19T08:00:00.200Z INFO  [Main] Jarvis 1.0.0 starting (electron 45.6.0, dev=false, smoke=true)',
  ].join('\n');
  const lines = runLines(text, Date.parse('2026-12-19T07:59:59.500Z'));
  assert.equal(lines.length, 2);
  assert.match(lines[1], /08:00:00.200Z/);
  assert.deepEqual(runLines(text, Date.parse('2026-12-19T09:00:00Z')), []);
});

function fakeRun() {
  const t0 = Date.parse('2026-12-19T08:00:00.000Z');
  const at = (ms) => new Date(t0 + ms).toISOString();
  const metrics = (ms, gpuPriv, cpu) => `${at(ms)} INFO  [Smoke] metrics → ${JSON.stringify({ total: 450, rows: [
    { type: 'Browser', name: '', mb: 130, priv: 88, cpu: 0.1 },
    { type: 'GPU', name: 'GPU', mb: 160, priv: gpuPriv, cpu },
    { type: 'Tab', name: '', mb: 150, priv: 80, cpu },
  ], pids: [10, 11, 12], wins: [] })}`;
  const snap = (ms, tag) => `${at(ms)} INFO  [Smoke] step  js → ${JSON.stringify({ k: 'snap', tag, focus: true, vis: 'visible', quality: 'cinematic', heapUsed: 20, dom: 525 })}`;
  const lines = [
    `--- Jarvis MAIN PROCESS LOG START: ${at(0)} ---`,
    `${at(100)} INFO  [Main] Jarvis 1.0.0 starting (electron 45.6.0, dev=false, smoke=true)`,
    `${at(900)} INFO  [Main] Renderer dom-ready: http://127.0.0.1:1/next/index.html`,
    `${at(1000)} INFO  [Smoke] step  js → ${JSON.stringify({ k: 'ready', now: t0 + 1000, fcp: t0 + 1200, app: true, hidden: false, booting: 'true', orb: true, locked: false })}`,
    `${at(1600)} INFO  [Smoke] step  js → ${JSON.stringify({ k: 'ready', now: t0 + 1600, fcp: t0 + 1200, app: true, hidden: false, booting: null, orb: true, locked: false })}`,
    metrics(20000, 230, 5), snap(20001, 'idle-default'),
    metrics(25000, 240, 6), snap(25001, 'idle-default'),
    metrics(80000, 200, 2), snap(80001, 'long-0'),
    metrics(140000, 210, 2), snap(140001, 'long-1'),
    `${at(150000)} INFO  [Smoke] step  js → ${JSON.stringify({ k: 'fps', tag: 'default', secs: 20, rafFps: 60, canvases: [{ w: 880, h: 820, inOrb: true, fps: 59.8 }] })}`,
  ];
  return { t0, lines };
}

test('parseRun and summarise: start-up, groups by tag, growth, fps', () => {
  const { t0, lines } = fakeRun();
  const ev = parseRun(lines);
  assert.equal(ev.metrics.length, 4);
  assert.equal(ev.voiceStarted, false);
  const s = summarise(ev, { spawnMs: t0 });
  assert.deepEqual([s.startup.spawnToMainLog, s.startup.toDomReady, s.startup.toFirstContentfulPaint, s.startup.toReady], [100, 900, 1200, 1600]);
  const idle = s.groups['idle-default'];
  assert.equal(idle.n, 2);
  assert.deepEqual(idle.procs.gpu.priv, { n: 2, min: 230, median: 230, max: 240 });
  assert.equal(idle.cpuElectron.max, 12.1);
  assert.equal(s.growth.minutes, 1);
  assert.equal(s.growth.first.gpuPriv, 200);
  assert.equal(s.growth.last.gpuPriv, 210);
  assert.equal(s.fps[0].canvases[0].fps, 59.8);
});

test('parseRun flags a voice engine start, a media request and a held profile', () => {
  const ev = parseRun([
    '2026-12-19T08:00:00.000Z INFO  [VoiceBeta] engine starting (.pyc in the data folder): x',
    '2026-12-19T08:00:01.000Z INFO  [Instance] Another instance owns the lock; asking it to come forward.',
  ]);
  assert.equal(ev.voiceStarted, true);
  assert.equal(ev.lockRefused, true);
});

test('interference: the first sign that someone else used the window', () => {
  const snap = (t, extra) => ({ k: 'snap', t, tag: 'long', w: 1280, h: 820, vis: 'visible', rest: 'false', dom: 525, ...extra });
  assert.deepEqual(interference({ js: [snap(1), snap(2)], voiceStarted: false }), []);
  const got = interference({ js: [snap(1), snap(2, { vis: 'hidden' }), snap(3, { w: 1872, h: 1080, dom: 716 })], voiceStarted: true });
  assert.equal(got.length, 2);
  assert.deepEqual(got[0].why, ['window hidden']);
  assert.match(got[1].why[0], /voice/);
  // Losing the focus alone is normal (the user works elsewhere); getting it back means someone used the window.
  assert.deepEqual(interference({ js: [snap(1, { focus: true }), snap(2, { focus: false }), snap(3, { focus: false })], voiceStarted: false }), []);
  const back = interference({ js: [snap(1, { focus: false }), snap(2, { focus: false }), snap(3, { focus: true }), snap(4, { dom: 700 })], voiceStarted: false });
  assert.equal(back.length, 1);
  assert.equal(back[0].t, 3);
  assert.deepEqual(back[0].why, ['the window got the focus back']);
});

test('summariseCounters: GPU memory of the GPU process and CPU per process kind', () => {
  const lines = [{ t: 1, rows: [
    { p: '\\\\pc\\processor(_total)\\% processor time', v: 42.04 },
    { p: '\\\\pc\\gpu process memory(pid_11_luid_0x0_0x1_phys_0)\\dedicated usage', v: 100 * 1048576 },
    { p: '\\\\pc\\gpu process memory(pid_11_luid_0x0_0x1_phys_0)\\shared usage', v: 20 * 1048576 },
    { p: '\\\\pc\\gpu process memory(pid_99_luid_0x0_0x1_phys_0)\\dedicated usage', v: 500 * 1048576 },
    { p: '\\\\pc\\gpu engine(pid_11_luid_0x0_0x1_phys_0_eng_0_engtype_3d)\\utilization percentage', v: 15 },
    { p: '\\\\pc\\process(electron#1)\\% processor time', v: 80.04 },
    { p: '\\\\pc\\process(electron#1)\\id process', v: 12 },
    { p: '\\\\pc\\process(electron)\\% processor time', v: 70 },
    { p: '\\\\pc\\process(electron)\\id process', v: 11 },
  ] }];
  const [row] = summariseCounters(lines, { pids: new Set([10, 11, 12]), gpuPid: 11, pidKind: { 11: 'gpu', 12: 'renderer' } });
  assert.equal(row.pcCpu, 42);
  assert.equal(row.gpuProcDedicatedMb, 100); // the other app's pid 99 is left out
  assert.equal(row.gpuProcSharedMb, 20);
  assert.equal(row.gpu3d, 15);
  assert.deepEqual(row.procCpu, { renderer: 80, gpu: 70 });
});

test('range and argv', () => {
  assert.equal(range([]), null);
  assert.deepEqual(range([3, 1, 2, null]), { n: 3, min: 1, median: 2, max: 3 });
  const o = argv(['--plan', 'idle', '--idle-min', '20', '--label', 'a b', '--arg', '--x', '--env', 'A=1=2', '--no-gpu-probe']);
  assert.equal(o.plan, 'idle');
  assert.equal(o.idleMin, 20);
  assert.equal(o.label, 'a_b');
  assert.deepEqual(o.args, ['--x']);
  assert.deepEqual(o.env, { A: '1=2' });
  assert.equal(o.gpuProbe, false);
});
