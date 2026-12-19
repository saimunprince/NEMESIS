#!/usr/bin/env node
'use strict';
/**
 * Interface performance run (plan P1 performance). Starts the app from the source tree in the test
 * profile, walks a fixed timeline with the smoke harness (electron/main.js, AXE_SMOKE_STEPS) and
 * prints one summary. Nothing in the app is changed for it.
 *
 *   node tools/perf/measure.js [--plan startup|quick|full|idle|gpu|hud] [--idle-min 20] [--label name]
 *                              [--out dir] [--arg --some-chromium-switch] [--env NAME=value]
 *                              [--local key=value] [--no-qualities] [--no-gpu-probe] [--no-counters] [--shot name]
 *
 * Plans: startup (8 s), quick (about 85 s), full (idle, the three qualities, the GPU probe; about
 * 4 min), idle (only --idle-min), gpu (the GPU probe alone), hud (the home's CSS loops on and off at
 * the lightweight and cinematic levels).
 *
 * What it measures (all on the window's home screen, nothing pressed):
 *   start-up   process spawn -> main log start -> page first-contentful-paint -> "ready" (the home
 *              is shown: .nx-app present, not hidden, no data-booting, an orb canvas in .nx-orb).
 *              Ready is polled every 100 ms, so it is known to 100 ms plus the poll's own delay.
 *   idle       per process (main, renderer, GPU, others): working set / private MB (Electron
 *              app.getAppMetrics) every 5 s from 20 s to 60 s; page state next to each sample.
 *              CPU: Electron's percentCPUUsage is a share of ALL logical processors (checked against
 *              the Windows counter on a 16-thread PC: x16 gives the same figure), so the summary
 *              also gives the Windows "% Processor Time" per process, a share of ONE thread.
 *   qualities  each of cinematic, balanced, lightweight in turn: orb frames a second (WebGL draw
 *              calls counted per animation frame, per canvas) over 20 s, draw calls per drawn frame,
 *              main-thread time of the frame callbacks, and CPU/memory in that time.
 *              The user's saved quality choice is put back afterwards.
 *   early      (every plan but startup) orb frames a second from 6.5 to 14.5 s, with the window's
 *              focus at both ends: a new window usually has the focus then, the only time the
 *              in-front pace is seen (the script never takes the focus from the user).
 *   long idle  --idle-min N: one sample a minute for N minutes (memory growth, JS heap, DOM size).
 *   gpu probe  the page's CSS animations listed and paused for 15 s; main-thread time per frame and
 *              timer callback; canvases and videos on the page; then the orb's WebGL context is
 *              released on purpose (WEBGL_lose_context) and the GPU process measured again: the orb's
 *              share of it. Last, because the orb does not come back in that run.
 *   counters   Windows only: GPU memory (dedicated / shared) and 3D engine use per process, CPU per
 *              process and for the whole PC, every ~6 s from Windows performance counters.
 *   interference  the desktop is shared: a resized or hidden window, a page over the home, a DOM
 *              that grew, or the voice engine starting are reported; such samples are not "idle".
 *
 * Rules kept: the test profile only (AXE_PROFILE=jarvis-smoke), never the packaged app, no camera
 * or microphone (nothing here starts voice; the summary reports whether the voice engine started),
 * no key or config file is read or printed. --arg passes a Chromium switch, --env a variable, so a
 * flag can be compared against the default run. --local sets a page setting in local storage at 3 s
 * (the orb is rebuilt to read it) and puts the old value back 1.5 s before the run ends; for
 * example --local jarvis-next:orb-sprite-glyphs=1 draws the orb's glyphs the old way.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const REPO = path.resolve(__dirname, '..', '..');
const PROFILE = 'jarvis-smoke';

// ─── page scripts (run by the smoke harness with executeJavaScript) ─────────────

const JS_READY = `(() => {
  const a = document.querySelector('.nx-app');
  const orb = document.querySelector('.nx-orb canvas');
  const fcp = (performance.getEntriesByName('first-contentful-paint')[0] || {}).startTime;
  const nav = performance.getEntriesByType('navigation')[0] || {};
  return { k: 'ready', now: performance.timeOrigin + performance.now(), origin: performance.timeOrigin,
    fcp: fcp == null ? null : performance.timeOrigin + fcp,
    dcl: nav.domContentLoadedEventEnd ? performance.timeOrigin + nav.domContentLoadedEventEnd : null,
    app: !!a, hidden: a ? a.hidden : null, booting: a ? a.dataset.booting || null : null, orb: !!orb,
    locked: !!document.querySelector('.nx-lock, [data-lock-screen]') };
})()`;

const JS_SNAP = (tag) => `(() => {
  const d = document.documentElement;
  const m = performance.memory || {};
  return { k: 'snap', tag: ${JSON.stringify(tag)}, focus: document.hasFocus(), vis: document.visibilityState,
    quality: d.dataset.quality || null, rest: d.dataset.orbRest || null,
    heapUsed: Math.round((m.usedJSHeapSize || 0) / 1048576), heapTotal: Math.round((m.totalJSHeapSize || 0) / 1048576),
    dom: document.getElementsByTagName('*').length, canvases: document.querySelectorAll('canvas').length,
    videos: document.querySelectorAll('video').length, w: innerWidth, h: innerHeight, dpr: devicePixelRatio,
    bundle: ((document.querySelector('script[type="module"][src]') || {}).src || '').split('/').pop() };
})()`;

// Counts animation frames in which each WebGL canvas issued at least one draw call, and the draw
// calls themselves (a frame's cost in three.js grows with them: one per line, sprite or pass).
const JS_FPS_START = `(() => {
  const w = window;
  if (w.__pf) return { k: 'fps-start', already: true };
  const st = { t0: performance.now(), ticks: 0, per: new Map(), calls: new Map(), modes: {}, drew: new Set(), originals: [], focus0: document.hasFocus() };
  const protos = [w.WebGL2RenderingContext && w.WebGL2RenderingContext.prototype, w.WebGLRenderingContext && w.WebGLRenderingContext.prototype].filter(Boolean);
  for (const p of protos) for (const m of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements']) {
    const f = p[m];
    if (typeof f !== 'function') continue;
    st.originals.push([p, m, f]);
    p[m] = function (...a) {
      st.drew.add(this.canvas); st.calls.set(this.canvas, (st.calls.get(this.canvas) || 0) + 1);
      // By primitive: lines are the orb's rings and arcs, triangles its sprites, meshes and glow passes, points its dust.
      st.modes[a[0]] = (st.modes[a[0]] || 0) + 1;
      return f.apply(this, a);
    };
  }
  const loop = () => {
    if (w.__pf !== st) return;
    st.ticks++;
    for (const c of st.drew) st.per.set(c, (st.per.get(c) || 0) + 1);
    st.drew.clear();
    st.raf = requestAnimationFrame(loop);
  };
  st.raf = requestAnimationFrame(loop);
  w.__pf = st;
  return { k: 'fps-start', focus: st.focus0 };
})()`;

const JS_FPS_READ = (tag) => `(() => {
  const w = window, st = w.__pf;
  if (!st) return { k: 'fps', tag: ${JSON.stringify(tag)}, error: 'not started' };
  const secs = (performance.now() - st.t0) / 1000;
  cancelAnimationFrame(st.raf);
  for (const [p, m, f] of st.originals) p[m] = f;
  w.__pf = null;
  w.__pfCanvases = [...new Set([...(w.__pfCanvases || []), ...st.per.keys()])];
  const d = document.documentElement;
  return { k: 'fps', tag: ${JSON.stringify(tag)}, secs: Math.round(secs * 10) / 10, rafFps: Math.round(st.ticks / secs * 10) / 10,
    canvases: [...st.per].map(([c, n]) => ({ w: c.width, h: c.height, inOrb: !!(c.closest && c.closest('.nx-orb')), fps: Math.round(n / secs * 10) / 10,
      callsPerFrame: n ? Math.round((st.calls.get(c) || 0) / n) : 0 })),
    // Draw calls by primitive over the whole window, per drawn frame of all WebGL canvases together.
    callsByMode: (() => { const names = ['points', 'lines', 'lineLoop', 'lineStrip', 'triangles', 'triangleStrip', 'triangleFan']; const fr = [...st.per.values()].reduce((x, y) => x + y, 0);
      return Object.fromEntries(Object.entries(st.modes).map(([k, v]) => [names[k] || k, fr ? Math.round(v / fr) : 0])); })(),
    focusAtStart: st.focus0, focus: document.hasFocus(), vis: document.visibilityState, quality: d.dataset.quality || null, rest: d.dataset.orbRest || null };
})()`;

const QUALITY_KEY = 'jarvis-next:quality';
const JS_QUALITY = (q) => `(() => {
  const w = window;
  if (w.__pfQualityWas === undefined) w.__pfQualityWas = localStorage.getItem(${JSON.stringify(QUALITY_KEY)});
  if (${JSON.stringify(q)} === 'auto') localStorage.removeItem(${JSON.stringify(QUALITY_KEY)});
  else localStorage.setItem(${JSON.stringify(QUALITY_KEY)}, ${JSON.stringify(q)});
  // As services/quality.ts applyQuality() does for the "auto" choice's label.
  if (${JSON.stringify(q)} !== 'auto') document.documentElement.dataset.quality = ${JSON.stringify(q)};
  w.dispatchEvent(new Event('nx:quality'));
  return { k: 'quality', set: ${JSON.stringify(q)}, was: w.__pfQualityWas };
})()`;
// Puts the user's own choice back (the quality service reads it from local storage).
const JS_QUALITY_RESTORE = `(() => {
  const w = window;
  if (w.__pfQualityWas === undefined) return { k: 'quality-restore', changed: false };
  if (w.__pfQualityWas === null) localStorage.removeItem(${JSON.stringify(QUALITY_KEY)});
  else localStorage.setItem(${JSON.stringify(QUALITY_KEY)}, w.__pfQualityWas);
  document.documentElement.dataset.quality = w.__pfQualityWas || 'auto';
  w.dispatchEvent(new Event('nx:quality'));
  return { k: 'quality-restore', to: w.__pfQualityWas };
})()`;

// --local name=value: page settings in local storage for this run (an A/B switch of the page), set
// early and followed by a rebuild of the orb (the quality event), and put back at the end of the run.
const JS_LOCAL_SET = (pairs) => `(() => {
  const w = window, pairs = ${JSON.stringify(pairs)};
  w.__pfLocalWas = w.__pfLocalWas || {};
  for (const [k, v] of Object.entries(pairs)) {
    if (!(k in w.__pfLocalWas)) w.__pfLocalWas[k] = localStorage.getItem(k);
    localStorage.setItem(k, v);
  }
  w.dispatchEvent(new Event('nx:quality'));
  return { k: 'local', set: Object.keys(pairs) };
})()`;
const JS_LOCAL_RESTORE = `(() => {
  const was = window.__pfLocalWas || {};
  for (const [k, v] of Object.entries(was)) { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); }
  return { k: 'local-restore', keys: Object.keys(was) };
})()`;

// Sizes only: asking a canvas for a context would make one where there was none.
const JS_CANVASES = `(() => ({ k: 'canvases', dpr: devicePixelRatio,
  list: [...document.querySelectorAll('canvas')].map((c) => ({ w: c.width, h: c.height, cssW: c.clientWidth, cssH: c.clientHeight,
    inOrb: !!c.closest('.nx-orb'), webgl: (window.__pfCanvases || []).includes(c), cls: String(c.className || '').slice(0, 40) })),
  videos: [...document.querySelectorAll('video')].map((v) => ({ w: v.videoWidth, h: v.videoHeight, paused: v.paused, src: String(v.currentSrc || '').slice(-40) })),
  images: document.images.length }))()`;

const JS_LOSE_CONTEXT = `(() => {
  const out = [];
  for (const c of window.__pfCanvases || []) {
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    const ext = gl && gl.getExtension('WEBGL_lose_context');
    if (ext) { ext.loseContext(); out.push({ w: c.width, h: c.height, inOrb: !!c.closest('.nx-orb') }); }
  }
  return { k: 'lost', canvases: out };
})()`;

// Every running CSS animation and transition of the page (the orb's canvas is not one of them).
const JS_ANIMS = `(() => {
  const list = document.getAnimations();
  const name = (a) => a.animationName || a.transitionProperty || a.id || (a.constructor && a.constructor.name) || '?';
  const target = (a) => { const t = a.effect && a.effect.target; if (!t) return ''; const c = t.className && (t.className.baseVal !== undefined ? t.className.baseVal : t.className); return (t.tagName + '.' + String(c || '')).slice(0, 50); };
  return { k: 'anims', n: list.length, running: list.filter((a) => a.playState === 'running').length,
    list: list.slice(0, 25).map((a) => ({ name: name(a), state: a.playState, target: target(a), iter: a.effect && a.effect.getTiming ? String(a.effect.getTiming().iterations) : '' })) };
})()`;
const JS_ANIMS_PAUSE = `(() => { const r = document.getAnimations().filter((a) => a.playState === 'running'); r.forEach((a) => a.pause()); window.__pfPaused = r; return { k: 'anims-paused', n: r.length }; })()`;
const JS_ANIMS_RESUME = `(() => { const r = window.__pfPaused || []; r.forEach((a) => a.play()); window.__pfPaused = null; return { k: 'anims-resumed', n: r.length }; })()`;

// Main-thread time of each animation-frame and timer callback for a while, grouped by the
// callback's first characters of source (the build is minified: the text is a hint, not a name).
// Only callbacks queued after the start are seen (an interval set earlier is not).
const JS_PROFILE_START = `(() => {
  const w = window;
  if (w.__pp) return { k: 'profile-start', already: true };
  const st = { t0: performance.now(), by: new Map(), orig: { raf: w.requestAnimationFrame, st: w.setTimeout, si: w.setInterval } };
  const key = (kind, fn) => kind + ' ' + String(fn).replace(/\\s+/g, ' ').slice(0, 70);
  const wrap = (kind, fn) => (typeof fn !== 'function' ? fn : function (...a) {
    const t = performance.now();
    try { return fn.apply(this, a); } finally {
      const k = key(kind, fn); const e = st.by.get(k) || { ms: 0, n: 0 }; e.ms += performance.now() - t; e.n++; st.by.set(k, e);
    }
  });
  w.requestAnimationFrame = (fn) => st.orig.raf.call(w, wrap('raf', fn));
  w.setTimeout = (fn, ...r) => st.orig.st.call(w, wrap('timeout', fn), ...r);
  w.setInterval = (fn, ...r) => st.orig.si.call(w, wrap('interval', fn), ...r);
  w.__pp = st;
  return { k: 'profile-start' };
})()`;
const JS_PROFILE_READ = (tag) => `(() => {
  const w = window, st = w.__pp;
  if (!st) return { k: 'profile', tag: ${JSON.stringify(tag)}, error: 'not started' };
  w.requestAnimationFrame = st.orig.raf; w.setTimeout = st.orig.st; w.setInterval = st.orig.si; w.__pp = null;
  const secs = (performance.now() - st.t0) / 1000;
  const top = [...st.by].map(([k, e]) => ({ k, msPerSec: Math.round(e.ms / secs * 10) / 10, perSec: Math.round(e.n / secs * 10) / 10 })).sort((a, b) => b.msPerSec - a.msPerSec).slice(0, 8);
  return { k: 'profile', tag: ${JSON.stringify(tag)}, secs: Math.round(secs * 10) / 10, top };
})()`;

// ─── timeline ──────────────────────────────────────────────────────────────────

/**
 * The smoke steps for a plan. Times are ms after the page load is asked for.
 * Returns { steps, endMs }.
 */
function buildTimeline({ local = {}, ...opts } = {}) {
  const out = planSteps(opts);
  if (Object.keys(local).length) {
    // After the home is shown (about 2 s on the test PC), and put back before the run ends.
    out.steps.push({ at: 3000, js: JS_LOCAL_SET(local) }, { at: out.endMs - 1500, js: JS_LOCAL_RESTORE });
    out.steps.sort((a, b) => a.at - b.at);
  }
  return out;
}

function planSteps({ plan = 'full', idleMin = 0, qualities = true, gpuProbe = true } = {}) {
  const steps = [];
  const js = (at, code) => steps.push({ at, js: code });
  const metrics = (at, tag) => { steps.push({ at, metrics: true }); js(at + 1, JS_SNAP(tag)); };
  for (let at = 100; at <= 6000; at += 100) js(at, JS_READY);
  // Start-up only: the ready polls and one memory sample.
  if (plan === 'startup') { metrics(6500, 'startup'); return { steps: steps.sort((a, b) => a.at - b.at), endMs: 8000 }; }
  // The first seconds after the home is shown: a new window usually has the focus then, which is the
  // only time this script sees the orb at its in-front pace (it never takes the focus itself).
  // The read says whether the focus held at its start and at its end.
  js(6500, JS_FPS_START);
  js(14500, JS_FPS_READ('early'));
  let t = 20000;
  if (plan === 'gpu') metrics(t - 5000, 'warm');
  // The home's CSS loops at two quality levels: their cost with the orb drawing at that level's pace.
  if (plan === 'hud') {
    metrics(t - 5000, 'warm');
    for (const q of ['lightweight', 'cinematic']) {
      js(t, JS_QUALITY(q));
      js(t + 8000, JS_FPS_START);
      metrics(t + 8000, `${q}-reset`);
      for (const s2 of [13000, 18000, 23000]) metrics(t + s2, `${q}-anims-on`);
      js(t + 23100, JS_FPS_READ(`${q}-anims-on`));
      js(t + 23200, JS_ANIMS_PAUSE);
      js(t + 23300, JS_FPS_START);
      for (const s2 of [28000, 33000, 38000]) metrics(t + s2, `${q}-anims-off`);
      js(t + 38100, JS_FPS_READ(`${q}-anims-off`));
      js(t + 38200, JS_ANIMS_RESUME);
      t += 40000;
    }
    js(t, JS_QUALITY_RESTORE);
    return { steps: steps.sort((a, b) => a.at - b.at), endMs: t + 4000 };
  }
  if (plan !== 'idle' && plan !== 'gpu') {
    metrics(t - 5000, 'warm'); // resets the CPU window
    for (; t <= 60000; t += 5000) metrics(t, 'idle-default');
    if (qualities && plan === 'full') {
      for (const q of ['cinematic', 'balanced', 'lightweight']) {
        js(t, JS_QUALITY(q));
        js(t + 8000, JS_FPS_START);
        metrics(t + 8000, `q-${q}-reset`);
        // Main-thread time of the orb's frame callback at this level (wall time, so a busy PC reads higher).
        js(t + 8050, JS_PROFILE_START);
        for (let s = 13000; s <= 28000; s += 5000) metrics(t + s, `q-${q}`);
        js(t + 28050, JS_PROFILE_READ(`q-${q}`));
        js(t + 28100, JS_FPS_READ(`q-${q}`));
        t += 30000;
      }
      js(t, JS_QUALITY_RESTORE);
      t += 10000;
    }
    // A frame count at the user's own quality, in the idle state.
    js(t, JS_FPS_START);
    js(t + 20000, JS_FPS_READ('default'));
    t += 21000;
  }
  if (idleMin > 0) {
    metrics(t, 'long-0');
    for (let m = 1; m <= idleMin; m++) metrics(t + m * 60000, `long-${m}`);
    t += idleMin * 60000 + 1000;
  }
  if (gpuProbe && plan !== 'quick') {
    // The page's CSS animations paused for 20 s: their share of the CPU, the orb still moving.
    js(t, JS_ANIMS);
    metrics(t + 5000, 'anims-on');
    metrics(t + 10000, 'anims-on');
    metrics(t + 15000, 'anims-on');
    js(t + 5500, JS_PROFILE_START);
    js(t + 15200, JS_PROFILE_READ('home'));
    js(t + 15500, JS_ANIMS_PAUSE);
    metrics(t + 20500, 'anims-off');
    metrics(t + 25500, 'anims-off');
    metrics(t + 30500, 'anims-off');
    js(t + 31000, JS_ANIMS_RESUME);
    t += 33000;
    js(t, JS_FPS_START);
    js(t + 3000, JS_FPS_READ('probe'));
    js(t + 3100, JS_CANVASES);
    metrics(t + 5000, 'gpu-before');
    metrics(t + 10000, 'gpu-before');
    js(t + 10500, JS_LOSE_CONTEXT);
    metrics(t + 15000, 'gpu-orb-lost');
    metrics(t + 20000, 'gpu-orb-lost');
    metrics(t + 25000, 'gpu-orb-lost');
    // What still runs with the orb's drawing gone: JS per frame and timer, then the CSS loops paused.
    js(t + 25500, JS_PROFILE_START);
    js(t + 35500, JS_PROFILE_READ('orb-lost'));
    js(t + 36000, JS_ANIMS_PAUSE);
    metrics(t + 41000, 'orb-lost-anims-off');
    metrics(t + 46000, 'orb-lost-anims-off');
    metrics(t + 51000, 'orb-lost-anims-off');
    js(t + 51500, JS_ANIMS_RESUME);
    t += 52000;
  }
  return { steps: steps.sort((a, b) => a.at - b.at), endMs: t + 4000 };
}

// ─── log parsing ───────────────────────────────────────────────────────────────

const LINE_RE = /^(\d{4}-\d\d-\d\dT[\d:.]+Z)\s+(INFO|WARN|ERROR)\s+(.*)$/;

/** The lines of the run that started at or after `sinceMs` (the last "MAIN PROCESS LOG START" after it). */
function runLines(text, sinceMs) {
  const lines = String(text).split(/\r?\n/);
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    const m = /MAIN PROCESS LOG START: (\S+) ---/.exec(lines[i]);
    if (m && Date.parse(m[1]) >= sinceMs - 2000) { start = i; break; }
  }
  return start < 0 ? [] : lines.slice(start);
}

function parseJsonTail(s) {
  const i = s.indexOf('{');
  if (i < 0) return null;
  try { return JSON.parse(s.slice(i)); } catch { return null; }
}

/** Reads the smoke lines of one run into events. */
function parseRun(lines) {
  const ev = { start: null, domReady: null, firstPaintLog: null, metrics: [], js: [], voiceStarted: false, mediaAsked: false, lockRefused: false, lines: lines.length };
  for (const raw of lines) {
    const m = LINE_RE.exec(raw);
    if (!m) {
      if (/MAIN PROCESS LOG START: (\S+)/.test(raw) && ev.start == null) ev.logStart = Date.parse(/START: (\S+) /.exec(raw)[1]);
      continue;
    }
    const t = Date.parse(m[1]);
    const msg = m[3];
    if (/\[Main\] .* starting \(electron/.test(msg) && ev.start == null) ev.start = t;
    else if (/\[Main\] Renderer dom-ready/.test(msg) && ev.domReady == null) ev.domReady = t;
    else if (/\[Main\] First paint/.test(msg) && ev.firstPaintLog == null) ev.firstPaintLog = t;
    else if (/\[Instance\] Another instance owns the lock/.test(msg)) ev.lockRefused = true;
    else if (/\[VoiceBeta\] engine starting|\[WakeWord\] starting/.test(msg)) ev.voiceStarted = true;
    else if (/getUserMedia|addUserMedia audioTrack: \[object/.test(msg)) ev.mediaAsked = true;
    else if (/\[Smoke\] metrics → /.test(msg)) { const j = parseJsonTail(msg); if (j) ev.metrics.push({ t, ...j }); }
    else if (/\[Smoke\] step .*js → /.test(msg)) {
      const s = msg.slice(msg.indexOf('js → ') + 5);
      let v = null;
      try { v = JSON.parse(s); } catch { /* truncated */ }
      if (v && typeof v === 'object') ev.js.push({ t, ...v });
    }
  }
  return ev;
}

const KIND = (r) => {
  if (r.type === 'Browser') return 'main';
  if (r.type === 'GPU') return 'gpu';
  if (r.type === 'Tab') return 'renderer';
  return `${r.type}${r.name ? `:${r.name}` : ''}`;
};

/** Per-sample rows: { t, tag, total, procs: { main: {mb, priv, cpu}, gpu, renderer, ... }, snap }. */
function samples(ev) {
  const snaps = ev.js.filter((j) => j.k === 'snap');
  return ev.metrics.map((mt, i) => {
    const procs = {};
    for (const r of mt.rows || []) {
      const k = KIND(r);
      const p = procs[k] || (procs[k] = { mb: 0, priv: 0, cpu: 0, n: 0 });
      p.mb += r.mb; p.priv += r.priv; p.cpu = Math.round((p.cpu + r.cpu) * 10) / 10; p.n++;
    }
    // The page snapshot is the step right after the metrics step.
    const snap = snaps.find((s) => s.t >= mt.t && s.t - mt.t < 3000) || null;
    return { t: mt.t, i, tag: snap ? snap.tag : null, total: mt.total, priv: (mt.rows || []).reduce((a, r) => a + r.priv, 0), cpu: Math.round((mt.rows || []).reduce((a, r) => a + r.cpu, 0) * 10) / 10, procs, pids: mt.pids || [], snap };
  });
}

const range = (xs) => {
  const v = xs.filter((x) => typeof x === 'number' && Number.isFinite(x));
  if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b);
  const r1 = (x) => Math.round(x * 10) / 10;
  return { n: v.length, min: r1(s[0]), median: r1(s[Math.floor((s.length - 1) / 2)]), max: r1(s[s.length - 1]) };
};

/** One summary object for a parsed run (spawnMs: when the process was started). */
function summarise(ev, { spawnMs = null, counters = [] } = {}) {
  const rows = samples(ev);
  const ready = ev.js.filter((j) => j.k === 'ready');
  const shown = ready.find((r) => r.app && !r.hidden && !r.booting && r.orb && !r.locked);
  const fcp = (ready.find((r) => r.fcp) || {}).fcp || null;
  const base = spawnMs ?? ev.start;
  const ms = (x) => (x == null || base == null ? null : Math.round(x - base));
  const startup = {
    spawnToMainLog: spawnMs != null && ev.start != null ? ev.start - spawnMs : null,
    toDomReady: ms(ev.domReady),
    toFirstContentfulPaint: ms(fcp),
    toReady: ms(shown ? shown.now : null),
    readyPollStep: 100,
    note: spawnMs == null ? 'from the main log start line' : 'from process spawn',
  };
  const pids = new Set(rows.flatMap((r) => r.pids));
  const pidKind = {};
  for (const mt of ev.metrics) (mt.rows || []).forEach((r, i) => { if (mt.pids && mt.pids[i] != null) pidKind[mt.pids[i]] = KIND(r); });
  const gpuPid = (() => { const last = ev.metrics.at(-1); const i = (last?.rows || []).findIndex((r) => r.type === 'GPU'); return i >= 0 ? last.pids[i] : null; })();
  const win = summariseCounters(counters, { pids, gpuPid, pidKind });
  const byTag = {};
  for (const r of rows) {
    if (!r.tag || /-reset$|^warm$/.test(r.tag)) continue;
    const key = r.tag.replace(/^long-\d+$/, 'long');
    (byTag[key] || (byTag[key] = [])).push(r);
  }
  const groups = {};
  for (const [tag, rs] of Object.entries(byTag)) {
    const kinds = [...new Set(rs.flatMap((r) => Object.keys(r.procs)))];
    groups[tag] = {
      n: rs.length,
      totalMb: range(rs.map((r) => r.total)),
      totalPriv: range(rs.map((r) => r.priv)),
      // Electron's percentCPUUsage, summed over the processes (see the doc for its unit).
      cpuElectron: range(rs.map((r) => r.cpu)),
      procs: Object.fromEntries(kinds.map((k) => [k, {
        mb: range(rs.map((r) => r.procs[k]?.mb)), priv: range(rs.map((r) => r.procs[k]?.priv)), cpu: range(rs.map((r) => r.procs[k]?.cpu)),
      }])),
      focus: [...new Set(rs.map((r) => r.snap?.focus))],
      vis: [...new Set(rs.map((r) => r.snap?.vis))],
      quality: [...new Set(rs.map((r) => r.snap?.quality))],
      heapUsed: range(rs.map((r) => r.snap?.heapUsed)),
      dom: range(rs.map((r) => r.snap?.dom)),
      counters: (() => {
        // Windows counter samples taken inside this group's time span.
        const from = rs[0].t - 5000, to = rs[rs.length - 1].t;
        const cs = win.filter((c) => c.t >= from && c.t <= to);
        if (!cs.length) return null;
        const kindsC = [...new Set(cs.flatMap((c) => Object.keys(c.procCpu)))];
        return { n: cs.length, pcCpu: range(cs.map((c) => c.pcCpu)), gpuProcDedicatedMb: range(cs.map((c) => c.gpuProcDedicatedMb)), gpuProcSharedMb: range(cs.map((c) => c.gpuProcSharedMb)),
          gpu3d: range(cs.map((c) => c.gpu3d)), cpuOneThread: Object.fromEntries(kindsC.map((k) => [k, range(cs.map((c) => c.procCpu[k]))])) };
      })(),
    };
  }
  const long = rows.filter((r) => /^long-\d+$/.test(r.tag || ''));
  const growth = long.length >= 2 ? {
    minutes: long.length - 1,
    first: { total: long[0].total, priv: long[0].priv, gpuPriv: long[0].procs.gpu?.priv, rendererPriv: long[0].procs.renderer?.priv, mainPriv: long[0].procs.main?.priv, heapUsed: long[0].snap?.heapUsed, dom: long[0].snap?.dom },
    last: { total: long.at(-1).total, priv: long.at(-1).priv, gpuPriv: long.at(-1).procs.gpu?.priv, rendererPriv: long.at(-1).procs.renderer?.priv, mainPriv: long.at(-1).procs.main?.priv, heapUsed: long.at(-1).snap?.heapUsed, dom: long.at(-1).snap?.dom },
    series: long.map((r) => ({ tag: r.tag, total: r.total, priv: r.priv, gpu: r.procs.gpu?.priv, renderer: r.procs.renderer?.priv, main: r.procs.main?.priv, cpu: r.cpu, heap: r.snap?.heapUsed, dom: r.snap?.dom, focus: r.snap?.focus, vis: r.snap?.vis })),
  } : null;
  const fps = ev.js.filter((j) => j.k === 'fps');
  return {
    startup,
    groups,
    growth,
    fps,
    canvases: ev.js.find((j) => j.k === 'canvases') || null,
    anims: ev.js.find((j) => j.k === 'anims') || null,
    profiles: ev.js.filter((j) => j.k === 'profile'),
    lost: ev.js.find((j) => j.k === 'lost') || null,
    gpuCounters: win,
    bundle: (ev.js.find((j) => j.k === 'snap' && j.bundle) || {}).bundle || null,
    safety: { voiceStarted: ev.voiceStarted, mediaAsked: ev.mediaAsked, lockRefused: ev.lockRefused },
    interference: interference(ev),
    samples: rows.length,
  };
}

/**
 * Signs that something other than this script used the window during the run (the desktop is shared):
 * a new window size, a hidden window, a page over the home, the DOM growing, the focus coming back after
 * it was lost (this script never takes the focus), the voice engine starting (this script never starts it;
 * the home box starts the engine process, without a microphone, on the first key typed into it).
 * Samples after the first sign are not "idle" any more. The DOM step of 20 elements is a first value.
 */
function interference(ev) {
  const snaps = ev.js.filter((j) => j.k === 'snap');
  const out = [];
  if (!snaps.length) return out;
  const first = snaps[0];
  let lostFocus = false;
  for (const s of snaps) {
    const why = [];
    if (s.w !== first.w || s.h !== first.h) why.push(`window ${first.w}x${first.h} -> ${s.w}x${s.h}`);
    if (s.vis === 'hidden') why.push('window hidden');
    if (s.rest === 'true') why.push('a page covers the home');
    if (Math.abs((s.dom || 0) - (first.dom || 0)) > 20) why.push(`DOM ${first.dom} -> ${s.dom} elements`);
    if (s.focus === true && lostFocus) why.push('the window got the focus back');
    if (s.focus === false) lostFocus = true;
    if (why.length) { out.push({ t: s.t, tag: s.tag, why }); break; }
  }
  if (ev.voiceStarted) out.push({ why: ['the voice engine or wake word started (not by this script; typing into the home box starts the engine)'] });
  return out;
}

/** Windows counter lines -> per-sample GPU memory of the GPU process and the whole PC's CPU. */
function summariseCounters(lines, { pids, gpuPid, pidKind = {} }) {
  const out = [];
  for (const l of lines) {
    const row = { t: l.t, pcCpu: null, dedicatedMb: 0, sharedMb: 0, gpu3d: 0, gpuProcDedicatedMb: null, gpuProcSharedMb: null, procCpu: {} };
    // Process(electron#n): "% Processor Time" is a share of one thread; "ID Process" maps the instance to a pid.
    const inst = {};
    for (const r of l.rows || []) {
      const m = /\\process\((electron[^)]*)\)\\(% processor time|id process)$/.exec(String(r.p || '').toLowerCase());
      if (m) (inst[m[1]] || (inst[m[1]] = {}))[m[2] === 'id process' ? 'pid' : 'cpu'] = r.v;
    }
    for (const v of Object.values(inst)) if (v.pid != null && v.cpu != null && (!pids.size || pids.has(v.pid))) row.procCpu[(pidKind && pidKind[v.pid]) || v.pid] = Math.round(v.cpu * 10) / 10;
    for (const r of l.rows || []) {
      const p = String(r.p || '').toLowerCase();
      if (p.includes('\\processor(_total)')) { row.pcCpu = Math.round(r.v * 10) / 10; continue; }
      if (p.includes('\\process(electron')) continue;
      const m = /pid_(\d+)_/.exec(p);
      if (!m || (pids.size && !pids.has(Number(m[1])))) continue;
      const pid = Number(m[1]);
      if (p.includes('gpu process memory') && p.endsWith('dedicated usage')) { row.dedicatedMb += r.v / 1048576; if (pid === gpuPid) row.gpuProcDedicatedMb = (row.gpuProcDedicatedMb || 0) + r.v / 1048576; }
      else if (p.includes('gpu process memory') && p.endsWith('shared usage')) { row.sharedMb += r.v / 1048576; if (pid === gpuPid) row.gpuProcSharedMb = (row.gpuProcSharedMb || 0) + r.v / 1048576; }
      else if (p.includes('gpu engine') && p.includes('engtype_3d')) row.gpu3d += r.v;
    }
    for (const k of ['dedicatedMb', 'sharedMb', 'gpu3d', 'gpuProcDedicatedMb', 'gpuProcSharedMb']) if (row[k] != null) row[k] = Math.round(row[k] * 10) / 10;
    out.push(row);
  }
  return out;
}

// ─── Windows counters ──────────────────────────────────────────────────────────

const COUNTER_PS = `
$ErrorActionPreference = 'SilentlyContinue'
while ($true) {
  $ids = @((Get-Process electron -ErrorAction SilentlyContinue).Id)
  $c = Get-Counter -Counter '\\GPU Process Memory(*)\\Dedicated Usage','\\GPU Process Memory(*)\\Shared Usage','\\GPU Engine(*)\\Utilization Percentage','\\Processor(_Total)\\% Processor Time','\\Process(electron*)\\% Processor Time','\\Process(electron*)\\ID Process' -SampleInterval 2 -MaxSamples 2
  # Two samples 2 s apart: the second holds the rate counters over that window.
  $last = $c | Select-Object -Last 1
  $rows = foreach ($s in $last.CounterSamples) {
    if ($s.InstanceName -match '^pid_(\\d+)_') { if ($ids -contains [int]$matches[1]) { [pscustomobject]@{ p = $s.Path; v = $s.CookedValue } } }
    elseif ($s.Path -match 'processor\\(_total\\)' -or $s.Path -match '\\\\process\\(electron') { [pscustomobject]@{ p = $s.Path; v = $s.CookedValue } }
  }
  [Console]::Out.WriteLine((@{ t = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); rows = @($rows) } | ConvertTo-Json -Compress -Depth 4))
  Start-Sleep -Seconds 4
}`;

function startCounters() {
  if (process.platform !== 'win32') return null;
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', COUNTER_PS], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  const lines = [];
  let buf = '';
  child.stdout.on('data', (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (l.startsWith('{')) { try { lines.push(JSON.parse(l)); } catch { /* partial */ } }
    }
  });
  return { child, lines };
}

// ─── run ───────────────────────────────────────────────────────────────────────

function argv(list) {
  const o = { plan: 'full', idleMin: 0, label: 'run', out: path.join(os.tmpdir(), 'jarvis-perf'), args: [], env: {}, local: {}, qualities: true, gpuProbe: true, counters: true };
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (a === '--plan') o.plan = list[++i];
    else if (a === '--idle-min') o.idleMin = Number(list[++i]) || 0;
    else if (a === '--label') o.label = String(list[++i]).replace(/[^\w.-]/g, '_');
    else if (a === '--out') o.out = path.resolve(list[++i]);
    else if (a === '--arg') o.args.push(list[++i]);
    else if (a === '--env') { const [k, ...v] = String(list[++i]).split('='); o.env[k] = v.join('='); }
    else if (a === '--local') { const [k, ...v] = String(list[++i]).split('='); o.local[k] = v.join('='); }
    else if (a === '--no-qualities') o.qualities = false;
    else if (a === '--no-gpu-probe') o.gpuProbe = false;
    else if (a === '--no-counters') o.counters = false;
    else if (a === '--shot') o.shot = String(list[++i]).replace(/[^\w.-]/g, '');
    else if (a === '--help' || a === '-h') o.help = true;
  }
  return o;
}

function logDir() {
  const appData = process.env.APPDATA || (process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support') : path.join(os.homedir(), '.config'));
  return path.join(appData, PROFILE, 'logs');
}

function readLog() {
  const dir = logDir();
  let text = '';
  for (const f of ['axe-main.old.log', 'axe-main.log']) { try { text += fs.readFileSync(path.join(dir, f), 'utf8'); } catch { /* none */ } }
  return text;
}

async function main() {
  const o = argv(process.argv.slice(2));
  if (o.help) { console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0]); return; }
  const electron = require(path.join(REPO, 'node_modules', 'electron'));
  if (!fs.existsSync(path.join(REPO, 'dist', 'next', 'index.html'))) throw new Error('dist/next is missing: run pnpm ui:build first');
  fs.mkdirSync(o.out, { recursive: true });
  const { steps, endMs } = buildTimeline({ plan: o.plan, idleMin: o.idleMin, qualities: o.qualities, gpuProbe: o.gpuProbe, local: o.local });
  // --shot name: one picture of the window at 7 s (logs/step-<name>.png in the test profile), to check what was measured.
  if (o.shot) steps.push({ at: 7000, shot: o.shot });
  const stepsFile = path.join(o.out, `${o.label}.steps.json`);
  fs.writeFileSync(stepsFile, JSON.stringify(steps));
  const env = {
    ...process.env, ...o.env,
    AXE_SMOKE: '1', AXE_PROFILE: PROFILE, AXE_SMOKE_SKIP_ONBOARDING: '1',
    AXE_SMOKE_STEPS: stepsFile, AXE_SMOKE_MS: String(endMs),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  // Chromium keeps drawing a covered window as if it were in view (else a covered window reads 0 %).
  const args = ['.', '--disable-features=CalculateNativeWinOcclusion', ...o.args];
  console.log(`[perf] ${o.label}: plan ${o.plan}, idle ${o.idleMin} min, about ${Math.round(endMs / 1000)} s; args ${args.slice(1).join(' ')}`);
  const counters = o.counters ? startCounters() : null;
  const spawnMs = Date.now();
  const child = spawn(electron, args, { cwd: REPO, env, stdio: ['ignore', 'ignore', 'ignore'], windowsHide: false });
  const code = await new Promise((resolve) => {
    const kill = setTimeout(() => { try { child.kill(); } catch { /* gone */ } resolve('timeout'); }, endMs + 90000);
    child.on('exit', (c) => { clearTimeout(kill); resolve(c); });
  });
  if (counters) { try { counters.child.kill(); } catch { /* gone */ } }
  await new Promise((r) => setTimeout(r, 500));
  const ev = parseRun(runLines(readLog(), spawnMs));
  if (!ev.lines) throw new Error(`no log of this run in ${logDir()} (exit ${code})`);
  const summary = summarise(ev, { spawnMs, counters: counters ? counters.lines : [] });
  const meta = {
    label: o.label, plan: o.plan, idleMin: o.idleMin, exit: code, at: new Date(spawnMs).toISOString(), args: args.slice(1), env: o.env, local: o.local,
    machine: { cpu: os.cpus()[0]?.model, threads: os.cpus().length, ramGb: Math.round(os.totalmem() / 1073741824), os: `${os.type()} ${os.release()}`, electron: require(path.join(REPO, 'node_modules', 'electron', 'package.json')).version },
  };
  const file = path.join(o.out, `${o.label}.json`);
  fs.writeFileSync(file, JSON.stringify({ meta, summary, events: { metrics: ev.metrics, js: ev.js.filter((j) => j.k !== 'ready') }, counters: counters ? counters.lines : [] }, null, 1));
  console.log(JSON.stringify({ meta, summary: { ...summary, gpuCounters: summary.gpuCounters.length } }, null, 1));
  console.log(`[perf] written ${file}`);
  if (ev.lockRefused) console.log('[perf] WARNING: another run held the test profile; this run measured nothing useful.');
  if (ev.voiceStarted || ev.mediaAsked) console.log('[perf] WARNING: the voice engine or a media device was started during the run.');
}

if (require.main === module) {
  main().catch((err) => { console.error('[perf] failed:', err?.message || err); process.exit(1); });
}

module.exports = { interference, buildTimeline, runLines, parseRun, samples, summarise, summariseCounters, range, argv };
